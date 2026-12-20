# Architecture

```
Phone camera ──getUserMedia──► <video>
   │  FrameSampler: downscale + JPEG at N fps, timestamp from the camera clock
   ▼
WebSocket  /ws/{matchId}   [8-byte ts_ms][JPEG]                    (drops frames instead of queueing)
   ▼
AI service: LatestFrameSlot → FramePipeline
   detector (classical | YOLO) → MultiTracker (Kalman) → closed ball tracks
   → temporal detectors (delivery, wide, possible wicket, boundary) → AiEvent {type, confidence, ts, explanation, suggested}
   ▼ events over the same WebSocket
Web app: MatchController.ingestAi → umpire desk (route by confidence / maturity / always-review)
   ├─ discard      → logged only
   ├─ review       → queue; umpire Confirm / Reject / Correct
   └─ autoAccept   → (only validated, non-always-review, ≥ threshold, auto mode on)
   ▼ accepted → DeliveryInput with deterministic id "ai:<aiEventId>"
Scoring engine (pure TS, event-sourced) → local state instantly
   ▼ Outbox (durable, ordered, retry-safe)
Supabase RPCs (append_match_event / void / correct / record_umpire_decision) → Postgres
   ▼ Realtime → live scoreboard in every connected browser
```

## Scoring engine (`web/src/engine`)

- `innings.ts` is a pure reducer: `applyEvent(state, event) → state`. Every rule lives there (wide/no-ball legality, free hit,
  which dismissals are possible on which balls, bowler credit, strike changes incl. over-end and run-outs, maidens, chase target).
- Rules are data (`MatchRules`), seeded from ball type but fully editable: wide/no-ball penalty, whether they count as legal balls,
  free hit, LBW, balls per over, bowler quota, consecutive overs, last-man-stands.
- `session.ts` keeps an append-only log + a voided set and rebuilds state by folding active events. That gives:
  - **idempotency**: re-appending an existing event id is a no-op;
  - **rollback**: `undo`/`void` re-derive everything after the event;
  - **correction**: `correct` replaces in place and is atomic (an illegal resulting history is rejected, nothing changes).
- `umpire.ts` is the pure decision desk; it returns *effects* for the controller to run, so it is trivially testable.

## Data model (`supabase/migrations`)

`profiles → teams → players`; `matches` (+ `match_players` XI, `match_members` roles); `innings`; `match_events` (append-only log,
`unique(innings_id, event_id)`, per-innings `seq`, void/correction metadata); `deliveries` (one row per ball, written in the same
transaction); `ai_detections` (`unique(match_id, ai_event_id)`); `umpire_reviews` (audit trail, insert-only); `scorecards` (cache).

- RPCs lock the innings row (`FOR UPDATE`), then check idempotency, assign `seq`, insert event + delivery atomically.
- RLS: owner / scorer / umpire / viewer via helper functions; public matches are readable by anyone; nobody can DELETE events or reviews through the API.
- Retry-safety end to end: client event id → `unique(innings_id, event_id)`; AI event id → `ai:<id>` scoring id and `unique(match_id, ai_event_id)`.

## Failure handling

| Failure | Behaviour |
|---|---|
| Camera unplugged / permission revoked | track `ended` → "Camera disconnected" state, analysis stops, Retry button |
| Camera denied / busy / missing | specific message per `NotAllowedError` / `NotReadableError` / `NotFoundError`; insecure-context message |
| Internet drops | scoring continues locally; outbox queues, shows "Offline: n waiting", flushes in order on reconnect (retry is safe) |
| AI service down / unreachable | link badge `reconnecting` with exponential backoff; frames not sent; manual scoring unaffected |
| AI missing model / dependency | service replies `DETECTOR_UNAVAILABLE` with the exact reason; it never silently falls back to another detector |
| Processing falls behind | client drops frames when the socket buffer is backed up; server keeps only the newest frame and counts drops; UI shows "falling behind" |
| Supabase unreachable | `connection` state in the sync bar; local state stays authoritative until flushed |
| Server rejects a queued write | parked + surfaced as an error (never silently dropped, never retried forever) |
