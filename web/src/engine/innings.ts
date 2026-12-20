import { EngineError } from './errors';
import type {
  BallRecord,
  BatterStats,
  BowlerStats,
  DeliveryInput,
  Dismissal,
  DismissalType,
  ExtraType,
  InningsEvent,
  InningsSetup,
  InningsState,
  MatchRules,
  Partnership,
} from './types';

/** Dismissals credited to the bowler. Run out, retired, obstructing, handled, hit-twice are NOT. */
const BOWLER_CREDIT: DismissalType[] = ['bowled', 'caught', 'lbw', 'stumped', 'hitWicket'];
/** Dismissals that can only dismiss the striker. */
const STRIKER_ONLY: DismissalType[] = ['bowled', 'caught', 'lbw', 'stumped', 'hitWicket', 'hitBallTwice'];
/** Dismissals that end the ball immediately: no runs can be scored on the ball. */
const NO_RUNS: DismissalType[] = ['bowled', 'caught', 'lbw', 'stumped', 'hitWicket'];
const ALLOWED_ON_WIDE: DismissalType[] = ['stumped', 'runOut', 'hitWicket', 'obstructingField', 'handledBall'];
const ALLOWED_ON_NOBALL_OR_FREEHIT: DismissalType[] = ['runOut', 'obstructingField', 'handledBall', 'hitBallTwice'];
const DELIVERY_DISMISSALS: DismissalType[] = [
  'bowled', 'caught', 'lbw', 'stumped', 'runOut', 'hitWicket', 'obstructingField', 'handledBall', 'hitBallTwice',
];

export function fmtOvers(legalBalls: number, ballsPerOver: number): string {
  return `${Math.floor(legalBalls / ballsPerOver)}.${legalBalls % ballsPerOver}`;
}

export function wicketLimit(s: InningsState): number {
  const n = s.setup.battingPlayers.length;
  return s.rules.lastManStands ? n : n - 1;
}

function nameOf(s: InningsState, id: string | null | undefined): string {
  if (!id) return '';
  return (
    s.setup.battingPlayers.find((p) => p.id === id)?.name ??
    s.setup.bowlingPlayers.find((p) => p.id === id)?.name ??
    id
  );
}

// ---------------------------------------------------------------- creation

export function createInnings(setup: InningsSetup, rules: MatchRules): InningsState {
  const bat = setup.battingPlayers;
  const bowl = setup.bowlingPlayers;
  if (bat.length < 2) throw new EngineError('INVALID_SETUP', 'Batting side needs at least 2 players.');
  if (bowl.length < 1) throw new EngineError('INVALID_SETUP', 'Bowling side needs at least 1 player.');
  if (new Set(bat.map((p) => p.id)).size !== bat.length) throw new EngineError('INVALID_SETUP', 'Duplicate batting player ids.');
  const [o1, o2] = setup.openers;
  if (o1 === o2) throw new EngineError('INVALID_SETUP', 'Openers must be two different players.');
  if (!bat.some((p) => p.id === o1) || !bat.some((p) => p.id === o2))
    throw new EngineError('INVALID_SETUP', 'Openers must be in the batting side.');
  if (!bowl.some((p) => p.id === setup.openingBowlerId))
    throw new EngineError('INVALID_SETUP', 'Opening bowler must be in the bowling side.');

  const batters: Record<string, BatterStats> = {};
  for (const p of bat) {
    batters[p.id] = { id: p.id, name: p.name, runs: 0, balls: 0, fours: 0, sixes: 0, status: 'yetToBat' };
  }
  batters[o1].status = 'batting';
  batters[o2].status = 'batting';
  const bowlers: Record<string, BowlerStats> = {};
  for (const p of bowl) {
    bowlers[p.id] = { id: p.id, name: p.name, legalBalls: 0, runs: 0, wickets: 0, maidens: 0, wides: 0, noBalls: 0, dots: 0 };
  }
  const carried = setup.carriedPenaltyRuns ?? 0;
  return {
    setup,
    rules,
    runs: carried,
    wickets: 0,
    legalBalls: 0,
    extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0, penalty: carried },
    batters,
    battingOrder: [o1, o2],
    bowlers,
    striker: o1,
    nonStriker: o2,
    bowler: setup.openingBowlerId,
    lastOverBowler: null,
    pending: { batter: null, bowler: false },
    currentOver: { index: 0, legalBalls: 0, chargedRuns: 0 },
    freeHit: false,
    balls: [],
    fallOfWickets: [],
    partnership: newPartnership([o1, o2]),
    partnerships: [],
    target: setup.target,
    penaltyAwardedToFielding: 0,
    status: 'inProgress',
    completion: null,
    seq: 0,
  };
}

