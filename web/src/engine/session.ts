import { EngineError } from './errors';
import { applyEvent, createInnings } from './innings';
import type { InningsEvent, InningsSetup, InningsState, MatchRules } from './types';

/**
 * Event-sourced wrapper around one innings.
 *
 * The append-only `log` is the source of truth. `voided` holds ids of events
 * that were undone/rejected; state is always rebuilt by folding the active
 * events, so corrections and rollbacks can never drift from the log.
 *
 * Idempotency: appending an event whose id is already in the log is a no-op
 * (returns `duplicate: true`) so a retried network request, a double tap, or an
 * AI event delivered twice cannot score twice.
 */
export interface SessionSnapshot {
  setup: InningsSetup;
  rules: MatchRules;
  log: InningsEvent[];
  voided: string[];
}

export interface AppendResult {
  state: InningsState;
  duplicate: boolean;
}

export class InningsSession {
  private log: InningsEvent[] = [];
  private voided = new Set<string>();
  private _state: InningsState;

  constructor(readonly setup: InningsSetup, readonly rules: MatchRules, snapshot?: Pick<SessionSnapshot, 'log' | 'voided'>) {
    this._state = createInnings(setup, rules);
    if (snapshot) {
      this.log = [...snapshot.log];
      this.voided = new Set(snapshot.voided);
      this._state = this.rebuild();
    }
  }

  get state(): InningsState {
    return this._state;
  }

  get activeEvents(): InningsEvent[] {
    return this.log.filter((e) => !this.voided.has(e.id));
  }

  has(eventId: string): boolean {
    return this.log.some((e) => e.id === eventId);
  }

  isVoided(eventId: string): boolean {
    return this.voided.has(eventId);
  }

  snapshot(): SessionSnapshot {
    return { setup: this.setup, rules: this.rules, log: [...this.log], voided: [...this.voided] };
  }

  private rebuild(extra?: InningsEvent): InningsState {
    let st = createInnings(this.setup, this.rules);
    try {
      for (const e of this.activeEvents) st = applyEvent(st, e);
      if (extra) st = applyEvent(st, extra);
    } catch (err) {
      if (err instanceof EngineError && err.code !== 'REPLAY_FAILED' && !extra) {
        throw new EngineError('REPLAY_FAILED', `Replay failed: ${err.message}`);
      }
      throw err;
    }
    return st;
  }

  /** Append an event. Invalid events throw and leave the session untouched. */
  append(event: InningsEvent): AppendResult {
    if (!event.id) throw new EngineError('INVALID_INPUT', 'Every event needs a unique id.');
    if (this.has(event.id)) return { state: this._state, duplicate: true };
    const next = applyEvent(this._state, event); // throws on invalid, nothing mutated yet
    this.log.push(event);
    this._state = next;
    return { state: next, duplicate: false };
  }

  /** Void an event (and every event after it is replayed). Throws, without changing anything, if replay becomes invalid. */
  void(eventId: string): InningsState {
    if (!this.has(eventId)) throw new EngineError('UNKNOWN_EVENT', `No event ${eventId}`);
    if (this.voided.has(eventId)) return this._state;
    const before = new Set(this.voided);
    this.voided.add(eventId);
    try {
      this._state = this.rebuild();
    } catch (e) {
      this.voided = before;
      throw e;
    }
    return this._state;
  }

  /**
   * Remove an event that was appended locally but could NOT be persisted. Only the most recent
   * log entry can be dropped; anything else must go through void()/correct().
   */
  drop(eventId: string): InningsState {
    const last = this.log[this.log.length - 1];
    if (!last || last.id !== eventId) throw new EngineError('UNKNOWN_EVENT', 'Only the last appended event can be dropped.');
    this.log = this.log.slice(0, -1);
    this._state = this.rebuild();
    return this._state;
  }

  /** Undo the most recent active event. */
  undo(): { undone: InningsEvent; state: InningsState } {
    const active = this.activeEvents;
    if (active.length === 0) throw new EngineError('NOTHING_TO_UNDO', 'Nothing to undo.');
    const last = active[active.length - 1];
    return { undone: last, state: this.void(last.id) };
  }

  /**
   * Correct a past event in place: the old event is voided and the replacement is
   * inserted at the same position in the log. Atomic: if the corrected history is
   * not a valid cricket sequence nothing changes.
   */
  correct(eventId: string, replacement: InningsEvent): InningsState {
    const idx = this.log.findIndex((e) => e.id === eventId);
    if (idx < 0) throw new EngineError('UNKNOWN_EVENT', `No event ${eventId}`);
    if (replacement.id === eventId) throw new EngineError('INVALID_INPUT', 'Replacement needs a new id.');
    if (this.has(replacement.id)) throw new EngineError('INVALID_INPUT', 'Replacement id already exists.');
    const savedLog = this.log;
    const savedVoided = this.voided;
    this.log = [...this.log.slice(0, idx + 1), replacement, ...this.log.slice(idx + 1)];
    this.voided = new Set(this.voided).add(eventId);
    // Move replacement immediately before the voided event's slot so ordering is preserved.
    try {
      this._state = this.rebuild();
    } catch (e) {
      this.log = savedLog;
      this.voided = savedVoided;
      throw e;
    }
    return this._state;
  }
}
