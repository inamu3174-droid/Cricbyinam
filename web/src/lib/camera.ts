export type Facing = 'environment' | 'user';

export interface ResolutionPreset { id: string; label: string; width: number; height: number }
export const RESOLUTIONS: ResolutionPreset[] = [
  { id: '720', label: '720p (recommended)', width: 1280, height: 720 },
  { id: '1080', label: '1080p', width: 1920, height: 1080 },
  { id: '480', label: '480p (low bandwidth)', width: 854, height: 480 },
];

export type CameraErrorKind = 'denied' | 'notfound' | 'busy' | 'insecure' | 'unsupported' | 'other';
export class CameraError extends Error {
  constructor(readonly kind: CameraErrorKind, message: string) { super(message); }
}

export function explainCameraError(e: unknown): CameraError {
  const name = (e as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return new CameraError('denied', 'Camera permission was denied. Allow camera access for this site in the browser settings, then try again.');
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return new CameraError('notfound', 'No matching camera was found. Try the other camera or a lower resolution.');
  if (name === 'NotReadableError' || name === 'AbortError') return new CameraError('busy', 'The camera is in use by another app. Close it and try again.');
  return new CameraError('other', (e as Error)?.message ?? 'Could not start the camera.');
}

export function cameraSupport(): CameraError | null {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return new CameraError(typeof window !== 'undefined' && !window.isSecureContext ? 'insecure' : 'unsupported',
      typeof window !== 'undefined' && !window.isSecureContext ? 'Camera access needs HTTPS (or localhost).' : 'This browser does not support camera access.');
  }
  return null;
}

export async function openCamera(opts: { facing: Facing; deviceId?: string; preset: ResolutionPreset }): Promise<MediaStream> {
  const sup = cameraSupport();
  if (sup) throw sup;
  const video: MediaTrackConstraints = {
    width: { ideal: opts.preset.width }, height: { ideal: opts.preset.height }, frameRate: { ideal: 30, max: 30 },
    ...(opts.deviceId ? { deviceId: { exact: opts.deviceId } } : { facingMode: { ideal: opts.facing } }),
  };
  try {
    return await navigator.mediaDevices.getUserMedia({ video, audio: false });
  } catch (e) {
    throw explainCameraError(e);
  }
}

export async function listCameras(): Promise<MediaDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
}

/** Best-effort landscape lock (Android Chrome, fullscreen only). Never throws. */
export async function tryLockLandscape(): Promise<boolean> {
  try {
    const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    if (!o?.lock) return false;
    await o.lock('landscape');
    return true;
  } catch { return false; }
}

export async function keepAwake(): Promise<{ release: () => void } | null> {
  try {
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } };
    if (!nav.wakeLock) return null;
    const l = await nav.wakeLock.request('screen');
    return { release: () => { void l.release(); } };
  } catch { return null; }
}

/**
 * Samples the <video> at a configurable rate, downscales to `maxWidth`, JPEG-encodes and hands the bytes
 * to `onFrame` with a timestamp from the source clock (ms since sampling started, from video.currentTime when
 * available so a paused/stalled stream is visible as a stalled clock rather than a fake advancing one).
 * Only one encode is ever in flight: if encoding is slower than the rate, ticks are skipped (counted).
 */
export class FrameSampler {
  private canvas = document.createElement('canvas');
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private startedAt = 0;
  skipped = 0;
  sent = 0;

  constructor(private video: HTMLVideoElement, private onFrame: (tsMs: number, jpeg: ArrayBuffer) => void, private opts: { fps: number; maxWidth: number; quality: number }) {}

  start() {
    this.stop();
    this.startedAt = performance.now();
    this.timer = setInterval(() => this.tick(), 1000 / this.opts.fps);
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  setRate(fps: number) { this.opts.fps = fps; if (this.timer) this.start(); }

  private tick() {
    const v = this.video;
    if (this.busy) { this.skipped += 1; return; }
    if (v.readyState < 2 || v.videoWidth === 0) return;
    const scale = Math.min(1, this.opts.maxWidth / v.videoWidth);
    const w = Math.round(v.videoWidth * scale), h = Math.round(v.videoHeight * scale);
    this.canvas.width = w; this.canvas.height = h;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(v, 0, 0, w, h);
    const ts = performance.now() - this.startedAt;
    this.busy = true;
    this.canvas.toBlob(async (blob) => {
      try { if (blob) { this.onFrame(ts, await blob.arrayBuffer()); this.sent += 1; } } finally { this.busy = false; }
    }, 'image/jpeg', this.opts.quality);
  }
}
