# Spec 001: Ruleset Profiles, Unified Stats Engine & Sub-Aware High-to-Low Rotation Tracking

- **Status:** Implemented & Verified
- **Date:** 2026-12-28 (Approved & Shipped 2026-12-29)
- **Scope:** Full Stack — Shared Engine (`shared/stats-engine.js`), Manual Courtside Tracker (`index.html`), AI Video Stats Analyzer (`video-analyzer/`), and Unit Tests (`tests/`).

---

## 1. Goals & Motivation

1. **Per-Team Ruleset Profile (`Mamanet` default vs. `Catchball Association`):**
   - BostoNet plays under **Mamanet** rules, so every team preset defaults to **`mamanet`**, while supporting **`catchball_association`** (ICF / USCA / Israel Catchball Association) for teams or tournaments using 25-point sets and Association rules.
2. **Single Source of Truth for Stats Across Both Pages:**
   - Whether a set was logged manually courtside, analyzed from video (Google Photos / Upload / YouTube), or reloaded from Google Sheets, both pages must compute and display the **exact same metrics, tabs, formulas, and sorting** with zero drift.
3. **Substitution-Safe Rotation `#` & Actual Front/Back Row Tracking:**
   - Substitutions and Libero swaps **never** alter the active Rotation `#` (`R1–R6`).
   - Every rally records the exact live **Front Row (`Z4·Z3·Z2`)** and **Back Row (`Z5·Z6·Z1`)** players on court (including mid-set substitutions and Libero swaps), and the Rotation & Lineups breakdown shows all distinct Front/Back lineups that played in each rotation.
4. **All-Column Sorting (High-to-Low Default):**
   - Rotation & Lineups, Front/Back Line Chemistry, Players, and Serve tables default to **High → Low** sorting (`Net Diff` desc → `Win %` desc → `Our Pts` desc) AND every column header is clickable to sort by **all values** (toggling High → Low / Low → High).

---

## 2. Ruleset Profiles (`RULESETS`)

Stored **per team** (default: `'mamanet'`):
- **Manual Tracker:** Saved in team settings (`localStorage` + shareable link state).
- **Video Analyzer:** Saved in `teamConfigs/{uid}.ruleset` (allowed in `firestore.rules`, max 32 chars, enum `'mamanet' | 'catchball_association'`), passed to every video job (`job.analysisConfig.ruleset`).

| Parameter | `mamanet` *(Default — BostoNet)* | `catchball_association` *(ICF / USCA)* |
|---|---|---|
| `label` | `Mamanet` | `Catchball Association` |
| `sets12TargetPts` | `21` (win by 2) | `25` (win by 2) |
| `set3TargetPts` | `15` (win by 2) | `15` (win by 2) |
| `winBy` | `2` | `2` |
| `serveClockSec` | `8` | `5` |
| `maxTimeoutsPerSet` | `2` | `2` |
| `maxSubsPerSet` | `6` | `6` |
| `liberoCanServe` | `true` *(Mamanet Aug 2025 Libero Serve appendix)* | `false` *(Back-row defense only)* |
| `holdLimitSec` | `1` | `1` |

### Ruleset Effects Across the Stack
- **Manual Tracker:**
  - Team Settings dropdown: `Ruleset: Mamanet (21 pts · BostoNet Default)` / `Catchball Association (25 pts)`.
  - Scoreboard shows set-point / set-won indicator using the active ruleset target (`21` vs `25`, `15` in Set 3, win by 2).
  - Live `Subs: N/6` and `TO: N/2` indicators per set (plus 1-tap `Timeout` & `Set End` quick buttons in Manual Tracker matching Video Analyzer!).
  - Libero guard respects `liberoCanServe`: under `Catchball Association`, warns/auto-swaps Libero out when rotating into `Z1` (Server); under `Mamanet`, allows Libero to remain in `Z1` to serve if designated.
