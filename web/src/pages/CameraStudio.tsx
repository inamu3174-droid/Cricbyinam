import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useMatch } from '../hooks/useMatch';
import { useToast } from '../hooks/useToast';
import { AiClient, type AiLinkState, type AiStats, type Calibration, type CapabilityInfo, type Normalised } from '../lib/aiClient';
import { cameraSupport, FrameSampler, keepAwake, listCameras, openCamera, RESOLUTIONS, tryLockLandscape, type CameraError, type Facing } from '../lib/camera';
import { UmpireDesk } from '../components/UmpireDesk';
import { Badge, Card, cx, ErrorBox, Field, LiveDot, Spinner } from '../components/ui';
import { SyncBar } from './MatchPage';

type CamState = 'idle' | 'starting' | 'live' | 'disconnected' | 'error';
type Step = 'bowlerEnd' | 'batterEnd' | 'stumps' | 'boundary' | 'wide' | null;

const AI_URL = import.meta.env.VITE_AI_WS_URL ?? '';
const AI_TOKEN = import.meta.env.VITE_AI_SERVICE_TOKEN ?? '';
const STEPS: Array<{ id: Exclude<Step, null>; label: string; help: string }> = [
  { id: 'bowlerEnd', label: 'Bowler’s end', help: 'Tap the middle of the bowler’s crease.' },
  { id: 'batterEnd', label: 'Batter’s end', help: 'Tap the middle of the batter’s crease.' },
  { id: 'stumps', label: 'Batter’s stumps', help: 'Tap the top-left, then the bottom-right corner of the stumps.' },
  { id: 'boundary', label: 'Boundary', help: 'Tap points around the boundary, in order. Tap “Finish boundary” when done (3+ points).' },
  { id: 'wide', label: 'Wide line', help: 'Tap where the wide line crosses the batter’s end.' },
];

function calKey(id: string) { return `aicricket.calibration.${id}`; }

