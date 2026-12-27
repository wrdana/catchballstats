import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

import Busboy from 'busboy';
import express from 'express';
import ffmpegPath from 'ffmpeg-static';
import { Storage } from '@google-cloud/storage';
import { GoogleGenAI, Type } from '@google/genai';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const firebaseConfigPath = path.join(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8'));

const PROJECT_ID = process.env.GOOGLE_CLOUD_PROJECT || firebaseConfig.projectId;
const VERTEX_LOCATION = process.env.VERTEX_LOCATION || 'global';
const TEMP_BUCKET = process.env.TEMP_VIDEO_BUCKET || `catchball-video-tmp-${PROJECT_ID}`;
const DATABASE_ID = firebaseConfig.firestoreDatabaseId || 'catchball-video-db';
const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
const CLIP_SIGNING_SECRET =
  process.env.CLIP_SIGNING_SECRET ||
  crypto.createHash('sha256').update(`${PROJECT_ID}|${TEMP_BUCKET}|catchball-clip-v1`).digest('hex');

const adminApp = getApps().length ? getApps()[0] : initializeApp({ projectId: PROJECT_ID });
const adminAuth = getAuth(adminApp);
const db = getFirestore(adminApp, DATABASE_ID);
const storage = new Storage({ projectId: PROJECT_ID });
const genai = new GoogleGenAI({ vertexai: true, project: PROJECT_ID, location: VERTEX_LOCATION });

const DEFAULT_MODEL = 'gemini-3.8-flash';
const ALLOWED_MODELS = new Set(['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
const ALLOWED_STAT_TYPES = new Set([
  'Attack',
  'Block',
  'Serve',
  'Unforced Error',
  'Bad Pass',
  'No Coverage',
  'Touch Out',
  'Opponent Error',
  'Point Conceded',
  'Unknown',
  'Substitution'
]);
const PHOTOS_API_BASE = 'https://photospicker.googleapis.com/v1';

const app = express();
app.use(express.json({ limit: '4mb' }));

// ---------- Media Signing & FFmpeg Helpers ----------
function signMediaToken(uid, jobId, expMs) {
  return crypto
    .createHmac('sha256', CLIP_SIGNING_SECRET)
    .update(`${uid}|${jobId}|${expMs}`)
    .digest('hex')
    .slice(0, 32);
}

function verifyMediaToken(uid, jobId, expMs, sig) {
  const exp = Number(expMs);
  if (!uid || !jobId || !Number.isFinite(exp) || Date.now() > exp || !sig) return false;
  const expected = signMediaToken(uid, jobId, exp);
  const a = Buffer.from(String(sig));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function buildInternalVideoUrl(uid, jobId) {
  const exp = Date.now() + 2 * 60 * 60 * 1000;
  const sig = signMediaToken(uid, jobId, exp);
  return `http://127.0.0.1:${PORT}/api/jobs/${encodeURIComponent(jobId)}/video?uid=${encodeURIComponent(uid)}&exp=${exp}&sig=${sig}`;
}

async function assertGcsVideoReady(objectPath) {
  const file = storage.bucket(TEMP_BUCKET).file(objectPath);
  const [exists] = await file.exists();
  if (!exists) {
    throw new Error('Temporary video copy is missing in storage. Please re-select or re-upload the video.');
  }
  const [meta] = await file.getMetadata();
  const size = Number(meta?.size || 0);
  if (!size || size < 1024) {
    throw new Error('Uploaded video file is empty or incomplete. Please re-select the video and try again.');
  }
  return { file, size, contentType: meta?.contentType || 'video/mp4' };
}

function probeVideoDurationFromUrl(localUrl) {
  return new Promise((resolve) => {
    if (!ffmpegPath) return resolve(0);
    const proc = spawn(ffmpegPath, ['-hide_banner', '-i', localUrl], {
      stdio: ['ignore', 'ignore', 'pipe']
    });
    let stderr = '';
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch {}
      resolve(0);
    }, 15000);
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > 32768) stderr = stderr.slice(-16384);
    });
    proc.on('close', () => {
      clearTimeout(timer);
      const m = stderr.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
      if (m) {
        const secs = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
        return resolve(Number.isFinite(secs) && secs > 0 ? secs : 0);
      }
      return resolve(0);
    });
    proc.on('error', () => {
      clearTimeout(timer);
      resolve(0);
    });
  });
}

// ---------- Helpers ----------
function isValidExecUrl(url) {
  return typeof url === 'string' && /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec(\?[^\s]*)?$/.test(url.trim());
}

function isValidPhotosBaseUrl(url) {
  return typeof url === 'string' && /^https:\/\/[a-z0-9.-]+\.googleusercontent\.com\//i.test(url.trim());
}

function getBearerToken(req) {
  const h = req.headers.authorization || '';
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : '';
}

async function requireAuth(req, res, next) {
  try {
    const idToken = getBearerToken(req);
    if (!idToken) return res.status(401).json({ error: 'Missing authentication token.' });
    const decoded = await adminAuth.verifyIdToken(idToken);
    req.user = {
      uid: decoded.uid,
      email: decoded.email || '',
      name: decoded.name || ''
    };
    return next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired sign-in session. Please sign in again.' });
  }
}

function isScoringOurPoint(ev) {
  if (!ev) return false;
  if (ev.statType === 'Attack' && (ev.outcome === 'Success' || ev.outcome === 'Point')) return true;
  if (ev.statType === 'Block' && (ev.outcome === 'Kill' || ev.outcome === 'Success')) return true;
  if (ev.statType === 'Serve' && ev.outcome === 'Ace') return true;
  if (ev.statType === 'Opponent Error') return true;
  if (ev.statType === 'Unknown' && ev.outcome === 'Our Point') return true;
  return false;
}

function isScoringOppPoint(ev) {
  if (!ev) return false;
  if (ev.statType === 'Point Conceded') return true;
  if (ev.statType === 'Unforced Error') return true;
  if (ev.statType === 'Serve' && ev.outcome === 'Fail') return true;
  if (ev.statType === 'Bad Pass') return true;
  if (ev.statType === 'No Coverage') return true;
  if (ev.statType === 'Touch Out') return true;
  if (ev.statType === 'Unknown' && ev.outcome === 'Opp Point') return true;
  return false;
}