function newPartnership(ids: string[]): Partnership {
  const byBatter: Record<string, number> = {};
  const ballsByBatter: Record<string, number> = {};
  for (const id of ids) {
    byBatter[id] = 0;
    ballsByBatter[id] = 0;
  }
  return { batterIds: ids, runs: 0, balls: 0, byBatter, ballsByBatter, endedByWicket: null };
}

// ---------------------------------------------------------------- apply

export function applyEvent(prev: InningsState, event: InningsEvent): InningsState {
  const s: InningsState = structuredClone(prev);
  switch (event.kind) {
    case 'delivery':
      return applyDelivery(s, event.id, event.input);
    case 'penalty':
      return applyPenalty(s, event.runs, event.awardedTo);
    case 'selectBatter':
      return applySelectBatter(s, event.playerId);
    case 'selectBowler':
      return applySelectBowler(s, event.playerId);
    case 'retire':
      return applyRetire(s, event.playerId, event.retireType);
    case 'endInnings':
      assertActive(s);
      s.status = 'completed';
      s.completion = event.reason;
      s.pending = { batter: null, bowler: false };
      return s;
    default:
      throw new EngineError('UNKNOWN_EVENT', `Unknown event kind ${(event as { kind: string }).kind}`);
  }
}

function assertActive(s: InningsState) {
  if (s.status === 'completed') throw new EngineError('INNINGS_COMPLETE', 'Innings is already complete.');
}

function assertNoPending(s: InningsState) {
  if (s.pending.batter) throw new EngineError('SELECTION_PENDING', 'Select the incoming batter first.');
  if (s.pending.bowler) throw new EngineError('SELECTION_PENDING', 'Select the next bowler first.');
}

function nonNegInt(n: unknown, label: string): number {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0)
    throw new EngineError('INVALID_INPUT', `${label} must be a non-negative whole number.`);
  return n;
}

// ---------------------------------------------------------------- delivery

