import type { RealtimeChannel } from '@supabase/supabase-js';
import { EngineError } from '../engine/errors';
import { InningsSession } from '../engine/session';
import type { DeliveryInput, InningsEvent, InningsSetup } from '../engine/types';
import { computeResult } from '../engine/stats';
import {
  confirm as deskConfirm, correct as deskCorrect, DEFAULT_THRESHOLDS, emptyDesk, ingest, reject as deskReject,
  revert as deskRevert, type AiEvent, type DeskEffect, type DeskState, type Thresholds,
} from '../engine/umpire';
import { unwrap, type DetectionRow, type InningsRow, type MatchPlayerRow, type MatchRow, type PlayerRow, type ReviewRow, type TeamRow } from './db';
import { orderEvents, type EventRow } from './ordering';
import { Outbox, type OutboxState } from './outbox';
import { projectDelivery, type DeliveryProjection } from './projection';
import { supabase } from './supabase';

export type OutboxItem =
  | { t: 'append'; inningsId: string; event: InningsEvent; delivery: DeliveryProjection | null; detectionAiId?: string; corrects?: string }
  | { t: 'void'; inningsId: string; eventId: string; reason: string }
  | { t: 'correct'; inningsId: string; oldId: string; event: InningsEvent; delivery: DeliveryProjection | null; reason: string }
  | { t: 'detection'; row: Omit<DetectionRow, 'id' | 'created_at'> }
  | { t: 'decision'; matchId: string; aiEventId: string; decision: string; before?: unknown; after?: unknown; scoringEventId?: string | null; reason?: string }
  | { t: 'innings'; inningsId: string; status: 'inProgress' | 'completed'; completion: string | null }
  | { t: 'match'; patch: Partial<MatchRow> };

export interface MatchBundle {
  match: MatchRow;
  teams: Record<string, TeamRow>;
  players: Record<string, PlayerRow>;
  xi: MatchPlayerRow[];
  innings: InningsRow[];
  reviews: ReviewRow[];
  detections: DetectionRow[];
}

export type Connection = 'connecting' | 'live' | 'reconnecting' | 'error';

export interface ControllerView {
  version: number;
  bundle: MatchBundle | null;
  loading: boolean;
  error: string | null;
  connection: Connection;
  outbox: OutboxState;
  desk: DeskState;
  canScore: boolean;
  canUmpire: boolean;
}

const isPermanent = (e: unknown) => {
  const code = (e as { code?: string })?.code;
  // Postgres: P0001 rule violation (e.g. innings completed), 42501 permission, P0002 not found, 23xxx constraint violations.
  return !!code && (['P0001', '42501', 'P0002', 'PGRST116'].includes(code) || code.startsWith('23') || code.startsWith('22'));
};

export class MatchController {
  private sessions = new Map<string, InningsSession>();
  private desk: DeskState = emptyDesk();
  private bundle: MatchBundle | null = null;
  private listeners = new Set<() => void>();
  private channel: RealtimeChannel | null = null;
  private reloadTimer: ReturnType<typeof setTimeout> | null = null;
  private version = 0;
  private loading = true;
  private error: string | null = null;
  private connection: Connection = 'connecting';
  private canScore = false;
  private canUmpire = false;
  readonly outbox: Outbox<OutboxItem>;
  private snapshot: ControllerView;

  constructor(readonly matchId: string, readonly userId: string | null) {
    let store: Storage | null = null;
    try { store = typeof localStorage !== 'undefined' ? localStorage : null; } catch { store = null; }
    this.outbox = new Outbox<OutboxItem>(`aicricket.outbox.${matchId}`, (i) => this.send(i), store, isPermanent);
    this.outbox.subscribe(() => this.emit());
    this.snapshot = this.makeView();
  }

  // ------------------------------------------------------------------ subscription (useSyncExternalStore-compatible)
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  getSnapshot = () => this.snapshot;
  private makeView(): ControllerView {
    return { version: this.version, bundle: this.bundle, loading: this.loading, error: this.error, connection: this.connection, outbox: this.outbox?.state ?? { status: 'idle', pending: 0, lastError: null }, desk: this.desk, canScore: this.canScore, canUmpire: this.canUmpire };
  }
  private emit() {
    this.version += 1;
    this.snapshot = this.makeView();
    this.listeners.forEach((l) => l());
  }

