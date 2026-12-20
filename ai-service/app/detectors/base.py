"""
Detector interfaces and the honest capability registry.

Every component declares a status. The UI shows these verbatim so nobody mistakes an
unvalidated component for a working one.

  validated      measured on labelled real footage, numbers published in eval/REPORT.md
  experimental   implemented and unit-tested on synthetic data only; NOT validated on real footage
  interface_only no implementation yet; calls raise NotImplementedError / return no events
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, Protocol, runtime_checkable

import numpy as np

from ..types import Detection

Status = Literal["validated", "experimental", "interface_only"]


@dataclass(frozen=True)
class Capability:
    key: str
    title: str
    status: Status
    notes: str
    requires: str = ""


@runtime_checkable
class ObjectDetector(Protocol):
    """Anything that turns a BGR frame into detections of one or more classes."""

    name: str

    def detect(self, frame_bgr: np.ndarray, ts_ms: int) -> list[Detection]: ...


class DetectorUnavailable(RuntimeError):
    """Raised with an actionable message when an optional dependency or model file is missing."""


CAPABILITIES: list[Capability] = [
    Capability("ball_detection", "Ball detection", "experimental",
               "Two backends: classical motion-blob (OpenCV, no training) and YOLO (needs custom-trained weights). "
               "Neither is validated on real footage. Tennis balls and leather balls need separate evaluation.",
               "YOLO: ultralytics + weights file via BALL_MODEL_PATH"),
    Capability("ball_tracking", "Ball tracking", "experimental",
               "Kalman-filter multi-track with timestamp-aware prediction. Unit-tested on synthetic trajectories only."),
    Capability("player_detection", "Player detection", "experimental",
               "Generic COCO 'person' class through YOLO. Not cricket-specific, not validated.",
               "ultralytics + yolov8n.pt (or PERSON_MODEL_PATH)"),
    Capability("stumps_detection", "Stumps detection", "interface_only",
               "No trained model. Stump location comes from the user's manual calibration in Camera Studio."),
    Capability("boundary_detection", "Boundary detection", "experimental",
               "Geometric: ball track leaving a user-drawn boundary polygon. Cannot distinguish a four from a six "
               "from one camera, so the umpire always chooses."),
    Capability("delivery_detection", "Delivery detection", "experimental",
               "Temporal: a ball track travelling bowler-end → batter-end along the calibrated pitch axis.",
               "pitch calibration"),
    Capability("batter_movement", "Batter movement analysis", "interface_only",
               "Planned: pose/person track displacement at the batter end to separate shots from leaves."),
    Capability("wicket_detection", "Possible wicket detection", "experimental",
               "Geometric: delivery track intersects calibrated stumps region then stops/deflects. Always sent to the umpire.",
               "stumps calibration"),
    Capability("wide_detection", "Possible wide detection", "experimental",
               "Geometric: lateral offset of the ball at the batter end vs calibrated wide width. Always sent to the umpire.",
               "pitch + wide width calibration"),
    Capability("no_ball_detection", "Possible no-ball detection", "interface_only",
               "Needs bowler front-foot vs crease analysis (pose model + side-on camera). Not implemented."),
]


def capability_report() -> list[dict]:
    return [c.__dict__ for c in CAPABILITIES]
