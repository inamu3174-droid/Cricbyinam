"""
SYNTHETIC tests. These prove the tracker / event logic behaves as designed on constructed trajectories
and rendered shapes. They say NOTHING about accuracy on real cricket footage; that is what
evaluation/ is for, and it needs real labelled clips.
"""
import numpy as np
import cv2

from app.detectors.classical_ball import ClassicalBallDetector
from app.events.detectors import DetectorConfig, detect_boundary, detect_delivery, detect_possible_wicket, detect_wide
from app.events.geometry import PitchFrame, segment_hits_rect
from app.pipeline import FramePipeline
from app.tracking import MultiTracker
from app.types import Calibration, Detection, Point
from evaluation.metrics import evaluate, match_events, pr_curve

W, H = 640, 360
CAL = Calibration(
    bowler_end=Point(0.1, 0.5), batter_end=Point(0.9, 0.5),
    stumps_batter=(Point(0.9, 0.45), Point(0.92, 0.55)),
    boundary_polygon=[Point(0.02, 0.05), Point(0.98, 0.05), Point(0.98, 0.95), Point(0.02, 0.95)],
    wide_half_width=0.05,
)


def ball_track(tracker, xs, ys, t0=0, dt=40, conf=0.8):
    closed = []
    for i, (x, y) in enumerate(zip(xs, ys)):
        closed += tracker.update([Detection("ball", x, y, 8, 8, conf, t0 + i * dt)], t0 + i * dt)
    return closed


def finished_track(xs, ys, **kw):
    tr = MultiTracker()
    closed = ball_track(tr, xs, ys, **kw)
    return (closed or tr.flush())[0]


class FakeDetector:
    name = "scripted"

    def __init__(self, per_frame):
        self.per_frame = per_frame
        self.i = 0

    def detect(self, frame, ts_ms):
        d = self.per_frame[self.i] if self.i < len(self.per_frame) else []
        self.i += 1
        return [Detection("ball", x, y, 8, 8, 0.8, ts_ms) for x, y in d]


# ---------------------------------------------------------------- tracker
def test_tracker_keeps_one_id_across_a_straight_flight():
    xs = np.linspace(64, 576, 14)
    tr = MultiTracker()
    ball_track(tr, xs, [180] * len(xs))
    assert len(tr.tracks) == 1


def test_tracker_bridges_a_missed_detection():
    tr = MultiTracker()
    for i in range(10):
        dets = [] if i in (4, 5) else [Detection("ball", 100 + 30 * i, 180, 8, 8, 0.8, i * 40)]
        tr.update(dets, i * 40)
    assert len(tr.tracks) == 1
    assert sum(1 for p in tr.tracks[1].points if not p.measured) == 2


def test_tracker_closes_track_after_too_many_misses_and_trims_predictions():
    tr = MultiTracker(max_missed=3)
    closed = []
    for i in range(5):
        closed += tr.update([Detection("ball", 100 + 20 * i, 100, 8, 8, 0.8, i * 40)], i * 40)
    for i in range(5, 12):
        closed += tr.update([], i * 40)
    assert len(closed) == 1
    assert closed[0].points[-1].measured
    assert len(closed[0].measured_points) == 5


def test_tracker_uses_real_timestamps_for_irregular_frame_rate():
    tr = MultiTracker()
    ts = [0, 40, 120, 160, 280]  # dropped frames
    for t in ts:
        tr.update([Detection("ball", 100 + 0.5 * t, 100, 8, 8, 0.8, t)], t)
    assert len(tr.tracks) == 1  # constant 0.5 px/ms must still associate despite uneven gaps


def test_two_balls_far_apart_make_two_tracks():
    tr = MultiTracker()
    for i in range(5):
        tr.update([Detection("ball", 50 + 10 * i, 50, 8, 8, 0.8, i * 40), Detection("ball", 500 - 10 * i, 300, 8, 8, 0.8, i * 40)], i * 40)
    assert len(tr.tracks) == 2


# ---------------------------------------------------------------- delivery
def test_delivery_detected_for_ball_travelling_bowler_to_batter():
    xs = np.linspace(0.15 * W, 0.88 * W, 16)
    t = finished_track(xs, [H * 0.5] * 16)
    pf = PitchFrame.from_calibration(CAL, W, H)
    ev = detect_delivery(t, pf, "m1", DetectorConfig())
    assert ev is not None
    assert ev.type == "delivery"
    assert 0.5 < ev.confidence <= 0.85
    assert ev.suggested is None, "a delivery alone must not suggest runs"
    assert ev.maturity == "experimental"
    assert ev.replay_window_ms[0] < ev.video_timestamp_ms


def test_no_delivery_when_ball_moves_away_from_batter():
    xs = np.linspace(0.88 * W, 0.15 * W, 16)
    t = finished_track(xs, [H * 0.5] * 16)
    assert detect_delivery(t, PitchFrame.from_calibration(CAL, W, H), "m1", DetectorConfig()) is None