export default function CameraStudio() {
  const { id } = useParams();
  const { user } = useAuth();
  const toast = useToast();
  const { controller, view } = useMatch(id, user?.id ?? null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const samplerRef = useRef<FrameSampler | null>(null);
  const aiRef = useRef<AiClient | null>(null);
  const wakeRef = useRef<{ release: () => void } | null>(null);
  const detsRef = useRef<{ at: number; d: Normalised[] }>({ at: 0, d: [] });

  const [cam, setCam] = useState<CamState>('idle');
  const [camError, setCamError] = useState<CameraError | null>(null);
  const [facing, setFacing] = useState<Facing>('environment');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [resId, setResId] = useState('720');
  const [trackInfo, setTrackInfo] = useState('');
  const [portrait, setPortrait] = useState(false);

  const [analysing, setAnalysing] = useState(false);
  const [ai, setAi] = useState<AiLinkState>('idle');
  const [aiDetail, setAiDetail] = useState('');
  const [backend, setBackend] = useState('');
  const [caps, setCaps] = useState<CapabilityInfo[]>([]);
  const [stats, setStats] = useState<AiStats | null>(null);
  const [dropped, setDropped] = useState(0);
  const [fps, setFps] = useState(10);
  const [width, setWidth] = useState(640);
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);

  const [cal, setCal] = useState<Calibration>(() => { try { return JSON.parse(localStorage.getItem(calKey(id ?? '')) ?? '{}') as Calibration; } catch { return {}; } });
  const [step, setStep] = useState<Step>(null);
  const [pendingPts, setPendingPts] = useState<Array<{ x: number; y: number }>>([]);

  const preset = RESOLUTIONS.find((r) => r.id === resId)!;
  const supportErr = useMemo(() => cameraSupport(), []);

  // ------------------------------------------------------------------ camera
  const stopCamera = useCallback(() => {
    samplerRef.current?.stop();
    streamRef.current?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    wakeRef.current?.release(); wakeRef.current = null;
    setCam('idle');
  }, []);

  const startCamera = useCallback(async () => {
    setCamError(null); setCam('starting');
    streamRef.current?.getTracks().forEach((t) => t.stop());
    try {
      const stream = await openCamera({ facing, deviceId: deviceId || undefined, preset });
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      track.onended = () => { setCam('disconnected'); samplerRef.current?.stop(); toast('Camera disconnected.', 'error'); };
      const s = track.getSettings();
      setTrackInfo(`${s.width ?? '?'}×${s.height ?? '?'} @ ${Math.round(s.frameRate ?? 0)} fps`);
      const v = videoRef.current!;
      v.srcObject = stream; v.muted = true; v.playsInline = true;
      await v.play();
      setCam('live');
      setDevices(await listCameras()); // labels are only populated after permission is granted
      wakeRef.current = await keepAwake();
    } catch (e) { setCamError(e as CameraError); setCam('error'); }
  }, [facing, deviceId, preset, toast]);

  useEffect(() => () => { stopCamera(); aiRef.current?.stop(); }, [stopCamera]);
  useEffect(() => { const on = () => setOnline(true), off = () => setOnline(false); window.addEventListener('online', on); window.addEventListener('offline', off); return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); }; }, []);
  useEffect(() => { const f = () => setPortrait(window.innerHeight > window.innerWidth); f(); window.addEventListener('resize', f); return () => window.removeEventListener('resize', f); }, []);
  useEffect(() => { // a backgrounded tab pauses the camera on most phones: say so instead of silently stalling
    const f = () => { if (document.hidden && analysing) toast('Keep this tab in the foreground while the match is being analysed.', 'info'); };
    document.addEventListener('visibilitychange', f); return () => document.removeEventListener('visibilitychange', f);
  }, [analysing, toast]);

  // ------------------------------------------------------------------ AI link + sampling
  const startAnalysis = useCallback(() => {
    if (!id || !AI_URL) return;
    if (cam !== 'live') { toast('Start the camera first.', 'error'); return; }
    const client = new AiClient(AI_URL, id, AI_TOKEN, {
      onState: (s, d) => { setAi(s); setAiDetail(d ?? ''); },
      onEvent: (e) => { try { controller?.ingestAi(e); } catch (err) { toast((err as Error).message, 'error'); } },
      onDetections: (_t, d) => { detsRef.current = { at: performance.now(), d }; },
      onStats: (s, dr) => { setStats(s); setDropped(dr); },
      onReady: (b, c) => { setBackend(b); setCaps(c); },
      onError: (code, msg) => { if (code !== 'BAD_FRAME') toast(`AI service: ${msg}`, 'error'); },
    });
    client.configure({ fps, calibration: cal });
    client.start();
    aiRef.current = client;
    const sampler = new FrameSampler(videoRef.current!, (ts, jpg) => { client.sendFrame(ts, jpg); }, { fps, maxWidth: width, quality: 0.7 });
    sampler.start();
    samplerRef.current = sampler;
    setAnalysing(true);
  }, [id, cam, controller, fps, width, cal, toast]);

  const stopAnalysis = useCallback(() => {
    samplerRef.current?.stop(); samplerRef.current = null;
    aiRef.current?.stop(); aiRef.current = null;
    setAnalysing(false); setStats(null);
  }, []);

  useEffect(() => { if (cam !== 'live' && analysing) stopAnalysis(); }, [cam, analysing, stopAnalysis]);
  useEffect(() => { aiRef.current?.configure({ fps }); samplerRef.current?.setRate(fps); }, [fps]);
  useEffect(() => { aiRef.current?.configure({ calibration: cal }); try { localStorage.setItem(calKey(id ?? ''), JSON.stringify(cal)); } catch { /* ignore */ } }, [cal, id]);

  // ------------------------------------------------------------------ calibration taps
  const onTap = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!step) return;
    const r = e.currentTarget.getBoundingClientRect();
    const p = { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
    const v = videoRef.current;
    if (step === 'bowlerEnd') { setCal((c) => ({ ...c, bowlerEnd: p })); setStep('batterEnd'); }
    else if (step === 'batterEnd') { setCal((c) => ({ ...c, batterEnd: p })); setStep('stumps'); }
    else if (step === 'stumps') {
      const n = [...pendingPts, p];
      if (n.length === 2) { setCal((c) => ({ ...c, stumpsBatter: [n[0], n[1]] })); setPendingPts([]); setStep('boundary'); } else setPendingPts(n);
    } else if (step === 'boundary') setPendingPts([...pendingPts, p]);
    else if (step === 'wide' && cal.bowlerEnd && cal.batterEnd && v?.videoWidth) {
      // lateral distance of the tapped point from the pitch axis, in pixels, as a fraction of frame width
      const W = v.videoWidth, H = v.videoHeight;
      const bx = cal.bowlerEnd.x * W, by = cal.bowlerEnd.y * H, sx = cal.batterEnd.x * W, sy = cal.batterEnd.y * H;
      const len = Math.hypot(sx - bx, sy - by) || 1;
      const lateral = Math.abs(((p.x * W - bx) * -(sy - by) + (p.y * H - by) * (sx - bx)) / len);
      setCal((c) => ({ ...c, wideHalfWidth: lateral / W })); setStep(null);
      toast('Calibration saved.', 'success');
    }
  };
  const finishBoundary = () => { if (pendingPts.length >= 3) { setCal((c) => ({ ...c, boundaryPolygon: pendingPts })); setPendingPts([]); setStep('wide'); } else toast('Tap at least 3 points.', 'error'); };

  // ------------------------------------------------------------------ overlay drawing
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      const c = overlayRef.current, v = videoRef.current;
      if (c && v) {
        const w = c.clientWidth, h = c.clientHeight;
        if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
        const g = c.getContext('2d')!;
        g.clearRect(0, 0, w, h);
        const P = (p: { x: number; y: number }) => [p.x * w, p.y * h] as const;
        g.lineWidth = 2; g.font = '11px system-ui';
        if (cal.boundaryPolygon && cal.boundaryPolygon.length > 2) { g.strokeStyle = 'rgba(61,220,132,.7)'; g.beginPath(); cal.boundaryPolygon.forEach((p, i) => (i ? g.lineTo(...P(p)) : g.moveTo(...P(p)))); g.closePath(); g.stroke(); }
        if (cal.bowlerEnd && cal.batterEnd) { g.strokeStyle = '#e8b04a'; g.setLineDash([6, 5]); g.beginPath(); g.moveTo(...P(cal.bowlerEnd)); g.lineTo(...P(cal.batterEnd)); g.stroke(); g.setLineDash([]); }
        if (cal.stumpsBatter) { g.strokeStyle = '#ef6b6b'; const [a, b] = cal.stumpsBatter; g.strokeRect(a.x * w, a.y * h, (b.x - a.x) * w, (b.y - a.y) * h); }
        if (pendingPts.length) { g.fillStyle = '#fff'; pendingPts.forEach((p) => { g.beginPath(); g.arc(...P(p), 4, 0, 7); g.fill(); }); if (step === 'boundary') { g.strokeStyle = 'rgba(255,255,255,.6)'; g.beginPath(); pendingPts.forEach((p, i) => (i ? g.lineTo(...P(p)) : g.moveTo(...P(p)))); g.stroke(); } }
        const d = detsRef.current;
        if (performance.now() - d.at < 600) d.d.forEach((o) => { g.strokeStyle = o.cls === 'ball' ? '#3ddc84' : '#6ab7ff'; g.strokeRect((o.x - o.w / 2) * w - 3, (o.y - o.h / 2) * h - 3, o.w * w + 6, o.h * h + 6); g.fillStyle = g.strokeStyle; g.fillText(`${o.cls} ${Math.round(o.conf * 100)}%`, (o.x - o.w / 2) * w, (o.y - o.h / 2) * h - 6); });
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [cal, pendingPts, step]);

  if (!controller || !view || (view.loading && !view.bundle)) return <Spinner label="Loading match" />;
  if (view.error && !view.bundle) return <ErrorBox message={view.error} onRetry={() => void controller.load()} />;
  const bundle = view.bundle!;
  const calibrated = !!(cal.bowlerEnd && cal.batterEnd);
  const aiBadge = !AI_URL ? <Badge tone="bad">AI service URL not configured</Badge>
    : ai === 'ready' ? <Badge tone="live"><LiveDot /> AI connected{backend ? ` · ${backend}` : ''}</Badge>
    : ai === 'connecting' || ai === 'reconnecting' ? <Badge tone="warn">AI {ai}… {aiDetail}</Badge>
    : ai === 'unavailable' ? <Badge tone="bad">AI unavailable {aiDetail}</Badge> : <Badge>AI idle</Badge>;
  const camBadge = cam === 'live' ? <Badge tone="live"><LiveDot /> Camera live {trackInfo}</Badge> : cam === 'starting' ? <Badge tone="warn">Starting camera…</Badge> : cam === 'disconnected' ? <Badge tone="bad">Camera disconnected</Badge> : cam === 'error' ? <Badge tone="bad">Camera error</Badge> : <Badge>Camera off</Badge>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1"><h1 className="truncate text-lg font-semibold">AI Camera Studio · {bundle.teams[bundle.match.team_a_id]?.name} vs {bundle.teams[bundle.match.team_b_id]?.name}</h1><SyncBar view={view} /></div>
        <Link to={`/matches/${bundle.match.id}`} className="btn">Back to scoring</Link>
      </div>

      <p className="rounded-md border border-warn/40 bg-[#241d0f] px-3 py-2 text-sm text-warn">AI detection is <b>experimental</b> and has not been validated on real footage. Nothing is scored without umpire confirmation; use manual scoring as the source of truth.</p>
      {supportErr && <ErrorBox message={supportErr.message} />}
      {!online && <p className="rounded-md border border-bad/40 bg-[#221316] px-3 py-2 text-sm text-red-200" role="alert">You are offline. Frames cannot reach the AI service; manual scoring keeps working and syncs later.</p>}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-3">
          <div className="relative overflow-hidden rounded-lg border border-line bg-black" style={{ aspectRatio: '16 / 9' }}>
            <video ref={videoRef} className="absolute inset-0 h-full w-full object-fill" playsInline muted aria-label="Camera preview" />
            <canvas ref={overlayRef} className={cx('absolute inset-0 h-full w-full', step ? 'cursor-crosshair' : 'pointer-events-none')} onPointerDown={onTap} />
            {cam !== 'live' && <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-mute">{cam === 'disconnected' ? 'The camera stopped. Check the cable/permissions and press Start camera.' : 'Camera preview appears here.'}</div>}
            {portrait && cam === 'live' && <div className="absolute inset-x-0 top-0 bg-warn px-3 py-1 text-center text-xs font-medium text-ink">Rotate the phone to landscape for a wider view of the pitch.</div>}
          </div>
          <div className="flex flex-wrap items-center gap-2">{camBadge}{aiBadge}
            {analysing && stats?.behind && <Badge tone="warn">AI is falling behind. Lower the rate or frame width.</Badge>}</div>

          <div className="flex flex-wrap gap-2">
            {cam === 'live' ? <button className="btn" onClick={stopCamera}>Stop camera</button> : <button className="btn btn-primary" disabled={!!supportErr || cam === 'starting'} onClick={() => void startCamera()}>{cam === 'disconnected' || cam === 'error' ? 'Retry camera' : 'Start camera'}</button>}
            {!analysing
              ? <button className="btn btn-primary" disabled={cam !== 'live' || !AI_URL} onClick={startAnalysis}>Start match analysis</button>
              : <button className="btn btn-danger" onClick={stopAnalysis}>Stop match analysis</button>}
            <button className="btn" onClick={async () => { if (document.fullscreenElement == null) await document.documentElement.requestFullscreen?.().catch(() => {}); toast((await tryLockLandscape()) ? 'Landscape locked.' : 'This browser cannot lock orientation; rotate manually.', 'info'); }}>Fullscreen + landscape</button>
          </div>
          {camError && <ErrorBox message={camError.message} onRetry={() => void startCamera()} />}
        </div>

        <div className="space-y-4">
          <Card title="Camera">
            <div className="space-y-3">
              <Field label="Camera"><select className="input" value={facing} onChange={(e) => { setFacing(e.target.value as Facing); setDeviceId(''); }}><option value="environment">Rear camera</option><option value="user">Front camera</option></select></Field>
              {devices.length > 1 && <Field label="Device"><select className="input" value={deviceId} onChange={(e) => setDeviceId(e.target.value)}><option value="">Automatic</option>{devices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>)}</select></Field>}
              <Field label="Resolution"><select className="input" value={resId} onChange={(e) => setResId(e.target.value)}>{RESOLUTIONS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}</select></Field>
              <p className="text-xs text-mute">Changes apply the next time the camera starts.</p>
            </div>
          </Card>
          <Card title="Processing">
            <div className="space-y-3">
              <Field label={`Sampling rate: ${fps} frames/s`}><input type="range" className="w-full accent-[#3ddc84]" min={2} max={30} value={fps} onChange={(e) => setFps(Number(e.target.value))} /></Field>
              <Field label="Frame width sent to AI"><select className="input" value={width} disabled={analysing} onChange={(e) => setWidth(Number(e.target.value))}><option value={480}>480 px (lightest)</option><option value={640}>640 px</option><option value={960}>960 px (better for small balls)</option></select></Field>
              {stats && <dl className="num grid grid-cols-2 gap-x-3 gap-y-1 text-xs"><dt className="text-mute">Processed</dt><dd>{stats.frames_processed}</dd><dt className="text-mute">Skipped (rate)</dt><dd>{stats.frames_skipped_rate}</dd><dt className="text-mute">Dropped (backlog)</dt><dd>{dropped}</dd><dt className="text-mute">Latency</dt><dd>{stats.avg_latency_ms.toFixed(0)} ms</dd><dt className="text-mute">Detections</dt><dd>{stats.detections}</dd><dt className="text-mute">Events</dt><dd>{stats.events_emitted}</dd></dl>}
              <p className="text-xs text-mute">Only downscaled JPEG frames are sent, never video files. Timestamps come from the camera clock so events can be matched to a replay.</p>
            </div>
          </Card>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Pitch calibration" action={calibrated ? <Badge tone="live">Calibrated</Badge> : <Badge tone="warn">Needed</Badge>}>
          <p className="mb-3 text-sm text-mute">Without calibration the AI cannot decide deliveries, wides, wickets or boundaries: it never guesses the scene. Calibrate with the phone in its final position (moving it invalidates this).</p>
          <ol className="space-y-1.5 text-sm">
            {STEPS.map((s) => {
              const done = s.id === 'bowlerEnd' ? !!cal.bowlerEnd : s.id === 'batterEnd' ? !!cal.batterEnd : s.id === 'stumps' ? !!cal.stumpsBatter : s.id === 'boundary' ? (cal.boundaryPolygon?.length ?? 0) > 2 : cal.wideHalfWidth !== undefined;
              return (
                <li key={s.id} className={cx('flex items-center gap-2 rounded-md border px-3 py-2', step === s.id ? 'border-live bg-[#10261b]' : 'border-line')}>
                  <span className={cx('h-2 w-2 rounded-full', done ? 'bg-live' : 'bg-line-2')} /><span className="flex-1">{s.label}</span>
                  <button className="btn min-h-8 px-2.5 py-1 text-xs" disabled={cam !== 'live'} onClick={() => { setStep(s.id); setPendingPts([]); }}>{done ? 'Redo' : 'Set'}</button>
                </li>
              );
            })}
          </ol>
          {step && <div className="mt-3 rounded-md border border-live-dim bg-[#10261b] p-3 text-sm"><p>{STEPS.find((s) => s.id === step)!.help}</p><div className="mt-2 flex gap-2">{step === 'boundary' && <button className="btn btn-primary min-h-9" onClick={finishBoundary}>Finish boundary ({pendingPts.length})</button>}<button className="btn min-h-9" onClick={() => { setStep(null); setPendingPts([]); }}>Cancel</button></div></div>}
          <button className="btn mt-3 text-xs" onClick={() => { setCal({}); setStep(null); setPendingPts([]); }}>Clear calibration</button>
        </Card>
        <Card title="How to position the phone">
          <ul className="list-disc space-y-1.5 pl-5 text-sm text-slate-300">
            <li>Landscape, on a tripod or fixed support. Any movement ruins calibration and tracking.</li>
            <li>Behind the bowler’s arm or side-on at about batter’s-end height, so the whole pitch and the stumps are in view.</li>
            <li>Include the boundary on the side you want to detect, if possible.</li>
            <li>Keep the sun behind the camera. Avoid busy backgrounds (crowds, traffic) behind the pitch.</li>
            <li>Plug in the phone and keep this tab in the foreground: the screen is kept awake while the camera runs.</li>
          </ul>
        </Card>
      </div>

      {caps.length > 0 && (
        <Card title="AI component status (from the service)">
          <ul className="divide-y divide-line text-sm">{caps.map((c) => <li key={c.key} className="py-2.5"><div className="flex items-center gap-2"><span className="font-medium">{c.title}</span><Badge tone={c.status === 'validated' ? 'live' : c.status === 'experimental' ? 'warn' : 'bad'}>{c.status.replace('_', ' ')}</Badge></div><p className="mt-0.5 text-xs text-mute">{c.notes}</p></li>)}</ul>
        </Card>
      )}

      <UmpireDesk controller={controller} view={view} />
    </div>
  );
}
