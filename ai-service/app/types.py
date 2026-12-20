"""Shared data types for the AI pipeline. Plain dataclasses: no framework dependency."""
from __future__ import annotations

from dataclasses import dataclass, field, asdict
from typing import Literal, Optional

Maturity = Literal["validated", "experimental"]


@dataclass(frozen=True)
class Detection:
    """One object detected in one frame. Coordinates are pixels in the processed frame."""
    cls: str  # 'ball' | 'person' | 'stumps'
    x: float  # centre x
    y: float  # centre y
    w: float
    h: float
    conf: float
    ts_ms: int  # position in the SOURCE video, preserved end to end for replay sync


@dataclass
class TrackPoint:
    ts_ms: int
    x: float
    y: float
    conf: float
    measured: bool  # False when the point is a Kalman prediction (no detection that frame)


@dataclass
class Track:
    id: int
    points: list[TrackPoint] = field(default_factory=list)
    missed: int = 0
    closed: bool = False

    @property
    def measured_points(self) -> list[TrackPoint]:
        return [p for p in self.points if p.measured]

    def speed_px_per_s(self) -> float:
        m = self.measured_points
        if len(m) < 2:
            return 0.0
        dt = (m[-1].ts_ms - m[0].ts_ms) / 1000.0
        if dt <= 0:
            return 0.0
        dist = sum(((b.x - a.x) ** 2 + (b.y - a.y) ** 2) ** 0.5 for a, b in zip(m, m[1:]))
        return dist / dt


@dataclass
class Point:
    x: float
    y: float


@dataclass
class Calibration:
    """
    Scene geometry, set once by the user in the Camera Studio (tap the points on the preview).
    All coordinates are normalised 0..1 of the frame so they survive resolution changes.
    Nothing here is guessed by the AI: without calibration, geometry-based events are not emitted.
    """
    bowler_end: Optional[Point] = None  # middle of the bowler's crease
    batter_end: Optional[Point] = None  # middle of the batter's crease
    stumps_batter: Optional[tuple[Point, Point]] = None  # top-left, bottom-right corners of the batter-end stumps
    boundary_polygon: list[Point] = field(default_factory=list)  # ground boundary seen from the camera
    wide_half_width: Optional[float] = None  # lateral distance from the pitch axis that counts as wide (normalised)

    def has_pitch(self) -> bool:
        return self.bowler_end is not None and self.batter_end is not None


@dataclass
class AiEvent:
    id: str
    type: str
    confidence: float
    video_timestamp_ms: int
    explanation: str
    suggested: Optional[dict]
    maturity: Maturity
    detected_at: str = ""
    replay_window_ms: Optional[tuple[int, int]] = None  # [start, end] of the clip to cut for replay
    evidence: dict = field(default_factory=dict)

    def to_json(self) -> dict:
        d = asdict(self)
        d["videoTimestampMs"] = d.pop("video_timestamp_ms")
        d["detectedAt"] = d.pop("detected_at")
        d["replayWindowMs"] = d.pop("replay_window_ms")
        return d