function parseRosterText(rosterText) {
  const players = [];
  const seen = new Set();
  String(rosterText || '')
    .split(/\r?\n/)
    .forEach((rawLine) => {
      const line = rawLine.trim();
      if (!line) return;
      const m = line.match(/^#?(\d+[A-Za-z]?)\s*[-:,\t ]+\s*([^(\-|]+?)(?:\s*[-|(]\s*(.+?)\)?)?$/);
      if (m) {
        const num = m[1].trim();
        if (seen.has(num)) return;
        seen.add(num);
        players.push({
          number: num,
          name: m[2].trim(),
          hint: (m[3] || '').trim()
        });
      } else {
        const numOnly = line.match(/^#?(\d+[A-Za-z]?)$/);
        if (numOnly && !seen.has(numOnly[1])) {
          seen.add(numOnly[1]);
          players.push({ number: numOnly[1], name: '', hint: '' });
        }
      }
    });
  return players;
}

function formatRowPlayers(nums, rosterMap) {
  return nums
    .filter(Boolean)
    .map((n) => {
      const clean = String(n).replace(/^#/, '').trim();
      const name = rosterMap.get(clean) || '';
      return name ? `#${clean} ${name}` : `#${clean}`;
    })
    .join(', ');
}

const ZONE_CENTERS = {
  4: { x: 17, y: 25, row: 'Front' },
  3: { x: 50, y: 25, row: 'Front' },
  2: { x: 83, y: 25, row: 'Front' },
  5: { x: 17, y: 75, row: 'Back' },
  6: { x: 50, y: 75, row: 'Back' },
  1: { x: 83, y: 75, row: 'Back' }
};

function clampCoord(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function zoneInfoFromCoords(x, y) {
  const cx = clampCoord(x);
  const cy = clampCoord(y);
  if (cx === null || cy === null) return null;
  const isFront = cy < 50;
  const col = cx < 33.34 ? 0 : cx < 66.67 ? 1 : 2;
  const zoneNum = isFront ? [4, 3, 2][col] : [5, 6, 1][col];
  return {
    x: cx,
    y: cy,
    row: isFront ? 'Front' : 'Back',
    zoneNum,
    zoneLabel: `Z${zoneNum}`
  };
}

function parseNoCoverageZone(zoneStr) {
  const s = String(zoneStr || '').trim();
  if (!s) return null;
  const full = s.match(/^(Front|Back)\s+Z([1-6])\s*\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i);
  if (full) {
    const info = zoneInfoFromCoords(Number(full[3]), Number(full[4]));
    if (info) return info;
  }
  const zoneOnly = s.match(/(?:(Front|Back)\s+)?Z([1-6])/i);
  if (zoneOnly) {
    const z = Number(zoneOnly[2]);
    const c = ZONE_CENTERS[z];
    if (c) return { x: c.x, y: c.y, row: c.row, zoneNum: z, zoneLabel: `Z${z}` };
  }
  if (/^Front$/i.test(s)) return { x: 50, y: 25, row: 'Front', zoneNum: 3, zoneLabel: 'Z3' };
  if (/^Back$/i.test(s)) return { x: 50, y: 75, row: 'Back', zoneNum: 6, zoneLabel: 'Z6' };
  return null;
}

function parseRowTokens(str) {
  return String(str || '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((token) => {
      const m = token.match(/^#?(\d+[A-Za-z]?)\s*(.*)$/);
      return m ? { number: m[1].trim(), name: (m[2] || '').trim(), raw: token } : { number: '', name: token, raw: token };
    });
}

function correlateCoveragePlayer(zoneNum, frontRowStr, backRowStr) {
  const f = parseRowTokens(frontRowStr); // [Z4, Z3, Z2]
  const b = parseRowTokens(backRowStr);  // [Z5, Z6, Z1]
  const map = { 4: f[0], 3: f[1], 2: f[2], 5: b[0], 6: b[1], 1: b[2] };
  return map[Number(zoneNum)] || null;
}

function sanitizeEvents(rawEvents, meta, rosterList) {
  const rosterMap = new Map(rosterList.map((p) => [String(p.number), p.name || '']));
  const list = Array.isArray(rawEvents) ? rawEvents : [];
  const out = [];
  for (let i = 0; i < Math.min(list.length, 500); i++) {
    const r = list[i] || {};
    const statType = ALLOWED_STAT_TYPES.has(String(r.statType || '').trim())
      ? String(r.statType).trim()
      : 'Unknown';
    let player = String(r.player || 'Team').replace(/^#/, '').trim() || 'Team';
    if (statType === 'Opponent Error' || statType === 'Point Conceded' || statType === 'Unknown') {
      player = 'Team';
    }
    const frontRow = String(r.frontRow || '').trim().slice(0, 120);
    const backRow = String(r.backRow || '').trim().slice(0, 120);
    let zone = String(r.zone || '').trim().slice(0, 48);

    let dropX = null;
    let dropY = null;
    let coverageRow = '';
    let dropZone = '';
    let responsiblePlayer = '';
    let responsiblePlayerName = '';

    if (statType === 'No Coverage') {
      const fromCoords = zoneInfoFromCoords(r.dropX, r.dropY);
      const fromZone = parseNoCoverageZone(zone);
      const info = fromCoords || fromZone;
      if (info) {
        dropX = info.x;
        dropY = info.y;
        coverageRow = info.row;
        dropZone = info.zoneLabel;
        zone = `${info.row} ${info.zoneLabel} (${info.x},${info.y})`;
        const corr = correlateCoveragePlayer(info.zoneNum, frontRow, backRow);
        if (corr && corr.number) {
          responsiblePlayer = corr.number;
          responsiblePlayerName = corr.name || rosterMap.get(corr.number) || '';
          if (player === 'Team') {
            player = corr.number;
          }
        }
      } else if (r.coverageRow && /^(Front|Back)$/i.test(String(r.coverageRow).trim())) {
        coverageRow = /^front$/i.test(String(r.coverageRow).trim()) ? 'Front' : 'Back';
        const fallback = coverageRow === 'Front' ? ZONE_CENTERS[3] : ZONE_CENTERS[6];
        dropX = fallback.x;
        dropY = fallback.y;
        dropZone = coverageRow === 'Front' ? 'Z3' : 'Z6';
        zone = `${coverageRow} ${dropZone} (${dropX},${dropY})`;
      }
      if (!responsiblePlayer && player !== 'Team') {
        responsiblePlayer = player;
        responsiblePlayerName = String(r.playerName || '').trim() || rosterMap.get(player) || '';
      }
    }

    const playerName = player === 'Team' ? '' : (String(r.playerName || '').trim() || rosterMap.get(player) || '');
    let outcome = String(r.outcome || '').trim().slice(0, 80);
    if (!outcome) {
      if (statType === 'Opponent Error') outcome = 'Our Point';
      else if (statType === 'Point Conceded') outcome = 'Opp Point';
      else if (statType === 'Unknown') outcome = 'Our Point';
      else if (statType === 'Bad Pass' || statType === 'No Coverage' || statType === 'Touch Out') outcome = 'Point Lost';
      else if (statType === 'Unforced Error') outcome = 'Error';
      else outcome = 'Fail';
    }
    const confidence = ['high', 'medium', 'low'].includes(String(r.confidence || '').toLowerCase())
      ? String(r.confidence).toLowerCase()
      : (statType === 'Unknown' ? 'low' : 'medium');

    const tsSec = parseTimestampSec(r.timestamp);
    const rawStart = Number(r.clipStartSec ?? r.rallyStartSec);
    const rawEnd = Number(r.clipEndSec ?? r.rallyEndSec);
    const clipStartSec = Number.isFinite(rawStart) && rawStart >= 0
      ? Math.floor(rawStart)
      : Math.max(0, tsSec - 7);
    const clipEndSec = Number.isFinite(rawEnd) && rawEnd > clipStartSec
      ? Math.ceil(rawEnd)
      : Math.max(clipStartSec + 6, tsSec + 3);

    const cleanEv = {
      id: String(r.id || `v_${i + 1}`),
      timestamp: String(r.timestamp || '00:00').trim().slice(0, 16),
      clipStartSec,
      clipEndSec,
      date: meta.matchDate,
      match: meta.matchName,
      tier: meta.tier,
      set: Math.min(3, Math.max(1, Number(r.set) || meta.setNumber || 1)),
      rotation: Math.min(6, Math.max(1, Number(r.rotation) || meta.startingRotation || 1)),
      player,
      playerName,
      statType,
      zone,
      outcome,
      frontRow,
      backRow,
      confidence,
      note: String(r.note || '').trim().slice(0, 200)
    };
    if (dropX !== null && dropY !== null) {
      cleanEv.dropX = dropX;
      cleanEv.dropY = dropY;
      cleanEv.coverageRow = coverageRow;
      cleanEv.dropZone = dropZone;
      if (responsiblePlayer) {
        cleanEv.responsiblePlayer = responsiblePlayer;
        cleanEv.responsiblePlayerName = responsiblePlayerName;
      }
    }
    out.push(cleanEv);
  }
  return out;
}

function summarizeEvents(events) {
  let ourPts = 0;
  let oppPts = 0;
  let reviewCount = 0;
  let attackKills = 0;
  let attackAttempts = 0;
  let unknownCount = 0;
  for (const ev of events) {
    if (isScoringOurPoint(ev)) ourPts += 1;
    else if (isScoringOppPoint(ev)) oppPts += 1;
    if (ev.statType === 'Attack') {
      attackAttempts += 1;
      if (ev.outcome === 'Success' || ev.outcome === 'Point') attackKills += 1;
    }
    if (ev.statType === 'Unknown') unknownCount += 1;
    if (ev.confidence !== 'high' || ev.statType === 'Unknown') reviewCount += 1;
  }
  return {
    ourPts,
    oppPts,
    totalEvents: events.length,
    reviewCount,
    attackKills,
    attackAttempts,
    attackConversionPct: attackAttempts ? Math.round((attackKills / attackAttempts) * 100) : 0,
    unknownCount
  };
}

const ROTATION_RING = [2, 1, 6, 5, 4, 3];

function getActiveCourtMapForRotation(startingLineup, rotation) {
  const lu = startingLineup || {};
  const hasAny = [1, 2, 3, 4, 5, 6].some((z) => lu[z]);
  if (!hasAny) return null;
  const shift = ((Math.min(6, Math.max(1, Number(rotation) || 1)) - 1) % 6 + 6) % 6;
  const map = {};
  for (let i = 0; i < 6; i++) {
    const startZ = ROTATION_RING[i];
    const liveZ = ROTATION_RING[(i + shift) % 6];
    map[liveZ] = lu[startZ] ? String(lu[startZ]).replace(/^#/, '').trim() : '';
  }
  return map;
}

function applyDeterministicLineups(events, meta, rosterList) {
  const rosterMap = new Map(rosterList.map((p) => [String(p.number), p.name || '']));
  const hasStarting6 = [1, 2, 3, 4, 5, 6].some((z) => meta.startingLineup && meta.startingLineup[z]);
  if (!hasStarting6) return events;

  let curRot = Math.min(6, Math.max(1, Number(meta.startingRotation) || 1));
  let side = meta.startingServeSide === 'opp' ? 'opp' : 'us';

  return events.map((ev) => {
    const cm = getActiveCourtMapForRotation(meta.startingLineup, curRot);
    const frontRow = cm ? formatRowPlayers([cm[4], cm[3], cm[2]], rosterMap) : ev.frontRow;
    const backRow = cm ? formatRowPlayers([cm[5], cm[6], cm[1]], rosterMap) : ev.backRow;
    const updated = {
      ...ev,
      rotation: curRot,
      frontRow: frontRow || ev.frontRow,
      backRow: backRow || ev.backRow
    };

    if (updated.statType === 'No Coverage' && updated.dropZone && cm) {
      const zNum = Number(String(updated.dropZone).replace(/^Z/i, ''));
      const corrNum = cm[zNum];
      if (corrNum) {
        const corrName = rosterMap.get(corrNum) || '';
        updated.responsiblePlayer = corrNum;
        updated.responsiblePlayerName = corrName;
        if (!updated.player || updated.player === 'Team') {
          updated.player = corrNum;
          updated.playerName = corrName;
        }
      }
    }

    if (ev.statType !== 'Substitution') {
      if (isScoringOurPoint(updated)) {
        if (side === 'opp') {
          curRot = curRot >= 6 ? 1 : curRot + 1;
        }
        side = 'us';
      } else if (isScoringOppPoint(updated)) {
        side = 'opp';
      }
    }
    return updated;
  });
}

function formatMMSS(totalSec) {
  const s = Math.max(0, Math.round(Number(totalSec) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function parseTimestampSec(ts) {
  const m = String(ts || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return 0;
  return Number(m[1]) * 60 + Number(m[2]);
}

function buildCatchballPrompt(meta, rosterList, chunkState) {
  const rosterLines = rosterList.length
    ? rosterList.map((p) => `- #${p.number} ${p.name || '(no name)'}${p.hint ? ` [Visual cue: ${p.hint}]` : ''}`).join('\n')
    : '- (No roster provided; read visible jersey numbers or use "Team" when unreadable)';

  const rosterMap = new Map(rosterList.map((p) => [String(p.number), p.name || '']));
  const activeRot = chunkState?.rotation || meta.startingRotation || 1;
  const activeSide = chunkState?.serveSide || meta.startingServeSide || 'us';
  const activeMap = getActiveCourtMapForRotation(meta.startingLineup, activeRot);
  const lineupText = activeMap
    ? [
        `  Front Row (Z4 Left, Z3 Mid, Z2 Right): ${formatRowPlayers([activeMap[4], activeMap[3], activeMap[2]], rosterMap) || '(unset)'}`,
        `  Back Row  (Z5 Left, Z6 Mid, Z1 Right): ${formatRowPlayers([activeMap[5], activeMap[6], activeMap[1]], rosterMap) || '(unset)'}`,
        `  Active Server (Z1): ${activeMap[1] ? '#' + activeMap[1] + ' ' + (rosterMap.get(activeMap[1]) || '') : '(unset)'}`
      ].join('\n')
    : '  (Starting 6 not specified; identify players on our side by visible jersey numbers.)';

  const sideDesc = meta.ourSide === 'far'
    ? 'OUR TEAM is on the FAR side of the net (top half of the video frame, facing toward the camera).'
    : 'OUR TEAM is on the NEAR side of the net (bottom half of the video frame, closest to the camera).';
  const uniformDesc = [
    meta.ourJerseyColor ? `OUR TEAM wears: ${meta.ourJerseyColor}.` : '',
    meta.oppJerseyColor ? `OPPONENT wears: ${meta.oppJerseyColor}.` : ''
  ].filter(Boolean).join(' ');

  const windowNote = chunkState?.windowLabel
    ? `\n=== VIDEO SEGMENT (${chunkState.windowLabel}) ===\nYou are watching ONLY this 45-second slice of the match (${chunkState.windowLabel}, starting at ${formatMMSS(chunkState.startSec)}).
- Report EVERY timestamp and rallyStartSec / rallyEndSec in FULL VIDEO time (i.e., starting around ${Math.floor(chunkState.startSec)}s / ${formatMMSS(chunkState.startSec)}).
- CRITICAL COMPLETENESS RULE: In a normal 45-second Catchball segment, expect roughly 1 to 3 completed points AND 2 to 6 total attack throws by OUR team (both kills AND dug/in-play attacks!). Watch EVERY second from start to finish and log EVERY SINGLE over-the-net attack throw by OUR team PLUS every point ending! Only skip a rally's terminal point if it has NOT finished yet before ${formatMMSS(chunkState.endSec)}.`
    : '';

  const singleClipNote = chunkState?.isSingleClip
    ? `\n=== FOCUSED SINGLE-RALLY CLIP (${chunkState.windowLabel}) ===\nYou are inspecting ONE zoomed-in Catchball rally clip at 4 FPS for maximum precision.${chunkState.coachHint ? `\nCOACH FOCUS NOTE: ${chunkState.coachHint}` : ''}\nReturn the SINGLE most accurate terminal scoring event for this rally (with exact rallyStartSec, rallyEndSec, player #, statType, zone, outcome, No-Coverage coordinates if untouched floor drop, and a clear 1-sentence play breakdown in note).`
    : '';

  return `You are an expert Catchball (Mamanet / Newcomb / BostoNet Catchball) match statistician analyzing a real game video.

=== HOW CATCHBALL WORKS (READ CAREFULLY — DO NOT CONFUSE WITH VOLLEYBALL!) ===
1. CATCHING IS LEGAL: Catchball is played on a volleyball court with 6 players per side (Front Row Z4-Z3-Z2, Back Row Z5-Z6-Z1), EXCEPT players **CATCH** the ball cleanly with two hands, hold it briefly (up to ~1 second), pass/throw it up to 3 catches per side, and **THROW** it over the net (standing or jumping).
2. NEVER CALL A CATCH AN ERROR: A two-handed catch or brief hold is 100% legal! NEVER classify a normal catch as a volleyball "lift", "carry", or "Unforced Error".
3. TWO-TRACK LOGGING PROTOCOL (CRITICAL FOR ACCURATE STATS!):
   You MUST track TWO things in chronological order during every rally:
   - **TRACK A — EVERY OVER-THE-NET ATTACK THROW BY OUR TEAM (DO NOT SKIP NON-SCORING ATTACKS!):**
     Every single time a player on OUR team throws an attacking ball over the net (a jump-throw, hard downward throw, line throw, or targeted placement throw — NOT a serve):
     • If it scores on opponent's floor / causes an unreturned point -> \`Attack | Center or Line | Success\` (+1 pt).
     • If opponent catches/digs it and keeps the rally alive -> \`Attack | Center or Line | Fail\` (0 pts). **CRITICAL: Log EVERY one of these!** In Catchball, rallies frequently go back and forth 2 to 5 times, so a full set normally has **45 to 75 total tagged Attacks** for ~20–30 Attack kills (roughly **1.5× to 3× as many total Attack rows as kills**, ~35–55% attack conversion!). If you only log kills, attack conversion becomes fake 100% and statistics break!
     • If opponent blocks our throw at the net -> \`Attack | Blocked | Blocked\` (0 pts).
     • If our attack throw flies out of bounds or hits the net -> \`Unforced Error | "" | Error\` (+1 Opp pt).
   - **TRACK B — EVERY TERMINAL POINT ENDING (DO NOT MISS POINTS!):**
     A typical Catchball set goes to 21 or 25 points (~35 to 48 total points in a 15–20 minute video, ~1 point every 20–25 seconds). Every time a point ends, you will see one or more unmistakable cues:
     • The ball bounces on the floor inbounds (untouched drop = No Coverage, clean kill = Attack Success / Point Conceded, or fumbled catch = Bad Pass).
     • A serve or throw flies out of bounds past the endline/sideline, or hits the net/antenna and falls on the thrower's side.
     • A player touches/deflects an opponent's ball and it flies out of bounds (= Touch Out).
     • Players stop rallying, clap/high-five/huddle briefly, retrieve the ball, and a server walks back to Z1 to serve the next rally.
     • Whenever you see a new serve toss happen, that GUARANTEES the previous rally ended in a point — make sure you logged it!
4. IGNORE DEAD TIME between points (walking, ball retrieval, huddles, timeouts), and NEVER invent a rally if nobody served or played the ball.
5. NEVER guess wildly when a point's ending is blocked from camera view: use \`Unknown | "" | Our Point\` or \`Unknown | "" | Opp Point\` with \`confidence: "low"\` so the coach can review that clip in slow-mo!

=== CAMERA & TEAM IDENTIFICATION (EXTREMELY IMPORTANT) ===
- ${sideDesc}
- ${uniformDesc || 'Use the starting lineup and court side above to distinguish OUR TEAM from the OPPONENT.'}
- Libero Jersey #: ${meta.liberoNumber ? '#' + meta.liberoNumber + ' (Back Row Z5/Z6/Z1 only)' : 'None specified'}
- Coach Visual Hints: ${meta.visualHints || 'None'}
${windowNote}${singleClipNote}

=== MATCH CONTEXT ===
- Match / Opponent: ${meta.matchName} | Date: ${meta.matchDate} | Tier: ${meta.tier} | Set: ${meta.setNumber}
- Reference Rotation: R${activeRot} | Reference Possession: ${activeSide === 'opp' ? 'Receiving (Opponent serves)' : 'Serving (Our team serves)'}

=== OUR TEAM ROSTER (PICK ONLY FROM THESE JERSEY NUMBERS OR "Team") ===
${rosterLines}

=== REFERENCE COURT LINEUP ===
${lineupText}

=== EXACT CATCHBALL STAT TAXONOMY (DECISION TREE) ===
Log EVERY Track-A non-scoring attack by OUR team as it happens during a rally, AND log ONE Track-B terminal scoring event when the rally ends:

1. OUR TEAM WON THE POINT (+1 Our Point):
   - Attack | Center | Success   -> Our player threw the ball into the middle/center of opponent's court and it scored.
   - Attack | Line   | Success   -> Our player threw the ball down the left/right sideline or corner of opponent's court and it scored.
   - Block  | ""     | Kill      -> Our front-row blocker stopped/caught-blocked the opponent's throw at the net straight down for a point.
   - Serve  | ""     | Ace       -> Our serve landed on opponent's floor or directly caused a shanked point without a return.
   - Opponent Error | "" | Our Point -> player = "Team". Opponent missed their serve into net/out, threw out of bounds or into the net, dropped an easy catch on their side, or committed a fault.
   - Unknown        | "" | Our Point -> player = "Team", confidence = "low". Use ONLY when you can tell OUR team won the point (e.g. our team celebrates/serves next) but occlusion/camera angle hides HOW the point was won.

2. OPPONENT WON THE POINT (+1 Opponent Point):
   - Serve          | "" | Fail       -> Our server missed serve into the net or out of bounds.
   - Unforced Error | "" | Error      -> Our player threw into the net or out of bounds, touched the net, held too long, or committed a foot/line fault.
   - Touch Out      | "" | Point Lost -> Opponent threw the ball, our player touched/deflected it (at net or defense), and the ball went out of bounds.
   - Bad Pass       | "" | Point Lost -> Opponent threw a catchable ball, our player got hands on it and fumbled/dropped it or made an unrecoverable pass.
   - No Coverage    | "Front Z4 (x,y)" or "Back Z6 (x,y)" | Point Lost -> Opponent threw the ball into an open gap on OUR court and it dropped UNTOUCHED. ALWAYS provide coverageRow ("Front" or "Back"), dropX (0-100 left-to-right), dropY (0-100 net-to-baseline), and correlate player to the teammate covering that Z1-Z6 zone.
   - Point Conceded | "" | Opp Point  -> player = "Team". Opponent made a clean, unreturnable kill throw that beat our defense.
   - Unknown        | "" | Opp Point  -> player = "Team", confidence = "low". Use ONLY when opponent won the point but occlusion/camera angle hides HOW it ended.

3. NON-SCORING RALLY ACTIONS (0 points — MANDATORY FOR ATTACK CONVERSION %!):
   - Attack | Center | Fail    -> Our player threw an attack into the center of opponent's court, and opponent caught/dug it and kept the rally going!
   - Attack | Line   | Fail    -> Our player threw an attack toward the sideline/corner, and opponent caught/dug it and kept the rally going!
   - Attack | Blocked | Blocked -> Our throw was blocked at the net by opponent (keep 0 pts; if the block won the point for opponent, also log the terminal Point Conceded).
   - Block  | ""      | Soft    -> Our blocker gets a controlled touch keeping the ball alive.

=== NO-COVERAGE COURT COORDINATES (OUR SIDE OF THE NET) ===
- dropX: 0 (our left sideline) to 100 (our right sideline): 0-33 = Left (Z4/Z5), 34-66 = Middle (Z3/Z6), 67-100 = Right (Z2/Z1).
- dropY: 0 (net) to 100 (our back baseline): 0-49 = Front Row (Z4/Z3/Z2), 50-100 = Back Row (Z5/Z6/Z1).
- coverageRow: "Front" (dropY < 50) or "Back" (dropY >= 50).

=== RALLY CLIP TIMESTAMPS ===
For EVERY event, include:
- rallyStartSec: integer second when the serve toss for this rally started (full-video seconds).
- rallyEndSec: integer second ~2 seconds after the ball hit the floor/out/whistle (full-video seconds).
- timestamp: MM:SS of the exact moment this attack or point-ending play occurred (full-video time).

Be honest with confidence ("low" if jersey # is blurry or obscured; never invent a jersey # that is not on our roster).`;
}

const CATCHBALL_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    coachSummary: {
      type: Type.STRING,
      description: 'Concise 2-3 sentence summary of the segment/rally, score flow, and any camera angle caveats.'
    },
    events: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          timestamp: { type: Type.STRING, description: 'MM:SS timestamp in full video when this play or point ended' },
          rallyStartSec: { type: Type.INTEGER, description: 'Integer second in full video when this rally serve began' },
          rallyEndSec: { type: Type.INTEGER, description: 'Integer second in full video ~2s after this rally ended' },
          set: { type: Type.INTEGER, description: 'Set number 1-3' },
          rotation: { type: Type.INTEGER, description: 'Rotation 1-6' },
          player: { type: Type.STRING, description: 'Jersey number (digits only) or Team' },
          playerName: { type: Type.STRING, description: 'Player first name or empty string for Team' },
          statType: { type: Type.STRING, description: 'One of the exact Catchball Stat Types including Unknown' },
          zone: { type: Type.STRING, description: 'Center, Line, Blocked, Z1-Z6, Front/Back Z# (x,y) for No Coverage, or empty string' },
          outcome: { type: Type.STRING, description: 'Exact Catchball outcome value' },
          frontRow: { type: Type.STRING, description: 'Active Front Row Z4, Z3, Z2 players formatted as #num Name, ...' },
          backRow: { type: Type.STRING, description: 'Active Back Row Z5, Z6, Z1 players formatted as #num Name, ...' },
          coverageRow: { type: Type.STRING, description: 'For No Coverage only: Front or Back' },
          dropX: { type: Type.INTEGER, description: 'For No Coverage only: 0 (left sideline) to 100 (right sideline) on our court' },
          dropY: { type: Type.INTEGER, description: 'For No Coverage only: 0 (net) to 100 (baseline) on our court' },
          confidence: { type: Type.STRING, description: 'high, medium, or low' },
          note: { type: Type.STRING, description: 'Short play description for coach verification' }
        },
        required: ['timestamp', 'rallyStartSec', 'rallyEndSec', 'set', 'rotation', 'player', 'statType', 'zone', 'outcome', 'confidence']
      }
    }
  },
  required: ['coachSummary', 'events']
};

function parseMediaEndError(err) {
  const msg = String(err?.message || err || '');
  const m = msg.match(/end of the media\s*\(\s*([\d.]+)\s*s?\s*\)/i);
  if (m) {
    const val = Number(m[1]);
    return { isOffsetPastEnd: true, mediaEndSec: Number.isFinite(val) ? val : null };
  }
  if (/start_offset.*at or after|end_offset.*after|offset.*exceeds.*duration/i.test(msg)) {
    return { isOffsetPastEnd: true, mediaEndSec: null };
  }
  return { isOffsetPastEnd: false, mediaEndSec: null };
}

function buildOverlappingWindows(durationSec, windowSec = 45, overlapSec = 6, maxWindows = 45) {
  const dur = Math.floor(Number(durationSec) || 0);
  if (dur <= 0) return [];
  if (dur <= windowSec + 12) {
    return [{ startSec: 0, endSec: dur, isFinal: true }];
  }
  const step = Math.max(18, windowSec - overlapSec);
  const windows = [];
  for (let start = 0; start < dur - 4 && windows.length < maxWindows; start += step) {
    const end = Math.min(dur, start + windowSec);
    const isFinal = end >= dur - 3 || windows.length === maxWindows - 1;
    windows.push({ startSec: start, endSec: isFinal ? dur : end, isFinal });
    if (isFinal) break;
  }
  return windows;
}

function deduplicateWindowEvents(taggedEvents) {
  // taggedEvents: [{ ev, sec, edgeMargin }]
  const isScoring = (ev) => isScoringOurPoint(ev) || isScoringOppPoint(ev);
  const sorted = taggedEvents.slice().sort((a, b) => a.sec - b.sec);
  const kept = [];
  for (const item of sorted) {
    const itemScore = isScoring(item.ev);
    let dupIdx = -1;
    for (let j = kept.length - 1; j >= 0; j--) {
      const prev = kept[j];
      const dt = Math.abs(item.sec - prev.sec);
      if (dt > 6) break;
      const prevScore = isScoring(prev.ev);
      if (itemScore && prevScore) {
        const sameDir =
          (isScoringOurPoint(item.ev) && isScoringOurPoint(prev.ev)) ||
          (isScoringOppPoint(item.ev) && isScoringOppPoint(prev.ev)) ||
          dt <= 3;
        if (sameDir) {
          dupIdx = j;
          break;
        }
      } else if (
        !itemScore &&
        !prevScore &&
        dt <= 2 &&
        item.ev.statType === prev.ev.statType &&
        item.ev.outcome === prev.ev.outcome &&
        (String(item.ev.player) === String(prev.ev.player) || dt <= 1)
      ) {
        dupIdx = j;
        break;
      }
    }
    if (dupIdx >= 0) {
      if (item.edgeMargin > kept[dupIdx].edgeMargin) {
        kept[dupIdx] = item;
      }
      continue;
    }
    kept.push(item);
  }
  return kept.map((k) => k.ev);
}

async function runVertexVideoAnalysis({ gcsUri, mimeType, meta, rosterList, model, durationSec = 0, onProgress }) {
  const safeMime = mimeType || 'video/mp4';
  const useThinking = model === 'gemini-3.8-flash';
  let realDurationSec = Math.max(0, Number(durationSec) || 0);

  async function callVideoSegment(windowObj, fps, promptText, cfg) {
    const buildMeta = (w, includeEnd) => {
      if (!w) return { fps };
      const vm = { startOffset: `${Math.max(0, Math.floor(w.startSec))}s`, fps };
      if (includeEnd && !w.isFinal && Number.isFinite(w.endSec) && w.endSec > w.startSec) {
        vm.endOffset = `${Math.ceil(w.endSec)}s`;
      }
      return vm;
    };

    try {
      const resp = await genai.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: [
              { fileData: { fileUri: gcsUri, mimeType: safeMime }, videoMetadata: buildMeta(windowObj, true) },
              { text: promptText }
            ]
          }
        ],
        config: cfg
      });
      return { parsed: JSON.parse(resp.text || '{}'), reachedEnd: false, mediaEndSec: null };
    } catch (err) {
      const info = parseMediaEndError(err);
      if (!info.isOffsetPastEnd) throw err;
      if (windowObj && info.mediaEndSec !== null && windowObj.startSec >= info.mediaEndSec - 1) {
        return { parsed: null, reachedEnd: true, mediaEndSec: info.mediaEndSec };
      }
      if (windowObj && info.mediaEndSec === null && windowObj.startSec > 0) {
        return { parsed: null, reachedEnd: true, mediaEndSec: null };
      }
      const fallbackMeta = windowObj && (info.mediaEndSec === null || windowObj.startSec < info.mediaEndSec - 1)
        ? buildMeta({ ...windowObj, isFinal: true }, false)
        : { fps: 3 };
      const retryResp = await genai.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: [
              { fileData: { fileUri: gcsUri, mimeType: safeMime }, videoMetadata: fallbackMeta },
              { text: promptText }
            ]
          }
        ],
        config: cfg
      });
      return { parsed: JSON.parse(retryResp.text || '{}'), reachedEnd: true, mediaEndSec: info.mediaEndSec };
    }
  }

  const windows = buildOverlappingWindows(realDurationSec, 45, 6, 45);
  const taggedEvents = [];
  const summaries = [];

  if (windows.length <= 1) {
    const fps = 3;
    if (onProgress) {
      await onProgress(`Analyzing match video${realDurationSec ? ` (${formatMMSS(realDurationSec)})` : ''} at ${fps} FPS (full attack + point tracking)...`);
    }
    const prompt = buildCatchballPrompt(meta, rosterList, null);
    const cfg = {
      mediaResolution: 'MEDIA_RESOLUTION_HIGH',
      responseMimeType: 'application/json',
      responseSchema: CATCHBALL_RESPONSE_SCHEMA
    };
    if (useThinking) cfg.thinkingConfig = { thinkingLevel: 'MEDIUM' };
    const { parsed } = await callVideoSegment(null, fps, prompt, cfg);
    const evs = sanitizeEvents(parsed?.events, meta, rosterList);
    evs.forEach((ev) => taggedEvents.push({ ev, sec: parseTimestampSec(ev.timestamp), edgeMargin: 999 }));
    if (parsed?.coachSummary) summaries.push(String(parsed.coachSummary).trim());
  } else {
    // 100% Full-Coverage 45s Overlapping Sliding Windows at 3 FPS (CONCURRENCY = 4)
    const CONCURRENCY = 4;
    let completed = 0;
    const perWindowResults = new Array(windows.length);

    if (onProgress) {
      await onProgress(`Analyzing full match (${formatMMSS(realDurationSec)}) across ${windows.length} overlapping 45s segments at 3 FPS...`);
    }

    let nextIdx = 0;
    const worker = async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= windows.length) break;
        const w = windows[idx];
        const fps = 3;
        const prompt = buildCatchballPrompt(meta, rosterList, {
          startSec: w.startSec,
          endSec: w.endSec,
          windowLabel: `${formatMMSS(w.startSec)}–${formatMMSS(w.endSec)}`,
          rotation: meta.startingRotation || 1,
          serveSide: meta.startingServeSide || 'us',
          ourPts: 0,
          oppPts: 0
        });
        const cfg = {
          mediaResolution: 'MEDIA_RESOLUTION_HIGH',
          responseMimeType: 'application/json',
          responseSchema: CATCHBALL_RESPONSE_SCHEMA
        };
        if (useThinking) cfg.thinkingConfig = { thinkingLevel: 'MEDIUM' };

        try {
          const { parsed } = await callVideoSegment(w, fps, prompt, cfg);
          perWindowResults[idx] = { w, parsed };
        } catch (segErr) {
          console.warn(`Segment ${idx + 1}/${windows.length} (${w.startSec}-${w.endSec}s) failed:`, segErr?.message);
          perWindowResults[idx] = { w, parsed: null, error: segErr?.message };
        }
        completed += 1;
        if (onProgress) {
          await onProgress(`Analyzing full match (${formatMMSS(realDurationSec)}): ${completed}/${windows.length} segments complete (3 FPS)...`);
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, windows.length) }, () => worker()));

    let failedCount = 0;
    for (const res of perWindowResults) {
      if (!res || !res.parsed) {
        if (res?.error) failedCount += 1;
        continue;
      }
      const { w, parsed } = res;
      const chunkEvents = sanitizeEvents(parsed.events, meta, rosterList);
      for (const ce of chunkEvents) {
        let sec = parseTimestampSec(ce.timestamp);
        const span = Math.max(10, w.endSec - w.startSec);
        // Normalize if model returned segment-relative timestamps instead of full-video timestamps
        if (w.startSec >= 25 && sec < w.startSec - 4 && sec <= span + 6) {
          sec = w.startSec + sec;
          ce.timestamp = formatMMSS(sec);
          ce.clipStartSec = Math.max(0, Math.floor(w.startSec + (ce.clipStartSec || 0)));
          ce.clipEndSec = Math.ceil(w.startSec + (ce.clipEndSec || Math.min(span, sec - w.startSec + 3)));
        }
        if (realDurationSec > 0) {
          sec = Math.min(Math.floor(realDurationSec), Math.max(0, sec));
          ce.timestamp = formatMMSS(sec);
          ce.clipStartSec = Math.min(sec, Math.max(0, ce.clipStartSec));
          ce.clipEndSec = Math.min(Math.ceil(realDurationSec), Math.max(ce.clipStartSec + 4, ce.clipEndSec));
        }
        const edgeMargin = Math.min(sec - w.startSec, w.endSec - sec);
        taggedEvents.push({ ev: ce, sec, edgeMargin });
      }
      if (parsed.coachSummary) summaries.push(String(parsed.coachSummary).trim());
    }

    if (failedCount === windows.length && taggedEvents.length === 0) {
      const firstErr = perWindowResults.find((r) => r?.error)?.error || 'All video segments failed analysis.';
      throw new Error(firstErr);
    }
  }

  const deduped = deduplicateWindowEvents(taggedEvents);
  const sanitized = sanitizeEvents(deduped, meta, rosterList);
  const events = applyDeterministicLineups(sanitized, meta, rosterList);
  const coachSummary = summaries.slice(-2).join(' ').slice(0, 1800) || `Extracted ${events.length} rallies across ${formatMMSS(realDurationSec || 0)}.`;
  return { events, coachSummary, durationSec: realDurationSec };
}

