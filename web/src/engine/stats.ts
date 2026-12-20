import { fmtOvers, wicketLimit } from './innings';
import type { BallRecord, InningsState } from './types';

export function oversText(s: InningsState): string {
  return fmtOvers(s.legalBalls, s.rules.ballsPerOver);
}

/** Current run rate in runs per over. null before the first legal ball (never a fake 0). */
export function currentRunRate(s: InningsState): number | null {
  if (s.legalBalls === 0) return null;
  return (s.runs / s.legalBalls) * s.rules.ballsPerOver;
}

export function ballsRemaining(s: InningsState): number {
  return Math.max(0, s.rules.oversPerInnings * s.rules.ballsPerOver - s.legalBalls);
}

export function runsRequired(s: InningsState): number | null {
  return s.target === null ? null : Math.max(0, s.target - s.runs);
}

export function requiredRunRate(s: InningsState): number | null {
  const need = runsRequired(s);
  const left = ballsRemaining(s);
  if (need === null || left === 0) return null;
  return (need / left) * s.rules.ballsPerOver;
}

export function wicketsInHand(s: InningsState): number {
  return wicketLimit(s) - s.wickets;
}

export function strikeRate(runs: number, balls: number): number | null {
  return balls === 0 ? null : (runs / balls) * 100;
}

export function economy(runs: number, legalBalls: number, ballsPerOver: number): number | null {
  return legalBalls === 0 ? null : (runs / legalBalls) * ballsPerOver;
}

/** All deliveries (including extras) of the current over, in order. */
export function currentOverBalls(s: InningsState): BallRecord[] {
  return s.balls.filter((b) => b.over === s.currentOver.index);
}

/** Last N legal deliveries plus any extras bowled between them. */
export function lastLegalBalls(s: InningsState, n = 6): BallRecord[] {
  const out: BallRecord[] = [];
  let legal = 0;
  for (let i = s.balls.length - 1; i >= 0 && legal < n; i--) {
    out.unshift(s.balls[i]);
    if (s.balls[i].legal) legal++;
  }
  return out;
}

export interface OverSummary {
  over: number;
  runs: number;
  wickets: number;
  legalBalls: number;
}

export function overByOver(s: InningsState): OverSummary[] {
  const map = new Map<number, OverSummary>();
  for (const b of s.balls) {
    const o = map.get(b.over) ?? { over: b.over, runs: 0, wickets: 0, legalBalls: 0 };
    o.runs += b.totalRuns;
    if (b.wicket) o.wickets += 1;
    if (b.legal) o.legalBalls += 1;
    map.set(b.over, o);
  }
  return [...map.values()].sort((a, b) => a.over - b.over);
}

export interface RunDistribution {
  dots: number;
  ones: number;
  twos: number;
  threes: number;
  fours: number;
  sixes: number;
  extras: number;
}

export function runDistribution(s: InningsState): RunDistribution {
  const d: RunDistribution = { dots: 0, ones: 0, twos: 0, threes: 0, fours: 0, sixes: 0, extras: 0 };
  for (const b of s.balls) {
    if (b.extraType) { d.extras += 1; continue; }
    if (b.input.boundary === 'six') d.sixes += 1;
    else if (b.input.boundary === 'four') d.fours += 1;
    else if (b.batRuns === 0) d.dots += 1;
    else if (b.batRuns === 1) d.ones += 1;
    else if (b.batRuns === 2) d.twos += 1;
    else if (b.batRuns === 3) d.threes += 1;
  }
  return d;
}

/**
 * Wagon-wheel points. Returns ONLY shots with a measured direction (set by the umpire
 * or by tracking). If none exist the caller must show an empty state, never invented data.
 */
export function wagonWheelPoints(s: InningsState): Array<{ angleDeg: number; runs: number; strikerId: string; boundary: boolean }> {
  return s.balls
    .filter((b) => b.batRuns > 0 && typeof b.meta?.shotAngleDeg === 'number')
    .map((b) => ({ angleDeg: b.meta!.shotAngleDeg as number, runs: b.batRuns, strikerId: b.strikerId, boundary: !!b.input.boundary }));
}

export interface MatchResult {
  winner: 'first' | 'second' | 'tie';
  text: string;
}

/** Result text once the second innings is complete. */
export function computeResult(
  first: InningsState,
  second: InningsState,
  names: { first: string; second: string },
): MatchResult | null {
  if (second.status !== 'completed') return null;
  const target = second.target ?? first.runs + 1;
  if (second.runs >= target) {
    const left = wicketsInHand(second);
    return { winner: 'second', text: `${names.second} won by ${left} wicket${left === 1 ? '' : 's'}` };
  }
  if (second.runs === target - 1) return { winner: 'tie', text: 'Match tied' };
  const by = target - 1 - second.runs;
  return { winner: 'first', text: `${names.first} won by ${by} run${by === 1 ? '' : 's'}` };
}