function applyDelivery(s: InningsState, eventId: string, raw: DeliveryInput): InningsState {
  assertActive(s);
  assertNoPending(s);
  const rules = s.rules;
  const extra: ExtraType | null = raw.extra ?? null;
  const runsRun = nonNegInt(raw.runs, 'runs');
  const over = nonNegInt(raw.overthrows ?? 0, 'overthrows');
  const boundary = raw.boundary ?? null;
  if (boundary && runsRun !== 0)
    throw new EngineError('INVALID_INPUT', 'A boundary is not run: set runs to 0 and use the boundary field.');
  if (raw.overthrowBoundary && over === 0)
    throw new EngineError('INVALID_INPUT', 'overthrowBoundary requires overthrows > 0.');

  const strikerId = s.striker as string;
  const bowlerId = s.bowler as string;
  const boundaryRuns = boundary === 'four' ? 4 : boundary === 'six' ? 6 : 0;
  const total = boundaryRuns + runsRun + over; // runs in the ball's category, excluding penalty
  const rotationRuns = runsRun + (raw.overthrowBoundary ? 0 : over);

  // ---- categorise runs
  let batRuns = 0;
  let wides = 0;
  let noBalls = 0;
  let byes = 0;
  let legByes = 0;
  let bowlerCharged = 0;
  let legal = true;
  let ballFaced = true;
  switch (extra) {
    case 'wide':
      wides = rules.wideRuns + total;
      bowlerCharged = wides;
      legal = rules.wideIsLegalDelivery;
      ballFaced = false;
      break;
    case 'noBall': {
      noBalls = rules.noBallRuns;
      legal = rules.noBallIsLegalDelivery;
      const t = raw.noBallRunsType ?? 'bat';
      if (t === 'bat') batRuns = total;
      else if (t === 'bye') byes = total;
      else legByes = total;
      bowlerCharged = noBalls + batRuns;
      break;
    }
    case 'bye':
      byes = total;
      break;
    case 'legBye':
      legByes = total;
      break;
    case null:
      batRuns = total;
      bowlerCharged = batRuns;
      break;
    default:
      throw new EngineError('INVALID_INPUT', `Unknown extra type ${String(extra)}`);
  }
  const extraRuns = wides + noBalls + byes + legByes;
  const totalRuns = batRuns + extraRuns;

  // ---- dismissal validation
  const dismissal: Dismissal | null = raw.dismissal ?? null;
  const freeHitNow = s.freeHit;
  if (dismissal) validateDismissal(s, dismissal, extra, freeHitNow, runsRun, boundary, over, strikerId);

  // ---- ball label / numbering
  const overIndex = s.currentOver.index;
  const legalBefore = s.currentOver.legalBalls;
  const legalAfter = legalBefore + (legal ? 1 : 0);
  const overLabel = `${overIndex}.${legalAfter}`;

  // ---- team + extras
  s.runs += totalRuns;
  s.extras.wides += wides;
  s.extras.noBalls += noBalls;
  s.extras.byes += byes;
  s.extras.legByes += legByes;
  if (legal) {
    s.legalBalls += 1;
    s.currentOver.legalBalls += 1;
  }
  s.currentOver.chargedRuns += bowlerCharged;

  // ---- batter
  const striker = s.batters[strikerId];
  if (ballFaced) striker.balls += 1;
  striker.runs += batRuns;
  if (boundary && batRuns > 0 && !(extra === 'noBall' && raw.noBallRunsType && raw.noBallRunsType !== 'bat')) {
    if (boundary === 'four') striker.fours += 1;
    else striker.sixes += 1;
  }

  // ---- bowler
  const bowler = s.bowlers[bowlerId];
  bowler.runs += bowlerCharged;
  if (legal) bowler.legalBalls += 1;
  if (extra === 'wide') bowler.wides += 1;
  if (extra === 'noBall') bowler.noBalls += 1;
  if (legal && bowlerCharged === 0) bowler.dots += 1;

  // ---- partnership
  if (s.partnership) {
    s.partnership.runs += totalRuns;
    if (legal) s.partnership.balls += 1;
    if (batRuns > 0) s.partnership.byBatter[strikerId] = (s.partnership.byBatter[strikerId] ?? 0) + batRuns;
    if (ballFaced) s.partnership.ballsByBatter[strikerId] = (s.partnership.ballsByBatter[strikerId] ?? 0) + 1;
  }

  // ---- free hit
  if (extra === 'noBall') s.freeHit = rules.freeHitOnNoBall;
  else if (extra !== 'wide') s.freeHit = false;

  // ---- ends after completed runs
  let ends: { striker: string | null; nonStriker: string | null } = { striker: s.striker, nonStriker: s.nonStriker };
  if (rotationRuns % 2 === 1) ends = swap(ends);

  // ---- wicket bookkeeping (positions resolved before over-end swap)
  let wicketInfo: BallRecord['wicket'] = null;
  let vacatedId: string | null = null;
  if (dismissal) {
    if (dismissal.crossed) ends = swap(ends);
    const text = dismissalText(s, dismissal, bowlerId);
    wicketInfo = { type: dismissal.type, playerOutId: dismissal.playerOutId, text };
    const out = s.batters[dismissal.playerOutId];
    out.status = 'out';
    out.dismissalType = dismissal.type;
    out.dismissalText = text;
    if (BOWLER_CREDIT.includes(dismissal.type)) {
      out.dismissalBowlerId = bowlerId;
      bowler.wickets += 1;
    }
    s.wickets += 1;
    s.fallOfWickets.push({
      wicket: s.wickets,
      runs: s.runs,
      overs: fmtOvers(s.legalBalls, rules.ballsPerOver),
      playerId: dismissal.playerOutId,
    });
    if (s.partnership) {
      s.partnership.endedByWicket = s.wickets;
      s.partnerships.push(s.partnership);
      s.partnership = null;
    }
    vacatedId = dismissal.playerOutId;
  }

  // ---- over completion
  let overEnded = false;
  if (legal && s.currentOver.legalBalls >= rules.ballsPerOver) {
    overEnded = true;
    if (s.currentOver.chargedRuns === 0) bowler.maidens += 1;
    ends = swap(ends);
  }

  // ---- record the ball
  const record: BallRecord = {
    seq: ++s.seq,
    eventId,
    over: overIndex,
    legalBallsInOver: legalAfter,
    overLabel,
    legal,
    label: ballLabel({ wicket: !!dismissal, extra, batRuns, wides, noBalls, byes, legByes, totalRuns }),
    totalRuns,
    batRuns,
    extraType: extra,
    extraRuns,
    strikerId,
    nonStrikerId: s.nonStriker,
    bowlerId,
    freeHit: freeHitNow,
    wicket: wicketInfo,
    commentary: '',
    scoreAfter: { runs: s.runs, wickets: s.wickets },
    meta: raw.meta,
    input: raw,
  };
  record.commentary = commentaryFor(s, record, dismissal);
  s.balls.push(record);

  // ---- place ends
  s.striker = ends.striker;
  s.nonStriker = ends.nonStriker;
  if (overEnded) {
    s.lastOverBowler = bowlerId;
    s.bowler = null;
    s.currentOver = { index: overIndex + 1, legalBalls: 0, chargedRuns: 0 };
  }

  // ---- completion (target > all-out > overs)
  const complete = checkCompletion(s, dismissal ? 'wicket' : null);
  if (complete) {
    s.status = 'completed';
    s.completion = complete;
    s.pending = { batter: null, bowler: false };
    return s;
  }

  // ---- pending selections
  if (vacatedId) vacateEnd(s, vacatedId);
  if (overEnded && s.status === 'inProgress') s.pending.bowler = true;
  return s;
}

