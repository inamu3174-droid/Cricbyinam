"""
Frame → detections → tracks → events pipeline.

Designed for a live, lossy source (a phone sending sampled JPEG frames over a WebSocket):
  • configurable processing rate (frames above the rate are skipped, counted, never queued)
  • timestamps always come from the SOURCE video clock supplied with each frame
  • a slow detector never builds an unbounded backlog (see `LatestFrameSlot` in main.py)
  • health counters are exposed so the UI can show 'AI falling behind' honestly
"""
from __future__ import annotations

import time
from dataclasses import dataclass, field
from datetime import datetime, timezone

import numpy as np

from .detectors.base import ObjectDetector
from .events.detectors import DetectorConfig, detect_boundary, detect_delivery, detect_possible_wicket, detect_wide
from .events.geometry import PitchFrame
from .tracking import MultiTracker
from .types import AiEvent, Calibration, Detection, Track


@dataclass
class PipelineStats:
    frames_received: int = 0
    frames_processed: int = 0
    frames_skipped_rate: int = 0
    detections: int = 0
    events_emitted: int = 0
    last_latency_ms: float = 0.0
    avg_latency_ms: float = 0.0
    last_source_ts_ms: int = 0
    behind: bool = False

    def as_dict(self) -> dict:
        return self.__dict__.copy()


class FramePipeline:
    def __init__(self, match_id: str, detector: ObjectDetector, calibration: Calibration | None = None,
                 target_fps: float = 15.0, cfg: DetectorConfig | None = None, tracker: MultiTracker | None = None):
        self.match_id = match_id
        self.detector = detector
        self.calibration = calibration or Calibration()
        self.target_fps = target_fps
        self.cfg = cfg or DetectorConfig()
        self.tracker = tracker or MultiTracker()
        self.stats = PipelineStats()
        self._last_processed_ts: int | None = None
        self._frame_size: tuple[int, int] | None = None  # (w, h)
        self._emitted: set[str] = set()
        self.last_detections: list[Detection] = []

    def set_calibration(self, cal: Calibration) -> None:
        self.calibration = cal

    def set_target_fps(self, fps: float) -> None:
        self.target_fps = max(0.5, min(60.0, fps))

    def process(self, frame_bgr: np.ndarray, ts_ms: int) -> list[AiEvent]:
        self.stats.frames_received += 1
        self.stats.last_source_ts_ms = ts_ms
        min_gap = 1000.0 / self.target_fps
        if self._last_processed_ts is not None and 0 <= ts_ms - self._last_processed_ts < min_gap * 0.9:
            self.stats.frames_skipped_rate += 1
            return []
        t0 = time.perf_counter()
        h, w = frame_bgr.shape[:2]
        self._frame_size = (w, h)
        dets: list[Detection] = self.detector.detect(frame_bgr, ts_ms)
        self.stats.detections += len(dets)
        self.last_detections = dets
        closed = self.tracker.update([d for d in dets if d.cls == "ball"], ts_ms)
        self._last_processed_ts = ts_ms
        events = self._events_from(closed)
        self._record_latency((time.perf_counter() - t0) * 1000.0, min_gap)
        return events

    def flush(self) -> list[AiEvent]:
        """Close open tracks (end of stream / stop match) and return their events."""
        return self._events_from(self.tracker.flush())

    # ------------------------------------------------------------------ internals
    def _events_from(self, tracks: list[Track]) -> list[AiEvent]:
        if not self._frame_size or not tracks:
            return []
        w, h = self._frame_size
        pf = PitchFrame.from_calibration(self.calibration, w, h)
        now = datetime.now(timezone.utc).isoformat()
        out: list[AiEvent] = []
        for tr in tracks:
            cands = [
                detect_delivery(tr, pf, self.match_id, self.cfg),
                detect_wide(tr, pf, self.calibration, w, self.match_id, self.cfg),
                detect_possible_wicket(tr, pf, self.calibration, w, h, self.match_id, self.cfg),
                detect_boundary(tr, self.calibration, w, h, self.match_id, self.cfg),
            ]
            for ev in cands:
                if ev is None or ev.id in self._emitted:
                    continue
                ev.detected_at = now
                self._emitted.add(ev.id)
                out.append(ev)
        self.stats.events_emitted += len(out)
        return out

    def _record_latency(self, ms: float, budget_ms: float) -> None:
        s = self.stats
        s.frames_processed += 1
        s.last_latency_ms = ms
        s.avg_latency_ms = ms if s.frames_processed == 1 else 0.9 * s.avg_latency_ms + 0.1 * ms
        s.behind = s.avg_latency_ms > budget_ms