def test_no_delivery_for_short_or_jittery_track():
    t = finished_track([100, 102, 99, 101, 100, 103, 99], [180] * 7)
    assert detect_delivery(t, PitchFrame.from_calibration(CAL, W, H), "m1", DetectorConfig()) is None


def test_no_geometry_events_without_calibration():
    xs = np.linspace(0.15 * W, 0.88 * W, 16)
    t = finished_track(xs, [H * 0.5] * 16)
    assert PitchFrame.from_calibration(Calibration(), W, H) is None
    assert detect_delivery(t, None, "m1", DetectorConfig()) is None


def test_event_ids_are_deterministic():
    xs = np.linspace(0.15 * W, 0.88 * W, 16)
    pf = PitchFrame.from_calibration(CAL, W, H)
    a = detect_delivery(finished_track(xs, [180] * 16), pf, "m1", DetectorConfig())
    b = detect_delivery(finished_track(xs, [180] * 16), pf, "m1", DetectorConfig())
    c = detect_delivery(finished_track(xs, [180] * 16), pf, "m2", DetectorConfig())
    assert a.id == b.id and a.id != c.id


# ---------------------------------------------------------------- wide
def test_wide_when_ball_passes_far_from_axis():
    xs = np.linspace(0.15 * W, 0.95 * W, 18)
    ys = np.linspace(H * 0.5, H * 0.5 + 70, 18)  # drifts 70px sideways; limit is 0.05*640 = 32px
    t = finished_track(xs, ys)
    ev = detect_wide(t, PitchFrame.from_calibration(CAL, W, H), CAL, W, "m1", DetectorConfig())
    assert ev is not None and ev.suggested["extra"] == "wide"
    assert ev.confidence <= 0.75


def test_no_wide_when_ball_is_within_limit():
    xs = np.linspace(0.15 * W, 0.95 * W, 18)
    t = finished_track(xs, [H * 0.5 + 10] * 18)
    assert detect_wide(t, PitchFrame.from_calibration(CAL, W, H), CAL, W, "m1", DetectorConfig()) is None


def test_no_wide_without_wide_calibration():
    cal = Calibration(bowler_end=CAL.bowler_end, batter_end=CAL.batter_end)
    xs = np.linspace(0.15 * W, 0.95 * W, 18)
    t = finished_track(xs, np.linspace(180, 260, 18))
    assert detect_wide(t, PitchFrame.from_calibration(cal, W, H), cal, W, "m1", DetectorConfig()) is None


# ---------------------------------------------------------------- wicket
def test_possible_wicket_when_track_stops_at_stumps():
    xs = list(np.linspace(0.2 * W, 0.91 * W, 14))
    t = finished_track(xs, [H * 0.5] * 14)
    ev = detect_possible_wicket(t, PitchFrame.from_calibration(CAL, W, H), CAL, W, H, "m1", DetectorConfig())
    assert ev is not None and ev.type == "wicketBowled"
    assert ev.suggested["dismissal"]["playerOutId"] == "__striker__"
    assert ev.confidence <= 0.7


def test_no_wicket_when_ball_passes_beside_stumps():
    xs = np.linspace(0.2 * W, 0.97 * W, 16)
    t = finished_track(xs, [H * 0.2] * 16)
    assert detect_possible_wicket(t, PitchFrame.from_calibration(CAL, W, H), CAL, W, H, "m1", DetectorConfig()) is None


def test_no_wicket_when_ball_continues_through_at_speed():
    xs = np.linspace(0.2 * W, 0.99 * W, 20)
    t = finished_track(xs, [H * 0.5] * 20)  # passes the stumps rect without slowing
    assert detect_possible_wicket(t, PitchFrame.from_calibration(CAL, W, H), CAL, W, H, "m1", DetectorConfig()) is None


def test_segment_rect_intersection():
    assert segment_hits_rect((0, 5), (10, 5), (4, 0, 6, 10))
    assert not segment_hits_rect((0, 20), (10, 20), (4, 0, 6, 10))


# ---------------------------------------------------------------- boundary
def test_boundary_crossing_needs_umpire_to_pick_four_or_six():
    xs = np.linspace(0.5 * W, 1.05 * W, 14)
    ys = np.linspace(H * 0.5, H * 0.3, 14)
    t = finished_track(xs, ys)
    ev = detect_boundary(t, CAL, W, H, "m1", DetectorConfig())
    assert ev is not None and ev.type == "boundary"
    assert ev.suggested is None


def test_no_boundary_for_ball_staying_inside():
    t = finished_track(np.linspace(100, 400, 14), [180] * 14)
    assert detect_boundary(t, CAL, W, H, "m1", DetectorConfig()) is None


def test_no_boundary_without_polygon():
    t = finished_track(np.linspace(0.5 * W, 1.05 * W, 14), [180] * 14)
    assert detect_boundary(t, Calibration(), W, H, "m1", DetectorConfig()) is None


# ---------------------------------------------------------------- pipeline
def blank():
    return np.zeros((H, W, 3), np.uint8)