  session(inningsId: string): InningsSession | undefined { return this.sessions.get(inningsId); }
  /** Synchronous permission flag for UI gating (resolved during load()). */
  get canScoreNow(): boolean { return this.canScore; }
  get currentInnings(): InningsRow | undefined {
    const list = this.bundle?.innings ?? [];
    return list[list.length - 1];
  }
  get currentSession(): InningsSession | undefined { const i = this.currentInnings; return i ? this.sessions.get(i.id) : undefined; }
  get thresholds(): Thresholds { return this.bundle?.match.thresholds ?? DEFAULT_THRESHOLDS; }

  // ------------------------------------------------------------------ loading
  async load(): Promise<void> {
    this.loading = this.bundle === null;
    this.emit();
    try {
      const m = unwrap(await supabase.from('matches').select('*').eq('id', this.matchId).single()) as MatchRow;
      const [teams, xi, innings, reviews, detections] = await Promise.all([
        supabase.from('teams').select('*').in('id', [m.team_a_id, m.team_b_id]),
        supabase.from('match_players').select('*').eq('match_id', this.matchId),
        supabase.from('innings').select('*').eq('match_id', this.matchId).order('innings_number'),
        supabase.from('umpire_reviews').select('*').eq('match_id', this.matchId).order('decided_at'),
        supabase.from('ai_detections').select('*').eq('match_id', this.matchId).order('created_at'),
      ]);
      const xiRows = unwrap(xi) as MatchPlayerRow[];
      const playerIds = xiRows.map((r) => r.player_id);
      const players = playerIds.length ? (unwrap(await supabase.from('players').select('id,team_id,name,role,jersey_no').in('id', playerIds)) as PlayerRow[]) : [];
      const inningsRows = unwrap(innings) as InningsRow[];
      const events = inningsRows.length
        ? (unwrap(await supabase.from('match_events').select('innings_id,event_id,seq,payload,voided,corrects_event_id').eq('match_id', this.matchId).order('seq')) as Array<EventRow & { innings_id: string }>)
        : [];
      const sessions = new Map<string, InningsSession>();
      for (const inn of inningsRows) {
        const rows = events.filter((e) => e.innings_id === inn.id);
        sessions.set(inn.id, new InningsSession(inn.setup, m.rules, orderEvents(rows)));
      }
      this.sessions = sessions;
      const dets = unwrap(detections) as DetectionRow[];
      this.bundle = {
        match: m,
        teams: Object.fromEntries((unwrap(teams) as TeamRow[]).map((t) => [t.id, t])),
        players: Object.fromEntries(players.map((p) => [p.id, p])),
        xi: xiRows, innings: inningsRows, reviews: unwrap(reviews) as ReviewRow[], detections: dets,
      };
      this.rebuildDeskFromDetections(dets);
      await this.resolvePermissions(m);
      this.error = null;
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
      this.connection = 'error';
    } finally {
      this.loading = false;
      this.emit();
    }
  }

  private async resolvePermissions(m: MatchRow) {
    if (!this.userId) { this.canScore = false; this.canUmpire = false; return; }
    if (m.owner_id === this.userId) { this.canScore = true; this.canUmpire = true; return; }
    const r = await supabase.from('match_members').select('role').eq('match_id', m.id).eq('user_id', this.userId).maybeSingle();
    const role = (r.data as { role?: string } | null)?.role;
    this.canScore = role === 'scorer' || role === 'umpire';
    this.canUmpire = role === 'umpire';
  }

  /** Pending detections survive a page reload because they are stored in ai_detections. */
  private rebuildDeskFromDetections(dets: DetectionRow[]) {
    let desk = emptyDesk();
    for (const d of dets) {
      const ev: AiEvent = {
        id: d.ai_event_id, type: d.event_type as AiEvent['type'], confidence: d.confidence, videoTimestampMs: d.video_ts_ms,
        detectedAt: d.created_at, explanation: d.explanation, suggested: (d.suggested as DeliveryInput | null) ?? null,
        maturity: d.maturity, replayClipUrl: d.replay_clip_path,
      } as AiEvent;
      const status = d.status === 'pending' ? 'pending' : d.status === 'auto_accepted' ? 'autoAccepted' : (d.status as 'confirmed' | 'rejected' | 'corrected' | 'discarded');
      desk = {
        items: { ...desk.items, [ev.id]: { event: ev, status, routeReason: d.route_reason, scoringEventId: status === 'rejected' || status === 'discarded' || status === 'pending' ? null : `ai:${ev.id}`, decidedBy: null, decidedAt: null } },
        order: [...desk.order, ev.id], audit: desk.audit,
      };
    }
    this.desk = desk;
  }