async function reclassifySingleRallyClip({ gcsUri, mimeType, meta, rosterList, startSec, endSec, rotation, serveSide, coachHint }) {
  const safeMime = mimeType || 'video/mp4';
  const s = Math.max(0, Math.floor(Number(startSec) || 0));
  const e = Math.max(s + 4, Math.min(s + 30, Math.ceil(Number(endSec) || (s + 12))));
  const prompt = buildCatchballPrompt(meta, rosterList, {
    startSec: s,
    endSec: e,
    windowLabel: `${formatMMSS(s)}–${formatMMSS(e)}`,
    rotation: rotation || meta.startingRotation || 1,
    serveSide: serveSide || meta.startingServeSide || 'us',
    isSingleClip: true,
    coachHint: String(coachHint || '').trim().slice(0, 400)
  });

  const resp = await genai.models.generateContent({
    model: 'gemini-3.8-flash',
    contents: [
      {
        role: 'user',
        parts: [
          {
            fileData: { fileUri: gcsUri, mimeType: safeMime },
            videoMetadata: { startOffset: `${s}s`, endOffset: `${e}s`, fps: 4 }
          },
          { text: prompt }
        ]
      }
    ],
    config: {
      mediaResolution: 'MEDIA_RESOLUTION_HIGH',
      thinkingConfig: { thinkingLevel: 'HIGH' },
      responseMimeType: 'application/json',
      responseSchema: CATCHBALL_RESPONSE_SCHEMA
    }
  });
  const parsed = JSON.parse(resp.text || '{}');
  const events = sanitizeEvents(parsed.events, meta, rosterList);
  for (const ce of events) {
    let sec = parseTimestampSec(ce.timestamp);
    if (s >= 15 && sec < s - 3 && sec <= (e - s) + 4) {
      sec = s + sec;
      ce.timestamp = formatMMSS(sec);
    }
    ce.clipStartSec = s;
    ce.clipEndSec = e;
    ce.rotation = rotation || ce.rotation || 1;
  }
  return { event: events[0] || null, events, coachSummary: String(parsed.coachSummary || '').trim() };
}