function swap(e: { striker: string | null; nonStriker: string | null }) {
  // With no partner (last man standing) the batter keeps strike.
  if (e.nonStriker === null || e.striker === null) return e;
  return { striker: e.nonStriker, nonStriker: e.striker };
}

function validateDismissal(
  s: InningsState,
  d: Dismissal,
  extra: ExtraType | null,
  freeHit: boolean,
  runsRun: number,
  boundary: 'four' | 'six' | null,
  over: number,
  strikerId: string,
) {
  const err = (m: string) => new EngineError('INVALID_DISMISSAL', m);
  if (!DELIVERY_DISMISSALS.includes(d.type)) throw err(`${d.type} cannot happen on a delivery; use a retire event.`);
  if (d.type === 'lbw' && !s.rules.lbwAllowed) throw err('LBW is disabled in this match\'s rules.');
  const out = s.batters[d.playerOutId];
  if (!out) throw err('Dismissed player is not in the batting side.');
  const atCrease = d.playerOutId === s.striker || d.playerOutId === s.nonStriker;
  if (!atCrease) throw err('Dismissed player is not at the crease.');
  if (STRIKER_ONLY.includes(d.type) && d.playerOutId !== strikerId) throw err(`${d.type} can only dismiss the striker.`);

  let allowed: DismissalType[] = DELIVERY_DISMISSALS;
  if (extra === 'wide') allowed = allowed.filter((t) => ALLOWED_ON_WIDE.includes(t));
  if (extra === 'noBall' || freeHit) allowed = allowed.filter((t) => ALLOWED_ON_NOBALL_OR_FREEHIT.includes(t));
  if (!allowed.includes(d.type)) {
    const why = extra === 'wide' ? 'a wide' : extra === 'noBall' ? 'a no-ball' : 'a free hit';
    throw err(`${d.type} is not a valid dismissal on ${why}.`);
  }
  if (NO_RUNS.includes(d.type)) {
    if (runsRun !== 0 || boundary || over !== 0 || extra === 'bye' || extra === 'legBye')
      throw err(`No runs can be scored when ${d.type} (the ball is dead).`);
  }
}

