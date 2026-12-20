"""
CLI: score the pipeline on a labelled dataset.

  python -m evaluation.run --dataset evaluation/dataset --out evaluation/REPORT.json

Dataset layout (see evaluation/README.md):
  dataset/manifest.json         [{"clip":"c001","file":"c001.mp4","ballType":"tennis","labels":"c001.labels.json"}, ...]
  dataset/<file>                the footage
  dataset/<labels>              [{"type":"delivery","timestampMs":3200}, ...]   (human-labelled)

With no real footage in the dataset folder this command EXITS WITH AN ERROR instead of reporting numbers.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import cv2

from app.detectors.classical_ball import ClassicalBallDetector
from app.pipeline import FramePipeline
from app.types import Calibration

from .metrics import evaluate


def run_clip(path: Path, match_id: str, detector, calibration: Calibration, fps: float) -> list[dict]:
    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        raise RuntimeError(f"Cannot open {path}")
    pipe = FramePipeline(match_id, detector, calibration, target_fps=fps)
    preds: list[dict] = []
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        ts = int(cap.get(cv2.CAP_PROP_POS_MSEC))
        for ev in pipe.process(frame, ts):
            preds.append({"type": ev.type, "timestampMs": ev.video_timestamp_ms, "confidence": ev.confidence})
    for ev in pipe.flush():
        preds.append({"type": ev.type, "timestampMs": ev.video_timestamp_ms, "confidence": ev.confidence})
    cap.release()
    return preds


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dataset", required=True)
    ap.add_argument("--out", default="evaluation/REPORT.json")
    ap.add_argument("--tolerance-ms", type=int, default=1500)
    ap.add_argument("--fps", type=float, default=15)
    args = ap.parse_args()

    root = Path(args.dataset)
    manifest_path = root / "manifest.json"
    if not manifest_path.exists():
        print(f"No manifest at {manifest_path}. Add real labelled footage first (see evaluation/README.md).", file=sys.stderr)
        return 2
    manifest = json.loads(manifest_path.read_text())
    if not manifest:
        print("Manifest is empty: nothing to evaluate. Refusing to print numbers.", file=sys.stderr)
        return 2

    clips = []
    for item in manifest:
        video = root / item["file"]
        if not video.exists():
            print(f"Missing footage {video}", file=sys.stderr)
            return 2
        cal = Calibration()  # per-clip calibration may be supplied in the manifest
        if "calibration" in item:
            from app.main import parse_calibration  # lazy: needs fastapi only for this optional path
            cal = parse_calibration(item["calibration"])
        gt = json.loads((root / item["labels"]).read_text())
        preds = run_clip(video, item["clip"], ClassicalBallDetector(), cal, args.fps)
        clips.append({"clip": item["clip"], "ballType": item["ballType"], "predictions": preds, "groundTruth": gt})

    report = evaluate(clips, args.tolerance_ms)
    Path(args.out).write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