  // ------------------------------------------------------------------ realtime
  startRealtime() {
    if (this.channel) return;
    const sched = () => {
      if (this.reloadTimer) clearTimeout(this.reloadTimer);
      this.reloadTimer = setTimeout(() => {
        // While local writes are unsynced a reload would overwrite them; reconcile after the flush instead.
        if (this.outbox.state.pending === 0) void this.load();
      }, 200);
    };
    const ch = supabase.channel(`match:${this.matchId}`);
    for (const table of ['match_events', 'ai_detections', 'innings', 'matches', 'umpire_reviews']) {
      ch.on('postgres_changes', { event: '*', schema: 'public', table, filter: table === 'matches' ? `id=eq.${this.matchId}` : `match_id=eq.${this.matchId}` }, sched);
    }
    ch.subscribe((status) => {
      this.connection = status === 'SUBSCRIBED' ? 'live' : status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' ? 'reconnecting' : this.connection;
      this.emit();
    });
    this.channel = ch;
    const online = () => { void this.outbox.flush().then(() => this.load()); };
    if (typeof window !== 'undefined') window.addEventListener('online', online);
    this.cleanup = () => { if (typeof window !== 'undefined') window.removeEventListener('online', online); };
  }
  private cleanup: () => void = () => {};
  stop() {
    this.cleanup();
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    if (this.channel) void supabase.removeChannel(this.channel);
    this.channel = null;
  }

