import type { DeliveryInput } from './types';

/**
 * Umpire decision desk.
 *
 * AI detections never touch the scoreboard directly. They become `AiEvent`s, are
 * routed by confidence, and only a confirmed / auto-accepted event produces a
 * scoring `DeliveryInput`. Every transition is appended to an audit trail.
 */

export type AiEventType =
  | 'delivery' | 'boundaryFour' | 'boundarySix' | 'wicketBowled' | 'wicketCaught'
  | 'wicketRunOut' | 'wicketStumped' | 'wide' | 'noBall' | 'dotBall' | 'runs' | 'boundary';

export interface AiEvent {
  /** Stable id from the AI service. Re-delivery of the same id is ignored. */
  id: string;
  type: AiEventType;
  confidence: number; // 0..1
  videoTimestampMs: number;
  detectedAt: string; // ISO
  explanation: string;
  /** What the engine would do if accepted. null when the AI cannot infer a full delivery. */
  suggested: DeliveryInput | null;
  replayClipUrl?: string | null;
  /** [start, end] in source-video ms of the segment to cut for replay, as computed by the AI service. */
  replayWindowMs?: [number, number] | null;
  /** 'experimental' components are not validated; they can never auto-score. */
  maturity: 'validated' | 'experimental';
}

export interface Thresholds {
  /** At or above this an event may be auto-accepted (when auto mode is on). */
  autoAccept: number;
  /** Below this the event is discarded as noise and logged. Between this and autoAccept → review. */
  discard: number;
  /** Event types that always require an umpire, regardless of confidence. */
  alwaysReview: AiEventType[];
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  autoAccept: 0.92,
  discard: 0.4,
  alwaysReview: ['wicketBowled', 'wicketCaught', 'wicketRunOut', 'wicketStumped', 'wide', 'noBall'],
};

export type Route = 'autoAccept' | 'review' | 'discard';

