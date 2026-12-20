# API reference

## AI service (FastAPI)

`GET /health` → `{ok, backend, authRequired}`
`GET /capabilities` → `{backend, components:[{key,title,status,notes,requires}]}` with status `validated | experimental | interface_only`.

### `WS /ws/{match_id}?token=…`
Client → server
- text `{"type":"config","fps":10,"calibration":{…}}`
  calibration (all normalised 0..1): `bowlerEnd{x,y}`, `batterEnd{x,y}`, `stumpsBatter[{x,y},{x,y}]`, `boundaryPolygon[{x,y}…]`, `wideHalfWidth` (fraction of frame width)
- binary: 8-byte big-endian uint64 source timestamp (ms) + JPEG bytes
- text `{"type":"stop"}` (flush open tracks)

Server → client
- `{"type":"ready","backend","capabilities"}`
- `{"type":"configured","fps","hasPitch"}`
- `{"type":"detections","tsMs","frame":{w,h},"detections":[{cls,x,y,w,h,conf}]}` (normalised)
- `{"type":"event","event":AiEvent}`
  `AiEvent = {id, type: delivery|wide|wicketBowled|boundary, confidence, videoTimestampMs, explanation, suggested: DeliveryInput|null, maturity, detectedAt, replayWindowMs:[start,end], evidence}`
  `confidence` is a heuristic trajectory-quality score, **not** a calibrated probability. A wicket's `suggested.dismissal.playerOutId` is the placeholder `__striker__`, resolved by the web app at apply time.
- `{"type":"stats","stats":{frames_received,frames_processed,frames_skipped_rate,detections,events_emitted,avg_latency_ms,behind,…},"droppedBacklog"}`
- `{"type":"error","code":"DETECTOR_UNAVAILABLE|BAD_FRAME|FRAME_SIZE|BAD_JSON","message"}`

Event ids are deterministic (`<type>-<sha1(match|type|time-bucket)>`), so reprocessing the same footage cannot create duplicates.

## Supabase RPCs (called with the user's JWT; RLS applies)

| Function | Purpose |
|---|---|
| `append_match_event(p_innings, p_event_id, p_kind, p_payload, p_delivery, p_detection, p_corrects)` | Idempotent, transactional append. Returns `{duplicate, seq, event_row_id}` |
| `void_match_event(p_innings, p_event_id, p_reason)` | Roll back an event (row kept for audit); reopens a completed innings |
| `correct_match_event(p_innings, p_old_event_id, p_new_event_id, p_kind, p_payload, p_delivery, p_reason)` | Void + append in one transaction |
| `record_umpire_decision(p_detection, p_decision, p_before, p_after, p_scoring_event_id, p_reason)` | Audit row + detection status; repeat decisions are no-ops |
| `add_match_member_by_email(p_match, p_email, p_role)` | Owner assigns umpire/scorer/viewer without exposing the user directory |
| `list_match_members(p_match)` | Owner-only member list (display names) |

Scoring `DeliveryInput`: `{extra?: wide|noBall|bye|legBye, noBallRunsType?: bat|bye|legBye, runs, boundary?: four|six, overthrows?, overthrowBoundary?, dismissal?: {type, playerOutId, fielderId?, crossed?}, meta?}` — see `web/src/engine/types.ts`.
