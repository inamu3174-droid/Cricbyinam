import type { AiEvent } from '../engine/umpire';

export type AiLinkState = 'idle' | 'connecting' | 'ready' | 'reconnecting' | 'unavailable';

export interface Normalised { cls: string; x: number; y: number; w: number; h: number; conf: number }
export interface AiStats {
  frames_received: number; frames_processed: number; frames_skipped_rate: number; detections: number; events_emitted: number;
  last_latency_ms: number; avg_latency_ms: number; last_source_ts_ms: number; behind: boolean;
}
export interface CapabilityInfo { key: string; title: string; status: 'validated' | 'experimental' | 'interface_only'; notes: string; requires: string }

export interface Calibration {
  bowlerEnd?: { x: number; y: number };
  batterEnd?: { x: number; y: number };
  stumpsBatter?: [{ x: number; y: number }, { x: number; y: number }];
  boundaryPolygon?: Array<{ x: number; y: number }>;
  wideHalfWidth?: number;
}

type Handlers = {
  onState: (s: AiLinkState, detail?: string) => void;
  onEvent: (e: AiEvent) => void;
  onDetections: (ts: number, d: Normalised[]) => void;
  onStats: (s: AiStats, droppedBacklog: number) => void;
  onReady: (backend: string, caps: CapabilityInfo[]) => void;
  onError: (code: string, message: string) => void;
};

/**
 * WebSocket link to the AI service with automatic reconnect (exponential backoff) and re-sent config.
 * Frames are binary: [8-byte big-endian uint64 source timestamp ms][JPEG]. If the socket's send buffer is
 * backed up, frames are dropped on the client rather than queued, so latency cannot grow without bound.
 */
export class AiClient {
  private ws: WebSocket | null = null;
  private attempts = 0;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  droppedLocal = 0;
  private config: { fps: number; calibration: Calibration } = { fps: 15, calibration: {} };

  constructor(private readonly baseUrl: string, private readonly matchId: string, private readonly token: string, private readonly h: Handlers) {}

  start() { this.closed = false; this.connect(); }

  stop() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    try { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'stop' })); } catch { /* ignore */ }
    this.ws?.close();
    this.ws = null;
    this.h.onState('idle');
  }

  private connect() {
    if (this.closed) return;
    this.h.onState(this.attempts === 0 ? 'connecting' : 'reconnecting');
    const url = `${this.baseUrl.replace(/\/$/, '')}/ws/${encodeURIComponent(this.matchId)}${this.token ? `?token=${encodeURIComponent(this.token)}` : ''}`;
    let ws: WebSocket;
    try { ws = new WebSocket(url); } catch (e) { this.fail((e as Error).message); return; }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => { this.attempts = 0; this.sendConfig(); };
    ws.onmessage = (m) => {
      if (typeof m.data !== 'string') return;
      let msg: any;
      try { msg = JSON.parse(m.data); } catch { return; }
      switch (msg.type) {
        case 'ready': this.h.onState('ready'); this.h.onReady(msg.backend, msg.capabilities ?? []); break;
        case 'event': this.h.onEvent(msg.event as AiEvent); break;
        case 'detections': this.h.onDetections(msg.tsMs, msg.detections ?? []); break;
        case 'stats': this.h.onStats(msg.stats, msg.droppedBacklog ?? 0); break;
        case 'error': this.h.onError(msg.code, msg.message); if (msg.code === 'DETECTOR_UNAVAILABLE') { this.h.onState('unavailable', msg.message); this.closed = true; } break;
      }
    };
    ws.onclose = () => { if (!this.closed) this.scheduleReconnect(); };
    ws.onerror = () => { /* onclose follows and handles reconnect */ };
  }

  private fail(detail: string) { this.h.onState('unavailable', detail); this.scheduleReconnect(); }

  private scheduleReconnect() {
    if (this.closed) return;
    this.attempts += 1;
    const delay = Math.min(15000, 500 * 2 ** Math.min(this.attempts, 5));
    this.h.onState('reconnecting', `retrying in ${Math.round(delay / 1000)}s`);
    this.timer = setTimeout(() => this.connect(), delay);
  }

  private sendConfig() {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'config', ...this.config }));
  }

  configure(cfg: Partial<{ fps: number; calibration: Calibration }>) {
    this.config = { ...this.config, ...cfg };
    this.sendConfig();
  }

  get isReady() { return this.ws?.readyState === WebSocket.OPEN; }

  sendFrame(tsMs: number, jpeg: ArrayBuffer): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    if (ws.bufferedAmount > 1_500_000) { this.droppedLocal += 1; return false; } // network cannot keep up: drop, don't queue
    const out = new Uint8Array(8 + jpeg.byteLength);
    new DataView(out.buffer).setBigUint64(0, BigInt(Math.max(0, Math.round(tsMs))));
    out.set(new Uint8Array(jpeg), 8);
    ws.send(out);
    return true;
  }
}