def test_pipeline_emits_delivery_once_and_never_twice():
    xs = np.linspace(0.15 * W, 0.88 * W, 16)
    det = FakeDetector([[(x, H * 0.5)] for x in xs])
    p = FramePipeline("m1", det, CAL, target_fps=25)
    events = []
    for i in range(len(xs) + 12):
        events += p.process(blank(), i * 40)
    events += p.flush()
    assert [e.type for e in events].count("delivery") == 1


def test_pipeline_rate_limit_skips_frames_and_counts_them():
    det = FakeDetector([[] for _ in range(100)])
    p = FramePipeline("m1", det, CAL, target_fps=5)
    for i in range(50):
        p.process(blank(), i * 20)  # 50 fps source
    assert p.stats.frames_received == 50
    assert p.stats.frames_processed < 15
    assert p.stats.frames_skipped_rate == 50 - p.stats.frames_processed


def test_pipeline_without_calibration_emits_no_events():
    xs = np.linspace(0.15 * W, 0.88 * W, 16)
    p = FramePipeline("m1", FakeDetector([[(x, 180)] for x in xs]), Calibration(), target_fps=25)
    ev = []
    for i in range(30):
        ev += p.process(blank(), i * 40)
    ev += p.flush()
    assert [e for e in ev if e.type in ("delivery", "wide", "wicketBowled")] == []


def test_pipeline_flags_when_processing_cannot_keep_up():
    import time

    class Slow(FakeDetector):
        def detect(self, f, t):
            time.sleep(0.03)
            return []

    p = FramePipeline("m1", Slow([]), CAL, target_fps=60)  # 16ms budget, detector takes 30ms
    for i in range(6):
        p.process(blank(), i * 20)
    assert p.stats.behind is True


def test_classical_detector_finds_a_rendered_moving_ball_end_to_end():
    """Real OpenCV path on rendered frames: white disc crossing a dark background."""
    det = ClassicalBallDetector()
    p = FramePipeline("m1", det, CAL, target_fps=25)
    events = []
    for i in range(60):
        f = np.full((H, W, 3), 40, np.uint8)
        if i >= 20:  # let the background model settle first
            x = int(0.15 * W + (i - 20) * 17)
            cv2.circle(f, (x, int(H * 0.5)), 5, (255, 255, 255), -1)
        events += p.process(f, i * 40)
    events += p.flush()
    assert p.stats.detections > 5
    assert any(e.type == "delivery" for e in events)


def test_classical_detector_is_quiet_on_a_static_scene():
    det = ClassicalBallDetector()
    for i in range(30):
        assert det.detect(np.full((H, W, 3), 90, np.uint8), i * 40) == [] or i < 2


# ---------------------------------------------------------------- evaluation metrics
def test_metrics_precision_recall():
    gt = [{"type": "delivery", "timestampMs": 1000}, {"type": "delivery", "timestampMs": 5000}, {"type": "delivery", "timestampMs": 9000}]
    pr = [{"type": "delivery", "timestampMs": 1200, "confidence": 0.9}, {"type": "delivery", "timestampMs": 5100, "confidence": 0.8},
          {"type": "delivery", "timestampMs": 20000, "confidence": 0.6}]
    c = match_events(pr, gt, 1500)
    assert (c.tp, c.fp, c.fn) == (2, 1, 1)
    assert abs(c.precision() - 2 / 3) < 1e-9 and abs(c.recall() - 2 / 3) < 1e-9


def test_metrics_do_not_cross_match_types_and_are_one_to_one():
    gt = [{"type": "wide", "timestampMs": 1000}]
    pr = [{"type": "delivery", "timestampMs": 1000, "confidence": 1.0}, {"type": "wide", "timestampMs": 1000, "confidence": 0.9}, {"type": "wide", "timestampMs": 1100, "confidence": 0.5}]
    c = match_events([p for p in pr if p["type"] == "wide"], gt)
    assert (c.tp, c.fp, c.fn) == (1, 1, 0)


def test_metrics_undefined_not_perfect_when_nothing_to_measure():
    c = match_events([], [], 1000)
    assert c.precision() is None and c.recall() is None and c.f1() is None


def test_evaluate_groups_by_ball_type_and_pr_curve():
    clips = [
        {"clip": "a", "ballType": "tennis", "groundTruth": [{"type": "delivery", "timestampMs": 1000}], "predictions": [{"type": "delivery", "timestampMs": 1100, "confidence": 0.9}]},
        {"clip": "b", "ballType": "leather", "groundTruth": [{"type": "delivery", "timestampMs": 1000}], "predictions": []},
    ]
    r = evaluate(clips)
    assert r["byBallType"]["tennis"]["delivery"]["recall"] == 1.0
    assert r["byBallType"]["leather"]["delivery"]["recall"] == 0.0
    curve = pr_curve(clips, "delivery", [0.5, 0.95])
    assert curve[0]["tp"] == 1 and curve[1]["tp"] == 0
