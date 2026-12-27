# Catchball Match Stats Tracker — Project Rules

## Architecture & Privacy
- Single-page static app (`index.html`) hosted on GitHub Pages, backed by Google Sheets + Apps Script (`Code.gs`).
- Keep this repository 100% generic. NEVER hardcode any specific team name, player roster, match schedule, or private Apps Script `/exec` URL into `index.html`, `Code.gs`, or docs.
- Keep the blank Template Sheet fork link (`https://docs.google.com/spreadsheets/d/1RuL_cenB_ef1X4IGZ9VgNDGABuTCX3dfdO6ycMI7KtU/copy`) in both the **Connect Your Google Sheet** onboarding modal and **Setup & Export**.
- Google Sheets sync: `doGet` loads Roster, Matches, and Match Log. `doPost` handles `replace_match`, `append`, `save_roster`, and `save_match`. Send `POST` requests with `Content-Type: text/plain;charset=utf-8` and keep the automatic `no-cors` fallback (handles Apps Script 302 CORS redirects on GitHub Pages).
- Never wipe or overwrite existing `Match Log` rows during schema or UI migrations.

## Live Logging Layout
- **Player Card (3 rows):**
  - Row 1 (Points Won, green): `Ctr +1`, `Line +1`, `Kill Blk +1`, `Ace +1`
  - Row 2 (Neutral): `Ctr ✗`, `Line ✗`, `Into Blk`, `Soft Blk`, `Ineff. Blk`
  - Row 3 (Points Lost, red): `Bad Srv`, `Unf. Err`, `Bad Pass`, `No Cov`, `Touch Out`
- **Team Strip:**
  - Green: `Opp Error +1`
  - Red/Amber: `Pt Conceded -1`, `Bad Pass -1`, `No Cov -1`, `Touch Out -1`
- **Court & Sets:** 3-set match tracking (`Set 1–3`) with an interactive 2x3 court (`Z1–Z6`) and clockwise rotation (`2 -> 1 -> 6 -> 5 -> 4 -> 3 -> 2`).

## Stat & Scoring Rules (Do Not Break)
- **Into Block (`Attack / Blocked`):** Track standalone. Exclude from `Spikes S/F`, `Kill %`, `Center %`, and `Line %` (must NOT count as a Fail and must NOT double-count as `Pt Conceded`). Include in `Total Attacks` and `Attack Share %`.
- **Serve Outcomes:**
  - `Ace +1` (`Serve / Ace`) awards `+1` Our Point.
  - Legacy `Serve / Success` rows must stay neutral (`0` pts) and never retroactively score.
  - `Bad Srv -1` unconditionally adds `+1` to Opponent Points across scoreboard, Set/Match totals, Rotation Summary (`Bad Serve` column), and Season Trends. Never gate it behind a toggle.
- **Blocks:** `Kill Block` (`+1` Our Point), `Soft Block` (`0` pts), `Ineffective Block` (`0` pts).
- **No Coverage (`No Cov -1`):** Keep BOTH per-player `No Cov` (Row 3) AND Team `No Cov -1` (Team strip, plus `Plot No Cov` on mini-court and clickable `Zone` cells in Play-by-Play). All open the lightweight **No-Coverage Court Drop Picker** modal (with 1-tap `Quick Log (Skip Map)` fallback) so coaches can tap where the ball fell on the 2×3 court (`Front Z4·Z3·Z2` vs. `Back Z5·Z6·Z1`), automatically correlating the active covering player (and seam neighbor) and saving `Front/Back Z# (x,y)` in `Zone / Placement` (col `I`). Both unconditionally add `+1` to Opponent Points. Keep the `No Cov` column in `Player Summary` (app, CSV/TSV exports, and Sheets) and the **No-Coverage Court Drop Map** in **Trends & Review**.
- **Touch Out (`Touch Out -1`):** Point lost when a player touches/deflects an opponent ball that goes out of bounds (`Stat Type: Touch Out`, `Outcome: Point Lost`). Available on both per-player Row 3 and the Team strip; unconditionally adds `+1` Opponent Point, tracks its own `Touch Out` column in `Player Summary`, `Rotation Summary`, CSV/TSV exports, Trends, and AI Prompt, and deducts `-1` from Player Net Impact.
- **Player Net Impact formula:**
  `Attack Pts + Kill Blk + Aces - Bad Srv - Unf. Err - Bad Pass - No Cov - Touch Out`
- **Substitutions, Libero & Game-Day Bench:** Swapping a bench player onto the court logs `Stat Type: Substitution`, `Zone: Z1-Z6`, `Outcome: In: #X Name / Out: #Y Name`, `0` pts. Updates the `Subs: N` pill in Log and the `SUB` count in Coach Talking Points. `Undo Last` must cleanly swap the players back on court. Players marked as **Libero (`L`)** may only enter Back-Row zones (`Z5`, `Z6`, `Z1`) via paired `Libero In` / `Libero Out`, and automatically swap back out when rotating into Front Row (`Z4`, `Z3`, `Z2`), with `Undo Last` atomically restoring both rotation and Libero swaps. Per-match `absentPlayers` filters out players not attending a game from the active Bench grid while keeping them toggleable via **Game-Day Bench** (Log/Court).
- **Serve Runs, Receive Stuck & Side-Out Auto-Rotate:** Losing a point switches from Serving to Receiving; winning a point while Receiving (side-out) switches back to Serving and auto-rotates clockwise (`R1 -> R2 ... -> R1`, with `Undo Last` restoring the prior rotation). Live `Streak: N` (green, while Serving) counts consecutive points won on that single server's serve (side-out starts the new server at `0`), ignoring `Substitution` rows and neutral stats. Live `Stuck: N` (red, while Receiving) counts consecutive points lost while already Receiving without getting the ball back. `Best Run` (per player), `Serve Run` & `Rec Stuck` (per rotation), and **Longest Receive Drought** (Trends) are derived dynamically from ordered `Match Log` events (never write extra streak rows).
- **Front/Back Lineup Chemistry & AI Prompt (`Match Log` cols `K:L`):** Every logged rally snapshots active `Front Row (Z4·Z3·Z2)` and `Back Row (Z5·Z6·Z1)` (before Side-Out Auto-Rotate, capturing active Liberos & subs) and syncs them as optional columns `K:L` in `Match Log` (keeping all `A:J` formulas untouched and auto-shifting any legacy legend in `L:N` before writing). **Trends & Review** computes Front-Row Offense and Back-Row Defense chemistry (`Pairs (2)` / `Full Line (3)`) and provides a zero-API-key **Copy for AI** prompt builder.

## Pre-Push Checks
- Verify JS syntax (no errors on inline script parsing).
- Scan `index.html` and `Code.gs` to confirm zero personal data, team rosters, or private URLs.
- Sanity-check scoring/totals math for `Bad Srv -1` (`+1` Opp), per-player + Team `No Cov -1` (`+1` Opp, `-1` Net Impact for player), `Into Blk` (excluded from Fail/Kill %, included in Attack Share %), `Substitution` (`0` pts, does not break serve streak), and `Best Run` streak resets.
- Keep `README.md` in sync whenever buttons, formulas, or `Match Log` columns change.
