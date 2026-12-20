"""
Classical (no-training) ball candidate detector: background subtraction + blob filtering.

EXPERIMENTAL. It finds small, roughly round moving blobs. It will also fire on shoes, hands, birds
and compression noise; the tracker's temporal coherence requirement is what turns candidates into
trajectories. It exists so the whole pipeline can run end to end before a trained model exists.
"""
from __future__ import annotations

import cv2
import numpy as np

from ..types import Detection


class ClassicalBallDetector:
    name = "classical-motion-blob"

    def __init__(self, min_area: int = 6, max_area: int = 900, min_circularity: float = 0.5,
                 history: int = 200, var_threshold: float = 25.0):
        self.min_area = min_area
        self.max_area = max_area
        self.min_circularity = min_circularity
        self._bg = cv2.createBackgroundSubtractorMOG2(history=history, varThreshold=var_threshold, detectShadows=False)
        self._kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))

    def detect(self, frame_bgr: np.ndarray, ts_ms: int) -> list[Detection]:
        mask = self._bg.apply(frame_bgr)
        mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, self._kernel)
        mask = cv2.dilate(mask, self._kernel, iterations=1)
        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        out: list[Detection] = []
        for c in contours:
            area = cv2.contourArea(c)
            if area < self.min_area or area > self.max_area:
                continue
            per = cv2.arcLength(c, True)
            if per <= 0:
                continue
            circ = 4.0 * np.pi * area / (per * per)
            if circ < self.min_circularity:
                continue
            (cx, cy), r = cv2.minEnclosingCircle(c)
            # confidence is a heuristic roundness/size score, NOT a calibrated probability
            conf = float(min(0.85, 0.3 + 0.5 * circ))
            out.append(Detection("ball", float(cx), float(cy), 2 * r, 2 * r, conf, ts_ms))
        return out
