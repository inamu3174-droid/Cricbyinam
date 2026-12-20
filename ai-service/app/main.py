"""
FastAPI service.

NOTE: this module was written and syntax-checked but NOT executed in the authoring sandbox, because
fastapi/httpx were not installable there. Run `pytest` (pure-logic tests) and then smoke-test this layer
with `uvicorn app.main:app` + `scripts/ws_smoke.py` in your own environment before relying on it.

WebSocket protocol  (ws://host{ROUTE_PREFIX}/ws/{match_id}?token=...)  [default prefix /ai]
  client → server
    text   {"type":"config","fps":15,"calibration":{...}}      (any time)
    binary [8-byte big-endian uint64 source timestamp in ms][JPEG bytes]
    text   {"type":"stop"}                                      (flush open tracks)
  server → client
    {"type":"ready","backend":"classical-motion-blob","capabilities":[...]}
    {"type":"event","event":{...AiEvent...}}
    {"type":"detections","tsMs":n,"frame":{"w":..,"h":..},"detections":[{"cls","x","y","w","h","conf"}]}   (normalised 0..1)
    {"type":"stats","stats":{...},"droppedBacklog":n}           (about once a second)
    {"type":"error","code":"...","message":"..."}
"""
from __future__ import annotations

import asyncio
import json
import struct
import time
from typing import Optional

import cv2
import numpy as np
from fastapi import APIRouter, FastAPI, WebSocket, WebSocketDisconnect, status
from fastapi.middleware.cors import CORSMiddleware

from .config import Settings
from .detectors.base import DetectorUnavailable, capability_report
from .detectors.classical_ball import ClassicalBallDetector
from .pipeline import FramePipeline
from .types import Calibration, Point

settings = Settings.load()
app = FastAPI(title="AI Cricket detection service", version="0.1.0")
# Vercel preserves the public path prefix when a rewrite targets a service (/ai/health reaches this app as
# /ai/health), so every route is mounted under ROUTE_PREFIX. Use ROUTE_PREFIX="" to serve at the root locally.
router = APIRouter(prefix=settings.route_prefix)
app.add_middleware(CORSMiddleware, allow_origins=settings.allowed_origins, allow_methods=["*"], allow_headers=["*"])


def _authorised(token: Optional[str]) -> bool:
    return not settings.service_token or token == settings.service_token


def make_detector():
    if settings.detector_backend == "yolo":
        from .detectors.yolo import YoloBallDetector
        return YoloBallDetector()  # raises DetectorUnavailable: never silently falls back to a different backend
    return ClassicalBallDetector()


def parse_calibration(raw: dict | None) -> Calibration:
    if not raw:
        return Calibration()

    def pt(d):
        return Point(float(d["x"]), float(d["y"])) if d else None

    st = raw.get("stumpsBatter")
    return Calibration(
        bowler_end=pt(raw.get("bowlerEnd")),
        batter_end=pt(raw.get("batterEnd")),
        stumps_batter=(pt(st[0]), pt(st[1])) if st else None,
        boundary_polygon=[pt(p) for p in raw.get("boundaryPolygon", [])],
        wide_half_width=raw.get("wideHalfWidth"),
    )


@router.get("/health")
def health():
    return {"ok": True, "backend": settings.detector_backend, "authRequired": bool(settings.service_token)}


@router.get("/capabilities")
def capabilities():
    """Honest per-component status (validated / experimental / interface_only)."""
    return {"backend": settings.detector_backend, "components": capability_report()}


class LatestFrameSlot:
    """Holds only the newest frame. Older unprocessed frames are dropped and counted, so a slow detector
    can never create an unbounded queue or an ever-growing delay."""

    def __init__(self):
        self._item: tuple[int, bytes] | None = None
        self._event = asyncio.Event()
        self.dropped = 0

    def put(self, item: tuple[int, bytes]) -> None:
        if self._item is not None:
            self.dropped += 1
        self._item = item
        self._event.set()

    async def get(self) -> tuple[int, bytes]:
        await self._event.wait()
        item = self._item
        self._item = None
        self._event.clear()
        assert item is not None
        return item


@router.websocket("/ws/{match_id}")
async def stream(ws: WebSocket, match_id: str, token: Optional[str] = None):
    if not _authorised(token):
        await ws.close(code=status.WS_1008_POLICY_VIOLATION)
        return
    await ws.accept()
    try:
        pipeline = FramePipeline(match_id, make_detector(), target_fps=settings.default_fps)
    except DetectorUnavailable as e:
        await ws.send_json({"type": "error", "code": "DETECTOR_UNAVAILABLE", "message": str(e)})
        await ws.close()
        return

    await ws.send_json({"type": "ready", "backend": pipeline.detector.name, "capabilities": capability_report()})
    slot = LatestFrameSlot()
    stop = asyncio.Event()

    async def worker():
        last_stats = 0.0
        while not stop.is_set():
            try:
                ts_ms, jpg = await asyncio.wait_for(slot.get(), timeout=1.0)
            except asyncio.TimeoutError:
                jpg = None
            if jpg is not None:
                frame = cv2.imdecode(np.frombuffer(jpg, np.uint8), cv2.IMREAD_COLOR)
                if frame is None:
                    await ws.send_json({"type": "error", "code": "BAD_FRAME", "message": "Frame could not be decoded as JPEG"})
                else:
                    before = pipeline.stats.frames_processed
                    events = await asyncio.to_thread(pipeline.process, frame, ts_ms)
                    if pipeline.stats.frames_processed != before:  # this frame was actually processed (not rate-skipped)
                        h, w = frame.shape[:2]
                        await ws.send_json({
                            "type": "detections", "tsMs": ts_ms, "frame": {"w": w, "h": h},
                            "detections": [{"cls": d.cls, "x": d.x / w, "y": d.y / h, "w": d.w / w, "h": d.h / h, "conf": round(d.conf, 3)} for d in pipeline.last_detections[:20]],
                        })
                    for ev in events:
                        await ws.send_json({"type": "event", "event": ev.to_json()})
            if time.time() - last_stats > 1.0:
                last_stats = time.time()
                await ws.send_json({"type": "stats", "stats": pipeline.stats.as_dict(), "droppedBacklog": slot.dropped})

    task = asyncio.create_task(worker())
    try:
        while True:
            msg = await ws.receive()
            if msg.get("type") == "websocket.disconnect":
                break
            if msg.get("bytes") is not None:
                data: bytes = msg["bytes"]
                if len(data) > settings.max_frame_bytes or len(data) < 9:
                    await ws.send_json({"type": "error", "code": "FRAME_SIZE", "message": "Frame too large or empty"})
                    continue
                (ts_ms,) = struct.unpack(">Q", data[:8])
                slot.put((int(ts_ms), data[8:]))
            elif msg.get("text") is not None:
                try:
                    obj = json.loads(msg["text"])
                except json.JSONDecodeError:
                    await ws.send_json({"type": "error", "code": "BAD_JSON", "message": "Invalid JSON"})
                    continue
                if obj.get("type") == "config":
                    if "fps" in obj:
                        pipeline.set_target_fps(float(obj["fps"]))
                    if "calibration" in obj:
                        pipeline.set_calibration(parse_calibration(obj["calibration"]))
                    await ws.send_json({"type": "configured", "fps": pipeline.target_fps, "hasPitch": pipeline.calibration.has_pitch()})
                elif obj.get("type") == "stop":
                    for ev in pipeline.flush():
                        await ws.send_json({"type": "event", "event": ev.to_json()})
    except WebSocketDisconnect:
        pass
    finally:
        stop.set()
        task.cancel()


app.include_router(router)
