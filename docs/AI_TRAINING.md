# Training a ball detector (what is needed before "validated")

COCO's `sports ball` class does not reliably find a small, fast cricket ball, so this project does not use it.
1. Collect footage per ball type (tennis, leather) from the camera positions you will actually use; extract frames (denser around deliveries).
2. Label a `ball` class (tight boxes, include motion-blurred balls). A few thousand labelled balls per ball type is a realistic start.
3. Fine-tune a small YOLO model at a high `imgsz` (≥ 960) — small objects need resolution. Export weights; set `BALL_MODEL_PATH` and `DETECTOR_BACKEND=yolo`.
4. Build the *separate* held-out evaluation set (`ai-service/evaluation/README.md`), run `python -m evaluation.run`, and read precision/recall **per ball type**.
5. Only if the numbers are good enough for your use, change that component's capability from `experimental` to `validated` (in `app/detectors/base.py` and the event `maturity`) and commit the report. Until then the umpire desk will not auto-score it.