function dismissalText(s: InningsState, d: Dismissal, bowlerId: string): string {
  const b = nameOf(s, bowlerId);
  const f = nameOf(s, d.fielderId);
  switch (d.type) {
    case 'bowled': return `b ${b}`;
    case 'caught': return f && d.fielderId === bowlerId ? `c & b ${b}` : `c ${f || '?'} b ${b}`;
    case 'lbw': return `lbw b ${b}`;
    case 'stumped': return `st ${f || '?'} b ${b}`;
    case 'hitWicket': return `hit wicket b ${b}`;
    case 'runOut': return f ? `run out (${f})` : 'run out';
    case 'obstructingField': return 'obstructing the field';
    case 'handledBall': return 'handled the ball';
    case 'hitBallTwice': return 'hit the ball twice';
    default: return d.type;
  }
}

function ballLabel(x: {
  wicket: boolean; extra: ExtraType | null; batRuns: number; wides: number; noBalls: number;
  byes: number; legByes: number; totalRuns: number;
}): string {
  if (x.wicket) return 'W';
  switch (x.extra) {
    case 'wide': return x.wides === 1 ? 'Wd' : `${x.wides}Wd`;
    case 'noBall': return `${x.totalRuns}Nb`;
    case 'bye': return `${x.byes}B`;
    case 'legBye': return `${x.legByes}Lb`;
    default: return x.batRuns === 0 ? '•' : String(x.batRuns);
  }
}

function commentaryFor(s: InningsState, r: BallRecord, d: Dismissal | null): string {
  const bowler = nameOf(s, r.bowlerId);
  const striker = nameOf(s, r.strikerId);
  const head = `${r.overLabel} ${bowler} to ${striker}`;
  const fh = r.freeHit ? ' (free hit)' : '';
  if (d) return `${head}${fh}, OUT! ${nameOf(s, d.playerOutId)} ${r.wicket?.text ?? ''}`.trim();
  switch (r.extraType) {
    case 'wide': return `${head}${fh}, wide — ${r.extraRuns} run${r.extraRuns === 1 ? '' : 's'}`;
    case 'noBall': return `${head}${fh}, no-ball — ${r.totalRuns} run${r.totalRuns === 1 ? '' : 's'}`;
    case 'bye': return `${head}${fh}, ${r.extraRuns} bye${r.extraRuns === 1 ? '' : 's'}`;
    case 'legBye': return `${head}${fh}, ${r.extraRuns} leg bye${r.extraRuns === 1 ? '' : 's'}`;
    default:
      if (r.input.boundary === 'six') return `${head}${fh}, SIX`;
      if (r.input.boundary === 'four') return `${head}${fh}, FOUR`;
      return r.batRuns === 0 ? `${head}${fh}, no run` : `${head}${fh}, ${r.batRuns} run${r.batRuns === 1 ? '' : 's'}`;
  }
}

// ---------------------------------------------------------------- completion

function checkCompletion(s: InningsState, _trigger: 'wicket' | null): InningsState['completion'] {
  if (s.target !== null && s.runs >= s.target) return 'targetReached';
  if (s.wickets >= wicketLimit(s)) return 'allOut';
  if (s.legalBalls >= s.rules.oversPerInnings * s.rules.ballsPerOver) return 'oversComplete';
  return null;
}

// ---------------------------------------------------------------- vacancies

function availableBatters(s: InningsState): string[] {
  return Object.values(s.batters)
    .filter((b) => (b.status === 'yetToBat' || b.status === 'retiredHurt') && b.id !== s.striker && b.id !== s.nonStriker)
    .map((b) => b.id);
}

