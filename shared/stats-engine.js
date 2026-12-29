// Shared Catchball Stats, Ruleset & Rotation Engine (Single Source of Truth)
// Used identically by:
//   - Manual Courtside Tracker (index.html via <script type="module">)
//   - AI Video Stats Analyzer (pipeline.js, VideoRoomStats.jsx, ValidateVsManual.jsx)
//   - Unified Unit Test Suite (tests/stats-engine.test.js)

export const RULESETS = {
  mamanet: {
    id: 'mamanet',
    label: 'Mamanet',
    shortLabel: 'Mamanet · 21pt',
    description: 'BostoNet / Mamanet official rules: Sets 1–2 to 21, Set 3 to 15 (win by 2), 8s serve clock, Libero may serve, 6 subs & 2 timeouts per set.',
    sets12TargetPts: 21,
    set3TargetPts: 15,
    winBy: 2,
    serveClockSec: 8,
    maxTimeoutsPerSet: 2,
    maxSubsPerSet: 6,
    liberoCanServe: true,
    holdLimitSec: 1
  },
  catchball_association: {
    id: 'catchball_association',
    label: 'Catchball Association',
    shortLabel: 'Catchball Assoc · 25pt',
    description: 'ICF / USCA / Israel Catchball Association rules: Sets 1–2 to 25, Set 3 to 15 (win by 2), 5s serve clock, Libero cannot serve, 6 subs & 2 timeouts per set.',
    sets12TargetPts: 25,
    set3TargetPts: 15,
    winBy: 2,
    serveClockSec: 5,
    maxTimeoutsPerSet: 2,
    maxSubsPerSet: 6,
    liberoCanServe: false,
    holdLimitSec: 1
  }
};

export const DEFAULT_RULESET_ID = 'mamanet';

export function normalizeRulesetId(id) {
  const s = String(id || '').trim().toLowerCase();
  if (s === 'catchball_association' || s === 'catchball-association' || s === 'association' || s === 'icf' || s === 'usca') {
    return 'catchball_association';
  }
  return 'mamanet';
}

export function getRuleset(id) {
  return RULESETS[normalizeRulesetId(id)] || RULESETS.mamanet;
}

export function getSetTargetPts(rulesetId, setNumber = 1) {
  const rs = getRuleset(rulesetId);
  return Number(setNumber) === 3 ? rs.set3TargetPts : rs.sets12TargetPts;
}

export function getSetScoreStatus(ourPts, oppPts, rulesetId = DEFAULT_RULESET_ID, setNumber = 1) {
  const rs = getRuleset(rulesetId);
  const target = getSetTargetPts(rs.id, setNumber);
  const winBy = rs.winBy || 2;
  const us = Number(ourPts) || 0;
  const opp = Number(oppPts) || 0;
  let winner = null;
  if (us >= target && us - opp >= winBy) winner = 'us';
  else if (opp >= target && opp - us >= winBy) winner = 'opp';
  const ourSetPoint = !winner && us >= target - 1 && us > opp;
  const oppSetPoint = !winner && opp >= target - 1 && opp > us;
  return { target, winBy, winner, ourSetPoint, oppSetPoint };
}

export const ROTATION_RING = [2, 1, 6, 5, 4, 3];

export const ZONE_CENTERS = {
  4: { x: 17, y: 25, row: 'Front' },
  3: { x: 50, y: 25, row: 'Front' },
  2: { x: 83, y: 25, row: 'Front' },
  5: { x: 17, y: 75, row: 'Back' },
  6: { x: 50, y: 75, row: 'Back' },
  1: { x: 83, y: 75, row: 'Back' }
};

export function isOurPoint(ev) {
  if (!ev) return false;
  if (ev.statType === 'Attack' && (ev.outcome === 'Success' || ev.outcome === 'Point')) return true;
  if (ev.statType === 'Block' && (ev.outcome === 'Kill' || ev.outcome === 'Success')) return true;
  if (ev.statType === 'Serve' && ev.outcome === 'Ace') return true;
  if (ev.statType === 'Opponent Error') return true;
  if (ev.statType === 'Unknown' && ev.outcome === 'Our Point') return true;
  return false;
}

export function isOppPoint(ev) {
  if (!ev) return false;
  if (
    ev.statType === 'Point Conceded' ||
    ev.statType === 'Unforced Error' ||
    ev.statType === 'Bad Pass' ||
    ev.statType === 'No Coverage' ||
    ev.statType === 'Touch Out'
  ) return true;
  if (ev.statType === 'Serve' && ev.outcome === 'Fail') return true;
  if (ev.statType === 'Unknown' && ev.outcome === 'Opp Point') return true;
  return false;
}

export function isScoringEvent(ev) {
  return isOurPoint(ev) || isOppPoint(ev);
}

export function isBreakEvent(ev) {
  return Boolean(ev && (ev.statType === 'Timeout' || ev.statType === 'Set End'));
}

