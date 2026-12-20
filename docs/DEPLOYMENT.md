# Deployment

## Supabase
1. Create a project. Apply `supabase/migrations` in order. Auth → enable Email.
2. Realtime: the migration adds the tables to `supabase_realtime` when the publication exists; confirm in Database → Replication.
3. Storage buckets `team-logos` (public) and `replay-clips` (private) are created by migration 3.
4. Keys: only the **anon/publishable** key goes in the web app. The **service-role key is never used by this code** and must not be placed in any `VITE_*` variable.
5. Auth URL configuration: add your Vercel domain to Site URL / redirect URLs.

## Web (Vercel)
- Root directory `web`, framework Vite, build `npm run build`, output `dist` (`vercel.json` adds SPA rewrites and `Permissions-Policy: camera=(self)`).
- Environment variables: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_AI_WS_URL` (**wss://**), `VITE_AI_SERVICE_TOKEN`.
- The site must be served over HTTPS for phone camera access.

## AI service (any container/VM host with Python; GPU optional)
- `pip install -r requirements.txt` (add `ultralytics` for YOLO), run `uvicorn app.main:app --host 0.0.0.0 --port 8000`.
- Env: `AI_SERVICE_TOKEN`, `ALLOWED_ORIGINS` (your Vercel origin), `DETECTOR_BACKEND` (`classical`|`yolo`), `BALL_MODEL_PATH`, `PERSON_MODEL_PATH`, `DEFAULT_FPS`, `MAX_FRAME_BYTES`.
- Terminate TLS in front (wss) and keep a single worker per match stream (the pipeline holds per-connection state).
- Smoke test before a real match: `/health`, `/capabilities`, then connect from Camera Studio with a calibrated scene.
