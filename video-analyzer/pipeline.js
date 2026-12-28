// Pure, unit-testable Catchball video analysis pipeline helpers
// Shared by server.js and tests/pipeline.test.js

export const ALLOWED_STAT_TYPES = new Set([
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
  'Substitution',
  'Timeout',
  'Set End'
]);

export function isMatchBreakEvent(ev) {
  return Boolean(ev && (ev.statType === 'Timeout' || ev.statType === 'Set End'));
}

export function formatDurationShort(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (s < 60) return `~${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem ? `~${m}m${String(rem).padStart(2, '0')}s` : `~${m}m`;
}

export const ZONE_CENTERS = {
  4: { x: 17, y: 25, row: 'Front' },
  3: { x: 50, y: 25, row: 'Front' },
  2: { x: 83, y: 25, row: 'Front' },
  5: { x: 17, y: 75, row: 'Back' },
  6: { x: 50, y: 75, row: 'Back' },
  1: { x: 83, y: 75, row: 'Back' }
};

export const ROTATION_RING = [2, 1, 6, 5, 4, 3];

export function isScoringOurPoint(ev) {
  if (!ev) return false;
  if (ev.statType === 'Attack' && (ev.outcome === 'Success' || ev.outcome === 'Point')) return true;
  if (ev.statType === 'Block' && (ev.outcome === 'Kill' || ev.outcome === 'Success')) return true;
  if (ev.statType === 'Serve' && ev.outcome === 'Ace') return true;
  if (ev.statType === 'Opponent Error') return true;
  if (ev.statType === 'Unknown' && ev.outcome === 'Our Point') return true;
  return false;
}

export function isScoringOppPoint(ev) {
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

export function isScoringEvent(ev) {
  return isScoringOurPoint(ev) || isScoringOppPoint(ev);
}

export function formatMMSS(totalSec) {
  const s = Math.max(0, Math.round(Number(totalSec) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

/**
 * Robust timestamp parser supporting MM:SS, H:MM:SS, MM:SS.ms, "125s", or numeric seconds.
 * Falls back to fallbackSec (e.g. rallyEndSec or rallyStartSec) when timestamp is missing/invalid.
 */
export function parseTimestampSec(ts, fallbackSec = null) {
  if (typeof ts === 'number' && Number.isFinite(ts) && ts >= 0) {
    return Math.round(ts);
  }
  const s = String(ts || '').trim();
  if (s) {
    // H:MM:SS(.ms)
    const hms = s.match(/^(\d{1,2}):(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/);
    if (hms) {
      return Math.round(Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]));
    }
    // MM:SS(.ms)
    const ms = s.match(/^(\d{1,3}):(\d{1,2}(?:\.\d+)?)$/);
    if (ms) {
      return Math.round(Number(ms[1]) * 60 + Number(ms[2]));
    }
    // Raw seconds like "125" or "125.4s"
    const raw = s.match(/^(\d+(?:\.\d+)?)\s*s?$/i);
    if (raw) {
      return Math.round(Number(raw[1]));
    }
  }
  if (fallbackSec !== null && Number.isFinite(Number(fallbackSec)) && Number(fallbackSec) >= 0) {
    return Math.round(Number(fallbackSec));
  }
  return 0;
}

export function parseRosterText(rosterText) {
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

export function formatRowPlayers(nums, rosterMap) {
  return nums
    .filter(Boolean)
    .map((n) => {
      const clean = String(n).replace(/^#/, '').trim();
      const name = rosterMap.get(clean) || '';
      return name ? `#${clean} ${name}` : `#${clean}`;
    })
    .join(', ');
}

