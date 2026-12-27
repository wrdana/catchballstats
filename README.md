# Catchball Match Stats Tracker

A generic, mobile-friendly, offline-capable courtside web app for tracking Catchball match statistics per player, per rotation, per set, and across the season. Any team can fork the blank Google Sheet template to load rosters, match schedules, and logged stats dynamically — zero hardcoded player data or private script URLs live in this repository.

**Live App:** https://wrdana.github.io/catchballstats/  
**Template Google Sheet:** [Make a Copy of Template Sheet](https://docs.google.com/spreadsheets/d/1RuL_cenB_ef1X4IGZ9VgNDGABuTCX3dfdO6ycMI7KtU/copy)

## Features

- **Generic & Multi-Team Ready:** Opens with a clean **Connect Your Google Sheet** popup (linking directly to the template fork link, plus **Start Offline / Local Mode**). Store your team's roster, match schedule, and stats in your own Google Sheet and share a pre-connected link from the top **Share** button or **Share Team Link** in Setup (`?sheet=<encoded_exec_url>`, using native OS share with automatic clipboard fallback) without committing private URLs to GitHub.
- **Two-Way Google Sheets Sync & Per-Game Clear:**
  - **Load (`doGet`):** Pulls `Roster`, `Matches`, and saved `Match Log` events right from your sheet when opened or when tapping **Refresh**, while preserving any unsynced local matches.
  - **Save (`doPost`):** Writes match events (`replace_match` by `Date` + `Match / Opponent` to prevent duplicates), plus **Save Roster to Sheet** and queued debounced **Auto-Sync** (~2 seconds after each tap).
  - **Clear Stats per Game or Active Set:** Clear just the set you are currently logging right from the **Log** tab (**`Clear S1` / `Clear S2` / `Clear S3`**, with confirmation and Google Sheet sync while keeping other sets and lineups untouched), or clear an entire game via **Clear Stats** in **Season Match Archive** (or **Clear Active Match** / **Clear Current Set** in Setup).
- **Color-Coded 3-Row Courtside Logger:**
  - **Row 1 — Points Won (`+1`, green):** `Ctr +1` (Center Attack Point), `Line +1` (Line Attack Point), `Kill Blk +1` (Kill Block), `Ace +1` (Serve Ace)
  - **Row 2 — Tracked Stats (no score impact):** `Ctr ✗` (Center Fail), `Line ✗` (Line Fail), `Into Blk` (spiked into opponent's blocker), `Soft Blk` (controlled touch), `Ineff. Blk` (ineffective block)
  - **Row 3 — Points Lost (`-1`, red/amber):** `Bad Srv` (Serve Fail), `Unf. Err` (Unforced Error), `Bad Pass` (Bad Pass), `No Cov` (No Coverage drop with `Z1–Z6` court picker), `Touch Out` (touched ball that went out of bounds)
  - **Team Strip:** `Opp Error +1` (green), `Pt Conceded -1`, `Bad Pass -1`, `No Cov -1` (`Z1–Z6` court picker), and `Touch Out -1` (red/amber), plus `Plot No Cov` on the live mini-court, clickable `Z1–Z6` drop editing in **Play-by-Play**, and header & inline toast **Undo**.
- **Roster, Game-Day Bench Attendance & Quick Subs:** Displays jersey number and name across all views, with inline editing and a Bulk Paste Roster box. Keeps the 6 on-court players pinned at the top of the logger with compact bench cards and one-tap **Sub In** (plus a toggle to expand full bench cards if needed). Because not every player attends every game, you can mark off-court players as **Here (Bench)** or **Out** per game from **Court → Game-Day Bench & Libero** or the **Game-Day Bench** drawer right in **Log** (with quick **All Here** / **Mark Bench Out** actions) so absent players stay out of the way while logging. Substitutions log to `Match Log`, update the `Subs: N` pill and Coach Talking Points, and cleanly swap back on **Undo Last**.
- **Libero Substitution (Back Row Only):** Mark any player as a **Libero (`L`)** in **Court**, **Log → Game-Day Bench**, or **Setup → Roster**. Liberos are highlighted in violet (`L`), restricted to **Back-Row zones (`Z5`, `Z6`, `Z1`)** on **Libero In** and court dropdowns, and **automatically swap back out** for their paired player the instant that slot rotates into the **Front Row (`Z4`)** (including on Side-Out auto-rotate, with **Undo Last** cleanly restoring the Libero). You can also pull a Libero out early in one tap via **Libero Out** / **Swap Back**.
- **3-Set Tracking & Rotating Court Lineup:** Set starting lineups for Set 1, Set 2, and Set 3 on an interactive 2x3 court diagram (`Z1–Z6`) with a right-pinned **Rotate** button always visible on mobile. Rotating clockwise (`2 -> 1 -> 6 -> 5 -> 4 -> 3 -> 2`) shifts players automatically and tracks Position 1.
- **Automatic Serving / Receiving & Side-Out Auto-Rotate:** Automatically switches from **Serving** (amber) to **Receiving** (sky blue) whenever the opponent scores a point (`Bad Srv`, `Unf. Err`, `Bad Pass`, `No Cov`, `Touch Out`, `Pt Conceded`). When we win a point while **Receiving** (side-out), the app switches back to **Serving** and automatically rotates clockwise (`R1 -> R2 -> ... -> R6 -> R1`) so the next server steps into Zone 1 (and **Undo Last** cleanly rotates back). Neutral stats and substitutions leave possession unchanged, live indicator dots show who is serving on the top scoreboard, and tapping the **Serving / Receiving** pill toggles possession manually (e.g. if the opponent serves first to start a set).
- **Serve Runs & Stuck-in-Receive Tracking (`Streak: N`, `Stuck: N`, `Best Run`):**
  - **Consecutive Serves (`Streak: N` & `Best Run`):** Counts consecutive points won **while that player is serving** (side-out wins the ball back and starts the new server at `0`, then increments `1, 2, 3...` on every point won while holding serve; ignores `Substitution` rows and resets on serve loss or server/rotation change). Displayed live in the `Serving:` pill and rolled up in Player Stats (`Best Run`), Rotation Summary (`Serve Run`), Player Deep Dive, CSV/TSV exports, and Coach Talking Points.
  - **Consecutive Receives (`Stuck: N` & `Rec Stuck`):** Counts consecutive points lost **while already Receiving** (losing serve starts at `0`, then each failed side-out increments `Stuck: 1, 2, 3...` as a red alert badge inside the `Receiving` pill until we win the ball back). Tracked per rotation in Rotation Summary (`Rec Stuck`) and highlighted as **Longest Receive Drought** in Coach Talking Points. Derived dynamically from ordered `Match Log` events (zero extra rows written to Sheets).
- **Official Score Verification:** Displays each match's official reference scores (from your `Matches` tab) next to your live Logged vs. Official totals, turning green on an exact match.
- **Key Coaching Metrics & Sortable Stats:**
  - Click any column header in **Players** to sort by `Kill %`, `Share %`, `Net`, `Best Run`, etc.
  - **`Spikes S/F`, `Kill %`, `Center %`, and `Line %`** strictly count Center and Line S/F only. **`Into Blk`** is tracked standalone and never counts as a failed attack or double-counts as `Pt Conceded`.
  - **`Attack Share %`** counts **all** attack attempts (including `Into Blk`) divided by team total attacks.
  - **`Ace +1`** awards `+1` Our Point (legacy `Serve / Success` rows remain neutral and non-scoring). **`Bad Srv -1`** unconditionally adds `+1` Opponent Point.
  - **`Net Impact`** = `Attack Pts + Kill Blocks + Aces - Bad Srv - Unf. Err - Bad Pass - No Cov - Touch Out`.
- **Trends, Front/Back Lineup Chemistry, No-Coverage Court Map & AI Coaching (`Copy for AI` + Ask Gemini):**
  - **Built-in Front & Back Line Chemistry:** Automatically tracks per-rally **Front Row (`Z4·Z3·Z2`)** and **Back Row (`Z5·Z6·Z1`)** lineups (including active Libero swaps and mid-set subs) with a **Pairs (2) / Full Line (3)** toggle — showing which front-row combos win points (`Diff`, `Atk+Blk`, `Win %`) and which back-row combos **lose the fewest points** (`Lose %`, `Bad Pass + No Coverage`, `Diff`).
  - **No-Coverage Court Drop Map (`Front vs. Back Row` & Covering Player):** Tapping **No Cov -1** opens a quick 2×3 court picker (with 1-tap **Quick Log** skip) to mark exactly where the ball landed (`Front Z4·Z3·Z2` vs. `Back Z5·Z6·Z1`) and automatically correlate the drop spot (plus seam neighbor) to the covering player on court. **Trends & Review** plots all mapped drops on an interactive court map with Front vs. Back row splits and a covering-player breakdown.
  - **1-Tap `Copy for AI` (Zero API Keys):** Copies a ready-to-paste coaching prompt + exact Front/Back chemistry, No-Coverage court drops, rotation offense lines, streaks, and player stats so any coach (even on free Gmail) can paste straight into Gemini, ChatGPT, or Claude.
  - **Google Sheets `Ask Gemini` Ready:** Every rally syncs `Front Row (Z4·Z3·Z2)` and `Back Row (Z5·Z6·Z1)` into `Match Log` columns `K:L` (leaving all `A:J` formulas untouched), so teams with Gemini in Google Sheets can ask natural-language lineup questions directly inside their spreadsheet.
  - **Shareable Recap & Huddle View:** Includes **Share Insights** (native share / copy with each rotation's Front-Row Offense Line), **Present / Huddle View**, print support, `Current Match` vs. `Full Season` scope, Set 1–3 comparison, inline SVG charts (Rotation R1–R6 differential and match-by-match season trends with 3-match rolling average), Player Deep Dive, and Auto Coach Talking Points.
- **True Offline PWA Support & Backups:** Ships precompiled static CSS (`styles.css`), Web App Manifest (`manifest.json`), vector icon (`icon.svg`), and a Service Worker (`sw.js`) so the installed home-screen app loads and logs fully offline in gyms with no signal. Auto-saves locally in the browser (with a safe in-memory fallback), supports full Season JSON export/import, and provides 1-to-1 Google Sheet CSV/TSV exports.

## Quick Setup (For Any Team)

1. Click **[Make a Copy of Template Sheet](https://docs.google.com/spreadsheets/d/1RuL_cenB_ef1X4IGZ9VgNDGABuTCX3dfdO6ycMI7KtU/copy)** to create your own private 6-tab Google Sheet (`Roster`, `Matches`, `Match Log`, `Player Summary`, `Rotation Summary`, `Season Trends`).
2. Fill in your team's **`Roster`** (`Player #`, `Player Name`, `Team`, `Active`) and optional **`Matches`** schedule/scores. `Player Summary` automatically pulls up to 24 players from `Roster`.
3. In your copied sheet, go to **Extensions → Apps Script**. If `Code.gs` is empty or has starter code, click **Copy Code.gs** in the app's **Connect Your Google Sheet** popup (or copy [`Code.gs`](./Code.gs) from this repo), paste it in, and click **Save**.
4. Click **Deploy → New deployment**, choose type **Web app**, set **Execute as: Me** and **Who has access: Anyone**, click **Deploy**, and authorize access.
5. Copy the generated `/exec` Web App URL, paste it into the app's **Connect Your Google Sheet** popup, and click **Connect & Load**.

### Shareable Team Link

Tap **Share** in the top header (or **Share Team Link** in **Setup & Export**) to share or copy a pre-connected link so coaches land straight in your sheet without pasting anything:

```text
https://wrdana.github.io/catchballstats/?sheet=<URL_ENCODED_EXEC_URL>
```

> **Note on CORS & Updates:** When posting from GitHub Pages, the app uses `Content-Type: text/plain;charset=utf-8` and automatically falls back to `mode: "no-cors"` if Google's 302 redirect blocks the response. Whenever you update `Code.gs`, go to **Deploy → Manage deployments → Edit → New version → Deploy** (keeping **Who has access: Anyone**).

## Match Log Schema (`A:L`, rows 5+)

| Col | Field | Values / Notes |
| --- | --- | --- |
| A | Date | `YYYY-MM-DD` |
| B | Match / Opponent | e.g., `vs. Opponent Team` |
| C | Tier | `Gold`, `Silver`, `Friendly`, `Practice` |
| D | Set | `1`, `2`, or `3` |
| E | Rotation | `1` through `6` |
| F | Player # | Jersey number or `Team` |
| G | Player Name | Player name or `Team` |
| H | Stat Type | `Attack`, `Block`, `Serve`, `Unforced Error`, `Bad Pass`, `No Coverage`, `Touch Out`, `Opponent Error`, `Point Conceded`, `Substitution` |
| I | Zone / Placement | `Center`, `Line`, `Blocked`, `Z1`–`Z6` (subs), `Front/Back Z# (x,y)` (No-Coverage drop spot), or blank |
| J | Outcome | `Success`/`Point`, `Fail`, `Blocked`, `Kill`, `Soft`, `Ineffective`, `Ace`, `Error`, `Point Lost`, `Our Point`, `Opp Point`, or `In: #X Name / Out: #Y Name` (legacy `Serve / Success` remains neutral) |
| K | Front Row (Z4·Z3·Z2) | Optional per-rally front-row players (e.g., `#12 Maya, #7 Dana, #3 Noa`); synced for Lineup Chemistry & Ask Gemini |
| L | Back Row (Z5·Z6·Z1) | Optional per-rally back-row players including active Libero (e.g., `#8 Liv, #5 Talia, #11 Eli`); synced for Lineup Chemistry & Ask Gemini |

## Phone Setup (Add to Home Screen)

1. Open your pre-connected `?sheet=` link in Safari (iOS) or Chrome (Android).
2. Tap **Share → Add to Home Screen** (iOS) or **Menu → Add to Home screen** (Android).
3. Launch courtside like a regular app. The Service Worker caches the app shell and CSS so it opens and logs even if gym Wi-Fi drops, syncing once you reconnect.

## Repository Files

- `index.html` — Single-page Catchball stats tracker UI and application logic
- `styles.css` — Precompiled, minified Tailwind CSS + courtside styles (offline-ready)
- `manifest.json`, `sw.js`, `icon.svg`, `bostonet-logo.png` — PWA manifest, offline Service Worker, SVG icon/favicon, and transparent BostoNet logo
- `Code.gs` — Standalone copy of the generic Google Apps Script backend
- `AGENTS.md` — Project scoring rules and privacy invariants

## Updating the App

Commit changes to the `main` branch (or merge a PR). GitHub Pages automatically redeploys in 1 to 2 minutes.
