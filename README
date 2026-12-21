# Catchball Match Stats Tracker

A generic, mobile-friendly, single-file courtside web app for tracking Catchball match statistics per player, per rotation, per set, and across the season. Any team can connect their own Google Sheet to load rosters, match schedules, and logged stats dynamically - zero hardcoded player data or script URLs live in this repository.

**Live App:** https://wrdana.github.io/catchballstats/

## Features

- **Generic & Multi-Team Ready:** Opens with a clean **Connect Your Google Sheet** onboarding screen (or **Start Offline / Local Mode**). Store your team's roster, match schedule, and stats in your own Google Sheet and share a pre-connected link using `?sheet=<encoded_exec_url>` without committing private URLs to GitHub.
- **Two-Way Google Sheets Sync:**
  - **Load (`doGet`):** Automatically pulls `Roster`, `Matches`, and saved `Match Log` events right from your sheet when opened or when tapping **Refresh from Sheet**.
  - **Save (`doPost`):** Writes match events (`replace_match` by `Date` + `Match / Opponent` to prevent duplicates), plus **Save Roster to Sheet** and debounced **Auto-Sync** (~2 seconds after each tap).
- **Roster & Quick Subs:** Displays jersey number and name across all views, with inline editing and a Bulk Paste Roster box. Keeps the 6 on-court players pinned at the top of the logger with one-tap subs from the bench.
- **3-Set Tracking & Rotating Court Lineup:** Set starting lineups for Set 1, Set 2, and Set 3 on an interactive 2x3 court diagram (Z1-Z6). Rotating clockwise (`2 -> 1 -> 6 -> 5 -> 4 -> 3 -> 2`) automatically shifts players on court and highlights Position 1 as the Server.
- **Official Score Verification:** Displays each match's official reference scores (loaded from your `Matches` tab) next to your live Logged vs. Official totals, turning green on an exact match.
- **Attack Placement & Efficiency:**
  - Logs `Center ✓`, `Center ✗`, `Line ✓`, `Line ✗`, and `Into Block` (`Blk'd`).
  - `Spikes S/F`, `Kill %`, `Center %`, and `Line %` count **Center and Line S/F only** - `Into Block` is tracked standalone and does not count as a failed attack or double-count as `Pt Conceded`.
  - `Attack Share %` counts **every** attack attempt (including `Into Block`) divided by team total attacks.
- **3-Outcome Blocks:** Tracks `Kill Block` (+1 Our Point, +1 Net Impact), `Soft Block` (0 pts, controlled touch), and `Ineffective Block` (0 pts). Legacy `Block / Success` and `Block / Fail` rows remain supported.
- **Serves & Breakdown Errors:** Tracks `Serve S/F`, `Unforced Error`, `Bad Pass` (per player or team), `No Coverage` (team breakdown), `Opponent Error`, and `Point Conceded`, plus **Undo Last**.
- **Net Impact:** Calculated as `Attack Pts + Kill Blocks - Unf. Err - Serve F - Bad Pass`.
- **Trends & Review Dashboard:** Built for team huddles with a **Present / Huddle View** toggle, print support, `Current Match` vs. `Full Season` scope, Set 1-3 comparison, inline SVG charts (Rotation R1-R6 differential and match-by-match season trends with 3-match rolling average), Player Deep Dive (with offense-share bars), and auto-computed coach talking points.
- **Offline-First Storage & Backups:** Auto-saves locally in the browser (with a safe in-memory fallback if storage is blocked), supports full Season JSON export/import, and provides 1-to-1 Google Sheet CSV/TSV exports.

## Quick Setup (Connect Your Own Google Sheet)

1. Create or copy a companion Google Sheet containing these tabs:
   - **`Roster`** (columns: `Player #`, `Player Name`, `Team`, `Active`)
   - **`Matches`** (columns: `Date`, `Time`, `Opponent`, `Tier`, `S1 Us`, `S1 Opp`, `S2 Us`, `S2 Opp`, `S3 Us`, `S3 Opp`, `Result Note`)
   - **`Match Log`** (columns `A:J`, starting at row 5)
   - Formula summary tabs: **`Player Summary`**, **`Rotation Summary`**, and **`Season Trends`**
2. Open the Google Sheet and go to **Extensions -> Apps Script**.
3. Open the app, click **Copy Code.gs** inside **Connect Your Google Sheet** (or **Setup & Export**), paste it into `Code.gs` (replacing any starter text), and click **Save**.
4. Click **Deploy -> New deployment**, choose type **Web app**, set **Execute as: Me** and **Who has access: Anyone**, click **Deploy**, and authorize access.
5. Copy the generated `/exec` Web App URL and paste it into the app's **Connect Your Google Sheet** modal, then click **Connect & Load**.

### Shareable Team Link

Bookmark or share your team's pre-connected URL so players/coaches land straight in your sheet without pasting anything:

