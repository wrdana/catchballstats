# Catchball Video Stats Analyzer — Roadmap & TODOs

## Priority 1: Tier 2 — Golden-Clip AI Regression Eval
Build a fast, repeatable evaluation harness to measure vision-model accuracy whenever we change prompts, window lengths, FPS, or model versions—without re-running full 20-minute match videos blindly.

### Checklist
- [ ] **Collect 6–8 Golden Clips (30–60s each)** using the built-in **Cut & Download MP4** button in Rally Clip Studio, stored in a private GCS prefix or ignored `eval/clips/` folder (never commit raw game videos to the public repo):
  - [ ] Long back-and-forth rally with **4+ non-scoring dug attack attempts** before a point ends
  - [ ] Fast **3–5s serve error / serve ace** back-to-back sequence
  - [ ] **Touch Out** deflection off our blocker/defender going out of bounds
  - [ ] **No Coverage** untouched floor drops (both Front Row `Z4·Z3·Z2` and Back Row `Z5·Z6·Z1`)
  - [ ] **Blocked attack** (`Attack / Blocked`) + **Kill Block** (`Block / Kill`)
  - [ ] **Occluded / ambiguous play** that should be tagged honestly as `Unknown` (`low` confidence)
- [ ] **Create JSON Ground-Truth Specs** (`eval/fixtures/<clip>.json`) for each clip:
  ```json
  {
    "clip": "rally_long_dug_attacks.mp4",
    "meta": {
      "ourSide": "near",
      "ourJerseyColor": "Blue",
      "oppJerseyColor": "White",
      "startingRotation": 1,
      "startingServeSide": "us"
    },
    "expected": {
      "ourPts": 2,
      "oppPts": 1,
      "attackAttempts": 6,
      "attackKills": 2,
      "attackDug": 4,
      "events": [
        { "timestamp": "00:08", "statType": "Attack", "outcome": "Fail" },
        { "timestamp": "00:14", "statType": "Attack", "outcome": "Success" }
      ]
    }
  }
  ```
- [ ] **Build Automated Eval Runner (`npm run eval`)** (`eval/run-eval.js`):
  - [ ] Uploads/references each golden clip in GCS and runs `runVertexVideoAnalysis`
  - [ ] Computes per-clip and aggregate scorecards:
    - **Points Recall %** (target `>= 95%`)
    - **Total Attack Attempts Recall %** (target `>= 85%`)
    - **Non-Scoring Dug Attack Recall %** (target `>= 80%`)
    - **Stat Type Classification Precision %** (target `>= 85%`)
    - **No-Coverage Zone (`Z1–Z6`) Accuracy %**
  - [ ] Saves timestamped markdown/JSON benchmark diffs (`eval/results/`) to compare prompt & FPS iterations side-by-side

---

## Later Priorities
- [ ] **Hebrew / English UI Toggle (RTL Support):** Optional language switch across both the Manual Courtside Tracker and the Video Stats Analyzer.
- [ ] **Per-Clip Auto-Reanalyze for Quiet Stretches:** One-click button on any `>75s` coverage gap banner to re-scan just that time range at 4 FPS and merge any missed rallies into the play-by-play table.
