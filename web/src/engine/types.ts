/**
 * AI Cricket scoring engine — shared types.
 *
 * The engine is a pure, dependency-free, event-sourced state machine:
 *   state = fold(applyEvent, createInnings(setup, rules), activeEvents)
 * All state is JSON-serialisable (no Map/Set/Date) so it can be persisted,
 * replayed and diffed.
 */

export type BallType = 'tennis' | 'leather';
export type MatchFormat = 'T10' | 'T20' | 'ODI' | 'custom';

/** Every rule that differs between organisers is configurable here. */
export interface MatchRules {
  ballType: BallType;
  oversPerInnings: number;
  ballsPerOver: number;
  playersPerSide: number;
  /** Penalty runs added for a wide (before any runs actually run). */
  wideRuns: number;
  /** Penalty runs added for a no-ball (before any runs off the bat). */
  noBallRuns: number;
  /** If true a wide counts as a legal ball (some box/tennis formats). Default false (ICC). */
  wideIsLegalDelivery: boolean;
  /** If true a no-ball counts as a legal ball. Default false (ICC). */
  noBallIsLegalDelivery: boolean;
  freeHitOnNoBall: boolean;
  /** null = unlimited */
  maxOversPerBowler: number | null;
  allowConsecutiveOvers: boolean;
  /** Last batter may continue alone with no partner (gully / box cricket). */
  lastManStands: boolean;
  lbwAllowed: boolean;
}

export type DismissalType =
  | 'bowled'
  | 'caught'
  | 'lbw'
  | 'stumped'
  | 'runOut'
  | 'hitWicket'
  | 'retiredOut'
  | 'obstructingField'
  | 'handledBall'
  | 'hitBallTwice';

export interface Dismissal {
  type: DismissalType;
  playerOutId: string;
  fielderId?: string;
  /** Run-outs: had the batters crossed when the wicket fell (affects where the new batter stands). */
  crossed?: boolean;
}

export type ExtraType = 'wide' | 'noBall' | 'bye' | 'legBye';

export interface DeliveryMeta {
  source: 'manual' | 'ai' | 'test_injection';
  confidence?: number;
  detectionId?: string;
  /** Position in the source video, ms. Used to sync replay clips. */
  videoTimestampMs?: number;
  /** Shot direction in degrees, 0 = straight down the ground, positive clockwise. Only set when measured. */
  shotAngleDeg?: number;
}

export interface DeliveryInput {
  extra?: ExtraType | null;
  /** For a no-ball: what kind of runs (if any) were scored off it. Default 'bat'. */
  noBallRunsType?: 'bat' | 'bye' | 'legBye';
  /**
   * Runs physically RUN (excludes the penalty and excludes a boundary).
   * For a wide: extra runs run beyond the penalty. Must be 0 when `boundary` is set.
   */
  runs: number;
  boundary?: 'four' | 'six' | null;
  /** Additional runs from overthrows, added to the same category as `runs`. */
  overthrows?: number;
  /** The overthrows went to the boundary (no crossing from those runs). */
  overthrowBoundary?: boolean;
  dismissal?: Dismissal | null;
  note?: string;
  meta?: DeliveryMeta;
}

export interface PlayerRef {
  id: string;
  name: string;
}

export interface InningsSetup {
  inningsNumber: number;
  battingTeamId: string;
  bowlingTeamId: string;
  battingTeamName: string;
  bowlingTeamName: string;
  battingPlayers: PlayerRef[];
  bowlingPlayers: PlayerRef[];
  openers: [string, string];
  openingBowlerId: string;
  /** Runs needed to win (first-innings total + 1). null for the first innings. */
  target: number | null;
  /** Penalty runs awarded to this side from the other innings. */
  carriedPenaltyRuns?: number;
}

export type InningsEvent =
  | { id: string; kind: 'delivery'; input: DeliveryInput }
  | { id: string; kind: 'penalty'; runs: number; awardedTo: 'batting' | 'fielding'; reason?: string }
  | { id: string; kind: 'selectBatter'; playerId: string }
  | { id: string; kind: 'selectBowler'; playerId: string }
  | { id: string; kind: 'retire'; playerId: string; retireType: 'retiredOut' | 'retiredHurt' }
  | { id: string; kind: 'endInnings'; reason: 'declared' | 'abandoned' | 'forfeit' };

export interface Extras {
  wides: number;
  noBalls: number;
  byes: number;
  legByes: number;
  penalty: number;
}

export type BatterStatus = 'yetToBat' | 'batting' | 'out' | 'retiredOut' | 'retiredHurt';

export interface BatterStats {
  id: string;
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  status: BatterStatus;
  dismissalText?: string;
  dismissalType?: DismissalType;
  dismissalBowlerId?: string;
}

export interface BowlerStats {
  id: string;
  name: string;
  legalBalls: number;
  runs: number;
  wickets: number;
  maidens: number;
  /** Count of wide deliveries bowled. */
  wides: number;
  /** Count of no-ball deliveries bowled. */
  noBalls: number;
  dots: number;
}

export interface BallRecord {
  seq: number;
  eventId: string;
  /** 0-based over index. */
  over: number;
  /** Legal balls bowled in the over after this delivery. */
  legalBallsInOver: number;
  /** Display number e.g. "3.4". */
  overLabel: string;
  legal: boolean;
  label: string;
  totalRuns: number;
  batRuns: number;
  extraType: ExtraType | null;
  extraRuns: number;
  strikerId: string;
  nonStrikerId: string | null;
  bowlerId: string;
  freeHit: boolean;
  wicket: { type: DismissalType; playerOutId: string; text: string } | null;
  commentary: string;
  scoreAfter: { runs: number; wickets: number };
  meta?: DeliveryMeta;
  input: DeliveryInput;
}

export interface FallOfWicket {
  wicket: number;
  runs: number;
  overs: string;
  playerId: string;
}

export interface Partnership {
  batterIds: string[];
  runs: number;
  balls: number;
  /** Runs scored off the bat by each partner. */
  byBatter: Record<string, number>;
  ballsByBatter: Record<string, number>;
  endedByWicket: number | null;
}

export type CompletionReason = 'allOut' | 'oversComplete' | 'targetReached' | 'declared' | 'abandoned' | 'forfeit';

export interface InningsState {
  setup: InningsSetup;
  rules: MatchRules;
  runs: number;
  wickets: number;
  legalBalls: number;
  extras: Extras;
  batters: Record<string, BatterStats>;
  /** Batters in the order they came to the crease. */
  battingOrder: string[];
  bowlers: Record<string, BowlerStats>;
  striker: string | null;
  nonStriker: string | null;
  bowler: string | null;
  lastOverBowler: string | null;
  pending: { batter: { end: 'striker' | 'nonStriker' } | null; bowler: boolean };
  currentOver: { index: number; legalBalls: number; chargedRuns: number };
  freeHit: boolean;
  balls: BallRecord[];
  fallOfWickets: FallOfWicket[];
  partnership: Partnership | null;
  partnerships: Partnership[];
  target: number | null;
  penaltyAwardedToFielding: number;
  status: 'inProgress' | 'completed';
  completion: CompletionReason | null;
  seq: number;
}
