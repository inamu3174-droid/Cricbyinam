import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createInnings, applyEvent, fmtOvers } from './innings';
import { InningsSession } from './session';
import { defaultRules } from './rules';
import { EngineError } from './errors';
import type { DeliveryInput, InningsEvent, InningsSetup, InningsState, MatchRules } from './types';

const mk = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i + 1}`, name: `${prefix.toUpperCase()}${i + 1}` }));

function setup(over: Partial<InningsSetup> = {}, players = 11): InningsSetup {
  return {
    inningsNumber: 1,
    battingTeamId: 'A', bowlingTeamId: 'B',
    battingTeamName: 'Team A', bowlingTeamName: 'Team B',
    battingPlayers: mk('a', players), bowlingPlayers: mk('b', 11),
    openers: ['a1', 'a2'], openingBowlerId: 'b1',
    target: null,
    ...over,
  };
}

let n = 0;
const id = () => `e${++n}`;
const d = (input: Partial<DeliveryInput> & { runs?: number } = {}): InningsEvent => ({ id: id(), kind: 'delivery', input: { runs: 0, ...input } });

function run(events: InningsEvent[], rules: MatchRules = defaultRules('leather', 20), s = setup()): InningsState {
  let st = createInnings(s, rules);
  for (const e of events) st = applyEvent(st, e);
  return st;
}
/** Feed deliveries, auto-selecting bowlers/batters when required. */
function play(inputs: Array<Partial<DeliveryInput>>, rules = defaultRules('leather', 20), s = setup()): InningsState {
  let st = createInnings(s, rules);
  let nextBowler = 2;
  for (const i of inputs) {
    if (st.status === 'completed') break;
    if (st.pending.bowler) st = applyEvent(st, { id: id(), kind: 'selectBowler', playerId: `b${nextBowler++}` });
    if (st.pending.batter) {
      const next = st.battingOrder.length + 1;
      st = applyEvent(st, { id: id(), kind: 'selectBatter', playerId: `a${next}` });
    }
    st = applyEvent(st, d(i));
  }
  return st;
}

describe('runs and strike rotation', () => {
  test('dot, singles, 2, 3, 4, 6 add correctly', () => {
    const st = run([d({ runs: 0 }), d({ runs: 1 }), d({ runs: 2 }), d({ runs: 3 }), d({ boundary: 'four' }), d({ boundary: 'six' })]);
    assert.equal(st.runs, 16);
    assert.equal(st.legalBalls, 6);
  });
  test('odd runs rotate strike, even runs do not', () => {
    let st = run([d({ runs: 1 })]);
    assert.equal(st.striker, 'a2');
    st = applyEvent(st, d({ runs: 2 }));
    assert.equal(st.striker, 'a2');
    st = applyEvent(st, d({ runs: 3 }));
    assert.equal(st.striker, 'a1');
  });
  test('boundary does not rotate strike', () => {
    const st = run([d({ boundary: 'four' })]);
    assert.equal(st.striker, 'a1');
  });
  test('end of over swaps strike', () => {
    const st = play(Array(6).fill({ runs: 0 }));
    assert.equal(st.striker, 'a2');
    assert.equal(st.nonStriker, 'a1');
  });
  test('single off last ball keeps original striker (two swaps)', () => {
    const st = play([...Array(5).fill({ runs: 0 }), { runs: 1 }]);
    assert.equal(st.striker, 'a1');
  });
  test('batter and bowler stats', () => {
    const st = run([d({ runs: 1 }), d({ boundary: 'four' }), d({ boundary: 'six' })]);
    assert.equal(st.batters.a1.runs, 1);
    assert.equal(st.batters.a2.runs, 10);
    assert.equal(st.batters.a2.fours, 1);
    assert.equal(st.batters.a2.sixes, 1);
    assert.equal(st.bowlers.b1.runs, 11);
  });
});

describe('overs', () => {
  test('over label formatting', () => {
    assert.equal(fmtOvers(0, 6), '0.0');
    assert.equal(fmtOvers(7, 6), '1.1');
    assert.equal(fmtOvers(6, 6), '1.0');
    assert.equal(fmtOvers(7, 8), '0.7');
  });
  test('six legal balls complete an over and require a new bowler', () => {
    const st = play(Array(6).fill({ runs: 0 }));
    assert.equal(st.currentOver.index, 1);
    assert.equal(st.pending.bowler, true);
    assert.equal(st.bowler, null);
    assert.throws(() => applyEvent(st, d({ runs: 0 })), (e: EngineError) => e.code === 'SELECTION_PENDING');
  });
  test('same bowler cannot bowl consecutive overs', () => {
    const st = play(Array(6).fill({ runs: 0 }));
    assert.throws(() => applyEvent(st, { id: id(), kind: 'selectBowler', playerId: 'b1' }), (e: EngineError) => e.code === 'INVALID_SELECTION');
  });
  test('consecutive overs allowed when rule enabled', () => {
    const r = { ...defaultRules('tennis', 10), allowConsecutiveOvers: true };
    const st = play(Array(6).fill({ runs: 0 }), r);
    const next = applyEvent(st, { id: id(), kind: 'selectBowler', playerId: 'b1' });
    assert.equal(next.bowler, 'b1');
  });
  test('bowler quota enforced', () => {
    const r = { ...defaultRules('leather', 10), maxOversPerBowler: 1, allowConsecutiveOvers: true };
    const st = play(Array(6).fill({ runs: 0 }), r);
    assert.throws(() => applyEvent(st, { id: id(), kind: 'selectBowler', playerId: 'b1' }), (e: EngineError) => e.code === 'INVALID_SELECTION');
  });
  test('maiden: six dots', () => {
    const st = play(Array(6).fill({ runs: 0 }));
    assert.equal(st.bowlers.b1.maidens, 1);
  });
  test('byes and leg-byes do not break a maiden', () => {
    const st = play([{ runs: 0 }, { extra: 'bye', runs: 1 }, { runs: 0 }, { extra: 'legBye', runs: 1 }, { runs: 0 }, { runs: 0 }]);
    assert.equal(st.bowlers.b1.maidens, 1);
    assert.equal(st.bowlers.b1.runs, 0);
  });
  test('a wide breaks a maiden', () => {
    const st = play([{ extra: 'wide', runs: 0 }, ...Array(6).fill({ runs: 0 })]);
    assert.equal(st.bowlers.b1.maidens, 0);
  });
  test('a bat run breaks a maiden', () => {
    const st = play([{ runs: 1 }, ...Array(5).fill({ runs: 0 })]);
    assert.equal(st.bowlers.b1.maidens, 0);
  });
  test('innings ends when overs are complete', () => {
    const r = defaultRules('leather', 1);
    const st = play(Array(6).fill({ runs: 1 }), r);
    assert.equal(st.status, 'completed');
    assert.equal(st.completion, 'oversComplete');
    assert.equal(st.runs, 6);
    assert.throws(() => applyEvent(st, d()), (e: EngineError) => e.code === 'INNINGS_COMPLETE');
  });
  test('non-standard balls per over', () => {
    const r = { ...defaultRules('tennis', 5), ballsPerOver: 4 };
    const st = play(Array(4).fill({ runs: 0 }), r);
    assert.equal(st.pending.bowler, true);
    assert.equal(st.currentOver.index, 1);
  });
});

describe('wides', () => {
  test('wide adds a penalty run, is not a legal ball, ball not faced', () => {
    const st = run([d({ extra: 'wide', runs: 0 })]);
    assert.equal(st.runs, 1);
    assert.equal(st.legalBalls, 0);
    assert.equal(st.batters.a1.balls, 0);
    assert.equal(st.extras.wides, 1);
    assert.equal(st.bowlers.b1.runs, 1);
    assert.equal(st.bowlers.b1.legalBalls, 0);
    assert.equal(st.balls[0].label, 'Wd');
  });
  test('wide plus runs run: all are wides', () => {
    const st = run([d({ extra: 'wide', runs: 2 })]);
    assert.equal(st.runs, 3);
    assert.equal(st.extras.wides, 3);
    assert.equal(st.batters.a1.runs, 0);
    assert.equal(st.balls[0].label, '3Wd');
  });
  test('wide with odd runs rotates strike', () => {
    const st = run([d({ extra: 'wide', runs: 1 })]);
    assert.equal(st.striker, 'a2');
  });
  test('wide that goes to the boundary = 5 wides', () => {
    const st = run([d({ extra: 'wide', runs: 0, boundary: 'four' })]);
    assert.equal(st.runs, 5);
    assert.equal(st.extras.wides, 5);
    assert.equal(st.batters.a1.fours, 0);
  });
  test('over needs six legal balls even with wides', () => {
    const st = play([{ extra: 'wide', runs: 0 }, ...Array(5).fill({ runs: 0 })]);
    assert.equal(st.pending.bowler, false);
    assert.equal(st.legalBalls, 5);
    const st2 = applyEvent(st, d({ runs: 0 }));
    assert.equal(st2.pending.bowler, true);
  });
  test('wide penalty is configurable (0 and 2 runs)', () => {
    const zero = run([d({ extra: 'wide', runs: 0 })], { ...defaultRules('tennis', 10), wideRuns: 0 });
    assert.equal(zero.runs, 0);
    const two = run([d({ extra: 'wide', runs: 0 })], { ...defaultRules('tennis', 10), wideRuns: 2 });
    assert.equal(two.runs, 2);
  });
  test('wide can be a legal ball when the local rule says so', () => {
    const st = run([d({ extra: 'wide', runs: 0 })], { ...defaultRules('tennis', 10), wideIsLegalDelivery: true });
    assert.equal(st.legalBalls, 1);
  });
  test('stumped off a wide is out, no ball faced, wide still counts', () => {
    const st = run([d({ extra: 'wide', runs: 0, dismissal: { type: 'stumped', playerOutId: 'a1', fielderId: 'b11' } })]);
    assert.equal(st.wickets, 1);
    assert.equal(st.runs, 1);
    assert.equal(st.legalBalls, 0);
    assert.equal(st.bowlers.b1.wickets, 1);
  });
  test('bowled / caught / lbw impossible on a wide', () => {
    for (const type of ['bowled', 'caught', 'lbw'] as const) {
      assert.throws(
        () => run([d({ extra: 'wide', runs: 0, dismissal: { type, playerOutId: 'a1', fielderId: 'b2' } })]),
        (e: EngineError) => e.code === 'INVALID_DISMISSAL',
        type,
      );
    }
  });
  test('wide does not clear a free hit', () => {
    let st = run([d({ extra: 'noBall', runs: 0 }), d({ extra: 'wide', runs: 0 })]);
    assert.equal(st.freeHit, true);
    st = applyEvent(st, d({ runs: 0 }));
    assert.equal(st.freeHit, false);
  });
});

describe('no-balls', () => {
  test('no-ball: penalty run, not legal, ball faced', () => {
    const st = run([d({ extra: 'noBall', runs: 0 })]);
    assert.equal(st.runs, 1);
    assert.equal(st.extras.noBalls, 1);
    assert.equal(st.legalBalls, 0);
    assert.equal(st.batters.a1.balls, 1);
    assert.equal(st.bowlers.b1.noBalls, 1);
    assert.equal(st.bowlers.b1.runs, 1);
  });
  test('no-ball with bat runs: penalty + bat runs, bowler charged both', () => {
    const st = run([d({ extra: 'noBall', runs: 2 })]);
    assert.equal(st.runs, 3);
    assert.equal(st.batters.a1.runs, 2);
    assert.equal(st.extras.noBalls, 1);
    assert.equal(st.bowlers.b1.runs, 3);
    assert.equal(st.balls[0].label, '3Nb');
  });
  test('no-ball six: 7 runs, six credited to batter', () => {
    const st = run([d({ extra: 'noBall', runs: 0, boundary: 'six' })]);
    assert.equal(st.runs, 7);
    assert.equal(st.batters.a1.sixes, 1);
  });
  test('byes off a no-ball: extras, not bat runs, bowler charged only the no-ball', () => {
    const st = run([d({ extra: 'noBall', noBallRunsType: 'bye', runs: 2 })]);
    assert.equal(st.runs, 3);
    assert.equal(st.extras.byes, 2);
    assert.equal(st.extras.noBalls, 1);
    assert.equal(st.batters.a1.runs, 0);
    assert.equal(st.bowlers.b1.runs, 1);
  });
  test('boundary byes off a no-ball do not credit a four to the batter', () => {
    const st = run([d({ extra: 'noBall', noBallRunsType: 'bye', runs: 0, boundary: 'four' })]);
    assert.equal(st.batters.a1.fours, 0);
    assert.equal(st.extras.byes, 4);
  });
  test('no-ball gives the next ball a free hit; a legal ball then clears it', () => {
    let st = run([d({ extra: 'noBall', runs: 0 })]);
    assert.equal(st.freeHit, true);
    st = applyEvent(st, d({ runs: 0 }));
    assert.equal(st.freeHit, false);
    assert.equal(st.balls[1].freeHit, true);
  });
  test('free hit can be disabled by local rules', () => {
    const st = run([d({ extra: 'noBall', runs: 0 })], { ...defaultRules('tennis', 10), freeHitOnNoBall: false });
    assert.equal(st.freeHit, false);
  });
  test('only run-out style dismissals on a no-ball', () => {
    for (const type of ['bowled', 'caught', 'lbw', 'stumped', 'hitWicket'] as const) {
      assert.throws(
        () => run([d({ extra: 'noBall', runs: 0, dismissal: { type, playerOutId: 'a1', fielderId: 'b2' } })]),
        (e: EngineError) => e.code === 'INVALID_DISMISSAL',
        type,
      );
    }
    const ok = run([d({ extra: 'noBall', runs: 1, dismissal: { type: 'runOut', playerOutId: 'a2', fielderId: 'b3' } })]);
    assert.equal(ok.wickets, 1);
  });
  test('free hit ball: bowled is not out, run-out is', () => {
    const base = [d({ extra: 'noBall', runs: 0 })];
    assert.throws(
      () => run([...base, d({ runs: 0, dismissal: { type: 'bowled', playerOutId: 'a1' } })]),
      (e: EngineError) => e.code === 'INVALID_DISMISSAL',
    );
    const st = run([...base, d({ runs: 1, dismissal: { type: 'runOut', playerOutId: 'a2' } })]);
    assert.equal(st.wickets, 1);
  });
  test('no-ball does not complete an over', () => {
    const st = play([...Array(5).fill({ runs: 0 }), { extra: 'noBall', runs: 0 }]);
    assert.equal(st.pending.bowler, false);
    assert.equal(st.legalBalls, 5);
  });
});

describe('byes, leg-byes, overthrows, penalty', () => {
  test('byes are extras, ball is faced and legal, bowler not charged', () => {
    const st = run([d({ extra: 'bye', runs: 2 })]);
    assert.equal(st.runs, 2);
    assert.equal(st.extras.byes, 2);
    assert.equal(st.batters.a1.runs, 0);
    assert.equal(st.batters.a1.balls, 1);
    assert.equal(st.legalBalls, 1);
    assert.equal(st.bowlers.b1.runs, 0);
    assert.equal(st.bowlers.b1.dots, 1);
  });
  test('leg-byes are extras and rotate strike', () => {
    const st = run([d({ extra: 'legBye', runs: 1 })]);
    assert.equal(st.extras.legByes, 1);
    assert.equal(st.striker, 'a2');
  });
  test('overthrows add to batter runs (1 + 4 boundary overthrow)', () => {
    const st = run([d({ runs: 1, overthrows: 4, overthrowBoundary: true })]);
    assert.equal(st.runs, 5);
    assert.equal(st.batters.a1.runs, 5);
    assert.equal(st.striker, 'a2');
  });
  test('boundary overthrows do not alter strike by themselves', () => {
    const st = run([d({ runs: 0, overthrows: 4, overthrowBoundary: true })]);
    assert.equal(st.striker, 'a1');
  });
  test('run overthrows rotate strike by total runs', () => {
    const st = run([d({ runs: 1, overthrows: 2 })]);
    assert.equal(st.runs, 3);
    assert.equal(st.striker, 'a2');
  });
  test('overthrows after byes stay byes', () => {
    const st = run([d({ extra: 'bye', runs: 1, overthrows: 4, overthrowBoundary: true })]);
    assert.equal(st.extras.byes, 5);
  });
  test('boundary + runs is rejected', () => {
    assert.throws(() => run([d({ runs: 1, boundary: 'four' })]), (e: EngineError) => e.code === 'INVALID_INPUT');
  });
  test('negative / fractional runs rejected', () => {
    assert.throws(() => run([d({ runs: -1 })]), (e: EngineError) => e.code === 'INVALID_INPUT');
    assert.throws(() => run([d({ runs: 1.5 })]), (e: EngineError) => e.code === 'INVALID_INPUT');
  });
  test('penalty runs to batting side count in extras but not to a bowler', () => {
    const st = run([{ id: id(), kind: 'penalty', runs: 5, awardedTo: 'batting' }]);
    assert.equal(st.runs, 5);
    assert.equal(st.extras.penalty, 5);
    assert.equal(st.bowlers.b1.runs, 0);
    assert.equal(st.legalBalls, 0);
  });
  test('penalty to fielding side raises the chase target', () => {
    const st = run([{ id: id(), kind: 'penalty', runs: 5, awardedTo: 'fielding' }], defaultRules('leather', 20), setup({ target: 100 }));
    assert.equal(st.target, 105);
  });
  test('team total = bat runs + all extras', () => {
    const st = run([
      d({ runs: 4 - 3 }), d({ extra: 'wide', runs: 0 }), d({ extra: 'noBall', runs: 1 }), d({ extra: 'bye', runs: 1 }),
      d({ extra: 'legBye', runs: 2 }), d({ boundary: 'six' }),
    ]);
    const batSum = Object.values(st.batters).reduce((a, b) => a + b.runs, 0);
    const ex = st.extras;
    assert.equal(st.runs, batSum + ex.wides + ex.noBalls + ex.byes + ex.legByes + ex.penalty);
  });
});

describe('wickets', () => {
  const out = (type: any, extra: Partial<DeliveryInput> = {}) =>
    d({ runs: 0, dismissal: { type, playerOutId: 'a1', fielderId: 'b5' }, ...extra });

  test('bowled: bowler credited, no runs allowed, batter replaced at striker end', () => {
    let st = run([out('bowled')]);
    assert.equal(st.wickets, 1);
    assert.equal(st.bowlers.b1.wickets, 1);
    assert.equal(st.batters.a1.status, 'out');
    assert.equal(st.batters.a1.dismissalText, 'b B1');
    assert.equal(st.pending.batter?.end, 'striker');
    st = applyEvent(st, { id: id(), kind: 'selectBatter', playerId: 'a3' });
    assert.equal(st.striker, 'a3');
    assert.equal(st.nonStriker, 'a2');
    assert.equal(st.partnership?.batterIds.join(), 'a3,a2');
  });
  test('caught text and c&b text', () => {
    assert.equal(run([out('caught')]).batters.a1.dismissalText, 'c B5 b B1');
    const cb = run([d({ runs: 0, dismissal: { type: 'caught', playerOutId: 'a1', fielderId: 'b1' } })]);
    assert.equal(cb.batters.a1.dismissalText, 'c & b B1');
  });
  test('stumped, lbw, hit wicket credited to bowler', () => {
    for (const t of ['stumped', 'lbw', 'hitWicket'] as const) {
      assert.equal(run([out(t)]).bowlers.b1.wickets, 1, t);
    }
  });
  test('run out: NOT credited to bowler, runs completed count, ball is legal', () => {
    const st = run([d({ runs: 1, dismissal: { type: 'runOut', playerOutId: 'a2', fielderId: 'b3' } })]);
    assert.equal(st.wickets, 1);
    assert.equal(st.bowlers.b1.wickets, 0);
    assert.equal(st.runs, 1);
    assert.equal(st.batters.a1.runs, 1);
    assert.equal(st.legalBalls, 1);
    assert.equal(st.batters.a2.dismissalText, 'run out (B3)');
  });
  test('run out of the striker: new batter takes the striker end', () => {
    let st = run([d({ runs: 0, dismissal: { type: 'runOut', playerOutId: 'a1', fielderId: 'b3' } })]);
    st = applyEvent(st, { id: id(), kind: 'selectBatter', playerId: 'a3' });
    assert.equal(st.striker, 'a3');
  });
  test('run out of the non-striker: striker unchanged, new batter at non-striker end', () => {
    let st = run([d({ runs: 0, dismissal: { type: 'runOut', playerOutId: 'a2' } })]);
    assert.equal(st.pending.batter?.end, 'nonStriker');
    st = applyEvent(st, { id: id(), kind: 'selectBatter', playerId: 'a3' });
    assert.equal(st.striker, 'a1');
    assert.equal(st.nonStriker, 'a3');
  });
  test('run out after crossing: ends are swapped before the new batter arrives', () => {
    // a1 and a2 cross while attempting a second run; a1 is run out at the non-striker's end... a1 is now at old non-striker end.
    let st = run([d({ runs: 1, dismissal: { type: 'runOut', playerOutId: 'a1', crossed: false } })]);
    // one completed run swaps ends -> a1 is now at non-striker end
    assert.equal(st.pending.batter?.end, 'nonStriker');
    st = applyEvent(st, { id: id(), kind: 'selectBatter', playerId: 'a3' });
    assert.equal(st.striker, 'a2');
    assert.equal(st.nonStriker, 'a3');
  });
  test('retired out counts as a wicket, not bowler credit', () => {
    let st = run([{ id: id(), kind: 'retire', playerId: 'a1', retireType: 'retiredOut' }]);
    assert.equal(st.wickets, 1);
    assert.equal(st.bowlers.b1.wickets, 0);
    assert.equal(st.batters.a1.status, 'retiredOut');
    st = applyEvent(st, { id: id(), kind: 'selectBatter', playerId: 'a3' });
    assert.equal(st.striker, 'a3');
  });
  test('retired hurt is not a wicket and the batter may return', () => {
    let st = run([{ id: id(), kind: 'retire', playerId: 'a1', retireType: 'retiredHurt' }]);
    assert.equal(st.wickets, 0);
    st = applyEvent(st, { id: id(), kind: 'selectBatter', playerId: 'a3' });
    assert.equal(st.batters.a1.status, 'retiredHurt');
    // later a3 is bowled; retired-hurt a1 may come back
    st = applyEvent(st, d({ runs: 0, dismissal: { type: 'bowled', playerOutId: 'a3' } }));
    st = applyEvent(st, { id: id(), kind: 'selectBatter', playerId: 'a1' });
    assert.equal(st.striker, 'a1');
  });
  test('striker-only dismissals reject the non-striker', () => {
    assert.throws(() => run([d({ runs: 0, dismissal: { type: 'bowled', playerOutId: 'a2' } })]), (e: EngineError) => e.code === 'INVALID_DISMISSAL');
  });
  test('no runs on a bowled / caught ball', () => {
    assert.throws(() => run([d({ runs: 1, dismissal: { type: 'caught', playerOutId: 'a1', fielderId: 'b2' } })]), (e: EngineError) => e.code === 'INVALID_DISMISSAL');
  });
  test('LBW disallowed when rule is off', () => {
    assert.throws(() => run([out('lbw')], defaultRules('tennis', 10)), (e: EngineError) => e.code === 'INVALID_DISMISSAL');
  });
  test('wicket on the last ball: over completes, new batter and new bowler both pending, correct ends', () => {
    let st = play([...Array(5).fill({ runs: 0 }), { runs: 0, dismissal: { type: 'bowled', playerOutId: 'a1' } }]);
    assert.equal(st.pending.batter?.end, 'nonStriker');
    assert.equal(st.pending.bowler, true);
    st = applyEvent(st, { id: id(), kind: 'selectBatter', playerId: 'a3' });
    assert.equal(st.striker, 'a2');
    assert.equal(st.nonStriker, 'a3');
  });
  test('fall of wickets & partnerships recorded', () => {
    let st = run([d({ runs: 4 - 3 }), d({ runs: 2 })]);
    st = applyEvent(st, d({ runs: 0, dismissal: { type: 'bowled', playerOutId: st.striker! } }));
    assert.equal(st.fallOfWickets.length, 1);
    assert.equal(st.fallOfWickets[0].runs, 3);
    assert.equal(st.fallOfWickets[0].wicket, 1);
    assert.equal(st.partnerships.length, 1);
    assert.equal(st.partnerships[0].runs, 3);
    assert.equal(st.partnerships[0].endedByWicket, 1);
  });
  test('innings ends all out (10 wickets of 11), unless last man stands', () => {
    const wk = (p: string) => ({ runs: 0, dismissal: { type: 'bowled' as const, playerOutId: p } });
    let st = createInnings(setup(), defaultRules('tennis', 20));
    let bowler = 2;
    for (let i = 0; i < 10; i++) {
      if (st.pending.bowler) st = applyEvent(st, { id: id(), kind: 'selectBowler', playerId: `b${bowler++}` });
      if (st.pending.batter) st = applyEvent(st, { id: id(), kind: 'selectBatter', playerId: `a${st.battingOrder.length + 1}` });
      st = applyEvent(st, d(wk(st.striker!)));
    }
    assert.equal(st.status, 'completed');
    assert.equal(st.completion, 'allOut');
    assert.equal(st.wickets, 10);
  });
  test('last man stands: continues with one batter until everyone is out', () => {
    const r = { ...defaultRules('tennis', 20), lastManStands: true, allowConsecutiveOvers: true };
    const s = setup({}, 3);
    let st = createInnings(s, r);
    st = applyEvent(st, d({ runs: 0, dismissal: { type: 'bowled', playerOutId: 'a1' } }));
    st = applyEvent(st, { id: id(), kind: 'selectBatter', playerId: 'a3' });
    st = applyEvent(st, d({ runs: 0, dismissal: { type: 'bowled', playerOutId: 'a3' } }));
    assert.equal(st.status, 'inProgress');
    assert.equal(st.nonStriker, null);
    assert.equal(st.striker, 'a2');
    st = applyEvent(st, d({ runs: 1 }));
    assert.equal(st.striker, 'a2', 'no partner to swap with');
    st = applyEvent(st, d({ runs: 0, dismissal: { type: 'bowled', playerOutId: 'a2' } }));
    assert.equal(st.status, 'completed');
    assert.equal(st.wickets, 3);
  });
});

describe('innings completion and chase', () => {
  test('target reached ends the innings on that ball', () => {
    const st = play([{ runs: 4 - 4, boundary: 'six' }, { boundary: 'four' }], defaultRules('leather', 20), setup({ target: 10 }));
    assert.equal(st.runs, 10);
    assert.equal(st.status, 'completed');
    assert.equal(st.completion, 'targetReached');
  });
  test('target not reached by one run does not end the innings', () => {
    const st = play([{ boundary: 'six' }, { runs: 3 }], defaultRules('leather', 20), setup({ target: 10 }));
    assert.equal(st.runs, 9);
    assert.equal(st.status, 'inProgress');
  });
  test('target reached takes priority over the final-ball completion', () => {
    const r = defaultRules('leather', 1);
    const st = play([...Array(5).fill({ runs: 0 }), { boundary: 'four' }], r, setup({ target: 4 }));
    assert.equal(st.completion, 'targetReached');
  });
  test('declared innings', () => {
    let st = run([d({ runs: 1 })]);
    st = applyEvent(st, { id: id(), kind: 'endInnings', reason: 'declared' });
    assert.equal(st.status, 'completed');
    assert.equal(st.completion, 'declared');
  });
});

describe('run rates', () => {
  test('commentary and ball records', () => {
    const st = run([d({ runs: 0 }), d({ boundary: 'four' })]);
    assert.equal(st.balls[0].overLabel, '0.1');
    assert.equal(st.balls[1].overLabel, '0.2');
    assert.match(st.balls[1].commentary, /FOUR/);
  });
});

describe('InningsSession: idempotency, undo, correction', () => {
  const mkSession = (rules = defaultRules('leather', 20)) => new InningsSession(setup(), rules);

  test('duplicate event id is ignored (no double scoring)', () => {
    const s = mkSession();
    const ev = d({ runs: 4 - 3 });
    assert.equal(s.append(ev).duplicate, false);
    assert.equal(s.append(ev).duplicate, true);
    assert.equal(s.append(ev).duplicate, true);
    assert.equal(s.state.runs, 1);
    assert.equal(s.state.balls.length, 1);
  });
  test('invalid event leaves session untouched', () => {
    const s = mkSession();
    s.append(d({ runs: 1 }));
    const before = JSON.stringify(s.state);
    assert.throws(() => s.append(d({ runs: -1 })));
    assert.equal(JSON.stringify(s.state), before);
    assert.equal(s.activeEvents.length, 1);
  });
  test('undo restores the previous state exactly', () => {
    const s = mkSession();
    s.append(d({ runs: 1 }));
    const afterOne = JSON.stringify(s.state);
    s.append(d({ boundary: 'six' }));
    s.undo();
    assert.equal(JSON.stringify(s.state), afterOne);
  });
  test('undo with nothing to undo throws', () => {
    assert.throws(() => mkSession().undo(), (e: EngineError) => e.code === 'NOTHING_TO_UNDO');
  });
  test('undo a wicket removes the wicket, fall of wickets and pending selection', () => {
    const s = mkSession();
    s.append(d({ runs: 0, dismissal: { type: 'bowled', playerOutId: 'a1' } }));
    assert.equal(s.state.pending.batter !== null, true);
    s.undo();
    assert.equal(s.state.wickets, 0);
    assert.equal(s.state.fallOfWickets.length, 0);
    assert.equal(s.state.pending.batter, null);
    assert.equal(s.state.batters.a1.status, 'batting');
  });
  test('correct a mid-innings delivery re-derives everything after it', () => {
    const s = mkSession();
    const e1 = d({ runs: 1 });
    s.append(e1);
    s.append(d({ runs: 2 }));
    s.append(d({ runs: 1 }));
    // e1 was actually a dot, so strike never rotated
    const st = s.correct(e1.id, d({ runs: 0 }));
    assert.equal(st.runs, 3);
    assert.equal(st.batters.a1.runs, 3); // a1 never lost strike: 0 + 2 + 1
    assert.equal(st.batters.a2.runs, 0);
    assert.equal(st.striker, 'a2'); // rotated only by the final single
    assert.equal(st.balls.length, 3);
  });
  test('correction that would produce an illegal history is rejected atomically', () => {
    const s = mkSession();
    const e1 = d({ runs: 1 });
    s.append(e1);
    // a2 is now striker; dismissal of a2 as bowled is legal.
    s.append(d({ runs: 0, dismissal: { type: 'bowled', playerOutId: 'a2' } }));
    const before = JSON.stringify(s.state);
    // If e1 were a dot, a1 would be striker, so "bowled a2" becomes invalid.
    assert.throws(() => s.correct(e1.id, d({ runs: 0 })));
    assert.equal(JSON.stringify(s.state), before);
    assert.equal(s.isVoided(e1.id), false);
  });
  test('snapshot round-trip reproduces the same state', () => {
    const s = mkSession();
    s.append(d({ runs: 1 }));
    s.append(d({ extra: 'wide', runs: 0 }));
    s.append(d({ boundary: 'four' }));
    s.undo();
    const copy = new InningsSession(setup(), defaultRules('leather', 20), s.snapshot());
    assert.equal(JSON.stringify(copy.state), JSON.stringify(s.state));
  });
  test('rebuilding from the log is deterministic', () => {
    const s = mkSession();
    for (let i = 0; i < 4; i++) s.append(d({ runs: i % 3 }));
    const fresh = new InningsSession(setup(), defaultRules('leather', 20), s.snapshot());
    assert.deepEqual(fresh.state, s.state);
  });
});

describe('rule sets differ between ball types (not hardcoded)', () => {
  test('default tennis and leather rules are not identical', () => {
    assert.notDeepEqual(defaultRules('tennis'), defaultRules('leather'));
  });
});
