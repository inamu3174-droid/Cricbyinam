"""
Multi-object tracker (constant-velocity Kalman filter + gated nearest-neighbour association).

Why a tracker and not per-frame decisions: a single frame cannot tell a ball from a bird, a
reflection or a fielder's shoe. A real delivery is a *coherent trajectory* over many frames. Every
downstream event detector consumes tracks, never raw detections.

State vector: [x, y, vx, vy]. Time step is taken from the real frame timestamps, so a variable
frame rate (the browser drops frames under load) does not distort velocity.
"""
from __future__ import annotations

import numpy as np

from .types import Detection, Track, TrackPoint


class _Kalman:
    def __init__(self, x: float, y: float, q: float, r: float, init_speed_std: float):
        self.x = np.array([x, y, 0.0, 0.0], dtype=float)
        # A new track knows nothing about velocity, and a delivered ball is FAST (hundreds to thousands of px/s).
        # A tight prior here makes the association gate smaller than one frame of ball motion, so every frame
        # would spawn a new track and velocity would never be learned.
        self.P = np.diag([r * r, r * r, init_speed_std ** 2, init_speed_std ** 2])
        self.q = q
        self.r = r

    def predict(self, dt: float) -> np.ndarray:
        F = np.array([[1, 0, dt, 0], [0, 1, 0, dt], [0, 0, 1, 0], [0, 0, 0, 1]], dtype=float)
        G = np.array([[0.5 * dt * dt, 0], [0, 0.5 * dt * dt], [dt, 0], [0, dt]], dtype=float)
        Q = self.q * self.q * (G @ G.T)
        self.x = F @ self.x
        self.P = F @ self.P @ F.T + Q
        return self.x[:2].copy()

    def update(self, zx: float, zy: float) -> None:
        H = np.array([[1, 0, 0, 0], [0, 1, 0, 0]], dtype=float)
        R = np.eye(2) * self.r * self.r
        z = np.array([zx, zy], dtype=float)
        y = z - H @ self.x
        S = H @ self.P @ H.T + R
        K = self.P @ H.T @ np.linalg.inv(S)
        self.x = self.x + K @ y
        self.P = (np.eye(4) - K @ H) @ self.P

    def gate_distance(self) -> float:
        """Mahalanobis-ish gate radius in px, from position covariance."""
        return float(3.0 * np.sqrt(max(self.P[0, 0], self.P[1, 1])))


class MultiTracker:
    def __init__(self, max_missed: int = 6, min_gate_px: float = 30.0, max_gate_px: float = 160.0,
                 process_noise: float = 400.0, measurement_noise: float = 3.0, init_speed_std: float = 1500.0):
        self.max_missed = max_missed
        self.min_gate = min_gate_px
        self.max_gate = max_gate_px
        self.q = process_noise
        self.r = measurement_noise
        self.init_speed_std = init_speed_std
        self._next_id = 1
        self._filters: dict[int, _Kalman] = {}
        self._last_ts: dict[int, int] = {}
        self.tracks: dict[int, Track] = {}

    def update(self, detections: list[Detection], ts_ms: int) -> list[Track]:
        """Advance all tracks to ts_ms and associate detections. Returns tracks that were closed this call."""
        closed: list[Track] = []
        preds: dict[int, np.ndarray] = {}
        for tid, kf in self._filters.items():
            dt = max((ts_ms - self._last_ts[tid]) / 1000.0, 1e-3)
            preds[tid] = kf.predict(dt)
            self._last_ts[tid] = ts_ms

        # greedy association by distance (few targets: balls); sorted global best-first
        pairs = []
        for ti, p in preds.items():
            gate = min(max(self._filters[ti].gate_distance(), self.min_gate), self.max_gate)
            for di, d in enumerate(detections):
                dist = float(np.hypot(d.x - p[0], d.y - p[1]))
                if dist <= gate:
                    pairs.append((dist, ti, di))
        pairs.sort()
        used_t: set[int] = set()
        used_d: set[int] = set()
        for _, ti, di in pairs:
            if ti in used_t or di in used_d:
                continue
            used_t.add(ti)
            used_d.add(di)
            d = detections[di]
            self._filters[ti].update(d.x, d.y)
            tr = self.tracks[ti]
            tr.points.append(TrackPoint(ts_ms, float(self._filters[ti].x[0]), float(self._filters[ti].x[1]), d.conf, True))
            tr.missed = 0

        for tid in list(self._filters):
            if tid in used_t:
                continue
            tr = self.tracks[tid]
            tr.missed += 1
            p = preds[tid]
            tr.points.append(TrackPoint(ts_ms, float(p[0]), float(p[1]), 0.0, False))
            if tr.missed > self.max_missed:
                tr.closed = True
                # drop trailing predicted-only points so a track ends at its last real observation
                while tr.points and not tr.points[-1].measured:
                    tr.points.pop()
                closed.append(tr)
                del self._filters[tid]
                del self._last_ts[tid]
                del self.tracks[tid]

        for di, d in enumerate(detections):
            if di in used_d:
                continue
            tid = self._next_id
            self._next_id += 1
            self._filters[tid] = _Kalman(d.x, d.y, self.q, self.r, self.init_speed_std)
            self._last_ts[tid] = ts_ms
            self.tracks[tid] = Track(tid, [TrackPoint(ts_ms, d.x, d.y, d.conf, True)])
        return closed

    def flush(self) -> list[Track]:
        out = []
        for tr in list(self.tracks.values()):
            tr.closed = True
            while tr.points and not tr.points[-1].measured:
                tr.points.pop()
            out.append(tr)
        self._filters.clear()
        self._last_ts.clear()
        self.tracks.clear()
        return out
