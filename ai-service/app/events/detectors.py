"""
Temporal event detectors. All of them consume CLOSED ball tracks (a whole trajectory), never single
frames, and all emit `maturity="experimental"` because none has been validated on real footage.

Confidence values are heuristic scores in [0, 1] built from trajectory quality. They are NOT calibrated
probabilities. Each is capped (see MAX_CONF) so that an experimental detector can never reach the
default auto-accept threshold on its own; the umpire desk additionally refuses to auto-score
experimental events at all.
"""
from __future__ import annotations

import hashlib
from dataclasses import dataclass

import numpy as np

from ..types import AiEvent, Calibration, Track
from .geometry import PitchFrame, inside_polygon, interp_at_u, measured, segment_hits_rect

MAX_CONF = {"delivery": 0.85, "wide": 0.75, "wicketBowled": 0.7, "boundary": 0.75}


@dataclass
class DetectorConfig:
    min_points: int = 6
    min_pitch_lengths_per_s: float = 0.4   # ball must travel at least this many pitch-lengths per second
    min_u_span: float = 0.4                # fraction of the pitch the track must cover
    min_monotonic: float = 0.8             # fraction of steps moving toward the batter
    stumps_margin_px: float = 6.0
    boundary_min_inside: int = 3
    boundary_min_outside: int = 2


def _eid(match_id: str, kind: str, ts_ms: int) -> str:
    """Deterministic: re-processing the same footage yields the same id, so the umpire desk dedupes."""
    h = hashlib.sha1(f"{match_id}|{kind}|{ts_ms // 200}".encode()).hexdigest()[:12]
    return f"{kind}-{h}"


def _frame_conf(pts) -> float:
    return float(np.mean([p.conf for p in pts])) if pts else 0.0


def detect_delivery(track: Track, pf: PitchFrame | None, match_id: str, cfg: DetectorConfig) -> AiEvent | None:
    if pf is None:
        return None  # no calibration → no geometry-based decisions
    pts = measured(track)
    if len(pts) < cfg.min_points:
        return None
    us = np.array([pf.u(p.x, p.y) for p in pts])
    steps = np.diff(us)
    if len(steps) == 0:
        return None
    monotonic = float(np.mean(steps > 0))
    span = float(us.max() - us.min())
    dt = (pts[-1].ts_ms - pts[0].ts_ms) / 1000.0
    if dt <= 0:
        return None
    pitch_per_s = abs(us[-1] - us[0]) / dt
    toward_batter = us[-1] > us[0]
    if not toward_batter or monotonic < cfg.min_monotonic or span < cfg.min_u_span or pitch_per_s < cfg.min_pitch_lengths_per_s:
        return None
    span_score = min(1.0, span / 0.8)
    measured_ratio = len(pts) / max(1, len(track.points))
    conf = 0.4 * span_score + 0.3 * monotonic + 0.2 * _frame_conf(pts) + 0.1 * measured_ratio
    conf = float(min(conf, MAX_CONF["delivery"]))
    t0, t1 = pts[0].ts_ms, pts[-1].ts_ms
    return AiEvent(
        id=_eid(match_id, "delivery", t0),
        type="delivery",
        confidence=round(conf, 3),
        video_timestamp_ms=int(t0),
        explanation=(
            f"Ball track #{track.id}: {len(pts)} observations over {dt:.2f}s, covered {span:.0%} of the pitch toward the batter "
            f"({monotonic:.0%} of steps forward, {pitch_per_s:.2f} pitch-lengths/s)."
        ),
        suggested=None,  # a delivery alone says nothing about runs; the umpire records the outcome
        maturity="experimental",
        replay_window_ms=(int(t0) - 1000, int(t1) + 3000),
        evidence={"trackId": track.id, "uSpan": round(span, 3), "monotonic": round(monotonic, 3), "pitchLengthsPerSec": round(pitch_per_s, 3)},
    )


def detect_wide(track: Track, pf: PitchFrame | None, cal: Calibration, frame_w: int, match_id: str, cfg: DetectorConfig) -> AiEvent | None:
    if pf is None or cal.wide_half_width is None:
        return None
    pts = measured(track)
    if len(pts) < cfg.min_points:
        return None
    hit = interp_at_u(pts, pf, 1.0)
    if hit is None:
        return None  # ball never reached the batter end in view
    v_px, ts = hit
    half = cal.wide_half_width * frame_w
    if half <= 0:
        return None
    ratio = abs(v_px) / half
    if ratio <= 1.0:
        return None
    conf = float(min(MAX_CONF["wide"], 0.5 + 0.3 * min(1.0, ratio - 1.0) + 0.1 * _frame_conf(pts)))
    side = "off/leg side (sign depends on camera side)"
    return AiEvent(
        id=_eid(match_id, "wide", pts[0].ts_ms),
        type="wide",
        confidence=round(conf, 3),
        video_timestamp_ms=int(ts),
        explanation=f"Ball passed the batter end {ratio:.2f}× the calibrated wide limit away from the pitch axis ({side}). "
                    "Camera perspective and the batter's position can make this wrong; umpire must judge.",
        suggested={"extra": "wide", "runs": 0, "meta": {"source": "ai"}},
        maturity="experimental",
        replay_window_ms=(int(pts[0].ts_ms) - 500, int(ts) + 2500),
        evidence={"lateralOffsetRatio": round(ratio, 3)},
    )


