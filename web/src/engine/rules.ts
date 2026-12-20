import type { BallType, MatchFormat, MatchRules } from './types';

/**
 * Starting-point rules. These are DEFAULTS ONLY — organisers must be able to
 * change every field, because local tennis-ball rules vary widely (LBW, free hit,
 * bowler quotas, wide penalties, last-man-stands...).
 */
export function defaultRules(ballType: BallType, oversPerInnings = 20): MatchRules {
  const base: MatchRules = {
    ballType,
    oversPerInnings,
    ballsPerOver: 6,
    playersPerSide: 11,
    wideRuns: 1,
    noBallRuns: 1,
    wideIsLegalDelivery: false,
    noBallIsLegalDelivery: false,
    freeHitOnNoBall: true,
    maxOversPerBowler: Math.ceil(oversPerInnings / 5),
    allowConsecutiveOvers: false,
    lastManStands: false,
    lbwAllowed: true,
  };
  if (ballType === 'tennis') {
    return { ...base, lbwAllowed: false, maxOversPerBowler: null };
  }
  return base;
}

export const FORMAT_OVERS: Record<Exclude<MatchFormat, 'custom'>, number> = { T10: 10, T20: 20, ODI: 50 };

export function rulesForFormat(ballType: BallType, format: MatchFormat, customOvers = 10): MatchRules {
  const overs = format === 'custom' ? customOvers : FORMAT_OVERS[format];
  return defaultRules(ballType, overs);
}

export function validateRules(r: MatchRules): string[] {
  const errs: string[] = [];
  if (!Number.isInteger(r.oversPerInnings) || r.oversPerInnings < 1) errs.push('Overs per innings must be a whole number ≥ 1.');
  if (!Number.isInteger(r.ballsPerOver) || r.ballsPerOver < 1 || r.ballsPerOver > 10) errs.push('Balls per over must be between 1 and 10.');
  if (!Number.isInteger(r.playersPerSide) || r.playersPerSide < 2) errs.push('Players per side must be at least 2.');
  if (r.wideRuns < 0 || r.noBallRuns < 0) errs.push('Penalty runs cannot be negative.');
  if (r.maxOversPerBowler !== null && r.maxOversPerBowler < 1) errs.push('Max overs per bowler must be ≥ 1 or unlimited.');
  if (
    r.maxOversPerBowler !== null &&
    r.maxOversPerBowler * (r.playersPerSide - 1) < r.oversPerInnings &&
    !r.allowConsecutiveOvers
  ) {
    errs.push('Bowler quota is too small to complete the innings with the available bowlers.');
  }
  return errs;
}