export function routeEvent(ev: AiEvent, autoMode: boolean, t: Thresholds = DEFAULT_THRESHOLDS): { route: Route; reason: string } {
  if (ev.confidence < t.discard) return { route: 'discard', reason: `confidence ${pct(ev.confidence)} below discard threshold ${pct(t.discard)}` };
  if (ev.maturity === 'experimental') return { route: 'review', reason: 'component is experimental and cannot auto-score' };
  if (!ev.suggested) return { route: 'review', reason: 'AI could not infer a complete delivery' };
  if (t.alwaysReview.includes(ev.type)) return { route: 'review', reason: `${ev.type} always needs umpire confirmation` };
  if (!autoMode) return { route: 'review', reason: 'automatic mode is off' };
  if (ev.confidence >= t.autoAccept) return { route: 'autoAccept', reason: `confidence ${pct(ev.confidence)} ≥ ${pct(t.autoAccept)}` };
  return { route: 'review', reason: `confidence ${pct(ev.confidence)} below auto-accept ${pct(t.autoAccept)}` };
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

export type ReviewStatus = 'pending' | 'confirmed' | 'rejected' | 'corrected' | 'autoAccepted' | 'discarded';

export interface ReviewItem {
  event: AiEvent;
  status: ReviewStatus;
  routeReason: string;
  /** Scoring event id produced when applied; used to roll back. */
  scoringEventId: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
}

export interface AuditEntry {
  at: string;
  actor: string; // user id, or 'system'
  action: 'received' | 'autoAccepted' | 'queued' | 'discarded' | 'confirmed' | 'rejected' | 'corrected' | 'reverted' | 'duplicateIgnored';
  aiEventId: string;
  scoringEventId?: string | null;
  detail: string;
  before?: DeliveryInput | null;
  after?: DeliveryInput | null;
}

export interface DeskState {
  items: Record<string, ReviewItem>;
  order: string[];
  audit: AuditEntry[];
}

export const emptyDesk = (): DeskState => ({ items: {}, order: [], audit: [] });

/** Side effects the desk wants performed by the caller (the match controller), keeping this module pure. */
export type DeskEffect =
  | { kind: 'applyDelivery'; scoringEventId: string; input: DeliveryInput; aiEventId: string }
  | { kind: 'voidScoring'; scoringEventId: string }
  | { kind: 'replaceScoring'; scoringEventId: string; newScoringEventId: string; input: DeliveryInput };

export interface DeskResult {
  desk: DeskState;
  effects: DeskEffect[];
}

/** Deterministic scoring-event id so a retry of the same AI event can never score twice. */
export const scoringIdFor = (aiEventId: string) => `ai:${aiEventId}`;

export function ingest(desk: DeskState, ev: AiEvent, autoMode: boolean, now: string, t: Thresholds = DEFAULT_THRESHOLDS): DeskResult {
  if (desk.items[ev.id]) {
    return {
      desk: { ...desk, audit: [...desk.audit, { at: now, actor: 'system', action: 'duplicateIgnored', aiEventId: ev.id, detail: 'AI event id already processed' }] },
      effects: [],
    };
  }
  const { route, reason } = routeEvent(ev, autoMode, t);
  const base: ReviewItem = { event: ev, status: 'pending', routeReason: reason, scoringEventId: null, decidedBy: null, decidedAt: null };
  const audit: AuditEntry[] = [{ at: now, actor: 'system', action: 'received', aiEventId: ev.id, detail: `${ev.type} @ ${pct(ev.confidence)} (${ev.maturity})` }];
  const effects: DeskEffect[] = [];
  let item = base;
  if (route === 'autoAccept' && ev.suggested) {
    const sid = scoringIdFor(ev.id);
    item = { ...base, status: 'autoAccepted', scoringEventId: sid, decidedBy: 'system', decidedAt: now };
    audit.push({ at: now, actor: 'system', action: 'autoAccepted', aiEventId: ev.id, scoringEventId: sid, detail: reason, after: ev.suggested });
    effects.push({ kind: 'applyDelivery', scoringEventId: sid, input: ev.suggested, aiEventId: ev.id });
  } else if (route === 'discard') {
    item = { ...base, status: 'discarded', decidedBy: 'system', decidedAt: now };
    audit.push({ at: now, actor: 'system', action: 'discarded', aiEventId: ev.id, detail: reason });
  } else {
    audit.push({ at: now, actor: 'system', action: 'queued', aiEventId: ev.id, detail: reason });
  }
  return {
    desk: { items: { ...desk.items, [ev.id]: item }, order: [...desk.order, ev.id], audit: [...desk.audit, ...audit] },
    effects,
  };
}

function need(desk: DeskState, id: string): ReviewItem {
  const it = desk.items[id];
  if (!it) throw new Error(`Unknown AI event ${id}`);
  return it;
}

function put(desk: DeskState, it: ReviewItem, entry: AuditEntry): DeskState {
  return { items: { ...desk.items, [it.event.id]: it }, order: desk.order, audit: [...desk.audit, entry] };
}

/** Accept the AI's suggestion as-is. */
export function confirm(desk: DeskState, id: string, userId: string, now: string): DeskResult {
  const it = need(desk, id);
  if (it.status !== 'pending') return { desk, effects: [] }; // idempotent: second tap does nothing
  if (!it.event.suggested) throw new Error('This event has no suggested score; use Correct to enter the delivery.');
  const sid = scoringIdFor(id);
  const next: ReviewItem = { ...it, status: 'confirmed', scoringEventId: sid, decidedBy: userId, decidedAt: now };
  return {
    desk: put(desk, next, { at: now, actor: userId, action: 'confirmed', aiEventId: id, scoringEventId: sid, detail: 'Umpire confirmed AI suggestion', after: it.event.suggested }),
    effects: [{ kind: 'applyDelivery', scoringEventId: sid, input: it.event.suggested, aiEventId: id }],
  };
}

/** Reject: nothing is scored. */
export function reject(desk: DeskState, id: string, userId: string, now: string, reason = ''): DeskResult {
  const it = need(desk, id);
  if (it.status !== 'pending') return { desk, effects: [] };
  const next: ReviewItem = { ...it, status: 'rejected', decidedBy: userId, decidedAt: now };
  return {
    desk: put(desk, next, { at: now, actor: userId, action: 'rejected', aiEventId: id, detail: reason || 'Umpire rejected AI suggestion', before: it.event.suggested }),
    effects: [],
  };
}

/** Correct: score the umpire's own version instead of the AI's. */
export function correct(desk: DeskState, id: string, userId: string, now: string, input: DeliveryInput): DeskResult {
  const it = need(desk, id);
  if (it.status !== 'pending') return { desk, effects: [] };
  const sid = scoringIdFor(id);
  const next: ReviewItem = { ...it, status: 'corrected', scoringEventId: sid, decidedBy: userId, decidedAt: now };
  return {
    desk: put(desk, next, { at: now, actor: userId, action: 'corrected', aiEventId: id, scoringEventId: sid, detail: 'Umpire entered a manual correction', before: it.event.suggested, after: input }),
    effects: [{ kind: 'applyDelivery', scoringEventId: sid, input: { ...input, meta: { ...(input.meta ?? {}), source: 'manual', detectionId: id } }, aiEventId: id }],
  };
}

/** Revert a decision that already scored (auto-accepted, confirmed or corrected). */
export function revert(desk: DeskState, id: string, userId: string, now: string, reason = ''): DeskResult {
  const it = need(desk, id);
  if (!it.scoringEventId || !['autoAccepted', 'confirmed', 'corrected'].includes(it.status)) return { desk, effects: [] };
  const next: ReviewItem = { ...it, status: 'rejected', decidedBy: userId, decidedAt: now };
  return {
    desk: put(desk, next, { at: now, actor: userId, action: 'reverted', aiEventId: id, scoringEventId: it.scoringEventId, detail: reason || `Reverted ${it.status} decision` }),
    effects: [{ kind: 'voidScoring', scoringEventId: it.scoringEventId }],
  };
}

export const pendingItems = (d: DeskState): ReviewItem[] => d.order.map((i) => d.items[i]).filter((i) => i.status === 'pending');
