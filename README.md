# AI Cricket

Camera-assisted cricket scoring with a human-in-the-loop umpire desk. A phone camera streams sampled frames to a
Python vision service; the service proposes events (delivery, boundary, possible wide, possible wicket); an umpire
confirms, rejects or corrects them; a rules-accurate scoring engine updates a live scoreboard stored in Supabase.

```
web/          React + Vite + TypeScript + Tailwind app, scoring engine, umpire-desk logic
ai-service/   FastAPI + OpenCV (+ optional YOLO) detection service, tracker, temporal event detectors, evaluation
supabase/     SQL migrations (schema, RLS, transactional RPCs, storage) + local validation harness
docs/         architecture, API, deployment, AI training
```

## Honest status (read this first)

| Area | State | How it was checked |
|---|---|---|
| Scoring engine (runs, extras, wickets, overs, strike, free hit, last-man-stands, innings completion, undo/correct, idempotency) | **Implemented, tested** | 114 automated tests (`npm test`) |
| Umpire decision logic (confidence routing, queue, confirm/reject/correct/revert, audit, dedupe) | **Implemented, tested** | included in the 114 |
| Offline outbox, event ordering for corrections | **Implemented, tested** | included in the 114 |
| Database schema, RLS, idempotent/transactional RPCs | **Implemented, validated on a local Postgres 16 with a stubbed `auth`/`storage`** | `supabase/tests/validate_local.sh` (not yet run against a real Supabase project) |
| Tracker, event detectors, pipeline, precision/recall tooling | **Implemented, unit-tested on SYNTHETIC data only** | 30 pytest tests |
| React UI (all pages) | **Written, type-checked against loose shims; NOT built or run** | The authoring sandbox had no network, so `npm install`/`vite build` and visual checks were not possible. Expect to fix small issues on first run. |
| FastAPI layer (`app/main.py`) | **Written, syntax-checked; NOT executed** | fastapi/httpx were not installable in the sandbox |
| Ball detection | **Experimental.** Classical motion-blob works end to end on rendered frames; YOLO backend needs weights you train (see `docs/AI_TRAINING.md`) | no real footage was available |
| Stumps detection, batter-movement analysis, no-ball detection | **Interface only** (stumps come from manual calibration) | — |
| Replay clips | **Not implemented.** Events carry a replay window in source-video time; cutting clips is future work | — |
| Detection accuracy on real tennis/leather footage | **Unknown.** No dataset ships with this repo, so no precision/recall numbers exist. Do not claim automatic scoring until `evaluation/` has been run on real labelled footage | — |

Manual scoring is the source of truth. AI events never touch the scoreboard directly, experimental events can never
auto-score, and wickets/wides/no-balls always need an umpire, whatever the confidence.

## Quick start

1. **Supabase**: create a project, then apply `supabase/migrations/*.sql` in order (SQL editor or `supabase db push`).
   Enable email auth. Copy the project URL and *anon/publishable* key.
2. **Web**: `cd web && cp .env.example .env.local` (fill in the URL + anon key), `npm install`, `npm run dev`.
3. **AI service** (optional until you want camera analysis):
   `cd ai-service && python -m venv .venv && . .venv/bin/activate && pip install -r requirements.txt && uvicorn app.main:app --host 0.0.0.0 --port 8000`
   then set `VITE_AI_WS_URL=ws://<host>:8000/ai` in `web/.env.local` (routes live under `ROUTE_PREFIX`, default `/ai`). Camera access on a phone needs HTTPS (or `localhost`).
4. Sign up, add two teams with players, create a match, start an innings, and score. Open *AI Camera Studio* to attach a camera.

## Tests

```
cd web && npm test                         # 114 tests: engine, umpire desk, outbox, ordering, projection
cd ai-service && python -m pytest          # 30 synthetic-data tests (not an accuracy measure)
bash supabase/tests/validate_local.sh      # applies migrations to a throwaway local Postgres and runs RLS/idempotency checks
python -m evaluation.run --dataset evaluation/dataset   # real accuracy; refuses to run without real labelled footage
```

## Known limitations / decisions

- **Transport is WebSocket + sampled JPEG, not WebRTC.** The server needs individual frames with exact timestamps, not a
  media stream; WebRTC adds a media pipeline and TURN complexity for no gain here. Revisit if you want live remote viewing of the video.
- A match *scorer* (not only the owner) can update match columns such as `is_public`/`status` under the current RLS; the UI only offers those to the owner. Tighten with column-level policies if you need strict separation.
- Auth between the web app and the AI service is a shared token (`AI_SERVICE_TOKEN`). That is a convenience, not strong security: anything in a `VITE_*` variable is visible in the browser. Put the service behind your own auth/gateway before exposing it publicly.
- Wagon wheel appears only when shot directions were actually recorded (none are produced by the current AI components).
- One camera cannot tell a four from a six, so boundary events always ask the umpire.
