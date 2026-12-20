# AI validation dataset & evaluation

**Status: no real footage is included, so no accuracy numbers exist yet.** Every AI component is
therefore `experimental` (see `GET /capabilities`). The synthetic tests in `tests/` prove the logic, not
the accuracy.

## What you need to collect

Real, labelled clips, **separately for tennis ball and leather ball** (they are different detection
problems: size, colour, speed, bounce). Aim for variety: day/evening, different grounds, camera
heights, bowlers, batters, backgrounds. Keep a held-out split that is never used for tuning.

```
evaluation/dataset/
  manifest.json
  c001.mp4
  c001.labels.json
```

`manifest.json`
```json
[
  {
    "clip": "c001",
    "file": "c001.mp4",
    "ballType": "tennis",
    "labels": "c001.labels.json",
    "calibration": {
      "bowlerEnd": {"x": 0.12, "y": 0.55}, "batterEnd": {"x": 0.88, "y": 0.55},
      "stumpsBatter": [{"x": 0.88, "y": 0.50}, {"x": 0.90, "y": 0.60}],
      "boundaryPolygon": [{"x": 0.02, "y": 0.05}, {"x": 0.98, "y": 0.05}, {"x": 0.98, "y": 0.95}, {"x": 0.02, "y": 0.95}],
      "wideHalfWidth": 0.05
    }
  }
]
```

`c001.labels.json` — one entry per real event, timestamp in ms from the start of the clip:
```json
[
  {"type": "delivery", "timestampMs": 3200},
  {"type": "wide", "timestampMs": 3900},
  {"type": "boundary", "timestampMs": 7400},
  {"type": "wicketBowled", "timestampMs": 12100}
]
```
Event types: `delivery`, `wide`, `wicketBowled`, `boundary`. Label ground truth by hand; two labellers
on a sample is better than one.

## Run

```
python -m evaluation.run --dataset evaluation/dataset --out evaluation/REPORT.json --tolerance-ms 1500
```

With a missing or empty manifest the command exits with an error rather than printing numbers.

## How results are computed

- A prediction is a true positive when an unmatched ground-truth event of the **same type** is within
  the tolerance (greedy nearest-in-time, one-to-one). Otherwise it is a false positive; unmatched ground
  truth is a false negative.
- Reported per event type and per ball type. Undefined ratios are `null`, not 0 or 1.
- `pr_curve()` gives precision/recall at several confidence thresholds so the **auto-accept threshold
  can be chosen from data** instead of guessed.

## Promotion rule (suggested)

A component moves from `experimental` to `validated` only when the held-out report shows precision and
recall you are willing to put an umpire's name next to, for **each** ball type you enable it for, and the
report is committed alongside the change. Wickets, wides and no-balls stay "always ask the umpire"
regardless (see `DEFAULT_THRESHOLDS.alwaysReview` in `web/src/engine/umpire.ts`).