- **Video Analyzer (AI Prompt + Pipeline):**
  - `buildCatchballPrompt` injects the active ruleset (`Mamanet: sets to 21, deciding set to 15, 8s serve clock, Libero may serve` vs `Catchball Association: sets to 25, deciding set to 15, 5s serve clock, Libero cannot serve`) so `Set End` detection and fault context match the actual league.
  - Video Room displays a clean ruleset badge (`Mamanet · 21pt` or `Catchball Assoc · 25pt`).

---

## 3. Architecture: Unified Stats Engine (`shared/stats-engine.js`)

To guarantee 100% parity without rewriting the lightweight GitHub Pages PWA:

```text
wrdana/catchballstats/
├── shared/
│   └── stats-engine.js          # Single Source of Truth (pure JS, zero dependencies, ESM + window.CatchballStats)
├── specs/
│   └── 001-ruleset-unified-stats-rotations.md
├── index.html                   # Manual Tracker loads ./shared/stats-engine.js (offline-cached by sw.js)
└── video-analyzer/
    ├── pipeline.js              # Imports rulesets & sub-aware rotation logic from shared/stats-engine.js
    ├── src/VideoRoomStats.jsx   # Consumes shared/stats-engine.js directly
    └── src/ValidateVsManual.jsx # Consumes shared/stats-engine.js directly
```

### Exported Pure Functions in `shared/stats-engine.js`
1. `RULESETS` & `getRuleset(id)` — returns `'mamanet'` by default.
2. `isOurPoint(ev)`, `isOppPoint(ev)`, `isScoringEvent(ev)`, `isBreakEvent(ev)`.
3. `applySubAndLineups(events, meta, rosterList)` — replays events chronologically:
   - Maintains live 6-zone court map `Z1–Z6` starting from `startingLineup` rotated to `startingRotation`.
   - On `statType === 'Substitution'`: parses `zone` (`Z1–Z6`) and `outcome` (`In: #X ... / Out: #Y ...`), updates the live player occupying that zone **WITHOUT changing `rotation` (`R1–R6`)** and without changing serve possession!
   - **Libero Replacement Memory & Automatic Front-Row Return:** When a Libero enters a back-row zone (`Z5/Z6/Z1` under Mamanet; `Z5/Z6` under Catchball Association), the engine remembers the exact player she replaced and rotates that slot link clockwise with the team; the moment the Libero rotates into the Front Row (`Z4/Z3/Z2`) — or `Z1` when `liberoCanServe` is `false` — the remembered original player is automatically rotated back onto the front line.
   - On `Timeout`: leaves `rotation`, `serveSide`, and court map unchanged.
   - On `Set End`: advances `set` for subsequent rallies without mutating pre-break rallies.
   - On side-out (our point while receiving): rotates the **current** live court map clockwise (`R1→R2→…→R6→R1`) so substituted players rotate cleanly with the rest of the team!
4. `computeUnifiedStats(events, options)` — computes EVERY visual dashboard dataset in one canonical pass:
   - `summary` (Points Won/Lost, Attack Conversion `Kills / Tagged Attacks`, Kill %, Side-Out %, Pts Won on Serve %, Errors Given, No Coverage, Touch Out, Unknown, Timeouts, Set Ends).
   - `serveStats` (Serve runs, receiving stuck streaks, per-server leaderboard sorted **High → Low**).
   - `positionStats` (`Z1–Z6` attacks, blocks, serves, errors, coverage drops).
   - `playerStats` (Per-player Net Impact, Kills, Attacks, Conversion %, Blocks, Aces, Errors, sorted **High → Low** by `netImpact`, then `ptsWon`).
   - `rotationLineups` (Per-rotation `R1–R6` aggregate + nested `variants[]` for every distinct `(frontRow, backRow)` combination played in that rotation after subs/Libero swaps, **sorted High → Low** by `netDiff` desc → `winPct` desc → `ourPts` desc).
   - `frontChemistry` & `backChemistry` (Full 3-player lines AND 2-player pairs for Front Row and Back Row, **sorted High → Low**: Front by `netDiff` desc → `winPct` desc; Back by `netDiff` desc → `savePct` desc so fewest-points-lost lineups appear at the top!).
   - `coverageMap` (Parsed `(x, y)` `Z1–Z6` drops + per-player Front/Back breakdown sorted **High → Low** by drops).

