# Catchball Video Stats Analyzer

AI-powered Catchball (Mamanet / Newcomb / BostoNet Catchball) video analyzer and **Video Room** built with React, Vite, Express, `ffmpeg-static`, Firebase Auth, Firestore, Cloud Storage, and Vertex AI Gemini.

## Features
- **YouTube (Public / Unlisted), Google Photos Picker & Local Upload:** Paste any Public or Unlisted YouTube link (with optional **Set Start / Set End `MM:SS`** slicing to analyze a single set inside a full-match video, zero upload/storage required), stream directly from Google Photos, or upload local clips.
- **Full-Coverage 3-FPS Overlapping Segments:** Measures exact video duration and analyzes overlapping 45-second windows at 3 FPS + High Resolution with Two-Track Catchball logging:
  - **Track A:** Logs every over-the-net attack throw by our team (`Success` kill, `Fail` dug/in-play, `Blocked`) for accurate **Attack Conversion (`Kills / Tagged Attacks %`)**.
  - **Track B:** Logs every point-ending event (`Attack`, `Block`, `Serve`, `Opponent Error`, `Unforced Error`, `Bad Pass`, `No Coverage` with `(x, y)` `Z1–Z6` drop coordinates, `Touch Out`, `Point Conceded`, and honest `Unknown`).
- **Video Room & 6-Tab Visual Stats Dashboard:** `Statistics` (`Points`, `Metrics` conversion donut, `Serve`, `Positions Z1–Z6`, `Players`, `Lineups`), `Offense`, `Defense`, `All Rallies`, `▶ Review Unknowns`, clickable clip playlists, and WhatsApp-ready **Share Card (PNG)** export.
- **Rally Clip Studio:** Permanent embedded **YouTube IFrame Player** (with timestamped `youtu.be/<id>?t=...` link sharing) for YouTube jobs, or inline HTTP 206 streaming + automatic browser-safe H.264 clip fallback and standalone MP4 clip cutter for uploaded/Google Photos videos — complete with slow-mo (`0.5x` / `0.75x` / `1x`), start/end looping, **4-FPS single-rally re-classification**, and **`+ AI-Classify Missed Point Here`**.
- **Validate vs. Manual Tagging:** Load a manually-tagged set directly from your connected Catchball Google Sheet (or paste TSV/upload CSV/JSON) to benchmark Score, Points Recall, Attack Attempts Recall (Kills vs. Dug/In-Play vs. Blocked), and per-player attribution.
- **Direct 12-Column Google Sheet Sync:** Push reviewed match logs straight into the Catchball Match Stats Tracker Google Sheet (`A5:L`).

## Setup & Local Run
1. Copy `firebase-applet-config.example.json` to `firebase-applet-config.json` and fill in your Firebase project settings.
2. Install dependencies and build:
   ```bash
   bun install
   bun run build
   ```
3. Set environment variables and start the server:
   ```bash
   export GOOGLE_CLOUD_PROJECT="your-gcp-project-id"
   export VERTEX_LOCATION="global"
   export TEMP_VIDEO_BUCKET="your-temp-gcs-bucket"
   node server.js
   ```

## Testing & Roadmap
- **Tier 1 (Unit Tests):** Run `npm test` (`node --test tests/*.test.js`) to verify timestamp parsing, 100% overlapping window coverage, attack-preserving deduplication, deterministic rotations, retry backoff, and gap detection.
- **Tier 2 & Upcoming TODOs:** See [TODO.md](./TODO.md) for the **Golden-Clip AI Regression Eval** plan and roadmap.