export function isNonPlayEvent(ev) {
  return Boolean(ev && (ev.statType === 'Substitution' || ev.statType === 'Timeout' || ev.statType === 'Set End'));
}

export function pct(num, den) {
  return den > 0 ? Math.round((num / den) * 100) : 0;
}

export function parseRowTokens(str) {
  return String(str || '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((token) => {
      const m = token.match(/^#?(\d+[A-Za-z]?)\s*(.*)$/);
      if (m) {
        const number = m[1].trim();
        const name = (m[2] || '').trim();
        return { number, name, label: name ? `#${number} ${name}` : `#${number}`, raw: token };
      }
      return { number: '', name: token, label: token, raw: token };
    });
}

export function parseRowMap(frontRowStr, backRowStr) {
  const f = parseRowTokens(frontRowStr); // [Z4, Z3, Z2]
  const b = parseRowTokens(backRowStr);  // [Z5, Z6, Z1]
  return {
    4: f[0] || null,
    3: f[1] || null,
    2: f[2] || null,
    5: b[0] || null,
    6: b[1] || null,
    1: b[2] || null
  };
}

export function formatRowPlayers(nums, rosterMap) {
  return (Array.isArray(nums) ? nums : [])
    .filter(Boolean)
    .map((n) => {
      const clean = String(n).replace(/^#/, '').trim();
      const name = rosterMap && typeof rosterMap.get === 'function' ? (rosterMap.get(clean) || '') : '';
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

export function parseNoCoverageZone(zoneStr, dropX = null, dropY = null) {
  const fromCoords = zoneInfoFromCoords(dropX, dropY);
  if (fromCoords) return fromCoords;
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

/**
 * Parses a Substitution event to extract { zoneNum, inNum, outNum }.
 * Supports formats like:
 *   Zone: "Z4", Outcome: "In: #12 Sara / Out: #7 Maya"
 *   Zone: "Z6", Outcome: "Libero In: #8 Liv / Out: #11 Kim"
 *   Zone: "Z6", Outcome: "Libero Out: #8 Liv / In: #11 Kim"
 */
export function parseSubstitutionEvent(ev) {
  if (!ev || ev.statType !== 'Substitution') return null;
  const zMatch = String(ev.zone || '').match(/Z?([1-6])/i);
  const zoneNum = zMatch ? Number(zMatch[1]) : null;
  const outStr = String(ev.outcome || '');
  const inMatch = outStr.match(/\bIn\s*:\s*#?(\d+[A-Za-z]?)/i);
  const outMatch = outStr.match(/\bOut\s*:\s*#?(\d+[A-Za-z]?)/i);
  const fallbackPlayer = ev.player && ev.player !== 'Team' ? String(ev.player).replace(/^#/, '').trim() : '';
  return {
    zoneNum,
    inNum: inMatch ? inMatch[1].trim() : fallbackPlayer,
    outNum: outMatch ? outMatch[1].trim() : ''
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

export function rotateCourtMapClockwise(courtMap) {
  if (!courtMap) return null;
  const next = {};
  for (let i = 0; i < ROTATION_RING.length; i++) {
    const fromZ = ROTATION_RING[i];
    const toZ = ROTATION_RING[(i + 1) % ROTATION_RING.length];
    next[toZ] = courtMap[fromZ] || '';
  }
  return next;
}

export function rotateZoneRecordClockwise(zoneObj) {
  if (!zoneObj) return {};
  const next = {};
  for (let i = 0; i < ROTATION_RING.length; i++) {
    const fromZ = ROTATION_RING[i];
    const toZ = ROTATION_RING[(i + 1) % ROTATION_RING.length];
    if (zoneObj[fromZ]) next[toZ] = zoneObj[fromZ];
  }
  return next;
}

const FRONT_ROW_SET = new Set([4, 3, 2]);

/**
 * Replays events chronologically, applying mid-set Substitutions & Libero swaps to the live 6-zone
 * court map WITHOUT changing the Rotation # (R1-R6), remembering who each Libero replaced so the
 * original player automatically rotates back in when moving to the Front Row (Z4/Z3/Z2 — or Z1
 * when the active ruleset disallows Libero serving), rotating clockwise ONLY on side-outs,
 * correlating No Coverage drops to the live active player, and incrementing Set after Set End.
 */
export function applySubAndLineups(events, meta = {}, rosterList = []) {
  const rosterMap = new Map((Array.isArray(rosterList) ? rosterList : []).map((p) => [String(p.number).replace(/^#/, '').trim(), p.name || '']));
  const hasStarting6 = [1, 2, 3, 4, 5, 6].some((z) => meta.startingLineup && meta.startingLineup[z]);
  const rs = getRuleset(meta.ruleset);
  const cleanLibero = String(meta.liberoNumber || '').replace(/^#/, '').trim();
  const isLiberoDisallowedZone = (z) => FRONT_ROW_SET.has(Number(z)) || (!rs.liberoCanServe && Number(z) === 1);

  let curRot = Math.min(6, Math.max(1, Number(meta.startingRotation) || 1));
  let side = meta.startingServeSide === 'opp' ? 'opp' : 'us';
  let curSet = Math.min(3, Math.max(1, Number(meta.setNumber) || 1));
  let liveMap = hasStarting6 ? getActiveCourtMapForRotation(meta.startingLineup, curRot) : null;
  let activeLiberoSwaps = {}; // liveZone (1..6) -> { libero, replaced }

  const enforceLiberoAutoOut = () => {
    if (!liveMap) return;
    Object.keys(activeLiberoSwaps).forEach((zKey) => {
      const z = Number(zKey);
      const swap = activeLiberoSwaps[z];
      if (!swap || !swap.libero || !swap.replaced) return;
      if (isLiberoDisallowedZone(z) && String(liveMap[z]) === String(swap.libero)) {
        liveMap = { ...liveMap, [z]: swap.replaced };
        delete activeLiberoSwaps[z];
      }
    });
  };

  return (Array.isArray(events) ? events : []).map((ev) => {
    const evSet = Math.min(3, Math.max(curSet, Number(ev.set) || curSet));

    // Apply mid-set substitution / Libero swap BEFORE stamping this row (never changes Rotation #!)
    if (ev.statType === 'Substitution' && liveMap) {
      const sub = parseSubstitutionEvent(ev);
      const outText = String(ev.outcome || '');
      const isExplicitLiberoOut = /\blibero\s+out\b/i.test(outText);
      const isExplicitLiberoIn = /\blibero\s+in\b/i.test(outText);
      const isLiberoEntering = !isExplicitLiberoOut && Boolean(sub?.inNum) && (
        isExplicitLiberoIn || (cleanLibero && String(sub.inNum) === cleanLibero)
      );

      if (sub) {
        let targetZ = sub.zoneNum;
        if (!targetZ && sub.outNum) {
          targetZ = [1, 2, 3, 4, 5, 6].find((z) => String(liveMap[z]) === String(sub.outNum)) || null;
        }
        if (targetZ) {
          if (isLiberoEntering) {
            if (!isLiberoDisallowedZone(targetZ)) {
              // If this Libero was already replacing someone in another back-row slot, return that player first
              Object.keys(activeLiberoSwaps).forEach((otherKey) => {
                const oz = Number(otherKey);
                if (oz !== targetZ && activeLiberoSwaps[oz] && String(activeLiberoSwaps[oz].libero) === String(sub.inNum)) {
                  liveMap = { ...liveMap, [oz]: activeLiberoSwaps[oz].replaced };
                  delete activeLiberoSwaps[oz];
                }
              });
              const displaced = liveMap[targetZ] || sub.outNum || '';
              const prevReplaced = activeLiberoSwaps[targetZ]?.replaced || displaced;
              liveMap = { ...liveMap, [targetZ]: sub.inNum };
              if (prevReplaced && String(prevReplaced) !== String(sub.inNum)) {
                activeLiberoSwaps[targetZ] = { libero: sub.inNum, replaced: prevReplaced };
              }
            }
          } else {
            const incoming = sub.inNum || activeLiberoSwaps[targetZ]?.replaced || '';
            if (incoming) {
              const prevZ = [1, 2, 3, 4, 5, 6].find((z) => z !== targetZ && String(liveMap[z]) === String(incoming));
              const displaced = liveMap[targetZ] || '';
              liveMap = { ...liveMap, [targetZ]: incoming };
              if (prevZ) liveMap[prevZ] = displaced;
              delete activeLiberoSwaps[targetZ];
            }
          }
        }
      }
    }

    const frontRow = liveMap ? formatRowPlayers([liveMap[4], liveMap[3], liveMap[2]], rosterMap) : (ev.frontRow || '');
    const backRow = liveMap ? formatRowPlayers([liveMap[5], liveMap[6], liveMap[1]], rosterMap) : (ev.backRow || '');
    const updated = {
      ...ev,
      set: evSet,
      rotation: hasStarting6 ? curRot : (Number(ev.rotation) || curRot),
      frontRow: frontRow || ev.frontRow || '',
      backRow: backRow || ev.backRow || ''
    };

    if (updated.statType === 'No Coverage' && liveMap) {
      const ncInfo = parseNoCoverageZone(updated.zone, updated.dropX, updated.dropY);
      const zNum = ncInfo ? ncInfo.zoneNum : (updated.dropZone ? Number(String(updated.dropZone).replace(/^Z/i, '')) : null);
      const corrNum = zNum ? liveMap[zNum] : '';
      if (corrNum) {
        const corrName = rosterMap.get(corrNum) || '';
        updated.responsiblePlayer = corrNum;
        updated.responsiblePlayerName = corrName;
        if (!updated.player || updated.player === 'Team' || updated.responsiblePlayer) {
          updated.player = corrNum;
          updated.playerName = corrName;
        }
      }
    }

    if (ev.statType === 'Set End') {
      curSet = Math.min(3, evSet + 1);
    } else if (hasStarting6 && !isNonPlayEvent(ev)) {
      if (isOurPoint(updated)) {
        if (side === 'opp') {
          curRot = curRot >= 6 ? 1 : curRot + 1;
          liveMap = rotateCourtMapClockwise(liveMap);
          activeLiberoSwaps = rotateZoneRecordClockwise(activeLiberoSwaps);
          enforceLiberoAutoOut();
        }
        side = 'us';
      } else if (isOppPoint(updated)) {
        side = 'opp';
      }
    }
    return updated;
  });
}

/**
 * Deterministic universal row sorter supporting numeric and string fields,
 * High -> Low ('desc') or Low -> High ('asc').
 */
export function sortRows(rows, sortBy, sortDir = 'desc', tieBreaker = null) {
  const list = Array.isArray(rows) ? rows.slice() : [];
  const dir = sortDir === 'asc' ? 1 : -1;
  return list.sort((a, b) => {
    const va = a ? a[sortBy] : undefined;
    const vb = b ? b[sortBy] : undefined;
    let cmp = 0;
    if (typeof va === 'number' && typeof vb === 'number') {
      cmp = (va - vb) * dir;
    } else if (va != null && vb != null && !Number.isNaN(Number(va)) && !Number.isNaN(Number(vb)) && va !== '' && vb !== '') {
      cmp = (Number(va) - Number(vb)) * dir;
    } else {
      cmp = String(va ?? '').localeCompare(String(vb ?? ''), undefined, { numeric: true, sensitivity: 'base' }) * dir;
    }
    if (cmp !== 0) return cmp;
    if (typeof tieBreaker === 'function') return tieBreaker(a, b);
    return 0;
  });
}

function normalizeLineupKey(tokens) {
  return tokens
    .map((t) => String(t.number || t.name || '').trim())
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .join('|');
}

function formatTokensLabel(tokens) {
  return tokens.map((t) => t.label || t.raw).filter(Boolean).join(', ');
}

/**
 * Computes ALL unified Catchball statistics from any event array (manual, video, or Google Sheet).
 * Guarantees identical metrics, sub-aware rotation/lineup tracking, and High -> Low default sorting.
 */
export function computeUnifiedStats(allEvents = [], options = {}) {
  const setFilter = options.setFilter != null ? String(options.setFilter) : 'all';
  const startingServeSide = options.startingServeSide === 'opp' ? 'opp' : 'us';
  const ruleset = getRuleset(options.ruleset);
  const rosterMap = options.rosterMap instanceof Map ? options.rosterMap : new Map();

  const indexed = (Array.isArray(allEvents) ? allEvents : [])
    .map((ev, idx) => ({ ev, idx }))
    .filter(({ ev }) => ev && (setFilter === 'all' || String(ev.set || 1) === setFilter));

  const buckets = {
    ourAttack: [],
    ourBlock: [],
    ourServeAce: [],
    oppErr: [],
    unknownOur: [],
    oppAttackKill: [],
    ourUnfErr: [],
    ourServeFail: [],
    ourBadPass: [],
    ourNoCov: [],
    ourTouchOut: [],
    unknownOpp: [],
    allAttacks: [],
    dugAttacks: [],
    blockedAttacks: [],
    timeouts: [],
    setEnds: [],
    subs: []
  };

  const sum = {
    ourPts: 0,
    oppPts: 0,
    totalPts: 0,
    attackTotal: 0,
    attackPts: 0,
    attackFail: 0,
    attackBlocked: 0,
    attackConversionPct: 0,
    killPct: 0,
    blockKill: 0,
    blockSoft: 0,
    serveAce: 0,
    serveFail: 0,
    oppErr: 0,
    unfErr: 0,
    badPass: 0,
    noCoverage: 0,
    touchOut: 0,
    ptConceded: 0,
    unknownOur: 0,
    unknownOpp: 0,
    givenPts: 0,
    timeouts: 0,
    setEnds: 0,
    subs: 0,
    buckets
  };

  const positions = {};
  for (let z = 1; z <= 6; z++) {
    positions[z] = {
      zone: z,
      zoneLabel: `Z${z}`,
      row: [4, 3, 2].includes(z) ? 'Front' : 'Back',
      attacks: 0,
      kills: 0,
      blocks: 0,
      aces: 0,
      errors: 0,
      noCov: 0,
      total: 0,
      indices: []
    };
  }

  const playerMap = new Map();
  const ensurePlayer = (num, name) => {
    const clean = String(num || '').replace(/^#/, '').trim();
    if (!clean || clean === 'Team') return null;
    if (!playerMap.has(clean)) {
      const resolvedName = name || rosterMap.get(clean) || '';
      playerMap.set(clean, {
        number: clean,
        name: resolvedName,
        label: resolvedName ? `#${clean} ${resolvedName}` : `#${clean}`,
        ptsWon: 0,
        attackPts: 0,
        attacks: 0,
        attackFail: 0,
        attackBlocked: 0,
        attackConvPct: 0,
        killPct: 0,
        blockKill: 0,
        aces: 0,
        errors: 0,
        serveFail: 0,
        unfErr: 0,
        badPass: 0,
        noCov: 0,
        touchOut: 0,
        netImpact: 0,
        indices: []
      });
    }
    const p = playerMap.get(clean);
    if (name && !p.name) {
      p.name = name;
      p.label = `#${clean} ${name}`;
    }
    return p;
  };

  const serverMap = new Map();
  const ensureServer = (key, label) => {
    if (!serverMap.has(key)) {
      serverMap.set(key, {
        key,
        label,
        serves: 0,
        ptsWon: 0,
        aces: 0,
        fails: 0,
        winPct: 0,
        bestRun: 0,
        indices: []
      });
    }
    return serverMap.get(key);
  };

  const rots = {};
  for (let r = 1; r <= 6; r++) {
    rots[r] = {
      rotation: r,
      ourPts: 0,
      oppPts: 0,
      netDiff: 0,
      totalPts: 0,
      winPct: 0,
      attacks: 0,
      kills: 0,
      attackConvPct: 0,
      srvRun: 0,
      recStuck: 0,
      subsCount: 0,
      frontRow: '',
      backRow: '',
      variantsMap: new Map(),
      variants: [],
      indices: []
    };
  }

  const chemFrontFull = new Map();
  const chemFrontPairs = new Map();
  const chemBackFull = new Map();
  const chemBackPairs = new Map();

  const updateChem = (map, key, label, players, ev, idx) => {
    if (!key) return;
    if (!map.has(key)) {
      map.set(key, {
        key,
        label,
        players,
        rallies: 0,
        ourPts: 0,
        oppPts: 0,
        netDiff: 0,
        winPct: 0,
        savePct: 0,
        losePct: 0,
        atkBlk: 0,
        badPassNoCov: 0,
        errors: 0,
        indices: []
      });
    }
    const rec = map.get(key);
    rec.indices.push(idx);
    if (isOurPoint(ev)) {
      rec.rallies += 1;
      rec.ourPts += 1;
      if ((ev.statType === 'Attack' && (ev.outcome === 'Success' || ev.outcome === 'Point')) || (ev.statType === 'Block' && (ev.outcome === 'Kill' || ev.outcome === 'Success'))) {
        rec.atkBlk += 1;
      }
    } else if (isOppPoint(ev)) {
      rec.rallies += 1;
      rec.oppPts += 1;
      if (ev.statType === 'Bad Pass' || ev.statType === 'No Coverage') rec.badPassNoCov += 1;
      if (ev.statType !== 'Point Conceded' && ev.statType !== 'Unknown') rec.errors += 1;
    }
  };

  const covDrops = [];
  const covByPlayer = new Map();

  // Serve & receiving streak tracking
  let side = startingServeSide;
  let lastSet = null;
  let curSrvRun = 0;
  let curSrvKey = '';
  let curSrvLabel = '';
  let curSrvRot = 1;
  let curRecStuck = 0;
  let curRecRot = 1;

  let totalServePts = 0;
  let ptsWonOnServe = 0;
  let totalRecPts = 0;
  let sideOutWins = 0;
  let bestRun = 0;
  let bestRunServer = '';
  let worstStuck = 0;
  let worstStuckRot = null;

  indexed.forEach(({ ev, idx }) => {
    const rNum = Math.min(6, Math.max(1, Number(ev.rotation) || 1));
    const sNum = Number(ev.set) || 1;

    if (ev.statType === 'Timeout') {
      sum.timeouts += 1;
      buckets.timeouts.push(idx);
      return;
    }
    if (ev.statType === 'Set End') {
      sum.setEnds += 1;
      buckets.setEnds.push(idx);
      return;
    }
    if (ev.statType === 'Substitution') {
      sum.subs += 1;
      buckets.subs.push(idx);
      rots[rNum].subsCount += 1;
      return;
    }

    if (lastSet !== null && sNum !== lastSet) {
      side = startingServeSide;
      curSrvRun = 0;
      curRecStuck = 0;
    }
    lastSet = sNum;

    const zm = parseRowMap(ev.frontRow, ev.backRow);
    const z1Server = zm[1];
    const srvKey = z1Server?.number ? `#${z1Server.number}` : `R${rNum}`;
    const srvLabel = z1Server?.label || `Rotation R${rNum}`;

    const ourWin = isOurPoint(ev);
    const oppWin = isOppPoint(ev);
    const p = ensurePlayer(ev.player, ev.playerName);
    if (p) p.indices.push(idx);

    // Find player's active court zone for Position stats
    let playerZone = null;
    if (p) {
      playerZone = [1, 2, 3, 4, 5, 6].find((z) => zm[z] && String(zm[z].number) === String(p.number)) || null;
    }

    if (ourWin) sum.ourPts += 1;
    else if (oppWin) sum.oppPts += 1;

    const isSuccess = ev.outcome === 'Success' || ev.outcome === 'Point';

    if (ev.statType === 'Attack') {
      sum.attackTotal += 1;
      buckets.allAttacks.push(idx);
      rots[rNum].attacks += 1;
      if (p) p.attacks += 1;
      if (playerZone) {
        positions[playerZone].attacks += 1;
        positions[playerZone].total += 1;
        positions[playerZone].indices.push(idx);
      }
      if (isSuccess) {
        sum.attackPts += 1;
        buckets.ourAttack.push(idx);
        rots[rNum].kills += 1;
        if (p) { p.attackPts += 1; p.ptsWon += 1; }
        if (playerZone) positions[playerZone].kills += 1;
      } else if (ev.outcome === 'Blocked' || ev.zone === 'Blocked') {
        sum.attackBlocked += 1;
        buckets.blockedAttacks.push(idx);
        if (p) p.attackBlocked += 1;
      } else {
        sum.attackFail += 1;
        buckets.dugAttacks.push(idx);
        if (p) p.attackFail += 1;
      }
    } else if (ev.statType === 'Block') {
      if (ev.outcome === 'Kill' || ev.outcome === 'Success') {
        sum.blockKill += 1;
        buckets.ourBlock.push(idx);
        if (p) { p.blockKill += 1; p.ptsWon += 1; }
        if (playerZone) {
          positions[playerZone].blocks += 1;
          positions[playerZone].total += 1;
          positions[playerZone].indices.push(idx);
        }
      } else if (ev.outcome === 'Soft') {
        sum.blockSoft += 1;
      }
    } else if (ev.statType === 'Serve') {
      if (ev.outcome === 'Ace') {
        sum.serveAce += 1;
        buckets.ourServeAce.push(idx);
        if (p) { p.aces += 1; p.ptsWon += 1; }
        positions[1].aces += 1;
        positions[1].total += 1;
        positions[1].indices.push(idx);
      } else if (ev.outcome === 'Fail') {
        sum.serveFail += 1;
        sum.givenPts += 1;
        buckets.ourServeFail.push(idx);
        if (p) { p.serveFail += 1; p.errors += 1; }
        positions[1].errors += 1;
        positions[1].total += 1;
        positions[1].indices.push(idx);
      }
    } else if (ev.statType === 'Opponent Error') {
      sum.oppErr += 1;
      buckets.oppErr.push(idx);
    } else if (ev.statType === 'Unforced Error') {
      sum.unfErr += 1;
      sum.givenPts += 1;
      buckets.ourUnfErr.push(idx);
      if (p) { p.unfErr += 1; p.errors += 1; }
      if (playerZone) {
        positions[playerZone].errors += 1;
        positions[playerZone].total += 1;
        positions[playerZone].indices.push(idx);
      }
    } else if (ev.statType === 'Bad Pass') {
      sum.badPass += 1;
      sum.givenPts += 1;
      buckets.ourBadPass.push(idx);
      if (p) { p.badPass += 1; p.errors += 1; }
      if (playerZone) {
        positions[playerZone].errors += 1;
        positions[playerZone].total += 1;
        positions[playerZone].indices.push(idx);
      }
    } else if (ev.statType === 'Touch Out') {
      sum.touchOut += 1;
      sum.givenPts += 1;
      buckets.ourTouchOut.push(idx);
      if (p) { p.touchOut += 1; p.errors += 1; }
      if (playerZone) {
        positions[playerZone].errors += 1;
        positions[playerZone].total += 1;
        positions[playerZone].indices.push(idx);
      }
    } else if (ev.statType === 'No Coverage') {
      sum.noCoverage += 1;
      sum.givenPts += 1;
      buckets.ourNoCov.push(idx);
      if (p) { p.noCov += 1; p.errors += 1; }
      const ncInfo = parseNoCoverageZone(ev.zone, ev.dropX, ev.dropY);
      const zNum = ncInfo?.zoneNum || playerZone || 6;
      positions[zNum].noCov += 1;
      positions[zNum].errors += 1;
      positions[zNum].total += 1;
      positions[zNum].indices.push(idx);
      const dropEntry = {
        idx,
        x: ncInfo ? ncInfo.x : 50,
        y: ncInfo ? ncInfo.y : 75,
        row: ncInfo ? ncInfo.row : 'Back',
        zoneNum: zNum,
        zoneLabel: `Z${zNum}`,
        player: ev.responsiblePlayer || ev.player || 'Team',
        playerName: ev.responsiblePlayerName || ev.playerName || '',
        timestamp: ev.timestamp || ''
      };
      covDrops.push(dropEntry);
      const pk = dropEntry.player === 'Team' ? 'Team' : `#${dropEntry.player}`;
      if (!covByPlayer.has(pk)) {
        covByPlayer.set(pk, {
          key: pk,
          label: dropEntry.player === 'Team' ? 'Team / Seam' : (dropEntry.playerName ? `#${dropEntry.player} ${dropEntry.playerName}` : `#${dropEntry.player}`),
          front: 0,
          back: 0,
          total: 0,
          zones: new Set()
        });
      }
      const cp = covByPlayer.get(pk);
      cp.total += 1;
      if (dropEntry.row === 'Front') cp.front += 1;
      else cp.back += 1;
      cp.zones.add(dropEntry.zoneLabel);
    } else if (ev.statType === 'Point Conceded') {
      sum.ptConceded += 1;
      buckets.oppAttackKill.push(idx);
    } else if (ev.statType === 'Unknown') {
      if (ev.outcome === 'Opp Point') {
        sum.unknownOpp += 1;
        buckets.unknownOpp.push(idx);
      } else {
        sum.unknownOur += 1;
        buckets.unknownOur.push(idx);
      }
    }

    // Rotation & sub-aware Front/Back lineup variant tracking
    const rot = rots[rNum];
    rot.indices.push(idx);
    if (ourWin) rot.ourPts += 1;
    else if (oppWin) rot.oppPts += 1;

    const cleanFront = String(ev.frontRow || '').trim();
    const cleanBack = String(ev.backRow || '').trim();
    if (cleanFront) rot.frontRow = cleanFront;
    if (cleanBack) rot.backRow = cleanBack;

    if (cleanFront || cleanBack) {
      const fToks = parseRowTokens(cleanFront);
      const bToks = parseRowTokens(cleanBack);
      const vKey = `${normalizeLineupKey(fToks)}__${normalizeLineupKey(bToks)}`;
      if (!rot.variantsMap.has(vKey)) {
        rot.variantsMap.set(vKey, {
          key: vKey,
          rotation: rNum,
          frontRow: cleanFront,
          backRow: cleanBack,
          ourPts: 0,
          oppPts: 0,
          netDiff: 0,
          totalPts: 0,
          winPct: 0,
          attacks: 0,
          kills: 0,
          attackConvPct: 0,
          indices: []
        });
      }
      const v = rot.variantsMap.get(vKey);
      v.indices.push(idx);
      if (ourWin) v.ourPts += 1;
      else if (oppWin) v.oppPts += 1;
      if (ev.statType === 'Attack') {
        v.attacks += 1;
        if (isSuccess) v.kills += 1;
      }

      // Front & Back Line Chemistry (Full 3-player lines AND 2-player pairs)
      if (ourWin || oppWin) {
        if (fToks.length >= 2) {
          const fk = normalizeLineupKey(fToks);
          updateChem(chemFrontFull, fk, formatTokensLabel(fToks), fToks, ev, idx);
          for (let a = 0; a < fToks.length; a++) {
            for (let b = a + 1; b < fToks.length; b++) {
              const pair = [fToks[a], fToks[b]].sort((x, y) => String(x.number).localeCompare(String(y.number), undefined, { numeric: true }));
              updateChem(chemFrontPairs, normalizeLineupKey(pair), pair.map((t) => t.label).join(' + '), pair, ev, idx);
            }
          }
        }
        if (bToks.length >= 2) {
          const bk = normalizeLineupKey(bToks);
          updateChem(chemBackFull, bk, formatTokensLabel(bToks), bToks, ev, idx);
          for (let a = 0; a < bToks.length; a++) {
            for (let b = a + 1; b < bToks.length; b++) {
              const pair = [bToks[a], bToks[b]].sort((x, y) => String(x.number).localeCompare(String(y.number), undefined, { numeric: true }));
              updateChem(chemBackPairs, normalizeLineupKey(pair), pair.map((t) => t.label).join(' + '), pair, ev, idx);
            }
          }
        }
      }
    }

    // Serve / Receiving Streak State Machine
    if (ourWin || oppWin) {
      if (side === 'us') {
        totalServePts += 1;
        const sv = ensureServer(srvKey, srvLabel);
        sv.serves += 1;
        sv.indices.push(idx);
        if (ev.statType === 'Serve' && ev.outcome === 'Ace') sv.aces += 1;
        if (ev.statType === 'Serve' && ev.outcome === 'Fail') sv.fails += 1;

        if (ourWin) {
          ptsWonOnServe += 1;
          sv.ptsWon += 1;
          if (curSrvKey === srvKey && curSrvRot === rNum) {
            curSrvRun += 1;
          } else {
            curSrvKey = srvKey;
            curSrvLabel = srvLabel;
            curSrvRot = rNum;
            curSrvRun = 1;
          }
          if (curSrvRun > sv.bestRun) sv.bestRun = curSrvRun;
          if (curSrvRun > rots[rNum].srvRun) rots[rNum].srvRun = curSrvRun;
          if (curSrvRun > bestRun) {
            bestRun = curSrvRun;
            bestRunServer = srvLabel;
          }
          curRecStuck = 0;
        } else {
          curSrvRun = 0;
          curRecStuck = 1;
          curRecRot = rNum;
          if (curRecStuck > rots[rNum].recStuck) rots[rNum].recStuck = curRecStuck;
          if (curRecStuck > worstStuck) {
            worstStuck = curRecStuck;
            worstStuckRot = rNum;
          }
          side = 'opp';
        }
      } else {
        totalRecPts += 1;
        if (ourWin) {
          sideOutWins += 1;
          curRecStuck = 0;
          curSrvRun = 0;
          side = 'us';
        } else {
          if (curRecRot === rNum) curRecStuck += 1;
          else {
            curRecRot = rNum;
            curRecStuck = 1;
          }
          if (curRecStuck > rots[rNum].recStuck) rots[rNum].recStuck = curRecStuck;
          if (curRecStuck > worstStuck) {
            worstStuck = curRecStuck;
            worstStuckRot = rNum;
          }
        }
      }
    }
  });

  sum.totalPts = sum.ourPts + sum.oppPts;
  sum.attackConversionPct = pct(sum.attackPts, sum.attackTotal);
  const nonBlockedAttacks = sum.attackPts + sum.attackFail;
  sum.killPct = pct(sum.attackPts, nonBlockedAttacks || sum.attackTotal);

  // Finalize & sort Players (High -> Low by netImpact, then ptsWon)
  const players = sortRows(
    Array.from(playerMap.values()).map((p) => {
      p.attackConvPct = pct(p.attackPts, p.attacks);
      p.killPct = pct(p.attackPts, (p.attackPts + p.attackFail) || p.attacks);
      p.netImpact = p.ptsWon - p.errors;
      return p;
    }),
    'netImpact',
    'desc',
    (a, b) => (b.ptsWon - a.ptsWon) || (b.attackPts - a.attackPts)
  );

  // Finalize & sort Servers (High -> Low by ptsWon, then aces, then bestRun)
  const byServer = sortRows(
    Array.from(serverMap.values()).map((sv) => {
      sv.winPct = pct(sv.ptsWon, sv.serves);
      return sv;
    }),
    'ptsWon',
    'desc',
    (a, b) => (b.aces - a.aces) || (b.bestRun - a.bestRun)
  );

  // Finalize & sort Rotations & their sub-aware lineup variants (High -> Low by netDiff, then winPct, then ourPts)
  const rotations = sortRows(
    Object.values(rots).map((r) => {
      r.totalPts = r.ourPts + r.oppPts;
      r.netDiff = r.ourPts - r.oppPts;
      r.winPct = pct(r.ourPts, r.totalPts);
      r.attackConvPct = pct(r.kills, r.attacks);
      r.variants = sortRows(
        Array.from(r.variantsMap.values()).map((v) => {
          v.totalPts = v.ourPts + v.oppPts;
          v.netDiff = v.ourPts - v.oppPts;
          v.winPct = pct(v.ourPts, v.totalPts);
          v.attackConvPct = pct(v.kills, v.attacks);
          return v;
        }),
        'netDiff',
        'desc',
        (a, b) => (b.winPct - a.winPct) || (b.totalPts - a.totalPts)
      );
      delete r.variantsMap;
      return r;
    }),
    'netDiff',
    'desc',
    (a, b) => (b.winPct - a.winPct) || (b.ourPts - a.ourPts) || (a.rotation - b.rotation)
  );

  const finalizeChem = (map, isBack) => {
    const arr = Array.from(map.values()).map((c) => {
      c.netDiff = c.ourPts - c.oppPts;
      c.winPct = pct(c.ourPts, c.rallies);
      c.losePct = pct(c.oppPts, c.rallies);
      c.savePct = c.rallies > 0 ? 100 - c.losePct : 0;
      return c;
    });
    return isBack
      ? sortRows(arr, 'netDiff', 'desc', (a, b) => (b.savePct - a.savePct) || (b.rallies - a.rallies))
      : sortRows(arr, 'netDiff', 'desc', (a, b) => (b.winPct - a.winPct) || (b.ourPts - a.ourPts));
  };

  const covPlayers = sortRows(
    Array.from(covByPlayer.values()).map((cp) => ({
      ...cp,
      zones: Array.from(cp.zones).sort()
    })),
    'total',
    'desc',
    (a, b) => a.label.localeCompare(b.label)
  );

  return {
    ruleset,
    summary: sum,
    serveStats: {
      totalServePts,
      ptsWonOnServe,
      servePointWinPct: pct(ptsWonOnServe, totalServePts),
      totalRecPts,
      sideOutWins,
      sideOutPct: pct(sideOutWins, totalRecPts),
      bestRun,
      bestRunServer,
      worstStuck,
      worstStuckRot,
      byServer
    },
    positions,
    players,
    rotations,
    chemistry: {
      frontFull: finalizeChem(chemFrontFull, false),
      frontPairs: finalizeChem(chemFrontPairs, false),
      backFull: finalizeChem(chemBackFull, true),
      backPairs: finalizeChem(chemBackPairs, true)
    },
    coverage: {
      total: covDrops.length,
      front: covDrops.filter((d) => d.row === 'Front').length,
      back: covDrops.filter((d) => d.row === 'Back').length,
      drops: covDrops,
      byPlayer: covPlayers
    }
  };
}