---

## 4. Unified Visual Stats Presentation (Both Pages)

Both the Manual Tracker (**Trends & Review**) and Video Analyzer (**Video Room → Statistics**) will display the exact same 6 tabs powered by `computeUnifiedStats`:
1. **`Points`** — Where points came from / were lost (horizontal bars + Unknowns).
2. **`Metrics`** — Hero Attack Conversion donut (`Kills / Tagged Attacks`), Kill %, Side-Out %, Pts Won on Serve %, Timeouts & Set Ends summary.
3. **`Serve`** — Serve performance, best serve runs, worst receiving stuck streaks, per-server table (**High → Low**).
4. **`Positions`** — 2×3 `Z4·Z3·Z2` / `Z5·Z6·Z1` court heat/stats + No-Coverage drop map overlay.
5. **`Players`** — Player impact leaderboard (**High → Low**).
6. **`Lineups & Rotations`** —
   - **Rotation Performance Table (Sorted High → Low by Net Diff, then Win %):** Shows `R#`, `Our–Opp`, `Diff`, `Win %`, `Atk Conv %`, `Best Srv Run`, `Max Stuck`, and the **Front Row (`Z4·Z3·Z2`)** + **Back Row (`Z5·Z6·Z1`)** players. When substitutions occurred in that rotation, lists each distinct Front/Back lineup badge with its rally split (e.g. `Subbed: #12 Sara in for #7 Maya → 4–1`) while keeping the same `R#`!
   - **Front & Back Line Chemistry (Full Line / Pairs toggle, Sorted High → Low):** Identical on both Manual Tracker and Video Analyzer (with clickable clip playlists on the Video Analyzer!).

---

## 5. Acceptance Criteria & Verification Plan

### Unit Tests (`tests/stats-engine.test.js` + `tests/pipeline.test.js`)
- [ ] `getRuleset()` defaults to `mamanet` (`21 / 21 / 15`, `serveClockSec: 8`, `liberoCanServe: true`); `getRuleset('catchball_association')` returns `25 / 25 / 15`, `serveClockSec: 5`, `liberoCanServe: false`.
- [ ] Mid-set `Substitution` (`Zone: Z4`, `In: #12 Sara / Out: #7 Maya`) updates `frontRow` for all subsequent rallies in that rotation, **keeps `rotation` unchanged**, and rotates `#12 Sara` properly on the next side-out.
- [ ] `rotationLineups` preserves the exact Rotation `#` across substitutions, exposes every distinct `(frontRow, backRow)` combination played in that rotation, and is **sorted High → Low** (`netDiff` desc → `winPct` desc → `ourPts` desc).
- [ ] `frontChemistry`, `backChemistry`, `playerStats`, and `serveStats` are all **sorted High → Low** deterministically.
- [ ] Feeding the exact same 12-column Match Log event array into Manual Tracker's `window.CatchballStats.computeUnifiedStats` and Video Analyzer's `computeUnifiedStats` produces byte-for-byte identical JSON output.
- [ ] No-Coverage drops (`Front/Back Z# (x,y)`) correlate to the **substituted** player on court after a sub, not the original starter.

### Spreadsheet & Deployment Compatibility
- [ ] Existing 12-column `Match Log` Google Sheet format (`A5:L`) requires **zero breaking changes** (`Rotation` in col `E`, `Front Row` in col `K`, `Back Row` in col `L`, `No Coverage` coords in col `I`).
- [ ] Both `wrdana/catchballstats` (GitHub Pages + `sw.js` cache bump) and `catchball-video-analyzer` (Cloud Run + `firestore.rules`) stay in sync.