export function clampCoord(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

export function zoneInfoFromCoords(x, y) {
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

export function parseNoCoverageZone(zoneStr) {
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

export function parseRowTokens(str) {
  return String(str || '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((token) => {
      const m = token.match(/^#?(\d+[A-Za-z]?)\s*(.*)$/);
      return m ? { number: m[1].trim(), name: (m[2] || '').trim(), raw: token } : { number: '', name: token, raw: token };
    });
}

export function correlateCoveragePlayer(zoneNum, frontRowStr, backRowStr) {
  const f = parseRowTokens(frontRowStr); // [Z4, Z3, Z2]
  const b = parseRowTokens(backRowStr);  // [Z5, Z6, Z1]
  const map = { 4: f[0], 3: f[1], 2: f[2], 5: b[0], 6: b[1], 1: b[2] };
  return map[Number(zoneNum)] || null;
}

export function sanitizeEvents(rawEvents, meta = {}, rosterList = []) {
  const rosterMap = new Map(rosterList.map((p) => [String(p.number), p.name || '']));
  const list = Array.isArray(rawEvents) ? rawEvents : [];
  const out = [];
  for (let i = 0; i < Math.min(list.length, 500); i++) {
    const r = list[i] || {};
    const statType = ALLOWED_STAT_TYPES.has(String(r.statType || '').trim())
      ? String(r.statType).trim()
      : 'Unknown';
    let player = String(r.player || 'Team').replace(/^#/, '').trim() || 'Team';
    if (
      statType === 'Opponent Error' ||
      statType === 'Point Conceded' ||
      statType === 'Unknown' ||
      statType === 'Timeout' ||
      statType === 'Set End'
    ) {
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
      else if (statType === 'Timeout') outcome = 'Timeout';
      else if (statType === 'Set End') outcome = 'End of Set';
      else if (statType === 'Bad Pass' || statType === 'No Coverage' || statType === 'Touch Out') outcome = 'Point Lost';
      else if (statType === 'Unforced Error') outcome = 'Error';
      else outcome = 'Fail';
    }
    const confidence = ['high', 'medium', 'low'].includes(String(r.confidence || '').toLowerCase())
      ? String(r.confidence).toLowerCase()
      : (statType === 'Unknown' ? 'low' : 'medium');

    const fallbackTs = statType === 'Timeout' || statType === 'Set End'
      ? (Number.isFinite(Number(r.rallyStartSec)) && Number(r.rallyStartSec) >= 0
          ? Number(r.rallyStartSec)
          : (Number.isFinite(Number(r.rallyEndSec)) ? Number(r.rallyEndSec) : null))
      : (Number.isFinite(Number(r.rallyEndSec)) && Number(r.rallyEndSec) > 0
          ? Number(r.rallyEndSec)
          : (Number.isFinite(Number(r.rallyStartSec)) ? Number(r.rallyStartSec) : null));
    const tsSec = parseTimestampSec(r.timestamp, fallbackTs);
    const rawStart = Number(r.clipStartSec ?? r.rallyStartSec);
    const rawEnd = Number(r.clipEndSec ?? r.rallyEndSec);
    const clipStartSec = Number.isFinite(rawStart) && rawStart >= 0
      ? Math.floor(rawStart)
      : (statType === 'Timeout' || statType === 'Set End' ? tsSec : Math.max(0, tsSec - 7));
    const clipEndSec = Number.isFinite(rawEnd) && rawEnd > clipStartSec
      ? Math.ceil(rawEnd)
      : (statType === 'Timeout'
          ? clipStartSec + 60
          : statType === 'Set End'
            ? clipStartSec + 90
            : Math.max(clipStartSec + 6, tsSec + 3));

    if ((statType === 'Timeout' || statType === 'Set End') && !zone) {
      const spanSec = clipEndSec - clipStartSec;
      if (spanSec >= 15) {
        zone = formatDurationShort(spanSec);
      } else if (statType === 'Set End') {
        zone = 'Side Switch';
      }
    }

    const cleanEv = {
      id: String(r.id || `v_${i + 1}`),
      timestamp: formatMMSS(tsSec),
      clipStartSec,
      clipEndSec,
      date: meta.matchDate || '',
      match: meta.matchName || 'vs. Opponent',
      tier: meta.tier || 'Gold',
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

export function summarizeEvents(events) {
  let ourPts = 0;
  let oppPts = 0;
  let reviewCount = 0;
  let attackKills = 0;
  let attackAttempts = 0;
  let unknownCount = 0;
  let timeoutCount = 0;
  let setEndCount = 0;
  for (const ev of events) {
    if (isScoringOurPoint(ev)) ourPts += 1;
    else if (isScoringOppPoint(ev)) oppPts += 1;
    if (ev.statType === 'Attack') {
      attackAttempts += 1;
      if (ev.outcome === 'Success' || ev.outcome === 'Point') attackKills += 1;
    }
    if (ev.statType === 'Unknown') unknownCount += 1;
    if (ev.statType === 'Timeout') timeoutCount += 1;
    if (ev.statType === 'Set End') setEndCount += 1;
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
    unknownCount,
    timeoutCount,
    setEndCount
  };
}

export function getActiveCourtMapForRotation(startingLineup, rotation) {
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

export function applyDeterministicLineups(events, meta = {}, rosterList = []) {
  const rosterMap = new Map(rosterList.map((p) => [String(p.number), p.name || '']));
  const hasStarting6 = [1, 2, 3, 4, 5, 6].some((z) => meta.startingLineup && meta.startingLineup[z]);

  let curRot = Math.min(6, Math.max(1, Number(meta.startingRotation) || 1));
  let side = meta.startingServeSide === 'opp' ? 'opp' : 'us';
  let curSet = Math.min(3, Math.max(1, Number(meta.setNumber) || 1));

  return events.map((ev) => {
    const evSet = Math.min(3, Math.max(curSet, Number(ev.set) || curSet));
    const cm = hasStarting6 ? getActiveCourtMapForRotation(meta.startingLineup, curRot) : null;
    const frontRow = cm ? formatRowPlayers([cm[4], cm[3], cm[2]], rosterMap) : ev.frontRow;
    const backRow = cm ? formatRowPlayers([cm[5], cm[6], cm[1]], rosterMap) : ev.backRow;
    const updated = {
      ...ev,
      set: evSet,
      rotation: hasStarting6 ? curRot : (Number(ev.rotation) || curRot),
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

    if (ev.statType === 'Set End') {
      curSet = Math.min(3, evSet + 1);
    } else if (hasStarting6 && ev.statType !== 'Substitution' && ev.statType !== 'Timeout') {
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

/**
 * Parses public/unlisted YouTube URLs (watch, youtu.be, live, shorts, embed, mobile)
 * into a validated 11-character videoId and canonical watch URL.
 */
export function parseYouTubeUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return null;
  let url;
  try {
    url = new URL(s.startsWith('http://') || s.startsWith('https://') ? s : `https://${s}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  let id = '';
  if (host === 'youtu.be') {
    id = url.pathname.split('/').filter(Boolean)[0] || '';
  } else if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
    const segs = url.pathname.split('/').filter(Boolean);
    if (segs[0] === 'watch') {
      id = url.searchParams.get('v') || '';
    } else if (['shorts', 'live', 'embed', 'v'].includes(segs[0]) && segs[1]) {
      id = segs[1];
    } else if (url.searchParams.get('v')) {
      id = url.searchParams.get('v') || '';
    }
  } else {
    return null;
  }
  id = id.trim();
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
  return {
    videoId: id,
    canonicalUrl: `https://www.youtube.com/watch?v=${id}`
  };
}

export function buildOverlappingWindows(
  durationSec,
  windowSec = 45,
  overlapSec = 6,
  maxWindows = 45,
  rangeStartSec = 0,
  rangeEndSec = 0
) {
  const startBase = Math.max(0, Math.floor(Number(rangeStartSec) || 0));
  const rawDur = Math.floor(Number(durationSec) || 0);
  const rawRangeEnd = Math.floor(Number(rangeEndSec) || 0);
  const effectiveEnd = rawRangeEnd > startBase
    ? (rawDur > 0 ? Math.min(rawDur, rawRangeEnd) : rawRangeEnd)
    : rawDur;

  if (effectiveEnd <= startBase) return [];
  const totalSpan = effectiveEnd - startBase;
  const boundedByCustomEnd = rawRangeEnd > startBase && (rawDur <= 0 || rawRangeEnd < rawDur - 3);
  if (totalSpan <= windowSec + 12) {
    return [{ startSec: startBase, endSec: effectiveEnd, isFinal: !boundedByCustomEnd }];
  }
  const step = Math.max(18, windowSec - overlapSec);
  const windows = [];
  for (let start = startBase; start < effectiveEnd - 4 && windows.length < maxWindows; start += step) {
    const end = Math.min(effectiveEnd, start + windowSec);
    const isLast = end >= effectiveEnd - 3 || windows.length === maxWindows - 1;
    windows.push({
      startSec: start,
      endSec: isLast ? effectiveEnd : end,
      isFinal: isLast && !boundedByCustomEnd
    });
    if (isLast) break;
  }
  return windows;
}

/**
 * Chunk-level timestamp normalization: detects whether Gemini returned segment-relative
 * timestamps (00:00..span) instead of full-video timestamps for a window starting at w.startSec,
 * and converts them consistently for every event in that window.
 */
export function normalizeChunkTimestamps(chunkEvents, w, realDurationSec = 0) {
  const span = Math.max(10, (w.endSec || 0) - (w.startSec || 0));
  const rawSecs = chunkEvents.map((ce) => parseTimestampSec(ce.timestamp));
  const maxRaw = rawSecs.length ? Math.max(...rawSecs) : 0;
  const minRaw = rawSecs.length ? Math.min(...rawSecs) : 0;
  // Treat whole chunk as relative if window starts past 15s and all returned timestamps fit inside [0..span+6] while minimum is below w.startSec - 4
  const chunkIsRelative = w.startSec >= 15 && chunkEvents.length > 0 && maxRaw <= span + 6 && minRaw < w.startSec - 4;

  return chunkEvents.map((ce, idx) => {
    const copy = { ...ce };
    let sec = rawSecs[idx];
    const eventLooksRelative = chunkIsRelative || (w.startSec >= 25 && sec < w.startSec - 4 && sec <= span + 6);
    if (eventLooksRelative) {
      sec = w.startSec + sec;
      copy.clipStartSec = Math.max(0, Math.floor(w.startSec + (copy.clipStartSec || 0)));
      copy.clipEndSec = Math.ceil(w.startSec + (copy.clipEndSec || Math.min(span, (sec - w.startSec) + 3)));
    }
    if (realDurationSec > 0) {
      sec = Math.min(Math.floor(realDurationSec), Math.max(0, sec));
      copy.clipStartSec = Math.min(sec, Math.max(0, copy.clipStartSec));
      copy.clipEndSec = Math.min(Math.ceil(realDurationSec), Math.max(copy.clipStartSec + 4, copy.clipEndSec));
    }
    copy.timestamp = formatMMSS(sec);
    const edgeMargin = Math.min(sec - w.startSec, (w.endSec || sec) - sec);
    return { ev: copy, sec, edgeMargin };
  });
}

export function deduplicateWindowEvents(taggedEvents) {
  // Sort chronologically; when two events share the exact same second, place non-scoring attacks before terminal scoring plays
  const sorted = taggedEvents.slice().sort((a, b) => {
    if (a.sec !== b.sec) return a.sec - b.sec;
    const aScore = isScoringEvent(a.ev) ? 1 : 0;
    const bScore = isScoringEvent(b.ev) ? 1 : 0;
    return aScore - bScore;
  });

  const kept = [];
  for (const item of sorted) {
    const itemBreak = isMatchBreakEvent(item.ev);
    if (itemBreak) {
      const curStart = Number.isFinite(Number(item.ev.clipStartSec)) ? Number(item.ev.clipStartSec) : item.sec;
      const curEnd = Number.isFinite(Number(item.ev.clipEndSec)) ? Number(item.ev.clipEndSec) : (item.sec + (item.ev.statType === 'Set End' ? 90 : 60));
      let mergedIdx = -1;
      for (let j = kept.length - 1; j >= 0; j--) {
        const prev = kept[j];
        if (isScoringEvent(prev.ev)) break; // Never merge breaks separated by a real scoring rally
        const dt = Math.abs(item.sec - prev.sec);
        if (dt > 130) break;
        if (!isMatchBreakEvent(prev.ev)) continue;
        const prevStart = Number.isFinite(Number(prev.ev.clipStartSec)) ? Number(prev.ev.clipStartSec) : prev.sec;
        const prevEnd = Number.isFinite(Number(prev.ev.clipEndSec)) ? Number(prev.ev.clipEndSec) : (prev.sec + (prev.ev.statType === 'Set End' ? 90 : 60));
        const maxGap = (item.ev.statType === 'Set End' || prev.ev.statType === 'Set End') ? 120 : 85;
        if (curStart <= prevEnd + 20 || dt <= maxGap) {
          mergedIdx = j;
          break;
        }
      }
      if (mergedIdx >= 0) {
        const prev = kept[mergedIdx];
        const prevStart = Number.isFinite(Number(prev.ev.clipStartSec)) ? Number(prev.ev.clipStartSec) : prev.sec;
        const prevEnd = Number.isFinite(Number(prev.ev.clipEndSec)) ? Number(prev.ev.clipEndSec) : prev.sec;
        const mergedStart = Math.min(prevStart, curStart);
        const mergedEnd = Math.max(prevEnd, curEnd);
        const isSetEnd = prev.ev.statType === 'Set End' || item.ev.statType === 'Set End';
        const statType = isSetEnd ? 'Set End' : 'Timeout';
        let outcome = prev.ev.outcome;
        if (isSetEnd) {
          const candidates = [prev.ev, item.ev].filter((e) => e.statType === 'Set End').map((e) => e.outcome);
          outcome = candidates.find((o) => o === 'Set Won' || o === 'Set Lost') || candidates[0] || 'End of Set';
        } else {
          const candidates = [prev.ev.outcome, item.ev.outcome];
          outcome = candidates.find((o) => o === 'Our Timeout' || o === 'Opp Timeout') || 'Timeout';
        }
        const span = Math.max(0, mergedEnd - mergedStart);
        const note = (item.ev.note || '').length > (prev.ev.note || '').length ? item.ev.note : prev.ev.note;
        kept[mergedIdx] = {
          sec: mergedStart,
          edgeMargin: Math.max(prev.edgeMargin, item.edgeMargin),
          ev: {
            ...prev.ev,
            statType,
            outcome,
            timestamp: formatMMSS(mergedStart),
            clipStartSec: mergedStart,
            clipEndSec: mergedEnd,
            zone: span >= 15 ? formatDurationShort(span) : (prev.ev.zone || item.ev.zone || ''),
            note
          }
        };
        continue;
      }
      kept.push(item);
      continue;
    }

    const itemScore = isScoringEvent(item.ev);
    let dupIdx = -1;
    for (let j = kept.length - 1; j >= 0; j--) {
      const prev = kept[j];
      const dt = Math.abs(item.sec - prev.sec);
      if (dt > 6) break;
      if (isMatchBreakEvent(prev.ev)) continue;
      const prevScore = isScoringEvent(prev.ev);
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

/**
 * Detects long dead gaps (> thresholdSec without any scoring point) inside [rangeStartSec, rangeEndSec],
 * excluding stretches already explained by a logged Timeout or Set End break.
 */
export function detectCoverageGaps(events, durationSec = 0, thresholdSec = 75, rangeStartSec = 0) {
  const startBase = Math.max(0, Math.floor(Number(rangeStartSec) || 0));
  const scoringSecs = events
    .filter((ev) => isScoringEvent(ev))
    .map((ev) => parseTimestampSec(ev.timestamp))
    .filter((s) => s >= startBase)
    .sort((a, b) => a - b);

  const breaks = events
    .filter((ev) => isMatchBreakEvent(ev))
    .map((ev) => {
      const s = parseTimestampSec(ev.timestamp);
      const bStart = Number.isFinite(Number(ev.clipStartSec)) ? Number(ev.clipStartSec) : s;
      const bEnd = Number.isFinite(Number(ev.clipEndSec)) ? Number(ev.clipEndSec) : (s + (ev.statType === 'Set End' ? 90 : 60));
      return { start: Math.min(s, bStart), end: Math.max(s, bEnd) };
    });

  const isExplainedByBreak = (gStart, gEnd) =>
    breaks.some((b) => b.end >= gStart - 10 && b.start <= gEnd + 10);

  const rawGaps = [];
  if (!scoringSecs.length) {
    if (durationSec - startBase >= thresholdSec) {
      rawGaps.push({ startSec: startBase, endSec: Math.round(durationSec), gapSec: Math.round(durationSec - startBase) });
    }
  } else {
    if (scoringSecs[0] - startBase >= thresholdSec) {
      rawGaps.push({ startSec: startBase, endSec: scoringSecs[0], gapSec: scoringSecs[0] - startBase });
    }
    for (let i = 1; i < scoringSecs.length; i++) {
      const diff = scoringSecs[i] - scoringSecs[i - 1];
      if (diff >= thresholdSec) {
        rawGaps.push({ startSec: scoringSecs[i - 1], endSec: scoringSecs[i], gapSec: diff });
      }
    }
    if (durationSec > 0 && durationSec - scoringSecs[scoringSecs.length - 1] >= thresholdSec) {
      const last = scoringSecs[scoringSecs.length - 1];
      rawGaps.push({ startSec: last, endSec: Math.round(durationSec), gapSec: Math.round(durationSec - last) });
    }
  }

  return rawGaps
    .filter((g) => !isExplainedByBreak(g.startSec, g.endSec))
    .map((g) => ({
      ...g,
      suggestedBreak: g.gapSec <= 105 ? 'Timeout' : 'Set End'
    }));
}

export function parseMediaEndError(err) {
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

/**
 * Orchestrates overlapping window analysis with automatic retries on transient errors,
 * progressive window discovery when durationSec === 0, optional rangeStartSec/rangeEndSec slicing,
 * chunk-level timestamp normalization, deduplication, deterministic lineups, and coverage gap reporting.
 */
export async function orchestrateWindowAnalysis({
  durationSec = 0,
  rangeStartSec = 0,
  rangeEndSec = 0,
  meta = {},
  rosterList = [],
  callSegment,
  onProgress,
  windowSec = 45,
  overlapSec = 6,
  maxWindows = 45,
  concurrency = 4,
  maxRetries = 3,
  retryDelayMs = 1500
}) {
  let realDurationSec = Math.max(0, Number(durationSec) || 0);
  const startBase = Math.max(0, Math.floor(Number(rangeStartSec) || 0));
  const customEnd = Math.max(0, Math.floor(Number(rangeEndSec) || 0));
  const summaries = [];
  const taggedEvents = [];
  const failedWindows = [];

  async function callWithRetry(windowObj) {
    let lastErr = null;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const fps = attempt >= 3 ? 2 : 3;
      try {
        return await callSegment(windowObj, fps, attempt);
      } catch (err) {
        const endInfo = parseMediaEndError(err);
        if (endInfo.isOffsetPastEnd) throw err;
        lastErr = err;
        if (attempt < maxRetries && retryDelayMs > 0) {
          await new Promise((r) => setTimeout(r, retryDelayMs * attempt));
        }
      }
    }
    throw lastErr || new Error('Segment analysis failed after retries.');
  }

  let windows = buildOverlappingWindows(realDurationSec, windowSec, overlapSec, maxWindows, startBase, customEnd);

  if (windows.length === 0) {
    // Fallback when container duration probe returned 0 and no custom end was given: step progressively from startBase!
    const step = Math.max(18, windowSec - overlapSec);
    windows = [];
    for (let idx = 0; idx < maxWindows; idx++) {
      const startSec = startBase + idx * step;
      const endSec = startSec + windowSec;
      const w = { startSec, endSec, isFinal: false };
      windows.push(w);
      if (onProgress) {
        await onProgress(`Scanning segment ${idx + 1} (${formatMMSS(startSec)}–${formatMMSS(endSec)}) at 3 FPS...`);
      }
      try {
        const res = await callWithRetry(w);
        if (res?.mediaEndSec && res.mediaEndSec > realDurationSec) {
          realDurationSec = Math.ceil(res.mediaEndSec);
        }
        if (res?.parsed) {
          const chunkEvents = sanitizeEvents(res.parsed.events, meta, rosterList);
          taggedEvents.push(...normalizeChunkTimestamps(chunkEvents, w, realDurationSec));
          if (res.parsed.coachSummary) summaries.push(String(res.parsed.coachSummary).trim());
        }
        if (res?.reachedEnd) break;
      } catch (err) {
        const endInfo = parseMediaEndError(err);
        if (endInfo.isOffsetPastEnd) {
          if (endInfo.mediaEndSec && endInfo.mediaEndSec > realDurationSec) {
            realDurationSec = Math.ceil(endInfo.mediaEndSec);
          }
          break;
        }
        failedWindows.push({
          startSec,
          endSec,
          label: `${formatMMSS(startSec)}–${formatMMSS(endSec)}`,
          error: String(err?.message || err).slice(0, 200)
        });
      }
    }
  } else if (windows.length === 1) {
    const w = windows[0];
    if (onProgress) {
      await onProgress(`Analyzing match video (${formatMMSS(w.startSec)}–${formatMMSS(w.endSec)}) at 3 FPS...`);
    }
    const res = await callWithRetry(w);
    const chunkEvents = sanitizeEvents(res?.parsed?.events, meta, rosterList);
    taggedEvents.push(...normalizeChunkTimestamps(chunkEvents, w, realDurationSec || w.endSec));
    if (res?.parsed?.coachSummary) summaries.push(String(res.parsed.coachSummary).trim());
  } else {
    let completed = 0;
    const perWindowResults = new Array(windows.length);
    const spanLabel = `${formatMMSS(windows[0].startSec)}–${formatMMSS(windows[windows.length - 1].endSec)}`;
    if (onProgress) {
      await onProgress(`Analyzing match (${spanLabel}) across ${windows.length} overlapping 45s segments at 3 FPS...`);
    }

    let nextIdx = 0;
    const worker = async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= windows.length) break;
        const w = windows[idx];
        try {
          const res = await callWithRetry(w);
          perWindowResults[idx] = { w, parsed: res?.parsed || null };
        } catch (segErr) {
          perWindowResults[idx] = { w, parsed: null, error: String(segErr?.message || segErr).slice(0, 200) };
        }
        completed += 1;
        if (onProgress) {
          await onProgress(`Analyzing match (${spanLabel}): ${completed}/${windows.length} segments complete (3 FPS)...`);
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, windows.length) }, () => worker()));

    for (const res of perWindowResults) {
      if (!res || !res.parsed) {
        if (res?.error) {
          failedWindows.push({
            startSec: res.w.startSec,
            endSec: res.w.endSec,
            label: `${formatMMSS(res.w.startSec)}–${formatMMSS(res.w.endSec)}`,
            error: res.error
          });
        }
        continue;
      }
      const chunkEvents = sanitizeEvents(res.parsed.events, meta, rosterList);
      taggedEvents.push(...normalizeChunkTimestamps(chunkEvents, res.w, realDurationSec || customEnd));
      if (res.parsed.coachSummary) summaries.push(String(res.parsed.coachSummary).trim());
    }

    if (failedWindows.length === windows.length && taggedEvents.length === 0) {
      throw new Error(failedWindows[0]?.error || 'All video segments failed analysis.');
    }
  }

  const deduped = deduplicateWindowEvents(taggedEvents);
  const sanitized = sanitizeEvents(deduped, meta, rosterList);
  const events = applyDeterministicLineups(sanitized, meta, rosterList);
  const effectiveEnd = customEnd > startBase ? (realDurationSec > 0 ? Math.min(realDurationSec, customEnd) : customEnd) : realDurationSec;
  const gaps = detectCoverageGaps(events, effectiveEnd, 75, startBase);
  const coverage = {
    segmentsTotal: windows.length,
    segmentsSucceeded: Math.max(0, windows.length - failedWindows.length),
    failedWindows,
    gaps
  };

  let coachSummary = summaries.slice(-2).join(' ').slice(0, 1600) || `Extracted ${events.length} plays across ${formatMMSS(effectiveEnd || 0)}.`;
  if (failedWindows.length > 0) {
    coachSummary += ` Warning: ${failedWindows.length}/${windows.length} segment(s) failed (${failedWindows.map((f) => f.label).join(', ')}).`;
  }

  return { events, coachSummary, durationSec: realDurationSec || effectiveEnd, coverage };
}