// ---------- Routes ----------
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

function getPhotosToken(req) {
  return String(req.headers['x-photos-access-token'] || req.body?.photosToken || '').trim();
}

// 1. Google Photos Picker API proxy (uses short-lived bearer token in X-Photos-Access-Token header)
app.post('/api/photos/sessions', requireAuth, async (req, res) => {
  const photosToken = getPhotosToken(req);
  if (!photosToken) {
    return res.status(400).json({ error: 'Missing Google Photos access token. Authorize Google Photos first.' });
  }
  try {
    const resp = await fetch(`${PHOTOS_API_BASE}/sessions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${photosToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        pickingConfig: { maxItemCount: '3' }
      })
    });
    const text = await resp.text();
    let data = {};
    try { data = JSON.parse(text); } catch {}
    if (!resp.ok) {
      const msg = data?.error?.message || text || `HTTP ${resp.status}`;
      return res.status(resp.status === 401 || resp.status === 403 ? resp.status : 502).json({ error: `Google Photos Picker error: ${msg}` });
    }
    return res.json({
      id: data.id,
      pickerUri: data.pickerUri,
      pollingConfig: data.pollingConfig || null,
      expireTime: data.expireTime || null
    });
  } catch (err) {
    return res.status(502).json({ error: err?.message || 'Failed to start Google Photos Picker session.' });
  }
});

app.get('/api/photos/sessions/:sessionId', requireAuth, async (req, res) => {
  const photosToken = getPhotosToken(req);
  const sessionId = String(req.params.sessionId || '').trim();
  if (!photosToken || !sessionId) {
    return res.status(400).json({ error: 'Missing session ID or Google Photos token.' });
  }
  try {
    const sessResp = await fetch(`${PHOTOS_API_BASE}/sessions/${encodeURIComponent(sessionId)}`, {
      headers: { Authorization: `Bearer ${photosToken}` }
    });
    const sessText = await sessResp.text();
    let sessData = {};
    try { sessData = JSON.parse(sessText); } catch {}
    if (!sessResp.ok) {
      return res.status(sessResp.status === 401 ? 401 : 502).json({
        error: sessData?.error?.message || `Picker session check failed (${sessResp.status})`
      });
    }
    if (!sessData.mediaItemsSet) {
      return res.json({
        mediaItemsSet: false,
        pollingConfig: sessData.pollingConfig || null,
        items: []
      });
    }

    const listResp = await fetch(
      `${PHOTOS_API_BASE}/mediaItems?sessionId=${encodeURIComponent(sessionId)}&pageSize=25`,
      { headers: { Authorization: `Bearer ${photosToken}` } }
    );
    const listText = await listResp.text();
    let listData = {};
    try { listData = JSON.parse(listText); } catch {}
    if (!listResp.ok) {
      return res.status(listResp.status === 401 ? 401 : 502).json({
        error: listData?.error?.message || `Failed to list picked items (${listResp.status})`
      });
    }

    const items = (Array.isArray(listData.mediaItems) ? listData.mediaItems : []).map((it) => {
      const mf = it.mediaFile || {};
      const meta = mf.mediaFileMetadata || {};
      const vMeta = meta.videoMetadata || {};
      const mimeType = String(mf.mimeType || '');
      const isVideo = it.type === 'VIDEO' || mimeType.startsWith('video/');
      return {
        id: it.id,
        type: it.type || (isVideo ? 'VIDEO' : 'PHOTO'),
        isVideo,
        filename: mf.filename || `match_video_${it.id || 'clip'}.mp4`,
        mimeType: mimeType || 'video/mp4',
        baseUrl: mf.baseUrl || '',
        width: meta.width || null,
        height: meta.height || null,
        fps: vMeta.fps || null,
        processingStatus: vMeta.processingStatus || 'READY',
        createTime: it.createTime || ''
      };
    });

    return res.json({
      mediaItemsSet: true,
      items
    });
  } catch (err) {
    return res.status(502).json({ error: err?.message || 'Failed to poll Google Photos Picker session.' });
  }
});

app.delete('/api/photos/sessions/:sessionId', requireAuth, async (req, res) => {
  const photosToken = getPhotosToken(req);
  const sessionId = String(req.params.sessionId || '').trim();
  if (!photosToken || !sessionId) return res.json({ ok: true });
  try {
    await fetch(`${PHOTOS_API_BASE}/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${photosToken}` }
    });
  } catch {}
  return res.json({ ok: true });
});

// 2. Load Roster & Matches from existing Catchball Google Sheet Apps Script URL
app.post('/api/sheet/load', requireAuth, async (req, res) => {
  const execUrl = String(req.body?.execUrl || '').trim();
  if (!isValidExecUrl(execUrl)) {
    return res.status(400).json({ error: 'Enter a valid Google Apps Script Web App URL (https://script.google.com/macros/s/.../exec).' });
  }
  try {
    const sep = execUrl.includes('?') ? '&' : '?';
    const resp = await fetch(`${execUrl}${sep}action=load`, { method: 'GET', redirect: 'follow' });
    const text = await resp.text();
    let data = null;
    try { data = JSON.parse(text); } catch {}
    if (!resp.ok || !data || data.ok === false) {
      return res.status(502).json({ error: data?.error || `Sheet responded with HTTP ${resp.status}. Verify Web App access is set to Anyone.` });
    }
    return res.json({
      ok: true,
      teamName: data.teamName || '',
      sheetTitle: data.sheetTitle || '',
      roster: Array.isArray(data.roster) ? data.roster : [],
      matches: Array.isArray(data.matches) ? data.matches : []
    });
  } catch (err) {
    return res.status(502).json({ error: err?.message || 'Could not reach your Google Sheet Web App URL.' });
  }
});

// 3. Analyze video picked from Google Photos (server-to-server -> GCS -> Vertex AI Gemini -> auto-delete GCS)
app.post('/api/jobs/analyze-photos', requireAuth, async (req, res) => {
  const photosToken = getPhotosToken(req);
  const body = req.body || {};
  const mediaItem = body.mediaItem || {};
  const baseUrl = String(mediaItem.baseUrl || '').trim();
  if (!photosToken) {
    return res.status(401).json({ error: 'Missing Google Photos token. Please authorize Google Photos again.' });
  }
  if (!isValidPhotosBaseUrl(baseUrl)) {
    return res.status(400).json({ error: 'Invalid Google Photos video URL.' });
  }

  const jobId = `job_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();
  const model = ALLOWED_MODELS.has(body.model) ? body.model : DEFAULT_MODEL;
  const meta = {
    matchName: String(body.matchName || 'vs. Opponent').trim().slice(0, 120),
    matchDate: String(body.matchDate || now.slice(0, 10)).trim().slice(0, 32),
    tier: String(body.tier || 'Gold').trim().slice(0, 32),
    setNumber: Math.min(3, Math.max(1, Number(body.setNumber) || 1)),
    startingRotation: Math.min(6, Math.max(1, Number(body.startingRotation) || 1)),
    startingServeSide: body.startingServeSide === 'opp' ? 'opp' : 'us',
    startingLineup: body.startingLineup && typeof body.startingLineup === 'object' ? body.startingLineup : {},
    liberoNumber: String(body.liberoNumber || '').replace(/^#/, '').trim().slice(0, 16),
    ourSide: body.ourSide === 'far' ? 'far' : 'near',
    ourJerseyColor: String(body.ourJerseyColor || '').trim().slice(0, 60),
    oppJerseyColor: String(body.oppJerseyColor || '').trim().slice(0, 60),
    visualHints: String(body.visualHints || '').trim().slice(0, 1500)
  };
  const rosterList = parseRosterText(body.rosterText);
  const videoFilename = String(mediaItem.filename || 'match_video.mp4').slice(0, 240);
  const mimeType = String(mediaItem.mimeType || 'video/mp4').startsWith('video/')
    ? String(mediaItem.mimeType)
    : 'video/mp4';
  const objectPath = `tmp/${req.user.uid}/${jobId}.mp4`;
  const gcsUri = `gs://${TEMP_BUCKET}/${objectPath}`;
  const jobRef = db.collection('videoJobs').doc(jobId);
  let uploadedToGcs = false;
  let succeeded = false;

  try {
    await jobRef.set({
      ownerId: req.user.uid,
      status: 'downloading',
      sourceType: 'photos',
      mimeType,
      tempObjectPath: '',
      progressMessage: 'Streaming match video from Google Photos...',
      analysisConfig: {
        startingRotation: meta.startingRotation,
        startingServeSide: meta.startingServeSide,
        startingLineup: meta.startingLineup,
        liberoNumber: meta.liberoNumber,
        ourSide: meta.ourSide,
        ourJerseyColor: meta.ourJerseyColor,
        oppJerseyColor: meta.oppJerseyColor,
        visualHints: meta.visualHints,
        rosterText: String(body.rosterText || '').slice(0, 4000)
      },
      matchName: meta.matchName,
      matchDate: meta.matchDate,
      tier: meta.tier,
      setNumber: meta.setNumber,
      videoFilename,
      model,
      coachSummary: '',
      errorMessage: '',
      events: [],
      summary: { ourPts: 0, oppPts: 0, totalEvents: 0, reviewCount: 0 },
      syncedAt: '',
      createdAt: now,
      updatedAt: now
    });

    // Stream video server-to-server from Google Photos (=dv) into temporary GCS bucket
    const downloadResp = await fetch(`${baseUrl}=dv`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${photosToken}` },
      redirect: 'follow'
    });
    if (!downloadResp.ok || !downloadResp.body) {
      throw new Error(`Google Photos video download failed (HTTP ${downloadResp.status}). Make sure the video finished processing in Google Photos.`);
    }

    const gcsFile = storage.bucket(TEMP_BUCKET).file(objectPath);
    const writeStream = gcsFile.createWriteStream({
      resumable: true,
      contentType: mimeType
    });
    await pipeline(Readable.fromWeb(downloadResp.body), writeStream);
    await assertGcsVideoReady(objectPath);
    uploadedToGcs = true;

    await jobRef.update({
      status: 'analyzing',
      tempObjectPath: objectPath,
      progressMessage: 'Measuring video duration and preparing full-coverage segments...',
      updatedAt: new Date().toISOString()
    });

    const probedDurationSec = await probeVideoDurationFromUrl(buildInternalVideoUrl(req.user.uid, jobId));

    const { events, coachSummary, durationSec } = await runVertexVideoAnalysis({
      gcsUri,
      mimeType,
      meta,
      rosterList,
      model,
      durationSec: probedDurationSec,
      onProgress: (msg) =>
        jobRef.update({ progressMessage: String(msg || ''), updatedAt: new Date().toISOString() }).catch(() => {})
    });
    const summary = summarizeEvents(events);
    const doneAt = new Date().toISOString();

    succeeded = true;
    await jobRef.update({
      status: 'ready',
      tempObjectPath: objectPath,
      videoDurationSec: Math.round(durationSec || probedDurationSec || 0),
      progressMessage: '',
      errorMessage: '',
      coachSummary,
      events,
      summary,
      updatedAt: doneAt
    });

    // Clean up Photos Picker session if provided
    if (body.sessionId) {
      fetch(`${PHOTOS_API_BASE}/sessions/${encodeURIComponent(String(body.sessionId))}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${photosToken}` }
      }).catch(() => {});
    }

    return res.json({ ok: true, jobId, status: 'ready', summary, coachSummary, events, videoDurationSec: Math.round(durationSec || probedDurationSec || 0) });
  } catch (err) {
    const errMsg = String(err?.message || err || 'Video analysis failed.').slice(0, 900);
    await jobRef.set(
      {
        ownerId: req.user.uid,
        status: 'failed',
        tempObjectPath: uploadedToGcs ? objectPath : '',
        progressMessage: '',
        errorMessage: errMsg,
        updatedAt: new Date().toISOString()
      },
      { merge: true }
    ).catch(() => {});
    return res.status(500).json({ error: errMsg, jobId, canRetryCached: uploadedToGcs });
  } finally {
    // Delete immediately only on incomplete/aborted upload; retain valid videos up to 24h (bucket auto-delete lifecycle) for rally clip playback, cutting, 4-FPS re-check, and instant Retry
    if (!uploadedToGcs) {
      storage.bucket(TEMP_BUCKET).file(objectPath).delete({ ignoreNotFound: true }).catch(() => {});
    }
  }
});

// 4. Optional Direct Clip Upload Fallback (streams straight to temp GCS -> Vertex AI -> retained 24h for clip playback & auto-deleted by bucket lifecycle)
app.post('/api/jobs/upload-analyze', requireAuth, async (req, res) => {
  const jobId = `job_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();
  const objectPath = `tmp/${req.user.uid}/${jobId}.mp4`;
  const gcsUri = `gs://${TEMP_BUCKET}/${objectPath}`;
  const jobRef = db.collection('videoJobs').doc(jobId);

  const fields = {};
  let videoFilename = 'uploaded_clip.mp4';
  let mimeType = 'video/mp4';
  let fileUploadPromise = null;
  let uploadedToGcs = false;
  let succeeded = false;

  try {
    await new Promise((resolve, reject) => {
      const busboy = Busboy({ headers: req.headers, limits: { files: 1, fileSize: 1024 * 1024 * 1024 } });
      busboy.on('field', (name, val) => {
        fields[name] = val;
      });
      busboy.on('file', (_fieldname, fileStream, info) => {
        videoFilename = String(info?.filename || 'uploaded_clip.mp4').slice(0, 240);
        mimeType = String(info?.mimeType || 'video/mp4').startsWith('video/')
          ? String(info.mimeType)
          : 'video/mp4';
        const gcsFile = storage.bucket(TEMP_BUCKET).file(objectPath);
        const ws = gcsFile.createWriteStream({ resumable: true, contentType: mimeType });
        fileUploadPromise = pipeline(fileStream, ws);
      });
      busboy.on('error', reject);
      busboy.on('finish', resolve);
      req.pipe(busboy);
    });

    if (!fileUploadPromise) {
      return res.status(400).json({ error: 'No video file uploaded.' });
    }
    await fileUploadPromise;
    await assertGcsVideoReady(objectPath);
    uploadedToGcs = true;

    let startingLineup = {};
    try { startingLineup = JSON.parse(fields.startingLineup || '{}'); } catch {}
    const model = ALLOWED_MODELS.has(fields.model) ? fields.model : DEFAULT_MODEL;
    const meta = {
      matchName: String(fields.matchName || 'vs. Opponent').trim().slice(0, 120),
      matchDate: String(fields.matchDate || now.slice(0, 10)).trim().slice(0, 32),
      tier: String(fields.tier || 'Gold').trim().slice(0, 32),
      setNumber: Math.min(3, Math.max(1, Number(fields.setNumber) || 1)),
      startingRotation: Math.min(6, Math.max(1, Number(fields.startingRotation) || 1)),
      startingServeSide: fields.startingServeSide === 'opp' ? 'opp' : 'us',
      startingLineup,
      liberoNumber: String(fields.liberoNumber || '').replace(/^#/, '').trim().slice(0, 16),
      ourSide: fields.ourSide === 'far' ? 'far' : 'near',
      ourJerseyColor: String(fields.ourJerseyColor || '').trim().slice(0, 60),
      oppJerseyColor: String(fields.oppJerseyColor || '').trim().slice(0, 60),
      visualHints: String(fields.visualHints || '').trim().slice(0, 1500)
    };
    const rosterList = parseRosterText(fields.rosterText);

    await jobRef.set({
      ownerId: req.user.uid,
      status: 'analyzing',
      sourceType: 'upload',
      mimeType,
      tempObjectPath: objectPath,
      progressMessage: 'Measuring video duration and preparing full-coverage segments...',
      analysisConfig: {
        startingRotation: meta.startingRotation,
        startingServeSide: meta.startingServeSide,
        startingLineup: meta.startingLineup,
        liberoNumber: meta.liberoNumber,
        ourSide: meta.ourSide,
        ourJerseyColor: meta.ourJerseyColor,
        oppJerseyColor: meta.oppJerseyColor,
        visualHints: meta.visualHints,
        rosterText: String(fields.rosterText || '').slice(0, 4000)
      },
      matchName: meta.matchName,
      matchDate: meta.matchDate,
      tier: meta.tier,
      setNumber: meta.setNumber,
      videoFilename,
      model,
      coachSummary: '',
      errorMessage: '',
      events: [],
      summary: { ourPts: 0, oppPts: 0, totalEvents: 0, reviewCount: 0 },
      syncedAt: '',
      createdAt: now,
      updatedAt: now
    });

    const probedDurationSec = await probeVideoDurationFromUrl(buildInternalVideoUrl(req.user.uid, jobId));

    const { events, coachSummary, durationSec } = await runVertexVideoAnalysis({
      gcsUri,
      mimeType,
      meta,
      rosterList,
      model,
      durationSec: probedDurationSec,
      onProgress: (msg) =>
        jobRef.update({ progressMessage: String(msg || ''), updatedAt: new Date().toISOString() }).catch(() => {})
    });
    const summary = summarizeEvents(events);
    succeeded = true;
    await jobRef.update({
      status: 'ready',
      tempObjectPath: objectPath,
      videoDurationSec: Math.round(durationSec || probedDurationSec || 0),
      progressMessage: '',
      errorMessage: '',
      coachSummary,
      events,
      summary,
      updatedAt: new Date().toISOString()
    });
    return res.json({ ok: true, jobId, status: 'ready', summary, coachSummary, events, videoDurationSec: Math.round(durationSec || probedDurationSec || 0) });
  } catch (err) {
    const errMsg = String(err?.message || err || 'Video upload analysis failed.').slice(0, 900);
    await jobRef.set(
      {
        ownerId: req.user.uid,
        status: 'failed',
        tempObjectPath: uploadedToGcs ? objectPath : '',
        progressMessage: '',
        errorMessage: errMsg,
        updatedAt: new Date().toISOString()
      },
      { merge: true }
    ).catch(() => {});
    return res.status(500).json({ error: errMsg, jobId, canRetryCached: uploadedToGcs });
  } finally {
    if (!uploadedToGcs) {
      storage.bucket(TEMP_BUCKET).file(objectPath).delete({ ignoreNotFound: true }).catch(() => {});
    }
  }
});

// 4b. Retry or Re-Analyze an Analysis Job (reuses cached temp GCS video when still available, or re-streams from Google Photos)
app.post('/api/jobs/:jobId/retry', requireAuth, async (req, res) => {
  const jobId = String(req.params.jobId || '').trim();
  const jobRef = db.collection('videoJobs').doc(jobId);
  const body = req.body || {};
  let objectPath = '';
  let uploadedToGcs = false;
  let succeeded = false;

  try {
    const snap = await jobRef.get();
    if (!snap.exists) return res.status(404).json({ error: 'Analysis job not found.' });
    const job = snap.data();
    if (job.ownerId !== req.user.uid) return res.status(403).json({ error: 'Not authorized.' });

    const savedCfg = job.analysisConfig && typeof job.analysisConfig === 'object' ? job.analysisConfig : {};
    const model = ALLOWED_MODELS.has(body.model)
      ? body.model
      : (ALLOWED_MODELS.has(job.model) ? job.model : DEFAULT_MODEL);
    const rosterText = typeof body.rosterText === 'string' && body.rosterText.trim()
      ? body.rosterText
      : String(savedCfg.rosterText || '');
    const rosterList = parseRosterText(rosterText);
    const meta = {
      matchName: String(body.matchName || job.matchName || 'vs. Opponent').trim().slice(0, 120),
      matchDate: String(body.matchDate || job.matchDate || new Date().toISOString().slice(0, 10)).trim().slice(0, 32),
      tier: String(body.tier || job.tier || 'Gold').trim().slice(0, 32),
      setNumber: Math.min(3, Math.max(1, Number(body.setNumber || job.setNumber) || 1)),
      startingRotation: Math.min(6, Math.max(1, Number(body.startingRotation || savedCfg.startingRotation) || 1)),
      startingServeSide: (body.startingServeSide || savedCfg.startingServeSide) === 'opp' ? 'opp' : 'us',
      startingLineup: body.startingLineup && typeof body.startingLineup === 'object'
        ? body.startingLineup
        : (savedCfg.startingLineup || {}),
      liberoNumber: String(body.liberoNumber ?? savedCfg.liberoNumber ?? '').replace(/^#/, '').trim().slice(0, 16),
      ourSide: (body.ourSide || savedCfg.ourSide) === 'far' ? 'far' : 'near',
      ourJerseyColor: String(body.ourJerseyColor ?? savedCfg.ourJerseyColor ?? '').trim().slice(0, 60),
      oppJerseyColor: String(body.oppJerseyColor ?? savedCfg.oppJerseyColor ?? '').trim().slice(0, 60),
      visualHints: String(body.visualHints ?? savedCfg.visualHints ?? '').trim().slice(0, 1500)
    };
    const mimeType = String(job.mimeType || body.mediaItem?.mimeType || 'video/mp4').startsWith('video/')
      ? String(job.mimeType || body.mediaItem?.mimeType || 'video/mp4')
      : 'video/mp4';

    objectPath = String(job.tempObjectPath || '').trim();
    let hasCachedVideo = false;
    if (objectPath && objectPath.startsWith(`tmp/${req.user.uid}/`)) {
      try {
        await assertGcsVideoReady(objectPath);
        hasCachedVideo = true;
      } catch {
        hasCachedVideo = false;
      }
    }

    if (!hasCachedVideo) {
      const photosToken = getPhotosToken(req);
      const baseUrl = String(body.mediaItem?.baseUrl || '').trim();
      if (!photosToken || !isValidPhotosBaseUrl(baseUrl)) {
        return res.status(410).json({
          code: 'VIDEO_EXPIRED',
          error: 'Temporary video copy is no longer cached. Re-select the video from Google Photos or Local Clip to retry.'
        });
      }
      objectPath = `tmp/${req.user.uid}/${jobId}.mp4`;
      await jobRef.update({
        status: 'downloading',
        model,
        progressMessage: 'Re-streaming match video from Google Photos...',
        errorMessage: '',
        updatedAt: new Date().toISOString()
      });
      const downloadResp = await fetch(`${baseUrl}=dv`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${photosToken}` },
        redirect: 'follow'
      });
      if (!downloadResp.ok || !downloadResp.body) {
        throw new Error(`Google Photos video download failed (HTTP ${downloadResp.status}).`);
      }
      const ws = storage.bucket(TEMP_BUCKET).file(objectPath).createWriteStream({
        resumable: true,
        contentType: mimeType
      });
      await pipeline(Readable.fromWeb(downloadResp.body), ws);
      await assertGcsVideoReady(objectPath);
      uploadedToGcs = true;
    } else {
      uploadedToGcs = true;
    }

    await jobRef.update({
      status: 'analyzing',
      model,
      tempObjectPath: objectPath,
      progressMessage: 'Measuring video duration and preparing full-coverage segments...',
      errorMessage: '',
      analysisConfig: {
        startingRotation: meta.startingRotation,
        startingServeSide: meta.startingServeSide,
        startingLineup: meta.startingLineup,
        liberoNumber: meta.liberoNumber,
        ourSide: meta.ourSide,
        ourJerseyColor: meta.ourJerseyColor,
        oppJerseyColor: meta.oppJerseyColor,
        visualHints: meta.visualHints,
        rosterText: rosterText.slice(0, 4000)
      },
      updatedAt: new Date().toISOString()
    });

    const probedDurationSec = await probeVideoDurationFromUrl(buildInternalVideoUrl(req.user.uid, jobId));
    const gcsUri = `gs://${TEMP_BUCKET}/${objectPath}`;
    const { events, coachSummary, durationSec } = await runVertexVideoAnalysis({
      gcsUri,
      mimeType,
      meta,
      rosterList,
      model,
      durationSec: probedDurationSec,
      onProgress: (msg) =>
        jobRef.update({ progressMessage: String(msg || ''), updatedAt: new Date().toISOString() }).catch(() => {})
    });
    const summary = summarizeEvents(events);
    succeeded = true;

    await jobRef.update({
      status: 'ready',
      model,
      tempObjectPath: objectPath,
      videoDurationSec: Math.round(durationSec || probedDurationSec || 0),
      progressMessage: '',
      errorMessage: '',
      coachSummary,
      events,
      summary,
      updatedAt: new Date().toISOString()
    });
    return res.json({ ok: true, jobId, status: 'ready', summary, coachSummary, events, videoDurationSec: Math.round(durationSec || probedDurationSec || 0) });
  } catch (err) {
    const errMsg = String(err?.message || err || 'Retry analysis failed.').slice(0, 900);
    await jobRef.set(
      {
        status: 'failed',
        tempObjectPath: uploadedToGcs ? objectPath : '',
        progressMessage: '',
        errorMessage: errMsg,
        updatedAt: new Date().toISOString()
      },
      { merge: true }
    ).catch(() => {});
    return res.status(500).json({ error: errMsg, jobId });
  } finally {
    if (objectPath && !uploadedToGcs) {
      storage.bucket(TEMP_BUCKET).file(objectPath).delete({ ignoreNotFound: true }).catch(() => {});
    }
  }
});

// 4c. Get Signed Short-Lived Media & Clip URLs for Rally Playback / Cutting
app.get('/api/jobs/:jobId/media-token', requireAuth, async (req, res) => {
  try {
    const jobId = String(req.params.jobId || '').trim();
    const snap = await db.collection('videoJobs').doc(jobId).get();
    if (!snap.exists) return res.status(404).json({ error: 'Analysis job not found.' });
    const job = snap.data();
    if (job.ownerId !== req.user.uid) return res.status(403).json({ error: 'Not authorized.' });

    const objectPath = String(job.tempObjectPath || '').trim();
    if (!objectPath || !objectPath.startsWith(`tmp/${req.user.uid}/`)) {
      return res.json({ available: false, durationSec: Number(job.videoDurationSec) || 0 });
    }
    const [exists] = await storage.bucket(TEMP_BUCKET).file(objectPath).exists();
    if (!exists) {
      return res.json({ available: false, durationSec: Number(job.videoDurationSec) || 0 });
    }
    const exp = Date.now() + 2 * 60 * 60 * 1000;
    const sig = signMediaToken(req.user.uid, jobId, exp);
    const qs = `uid=${encodeURIComponent(req.user.uid)}&exp=${exp}&sig=${sig}`;
    return res.json({
      available: true,
      durationSec: Number(job.videoDurationSec) || 0,
      videoUrl: `/api/jobs/${encodeURIComponent(jobId)}/video?${qs}`,
      clipBaseUrl: `/api/jobs/${encodeURIComponent(jobId)}/clip?${qs}`,
      expiresAt: new Date(exp).toISOString()
    });
  } catch (err) {
    return res.status(500).json({ error: err?.message || 'Could not generate clip playback link.' });
  }
});

// 4d. HTTP 206 Range-Streaming Video Endpoint (capped to 4 MiB chunks for Cloud Run 32 MiB proxy compatibility)
async function handleVideoStream(req, res) {
  try {
    const jobId = String(req.params.jobId || '').trim();
    const uid = String(req.query.uid || '').trim();
    const exp = String(req.query.exp || '').trim();
    const sig = String(req.query.sig || '').trim();
    if (!verifyMediaToken(uid, jobId, exp, sig)) {
      return res.status(403).json({ error: 'Invalid or expired video link.' });
    }
    const snap = await db.collection('videoJobs').doc(jobId).get();
    if (!snap.exists) return res.status(404).json({ error: 'Job not found.' });
    const job = snap.data();
    if (job.ownerId !== uid) return res.status(403).json({ error: 'Not authorized.' });

    const objectPath = String(job.tempObjectPath || '').trim();
    if (!objectPath || !objectPath.startsWith(`tmp/${uid}/`)) {
      return res.status(404).json({ error: 'Temporary video has expired.' });
    }
    const { file, size, contentType } = await assertGcsVideoReady(objectPath);
    const resolvedType = contentType && contentType.startsWith('video/') ? contentType : (job.mimeType || 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=1800');
    res.setHeader('Content-Type', resolvedType);

    if (req.method === 'HEAD') {
      res.setHeader('Content-Length', size);
      return res.status(200).end();
    }

    const isLoopback = req.ip === '127.0.0.1' || req.ip === '::1' || req.ip === '::ffff:127.0.0.1';
    const MAX_CHUNK = isLoopback ? 32 * 1024 * 1024 : 4 * 1024 * 1024;
    const range = req.headers.range;

    if (range) {
      const m = String(range).match(/bytes=(\d*)-(\d*)/);
      if (!m) return res.status(416).end();
      let start;
      let requestedEnd;
      if (m[1] === '' && m[2] !== '') {
        // Suffix range: last N bytes (used by MP4 players to read trailing moov atom)
        const suffixLen = Math.max(1, Number(m[2]));
        start = Math.max(0, size - suffixLen);
        requestedEnd = size - 1;
      } else {
        start = m[1] === '' ? 0 : Math.max(0, Number(m[1]));
        requestedEnd = m[2] === '' ? size - 1 : Math.min(size - 1, Number(m[2]));
      }
      if (start >= size || requestedEnd < start) {
        res.setHeader('Content-Range', `bytes */${size}`);
        return res.status(416).end();
      }
      const end = Math.min(requestedEnd, start + MAX_CHUNK - 1);
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
      res.setHeader('Content-Length', end - start + 1);
      const rs = file.createReadStream({ start, end });
      res.on('close', () => { try { rs.destroy(); } catch {} });
      rs.on('error', () => { if (!res.headersSent) res.status(500).end(); else res.end(); });
      return rs.pipe(res);
    }

    // No Range header: cap large videos to 206 partial chunk so Cloud Run never rejects >32 MiB responses
    if (size > MAX_CHUNK) {
      const end = MAX_CHUNK - 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes 0-${end}/${size}`);
      res.setHeader('Content-Length', end + 1);
      const rs = file.createReadStream({ start: 0, end });
      res.on('close', () => { try { rs.destroy(); } catch {} });
      rs.on('error', () => { if (!res.headersSent) res.status(500).end(); else res.end(); });
      return rs.pipe(res);
    }

    res.status(200);
    res.setHeader('Content-Length', size);
    const rs = file.createReadStream();
    res.on('close', () => { try { rs.destroy(); } catch {} });
    rs.on('error', () => { if (!res.headersSent) res.status(500).end(); else res.end(); });
    return rs.pipe(res);
  } catch (err) {
    if (!res.headersSent) return res.status(404).json({ error: err?.message || 'Video unavailable.' });
    return res.end();
  }
}
app.head('/api/jobs/:jobId/video', handleVideoStream);
app.get('/api/jobs/:jobId/video', handleVideoStream);

// 4e. Cut Standalone Rally MP4 Clip via ffmpeg-static (supports fast stream copy & browser-safe H.264 compat mode)
app.get('/api/jobs/:jobId/clip', async (req, res) => {
  try {
    const jobId = String(req.params.jobId || '').trim();
    const uid = String(req.query.uid || '').trim();
    const exp = String(req.query.exp || '').trim();
    const sig = String(req.query.sig || '').trim();
    if (!verifyMediaToken(uid, jobId, exp, sig)) {
      return res.status(403).json({ error: 'Invalid or expired clip link.' });
    }
    const start = Math.max(0, Number(req.query.start) || 0);
    const rawEnd = Number(req.query.end) || (start + 12);
    const duration = Math.max(2, Math.min(45, rawEnd - start));
    const download = req.query.download === '1' || req.query.download === 'true';
    const compat = req.query.compat === '1' || req.query.compat === 'true';

    if (!ffmpegPath) {
      return res.status(500).json({ error: 'Video cutter binary unavailable.' });
    }

    const internalUrl = buildInternalVideoUrl(uid, jobId);
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Cache-Control', 'private, max-age=1800');
    if (download) {
      const safeName = `catchball_rally_${formatMMSS(start).replace(':', 'm')}s.mp4`;
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    }

    const ffArgs = compat
      ? [
          '-hide_banner',
          '-loglevel', 'error',
          '-ss', String(start),
          '-i', internalUrl,
          '-t', String(duration),
          '-c:v', 'libx264',
          '-preset', 'ultrafast',
          '-crf', '24',
          '-pix_fmt', 'yuv420p',
          '-vf', 'scale=trunc(min(iw\\,1280)/2)*2:-2',
          '-c:a', 'aac',
          '-b:a', '96k',
          '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
          '-f', 'mp4',
          'pipe:1'
        ]
      : [
          '-hide_banner',
          '-loglevel', 'error',
          '-ss', String(start),
          '-i', internalUrl,
          '-t', String(duration),
          '-c', 'copy',
          '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
          '-f', 'mp4',
          'pipe:1'
        ];
    const proc = spawn(ffmpegPath, ffArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    req.on('close', () => {
      try { proc.kill('SIGKILL'); } catch {}
    });
    proc.stdout.pipe(res);
    proc.on('error', () => {
      if (!res.headersSent) res.status(500).json({ error: 'Failed to cut rally clip.' });
      else res.end();
    });
  } catch (err) {
    if (!res.headersSent) return res.status(500).json({ error: err?.message || 'Clip cut failed.' });
    return res.end();
  }
});

// 4f. Re-Classify a Single Cut Rally Clip at 4 FPS + High Thinking (or AI-classify a missed rally)
app.post('/api/jobs/:jobId/reclassify-clip', requireAuth, async (req, res) => {
  try {
    const jobId = String(req.params.jobId || '').trim();
    const snap = await db.collection('videoJobs').doc(jobId).get();
    if (!snap.exists) return res.status(404).json({ error: 'Analysis job not found.' });
    const job = snap.data();
    if (job.ownerId !== req.user.uid) return res.status(403).json({ error: 'Not authorized.' });

    const objectPath = String(job.tempObjectPath || '').trim();
    if (!objectPath || !objectPath.startsWith(`tmp/${req.user.uid}/`)) {
      return res.status(410).json({ error: 'Temporary video copy is no longer cached (24h limit).' });
    }
    await assertGcsVideoReady(objectPath);

    const body = req.body || {};
    const savedCfg = job.analysisConfig && typeof job.analysisConfig === 'object' ? job.analysisConfig : {};
    const rosterText = typeof body.rosterText === 'string' && body.rosterText.trim()
      ? body.rosterText
      : String(savedCfg.rosterText || '');
    const rosterList = parseRosterText(rosterText);
    const meta = {
      matchName: job.matchName || 'vs. Opponent',
      matchDate: job.matchDate || new Date().toISOString().slice(0, 10),
      tier: job.tier || 'Gold',
      setNumber: Number(job.setNumber) || 1,
      startingRotation: Number(savedCfg.startingRotation) || 1,
      startingServeSide: savedCfg.startingServeSide === 'opp' ? 'opp' : 'us',
      startingLineup: savedCfg.startingLineup || {},
      liberoNumber: String(savedCfg.liberoNumber || ''),
      ourSide: savedCfg.ourSide === 'far' ? 'far' : 'near',
      ourJerseyColor: String(savedCfg.ourJerseyColor || ''),
      oppJerseyColor: String(savedCfg.oppJerseyColor || ''),
      visualHints: String(savedCfg.visualHints || '')
    };

    const gcsUri = `gs://${TEMP_BUCKET}/${objectPath}`;
    const result = await reclassifySingleRallyClip({
      gcsUri,
      mimeType: job.mimeType || 'video/mp4',
      meta,
      rosterList,
      startSec: Number(body.startSec) || 0,
      endSec: Number(body.endSec) || ((Number(body.startSec) || 0) + 12),
      rotation: Number(body.rotation) || meta.startingRotation,
      serveSide: body.serveSide === 'opp' ? 'opp' : 'us',
      coachHint: String(body.coachHint || '')
    });
    return res.json({ ok: true, ...result });
  } catch (err) {
    return res.status(500).json({ error: err?.message || 'Failed to re-classify clip.' });
  }
});

// 5. Save Coach Edits to a Job's Events (server-owned videoJobs collection)
app.patch('/api/jobs/:jobId', requireAuth, async (req, res) => {
  try {
    const jobId = String(req.params.jobId || '').trim();
    const jobRef = db.collection('videoJobs').doc(jobId);
    const snap = await jobRef.get();
    if (!snap.exists) return res.status(404).json({ error: 'Analysis job not found.' });
    const existing = snap.data();
    if (existing.ownerId !== req.user.uid) return res.status(403).json({ error: 'Not authorized.' });

    const rosterList = parseRosterText(req.body?.rosterText || '');
    const meta = {
      matchName: String(req.body?.matchName || existing.matchName || 'vs. Opponent').trim().slice(0, 120),
      matchDate: String(req.body?.matchDate || existing.matchDate || new Date().toISOString().slice(0, 10)).trim().slice(0, 32),
      tier: String(req.body?.tier || existing.tier || 'Gold').trim().slice(0, 32),
      setNumber: Math.min(3, Math.max(1, Number(existing.setNumber) || 1)),
      startingRotation: 1
    };
    const events = sanitizeEvents(req.body?.events, meta, rosterList);
    const summary = summarizeEvents(events);

    await jobRef.update({
      matchName: meta.matchName,
      matchDate: meta.matchDate,
      tier: meta.tier,
      events,
      summary,
      updatedAt: new Date().toISOString()
    });
    return res.json({ ok: true, events, summary });
  } catch (err) {
    return res.status(500).json({ error: err?.message || 'Failed to save edits.' });
  }
});

// 6. Delete a Job (and any retained temporary video)
app.delete('/api/jobs/:jobId', requireAuth, async (req, res) => {
  try {
    const jobId = String(req.params.jobId || '').trim();
    const jobRef = db.collection('videoJobs').doc(jobId);
    const snap = await jobRef.get();
    if (!snap.exists) return res.status(404).json({ error: 'Analysis job not found.' });
    const data = snap.data();
    if (data.ownerId !== req.user.uid) return res.status(403).json({ error: 'Not authorized.' });
    if (data.tempObjectPath && String(data.tempObjectPath).startsWith(`tmp/${req.user.uid}/`)) {
      storage.bucket(TEMP_BUCKET).file(String(data.tempObjectPath)).delete({ ignoreNotFound: true }).catch(() => {});
    }
    await jobRef.delete();
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: err?.message || 'Failed to delete job.' });
  }
});

// 7. Push Reviewed 12-Column Match Log to Catchball Google Sheet Apps Script
app.post('/api/jobs/:jobId/sync-sheet', requireAuth, async (req, res) => {
  try {
    const jobId = String(req.params.jobId || '').trim();
    const execUrl = String(req.body?.execUrl || '').trim();
    const mode = req.body?.mode === 'append' ? 'append' : 'replace_match';
    if (!isValidExecUrl(execUrl)) {
      return res.status(400).json({ error: 'Enter a valid Google Apps Script /exec URL first.' });
    }
    const jobRef = db.collection('videoJobs').doc(jobId);
    const snap = await jobRef.get();
    if (!snap.exists) return res.status(404).json({ error: 'Analysis job not found.' });
    const job = snap.data();
    if (job.ownerId !== req.user.uid) return res.status(403).json({ error: 'Not authorized.' });

    const events = Array.isArray(job.events) ? job.events : [];
    if (!events.length) {
      return res.status(400).json({ error: 'No rally events to sync.' });
    }
    const rows = events.map((e) => [
      e.date || job.matchDate,
      e.match || job.matchName,
      e.tier || job.tier || 'Gold',
      Number(e.set) || job.setNumber || 1,
      Number(e.rotation) || 1,
      String(e.player || 'Team'),
      e.player === 'Team' ? '' : String(e.playerName || ''),
      String(e.statType || ''),
      String(e.zone || ''),
      String(e.outcome || ''),
      String(e.frontRow || ''),
      String(e.backRow || '')
    ]);

    const payload = {
      action: mode,
      date: job.matchDate,
      match: job.matchName,
      rows
    };
    const resp = await fetch(execUrl, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    });
    const text = await resp.text();
    let data = null;
    try { data = JSON.parse(text); } catch {}
    if (!resp.ok || (data && data.ok === false)) {
      return res.status(502).json({ error: data?.error || `Sheet sync returned HTTP ${resp.status}.` });
    }

    const syncedAt = new Date().toISOString();
    await jobRef.update({ syncedAt, updatedAt: syncedAt });
    return res.json({
      ok: true,
      syncedAt,
      added: data?.added ?? rows.length,
      deleted: data?.deleted ?? 0
    });
  } catch (err) {
    return res.status(502).json({ error: err?.message || 'Failed to sync to Google Sheet.' });
  }
});

// 8. Read Manual Match Log from Connected Catchball Google Sheet (for Set Validation vs. Manual Tagging)
app.post('/api/sheets/read-log', requireAuth, async (req, res) => {
  try {
    const execUrl = String(req.body?.execUrl || '').trim();
    if (!isValidExecUrl(execUrl)) {
      return res.status(400).json({ error: 'Enter a valid Google Apps Script /exec URL in Step 1 first.' });
    }
    const resp = await fetch(execUrl, { method: 'GET', redirect: 'follow' });
    const text = await resp.text();
    let data = null;
    try { data = JSON.parse(text); } catch {}
    if (!resp.ok || !data || data.ok === false) {
      return res.status(502).json({ error: data?.error || `Sheet read returned HTTP ${resp.status}.` });
    }
    const rawEvents = Array.isArray(data.events) ? data.events : [];
    const events = rawEvents.map((e, i) => ({
      id: String(e.id || `m_${i + 1}`),
      date: String(e.date || '').trim(),
      match: String(e.match || '').trim(),
      tier: String(e.tier || '').trim(),
      set: Number(e.set) || 1,
      rotation: Number(e.rotation) || 1,
      player: String(e.player || 'Team').replace(/^#/, '').trim() || 'Team',
      playerName: String(e.playerName || '').trim(),
      statType: String(e.statType || '').trim(),
      zone: String(e.zone || '').trim(),
      outcome: String(e.outcome || '').trim()
    }));
    return res.json({ ok: true, events });
  } catch (err) {
    return res.status(502).json({ error: err?.message || 'Failed to load manual log from Google Sheet.' });
  }
});

// Static frontend serving (built to dist/)
const distDir = path.join(__dirname, 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    return res.sendFile(path.join(distDir, 'index.html'));
  });
}

const server = app.listen(PORT, HOST, () => {
  console.log(`Catchball Video Stats Analyzer listening on http://localhost:${PORT}`);
});
server.requestTimeout = 900_000;
server.headersTimeout = 910_000;