  // ------------------------------------------------------------------ persistence (outbox sender)
  private async send(item: OutboxItem): Promise<void> {
    switch (item.t) {
      case 'append':
        unwrap(await supabase.rpc('append_match_event', {
          p_innings: item.inningsId, p_event_id: item.event.id, p_kind: item.event.kind, p_payload: item.event,
          p_delivery: item.delivery, p_detection: item.detectionAiId ? await this.detectionUuid(item.detectionAiId) : null, p_corrects: item.corrects ?? null,
        }));
        return;
      case 'void':
        unwrap(await supabase.rpc('void_match_event', { p_innings: item.inningsId, p_event_id: item.eventId, p_reason: item.reason }));
        return;
      case 'correct':
        unwrap(await supabase.rpc('correct_match_event', {
          p_innings: item.inningsId, p_old_event_id: item.oldId, p_new_event_id: item.event.id, p_kind: item.event.kind,
          p_payload: item.event, p_delivery: item.delivery, p_reason: item.reason,
        }));
        return;
      case 'detection': {
        const r = await supabase.from('ai_detections').upsert(item.row, { onConflict: 'match_id,ai_event_id', ignoreDuplicates: true });
        if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code });
        return;
      }
      case 'decision': {
        const id = await this.detectionUuid(item.aiEventId);
        if (!id) throw Object.assign(new Error('Detection not found'), { code: 'P0002' });
        unwrap(await supabase.rpc('record_umpire_decision', {
          p_detection: id, p_decision: item.decision, p_before: item.before ?? null, p_after: item.after ?? null,
          p_scoring_event_id: item.scoringEventId ?? null, p_reason: item.reason ?? '',
        }));
        return;
      }
      case 'innings': {
        const r = await supabase.from('innings').update({ status: item.status, completion: item.completion }).eq('id', item.inningsId);
        if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code });
        return;
      }
      case 'match': {
        const r = await supabase.from('matches').update(item.patch).eq('id', this.matchId);
        if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code });
      }
    }
  }
  private async detectionUuid(aiEventId: string): Promise<string | null> {
    const r = await supabase.from('ai_detections').select('id').eq('match_id', this.matchId).eq('ai_event_id', aiEventId).maybeSingle();
    return (r.data as { id: string } | null)?.id ?? null;
  }

  private enqueue(item: OutboxItem) {
    this.outbox.enqueue(item);
    void this.outbox.flush();
  }

  // ------------------------------------------------------------------ scoring
  private requireScorer() {
    if (!this.canScore) throw new Error('You do not have permission to score this match.');
    const inn = this.currentInnings;
    const s = this.currentSession;
    if (!inn || !s) throw new Error('No innings in progress. Start an innings first.');
    return { inn, s };
  }

  /** Apply any engine event locally (validated), then queue it for the server. Throws EngineError on rule violations. */
  addEvent(event: InningsEvent, opts: { detectionAiId?: string } = {}): void {
    const { inn, s } = this.requireScorer();
    const res = s.append(event);
    if (res.duplicate) return;
    const delivery = event.kind === 'delivery' ? projectDelivery(s.state.balls[s.state.balls.length - 1]) : null;
    this.enqueue({ t: 'append', inningsId: inn.id, event, delivery, detectionAiId: opts.detectionAiId });
    this.afterScoring(inn, s);
    this.emit();
  }

  score(input: DeliveryInput, id: string = crypto.randomUUID(), detectionAiId?: string): void {
    this.addEvent({ id, kind: 'delivery', input: { ...input, meta: { source: 'manual', ...(input.meta ?? {}) } } }, { detectionAiId });
  }

  undo(): void {
    const { inn, s } = this.requireScorer();
    const { undone } = s.undo();
    this.enqueue({ t: 'void', inningsId: inn.id, eventId: undone.id, reason: 'undo' });
    this.afterScoring(inn, s);
    this.emit();
  }

  voidEvent(eventId: string, reason = 'voided'): void {
    const { inn, s } = this.requireScorer();
    s.void(eventId);
    this.enqueue({ t: 'void', inningsId: inn.id, eventId, reason });
    this.afterScoring(inn, s);
    this.emit();
  }

  correctDelivery(oldId: string, input: DeliveryInput, reason = 'manual correction'): void {
    const { inn, s } = this.requireScorer();
    const event: InningsEvent = { id: crypto.randomUUID(), kind: 'delivery', input: { ...input, meta: { source: 'manual', ...(input.meta ?? {}) } } };
    s.correct(oldId, event);
    const ball = s.state.balls.find((b) => b.eventId === event.id);
    this.enqueue({ t: 'correct', inningsId: inn.id, oldId, event, delivery: ball ? projectDelivery(ball) : null, reason });
    this.afterScoring(inn, s);
    this.emit();
  }

  /** Keep innings.status / matches.status in step with the engine. */
  private afterScoring(inn: InningsRow, s: InningsSession) {
    const st = s.state;
    const nextStatus = st.status;
    if (nextStatus !== inn.status) {
      inn.status = nextStatus;
      inn.completion = st.completion;
      this.enqueue({ t: 'innings', inningsId: inn.id, status: nextStatus, completion: st.completion });
    }
    this.maybeCompleteMatch();
  }

  private maybeCompleteMatch() {
    const b = this.bundle;
    if (!b || b.match.status === 'completed') return;
    const [first, second] = b.innings.map((i) => this.sessions.get(i.id)?.state);
    if (first && second && second.status === 'completed') {
      const r = computeResult(first, second, { first: first.setup.battingTeamName, second: second.setup.battingTeamName });
      if (r) {
        b.match.status = 'completed';
        b.match.result_text = r.text;
        this.enqueue({ t: 'match', patch: { status: 'completed', result_text: r.text, completed_at: new Date().toISOString() } });
      }
    }
  }

  // ------------------------------------------------------------------ innings lifecycle (online only: needs the new row id)
  async startInnings(setup: InningsSetup): Promise<void> {
    if (!this.bundle || !this.canScore) throw new Error('Not allowed.');
    const m = this.bundle.match;
    unwrap(await supabase.from('innings').insert({
      match_id: m.id, innings_number: setup.inningsNumber, batting_team_id: setup.battingTeamId, bowling_team_id: setup.bowlingTeamId, setup, target: setup.target,
    }).select('id').single());
    if (m.status === 'setup') unwrap(await supabase.from('matches').update({ status: 'live', started_at: new Date().toISOString() }).eq('id', m.id).select('id').single());
    await this.load();
  }

  async patchMatch(patch: Partial<Pick<MatchRow, 'is_public' | 'auto_mode' | 'thresholds'>>): Promise<void> {
    unwrap(await supabase.from('matches').update(patch).eq('id', this.matchId).select('id').single());
    await this.load();
  }

  // ------------------------------------------------------------------ AI events + umpire desk
  ingestAi(ev: AiEvent): void {
    if (!this.bundle || !this.canScore) return;
    const now = new Date().toISOString();
    const res = ingest(this.desk, ev, this.bundle.match.auto_mode, now, this.thresholds);
    if (res.desk === this.desk || res.desk.items[ev.id] === this.desk.items[ev.id]) {
      this.desk = res.desk; // duplicate: audit line only
      this.emit();
      return;
    }
    const item = res.desk.items[ev.id];
    const inn = this.currentInnings;
    this.enqueue({
      t: 'detection',
      row: {
        match_id: this.matchId, innings_id: inn?.id ?? null, ai_event_id: ev.id, event_type: ev.type, confidence: ev.confidence,
        video_ts_ms: ev.videoTimestampMs, explanation: ev.explanation, suggested: ev.suggested, maturity: ev.maturity,
        replay_clip_path: null, status: 'pending', route_reason: item.routeReason,
      },
    });
    if (item.status === 'discarded') this.enqueue({ t: 'decision', matchId: this.matchId, aiEventId: ev.id, decision: 'discarded', reason: item.routeReason });
    this.desk = res.desk;
    if (item.status === 'autoAccepted') {
      try {
        this.runEffects(res.effects);
        this.enqueue({ t: 'decision', matchId: this.matchId, aiEventId: ev.id, decision: 'auto_accepted', after: ev.suggested, scoringEventId: item.scoringEventId, reason: item.routeReason });
      } catch (e) {
        // The engine refused (e.g. a batter selection is pending). Never lose the event: put it in front of the umpire.
        this.desk = { ...this.desk, items: { ...this.desk.items, [ev.id]: { ...item, status: 'pending', scoringEventId: null, routeReason: `Auto-accept failed: ${(e as Error).message}` } } };
      }
    }
    this.emit();
  }

  private resolveInput(input: DeliveryInput): DeliveryInput {
    const st = this.currentSession?.state;
    if (input.dismissal?.playerOutId === '__striker__') {
      if (!st?.striker) throw new Error('No striker to dismiss right now.');
      return { ...input, dismissal: { ...input.dismissal, playerOutId: st.striker } };
    }
    return input;
  }

  private runEffects(effects: DeskEffect[]) {
    for (const e of effects) {
      if (e.kind === 'applyDelivery') {
        const input = this.resolveInput(e.input);
        this.score({ ...input, meta: { ...(input.meta ?? {}), source: input.meta?.source === 'manual' ? 'manual' : 'ai', detectionId: e.aiEventId } }, e.scoringEventId, e.aiEventId);
      } else if (e.kind === 'voidScoring') {
        this.voidEvent(e.scoringEventId, 'AI decision reverted');
      }
    }
  }

  private decide(fn: (d: DeskState, now: string) => { desk: DeskState; effects: DeskEffect[] }, aiId: string, decision: string, extra: { before?: unknown; after?: unknown; reason?: string } = {}) {
    if (!this.canUmpire) throw new Error('Only an umpire or the match owner can decide AI events.');
    const now = new Date().toISOString();
    const res = fn(this.desk, now);
    if (res.desk === this.desk) return; // already decided: idempotent
    this.runEffects(res.effects); // throws (and leaves the desk untouched) if the engine refuses
    this.desk = res.desk;
    const item = res.desk.items[aiId];
    this.enqueue({ t: 'decision', matchId: this.matchId, aiEventId: aiId, decision, before: extra.before, after: extra.after, scoringEventId: item.scoringEventId, reason: extra.reason });
    this.emit();
  }

  confirmAi(id: string) {
    const it = this.desk.items[id];
    this.decide((d, n) => deskConfirm(d, id, this.userId ?? 'unknown', n), id, 'confirmed', { before: it?.event.suggested, after: it?.event.suggested });
  }
  rejectAi(id: string, reason = '') {
    const it = this.desk.items[id];
    this.decide((d, n) => deskReject(d, id, this.userId ?? 'unknown', n, reason), id, 'rejected', { before: it?.event.suggested, reason });
  }
  correctAi(id: string, input: DeliveryInput) {
    const it = this.desk.items[id];
    this.decide((d, n) => deskCorrect(d, id, this.userId ?? 'unknown', n, input), id, 'corrected', { before: it?.event.suggested, after: input });
  }
  revertAi(id: string, reason = '') {
    this.decide((d, n) => deskRevert(d, id, this.userId ?? 'unknown', n, reason), id, 'reverted', { reason });
  }
}

export { EngineError };
