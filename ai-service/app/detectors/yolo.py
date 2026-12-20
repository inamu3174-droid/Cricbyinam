"""
YOLO backends (ultralytics). Optional dependency, loaded lazily so the service boots without it.

Ball model: you must supply custom weights trained on cricket balls (see docs/AI_TRAINING.md). COCO's
'sports ball' class is not reliable for a small, fast cricket ball, so it is NOT used as a ball model.
Person model: COCO 'person' class from any YOLO weights is fine for coarse player localisation.
"""
from __future__ import annotations

import os

import numpy as np

from ..types import Detection
from .base import DetectorUnavailable


def _load(path: str):
    try:
        from ultralytics import YOLO  # type: ignore
    except Exception as e:  # ImportError or a broken install
        raise DetectorUnavailable(
            "ultralytics is not installed. `pip install ultralytics` in the AI service environment."
        ) from e
    if not os.path.isfile(path):
        raise DetectorUnavailable(f"Model weights not found at {path!r}.")
    return YOLO(path)


class YoloBallDetector:
    name = "yolo-ball"

    def __init__(self, weights: str | None = None, conf: float = 0.25, imgsz: int = 960, ball_class_names: tuple[str, ...] = ("ball",)):
        weights = weights or os.environ.get("BALL_MODEL_PATH", "")
        if not weights:
            raise DetectorUnavailable("BALL_MODEL_PATH is not set. A custom-trained ball model is required.")
        self.model = _load(weights)
        self.conf = conf
        self.imgsz = imgsz
        self.names = {k: v for k, v in self.model.names.items() if v in ball_class_names}
        if not self.names:
            raise DetectorUnavailable(f"Model has no class named {ball_class_names}; classes: {list(self.model.names.values())}")

    def detect(self, frame_bgr: np.ndarray, ts_ms: int) -> list[Detection]:
        res = self.model.predict(frame_bgr, conf=self.conf, imgsz=self.imgsz, verbose=False)[0]
        out: list[Detection] = []
        for b in res.boxes:
            if int(b.cls) not in self.names:
                continue
            x1, y1, x2, y2 = (float(v) for v in b.xyxy[0])
            out.append(Detection("ball", (x1 + x2) / 2, (y1 + y2) / 2, x2 - x1, y2 - y1, float(b.conf), ts_ms))
        return out


class YoloPersonDetector:
    name = "yolo-person"

    def __init__(self, weights: str | None = None, conf: float = 0.35, imgsz: int = 640):
        weights = weights or os.environ.get("PERSON_MODEL_PATH", "yolov8n.pt")
        self.model = _load(weights)
        self.conf = conf
        self.imgsz = imgsz

    def detect(self, frame_bgr: np.ndarray, ts_ms: int) -> list[Detection]:
        res = self.model.predict(frame_bgr, conf=self.conf, imgsz=self.imgsz, classes=[0], verbose=False)[0]
        out: list[Detection] = []
        for b in res.boxes:
            x1, y1, x2, y2 = (float(v) for v in b.xyxy[0])
            out.append(Detection("person", (x1 + x2) / 2, (y1 + y2) / 2, x2 - x1, y2 - y1, float(b.conf), ts_ms))
        return out
