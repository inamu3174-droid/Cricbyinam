# Deployment

## Supabase
1. Create a project. Apply `supabase/migrations` in order. Auth → enable Email.
2. Realtime: the migration adds the tables to `supabase_realtime` when the publication exists; confirm in Database → Replication.
3. Storage buckets `team-logos` (public) and `replay-clips` (private) are created by migration 3.
4. Keys: only the **anon/publishable** key goes in the web app. The **service-role key is never used by this code** and must not be placed in any `VITE_*` variable.
5. Auth URL configuration: add your Vercel domain to Site URL / redirect URLs.

## Vercel (one project, two services)
The root `vercel.json` defines two services: `web` (Vite, `web/`) and `ai-service` (FastAPI, `ai-service/`, entrypoint `app.main:app`).
Public routing: `/ai/*` → `ai-service`, everything else → `web`. Vercel preserves the prefix, so the FastAPI routes are mounted under
`ROUTE_PREFIX` (default `/ai`; set `ROUTE_PREFIX=""` to serve at the root locally). No service calls another on the server side
(the browser talks to the AI service directly), so there are no service bindings.

- Import the repo into Vercel with the Root Directory left at the repo root. Local run of both services: `vercel dev`.
- Environment variables (shared by the project): `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_AI_WS_URL`, `VITE_AI_SERVICE_TOKEN`,
  and for the AI service `AI_SERVICE_TOKEN`, `ALLOWED_ORIGINS`, `DETECTOR_BACKEND`, `ROUTE_PREFIX`.
- **WebSocket caveat:** live camera analysis needs a long-lived WebSocket (`/ai/ws/{matchId}`) and per-connection state (tracker). Vercel
  Functions are request/response and, to our knowledge, do not accept inbound WebSockets, so on Vercel only `/ai/health` and
  `/ai/capabilities` are expected to work. Host the AI service on a WebSocket-capable platform for streaming and set `VITE_AI_WS_URL`
  to its `wss://…` base URL (including the prefix). Verify on a preview deployment before relying on it.
- The site must be served over HTTPS for phone camera access (`Permissions-Policy: camera=(self)` is set in the root `vercel.json`).
- Size: `opencv-python-headless` + `numpy` are large for a serverless function; check the build output against the function size limit.

## Stand-alone alternatives
Web alone: Vercel project with Root Directory `web`. AI service alone: see the next section.

## AI service (any container/VM host with Python; GPU optional)
- `pip install -r requirements.txt` (add `ultralytics` for YOLO), run `uvicorn app.main:app --host 0.0.0.0 --port 8000`.
- Env: `AI_SERVICE_TOKEN`, `ALLOWED_ORIGINS` (your Vercel origin), `DETECTOR_BACKEND` (`classical`|`yolo`), `BALL_MODEL_PATH`, `PERSON_MODEL_PATH`, `DEFAULT_FPS`, `MAX_FRAME_BYTES`.
- Terminate TLS in front (wss) and keep a single worker per match stream (the pipeline holds per-connection state).
- Smoke test before a real match: `/health`, `/capabilities`, then connect from Camera Studio with a calibrated scene.
