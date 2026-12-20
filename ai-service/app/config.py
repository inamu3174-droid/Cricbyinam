from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    detector_backend: str  # 'classical' | 'yolo'
    service_token: str  # shared secret the web app sends; empty = auth disabled (dev only)
    allowed_origins: list[str]
    default_fps: float
    max_frame_bytes: int
    route_prefix: str

    @staticmethod
    def load() -> "Settings":
        return Settings(
            detector_backend=os.environ.get("DETECTOR_BACKEND", "classical").lower(),
            service_token=os.environ.get("AI_SERVICE_TOKEN", ""),
            allowed_origins=[o.strip() for o in os.environ.get("ALLOWED_ORIGINS", "http://localhost:5173").split(",") if o.strip()],
            default_fps=float(os.environ.get("DEFAULT_FPS", "15")),
            max_frame_bytes=int(os.environ.get("MAX_FRAME_BYTES", str(2_000_000))),
            route_prefix=os.environ.get("ROUTE_PREFIX", "/ai").rstrip("/"),
        )
