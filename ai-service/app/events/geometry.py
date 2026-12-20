from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import cv2

from ..types import Calibration, Track, TrackPoint


@dataclass(frozen=True)
class PitchFrame:
    """Pixel-space pitch axis derived from calibration. u: 0 at bowler end → 1 at batter end. v: signed lateral px."""
    b: np.ndarray
    s: np.ndarray
    length_px: float
    axis: np.ndarray  # unit vector bowler→batter
    normal: np.ndarray

    @staticmethod
    def from_calibration(cal: Calibration, w: int, h: int) -> "PitchFrame | None":
        if not cal.has_pitch():
            return None
        b = np.array([cal.bowler_end.x * w, cal.bowler_end.y * h], dtype=float)
        s = np.array([cal.batter_end.x * w, cal.batter_end.y * h], dtype=float)
        d = s - b
        length = float(np.hypot(*d))
        if length < 10:  # degenerate calibration
            return None
        axis = d / length
        return PitchFrame(b, s, length, axis, np.array([-axis[1], axis[0]]))

    def u(self, x: float, y: float) -> float:
        return float(np.dot(np.array([x, y]) - self.b, self.axis) / self.length_px)

    def v(self, x: float, y: float) -> float:
        return float(np.dot(np.array([x, y]) - self.b, self.normal))


def measured(track: Track) -> list[TrackPoint]:
    return [p for p in track.points if p.measured]


def interp_at_u(track_pts: list[TrackPoint], pf: PitchFrame, u_target: float) -> tuple[float, float] | None:
    """Return (v_px, ts_ms) where the track crosses u_target, or None."""
    us = [pf.u(p.x, p.y) for p in track_pts]
    for i in range(len(us) - 1):
        a, b = us[i], us[i + 1]
        if (a - u_target) * (b - u_target) <= 0 and a != b:
            t = (u_target - a) / (b - a)
            va = pf.v(track_pts[i].x, track_pts[i].y)
            vb = pf.v(track_pts[i + 1].x, track_pts[i + 1].y)
            ts = track_pts[i].ts_ms + t * (track_pts[i + 1].ts_ms - track_pts[i].ts_ms)
            return va + t * (vb - va), ts
    return None


def segment_hits_rect(p0: tuple[float, float], p1: tuple[float, float], rect: tuple[float, float, float, float]) -> bool:
    """Liang–Barsky segment/axis-aligned rect intersection. rect = (x1, y1, x2, y2)."""
    x1, y1, x2, y2 = rect
    dx, dy = p1[0] - p0[0], p1[1] - p0[1]
    t0, t1 = 0.0, 1.0
    for p, q in ((-dx, p0[0] - x1), (dx, x2 - p0[0]), (-dy, p0[1] - y1), (dy, y2 - p0[1])):
        if p == 0:
            if q < 0:
                return False
        else:
            r = q / p
            if p < 0:
                if r > t1:
                    return False
                t0 = max(t0, r)
            else:
                if r < t0:
                    return False
                t1 = min(t1, r)
    return True


def inside_polygon(poly_px: np.ndarray, x: float, y: float) -> bool:
    return cv2.pointPolygonTest(poly_px.astype(np.float32).reshape(-1, 1, 2), (float(x), float(y)), False) >= 0
