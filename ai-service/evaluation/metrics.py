"""
Detection evaluation: precision / recall / F1 of predicted events against human-labelled ground truth.

A prediction is a true positive if a not-yet-matched ground-truth event of the SAME TYPE lies within
`tolerance_ms` of it (greedy nearest-in-time, one-to-one). Results are reported per event type and per
ball type (tennis / leather) because the two are different detection problems.

Zero denominators produce `None`, never 0 or 1: "no ground-truth events" is "not measurable", not "perfect".
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass


@dataclass
class Counts:
    tp: int = 0
    fp: int = 0
    fn: int = 0

    def precision(self):
        d = self.tp + self.fp
        return None if d == 0 else self.tp / d

    def recall(self):
        d = self.tp + self.fn
        return None if d == 0 else self.tp / d

    def f1(self):
        p, r = self.precision(), self.recall()
        if p is None or r is None or (p + r) == 0:
            return None
        return 2 * p * r / (p + r)

    def as_dict(self):
        return {"tp": self.tp, "fp": self.fp, "fn": self.fn, "precision": self.precision(), "recall": self.recall(), "f1": self.f1()}


def match_events(pred: list[dict], gt: list[dict], tolerance_ms: int = 1500, min_confidence: float = 0.0) -> Counts:
    """pred items need 'type','timestampMs','confidence'; gt items need 'type','timestampMs'."""
    pred = [p for p in pred if p.get("confidence", 1.0) >= min_confidence]
    c = Counts()
    unmatched = list(range(len(gt)))
    for p in sorted(pred, key=lambda e: -e.get("confidence", 1.0)):
        best, best_d = None, None
        for gi in unmatched:
            g = gt[gi]
            if g["type"] != p["type"]:
                continue
            d = abs(g["timestampMs"] - p["timestampMs"])
            if d <= tolerance_ms and (best_d is None or d < best_d):
                best, best_d = gi, d
        if best is None:
            c.fp += 1
        else:
            c.tp += 1
            unmatched.remove(best)
    c.fn = len(unmatched)
    return c


def evaluate(clips: list[dict], tolerance_ms: int = 1500, min_confidence: float = 0.0) -> dict:
    """
    clips: [{"clip": id, "ballType": "tennis"|"leather", "predictions": [...], "groundTruth": [...]}]
    """
    by_type: dict[str, Counts] = defaultdict(Counts)
    by_ball: dict[str, dict[str, Counts]] = defaultdict(lambda: defaultdict(Counts))
    overall = Counts()
    types_seen: set[str] = set()
    for clip in clips:
        types = {e["type"] for e in clip["predictions"]} | {e["type"] for e in clip["groundTruth"]}
        types_seen |= types
        for t in types:
            pr = [e for e in clip["predictions"] if e["type"] == t]
            gt = [e for e in clip["groundTruth"] if e["type"] == t]
            c = match_events(pr, gt, tolerance_ms, min_confidence)
            for tgt in (by_type[t], by_ball[clip["ballType"]][t], overall):
                tgt.tp += c.tp
                tgt.fp += c.fp
                tgt.fn += c.fn
    return {
        "toleranceMs": tolerance_ms,
        "minConfidence": min_confidence,
        "clips": len(clips),
        "overall": overall.as_dict(),
        "byType": {t: by_type[t].as_dict() for t in sorted(types_seen)},
        "byBallType": {b: {t: c.as_dict() for t, c in sorted(m.items())} for b, m in by_ball.items()},
    }


def pr_curve(clips: list[dict], event_type: str, thresholds: list[float], tolerance_ms: int = 1500) -> list[dict]:
    """Precision/recall at several confidence thresholds, to choose the auto-accept threshold from data."""
    out = []
    for th in thresholds:
        c = Counts()
        for clip in clips:
            pr = [e for e in clip["predictions"] if e["type"] == event_type]
            gt = [e for e in clip["groundTruth"] if e["type"] == event_type]
            m = match_events(pr, gt, tolerance_ms, th)
            c.tp, c.fp, c.fn = c.tp + m.tp, c.fp + m.fp, c.fn + m.fn
        out.append({"threshold": th, **c.as_dict()})
    return out