def detect_possible_wicket(track: Track, pf: PitchFrame | None, cal: Calibration, frame_w: int, frame_h: int, match_id: str, cfg: DetectorConfig) -> AiEvent | None:
    if pf is None or cal.stumps_batter is None:
        return None
    pts = measured(track)
    if len(pts) < cfg.min_points:
        return None
    (a, b) = cal.stumps_batter
    m = cfg.stumps_margin_px
    rect = (min(a.x, b.x) * frame_w - m, min(a.y, b.y) * frame_h - m, max(a.x, b.x) * frame_w + m, max(a.y, b.y) * frame_h + m)
    hit_idx = None
    for i in range(len(pts) - 1):
        if segment_hits_rect((pts[i].x, pts[i].y), (pts[i + 1].x, pts[i + 1].y), rect):
            hit_idx = i + 1
            break
    if hit_idx is None:
        return None

    def mean_speed(seg):
        if len(seg) < 2:
            return None
        d = sum(np.hypot(q.x - p.x, q.y - p.y) for p, q in zip(seg, seg[1:]))
        t = (seg[-1].ts_ms - seg[0].ts_ms) / 1000.0
        return d / t if t > 0 else None

    before = mean_speed(pts[max(0, hit_idx - 4): hit_idx + 1])
    after = mean_speed(pts[hit_idx:hit_idx + 5])
    if after is None:
        drop, reason, base = None, "the track ends at the stumps (no observations afterwards)", 0.5
    elif before and after < 0.4 * before:
        drop, reason, base = 1 - after / before, f"speed fell {1 - after / before:.0%} after reaching the stumps", 0.65
    else:
        return None  # ball continued past the stumps at speed: passed through or wide of them, not a hit
    conf = float(min(MAX_CONF["wicketBowled"], base + 0.05 * _frame_conf(pts)))
    ts = pts[hit_idx].ts_ms
    return AiEvent(
        id=_eid(match_id, "wicketBowled", pts[0].ts_ms),
        type="wicketBowled",
        confidence=round(conf, 3),
        video_timestamp_ms=int(ts),
        explanation=f"Ball track reached the calibrated stumps region and {reason}. This cannot tell a hit from a ball "
                    "that was gathered by the keeper in front of the stumps — umpire must confirm.",
        suggested={"runs": 0, "dismissal": {"type": "bowled", "playerOutId": "__striker__"}, "meta": {"source": "ai"}},
        maturity="experimental",
        replay_window_ms=(int(pts[0].ts_ms) - 500, int(ts) + 3000),
        evidence={"speedDrop": None if drop is None else round(float(drop), 3)},
    )


def detect_boundary(track: Track, cal: Calibration, frame_w: int, frame_h: int, match_id: str, cfg: DetectorConfig) -> AiEvent | None:
    if len(cal.boundary_polygon) < 3:
        return None
    poly = np.array([[p.x * frame_w, p.y * frame_h] for p in cal.boundary_polygon])
    pts = measured(track)
    if len(pts) < cfg.boundary_min_inside + cfg.boundary_min_outside:
        return None
    inside = [inside_polygon(poly, p.x, p.y) for p in pts]
    # find first transition inside→outside with enough support on both sides
    for i in range(cfg.boundary_min_inside, len(pts) - cfg.boundary_min_outside + 1):
        if all(inside[i - cfg.boundary_min_inside:i]) and not any(inside[i:i + cfg.boundary_min_outside]):
            conf = float(min(MAX_CONF["boundary"], 0.55 + 0.2 * min(1.0, (len(pts) - i) / 6) + 0.1 * _frame_conf(pts)))
            ts = pts[i].ts_ms
            return AiEvent(
                id=_eid(match_id, "boundary", pts[0].ts_ms),
                type="boundary",
                confidence=round(conf, 3),
                video_timestamp_ms=int(ts),
                explanation="Ball track left the calibrated ground boundary. One camera cannot tell whether it bounced, so the umpire "
                            "must choose FOUR or SIX (or reject if a fielder stopped it).",
                suggested=None,
                maturity="experimental",
                replay_window_ms=(int(ts) - 2500, int(ts) + 2000),
                evidence={"exitIndex": i},
            )
    return None