/** Remove a batter from the crease and either request a replacement or let the last man carry on alone. */
function vacateEnd(s: InningsState, playerId: string) {
  let end: 'striker' | 'nonStriker';
  if (s.striker === playerId) end = 'striker';
  else if (s.nonStriker === playerId) end = 'nonStriker';
  else throw new EngineError('INVALID_DISMISSAL', 'Batter is not at the crease.');
  s[end] = null;
  if (availableBatters(s).length > 0) {
    s.pending.batter = { end };
    return;
  }
  const survivor = s.striker ?? s.nonStriker;
  if (s.rules.lastManStands && survivor) {
    s.striker = survivor;
    s.nonStriker = null;
    return;
  }
  s.status = 'completed';
  s.completion = 'allOut';
  s.pending = { batter: null, bowler: false };
}

function applySelectBatter(s: InningsState, playerId: string): InningsState {
  assertActive(s);
  if (!s.pending.batter) throw new EngineError('INVALID_SELECTION', 'No incoming batter is expected.');
  if (!availableBatters(s).includes(playerId))
    throw new EngineError('INVALID_SELECTION', 'That player cannot bat now (already out, at the crease, or not in the side).');
  const end = s.pending.batter.end;
  s[end] = playerId;
  s.batters[playerId].status = 'batting';
  if (!s.battingOrder.includes(playerId)) s.battingOrder.push(playerId);
  s.pending.batter = null;
  if (s.striker && s.nonStriker) s.partnership = newPartnership([s.striker, s.nonStriker]);
  return s;
}

function applySelectBowler(s: InningsState, playerId: string): InningsState {
  assertActive(s);
  if (!s.pending.bowler) throw new EngineError('INVALID_SELECTION', 'No new bowler is expected.');
  const b = s.bowlers[playerId];
  if (!b) throw new EngineError('INVALID_SELECTION', 'Bowler is not in the bowling side.');
  if (!s.rules.allowConsecutiveOvers && s.lastOverBowler === playerId)
    throw new EngineError('INVALID_SELECTION', 'A bowler cannot bowl consecutive overs under this match\'s rules.');
  const max = s.rules.maxOversPerBowler;
  if (max !== null && b.legalBalls >= max * s.rules.ballsPerOver)
    throw new EngineError('INVALID_SELECTION', `${b.name} has reached the maximum of ${max} overs.`);
  s.bowler = playerId;
  s.pending.bowler = false;
  return s;
}

// ---------------------------------------------------------------- retire / penalty

function applyRetire(s: InningsState, playerId: string, type: 'retiredOut' | 'retiredHurt'): InningsState {
  assertActive(s);
  if (s.pending.batter) throw new EngineError('SELECTION_PENDING', 'Select the incoming batter first.');
  if (playerId !== s.striker && playerId !== s.nonStriker)
    throw new EngineError('INVALID_SELECTION', 'Only a batter at the crease can retire.');
  const b = s.batters[playerId];
  if (s.partnership) {
    if (type === 'retiredOut') s.partnership.endedByWicket = s.wickets + 1;
    s.partnerships.push(s.partnership);
    s.partnership = null;
  }
  if (type === 'retiredOut') {
    b.status = 'retiredOut';
    b.dismissalType = 'retiredOut';
    b.dismissalText = 'retired out';
    s.wickets += 1;
    s.fallOfWickets.push({
      wicket: s.wickets,
      runs: s.runs,
      overs: fmtOvers(s.legalBalls, s.rules.ballsPerOver),
      playerId,
    });
    if (s.wickets >= wicketLimit(s)) {
      s.status = 'completed';
      s.completion = 'allOut';
      return s;
    }
  } else {
    b.status = 'retiredHurt';
    b.dismissalText = 'retired hurt';
  }
  vacateEnd(s, playerId);
  return s;
}

function applyPenalty(s: InningsState, runs: number, awardedTo: 'batting' | 'fielding'): InningsState {
  assertActive(s);
  nonNegInt(runs, 'penalty runs');
  if (awardedTo === 'batting') {
    s.runs += runs;
    s.extras.penalty += runs;
    if (s.target !== null && s.runs >= s.target) {
      s.status = 'completed';
      s.completion = 'targetReached';
      s.pending = { batter: null, bowler: false };
    }
  } else {
    // Fielding side's penalty is added to the OTHER innings' total.
    s.penaltyAwardedToFielding += runs;
    if (s.target !== null) s.target += runs; // chasing: the side that batted first gains the runs
  }
  return s;
}
