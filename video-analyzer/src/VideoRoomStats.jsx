import React, { useMemo, useState } from 'react';

function isOurPt(ev) {
  if (!ev) return false;
  if (ev.statType === 'Attack' && (ev.outcome === 'Success' || ev.outcome === 'Point')) return true;
  if (ev.statType === 'Block' && (ev.outcome === 'Kill' || ev.outcome === 'Success')) return true;
  if (ev.statType === 'Serve' && ev.outcome === 'Ace') return true;
  if (ev.statType === 'Opponent Error') return true;
  if (ev.statType === 'Unknown' && ev.outcome === 'Our Point') return true;
  return false;
}

function isOppPt(ev) {
  if (!ev) return false;
  if (
    ev.statType === 'Point Conceded' ||
    ev.statType === 'Unforced Error' ||
    ev.statType === 'Bad Pass' ||
    ev.statType === 'No Coverage' ||
    ev.statType === 'Touch Out'
  ) {
    return true;
  }
  if (ev.statType === 'Serve' && ev.outcome === 'Fail') return true;
  if (ev.statType === 'Unknown' && ev.outcome === 'Opp Point') return true;
  return false;
}

function pctNum(num, den) {
  return den > 0 ? Math.round((num / den) * 100) : 0;
}

function parseRowMap(frontRowStr, backRowStr) {
  const parseList = (str) =>
    String(str || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((tok) => {
        const m = tok.match(/^#?(\d+[A-Za-z]?)\s*(.*)$/);
        return m ? { number: m[1].trim(), name: (m[2] || '').trim() } : { number: '', name: tok };
      });
  const f = parseList(frontRowStr); // [Z4, Z3, Z2]
  const b = parseList(backRowStr);  // [Z5, Z6, Z1]
  return { 4: f[0] || null, 3: f[1] || null, 2: f[2] || null, 5: b[0] || null, 6: b[1] || null, 1: b[2] || null };
}

function getZoneNumForEvent(ev) {
  if (!ev) return null;
  if (ev.dropZone) {
    const n = Number(String(ev.dropZone).replace(/^Z/i, ''));
    if (n >= 1 && n <= 6) return n;
  }
  const m = String(ev.zone || '').match(/Z([1-6])/i);
  if (m) return Number(m[1]);
  if (ev.player && ev.player !== 'Team') {
    const zm = parseRowMap(ev.frontRow, ev.backRow);
    for (const z of [1, 2, 3, 4, 5, 6]) {
      if (zm[z] && zm[z].number && String(zm[z].number) === String(ev.player)) return z;
    }
  }
  if (ev.statType === 'Serve') return 1;
  return null;
}

function Donut({ pct, size = 104, stroke = '#0f172a', track = 'rgba(15,23,42,0.14)', textColor = '#0f172a' }) {
  const p = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  const sw = Math.max(8, Math.round(size * 0.11));
  const r = (size - sw) / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - p / 100);
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={sw} />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={stroke}
        strokeWidth={sw}
        strokeLinecap="round"
        strokeDasharray={circ.toFixed(1)}
        strokeDashoffset={offset.toFixed(1)}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
      <text
        x="50%"
        y="50%"
        dominantBaseline="central"
        textAnchor="middle"
        fill={textColor}
        fontSize={Math.round(size * 0.23)}
        fontWeight="900"
      >
        {p}%
      </text>
    </svg>
  );
}

export default function VideoRoomStats({
  events = [],
  matchName = 'Match Review',
  matchDate = '',
  tier = '',
  startingServeSide = 'us',
  mediaAvailable = false,
  onPlayPlaylist
}) {
  const [subTab, setSubTab] = useState('points');
  const [setFilter, setSetFilter] = useState('all');
  const [playerFilter, setPlayerFilter] = useState('all');

  const indexedEvents = useMemo(
    () => events.map((ev, idx) => ({ ev, idx })),
    [events]
  );

  const playerOptions = useMemo(() => {
    const seen = new Map();
    events.forEach((ev) => {
      if (ev.player && ev.player !== 'Team' && !seen.has(String(ev.player))) {
        seen.set(String(ev.player), ev.playerName || '');
      }
    });
    return Array.from(seen.entries())
      .sort((a, b) => Number(a[0]) - Number(b[0]) || String(a[0]).localeCompare(String(b[0])))
      .map(([num, name]) => ({ num, label: name ? `#${num} ${name}` : `#${num}` }));
  }, [events]);

  const setItems = useMemo(
    () => (setFilter === 'all' ? indexedEvents : indexedEvents.filter(({ ev }) => String(ev.set || 1) === String(setFilter))),
    [indexedEvents, setFilter]
  );

  const activeItems = useMemo(
    () => (playerFilter === 'all' ? setItems : setItems.filter(({ ev }) => String(ev.player) === String(playerFilter))),
    [setItems, playerFilter]
  );

  const stats = useMemo(() => {
    const calc = (items) => {
      let attackPts = 0, attacks = 0, centerS = 0, centerF = 0, lineS = 0, lineF = 0, intoBlock = 0;
      let blockKill = 0, blockSoft = 0, aces = 0, badServe = 0, oppErr = 0, unknownOur = 0;
      let ptConceded = 0, unfErr = 0, badPass = 0, noCoverage = 0, touchOut = 0, unknownOpp = 0;

      const buckets = {
        attackKill: [], attackAll: [], attackDug: [], blockKill: [], ace: [], oppErr: [], unknownOur: [],
        ptConceded: [], unfErr: [], noCoverage: [], badPass: [], touchOut: [], badServe: [], unknownOpp: []
      };

      items.forEach(({ ev, idx }) => {
        const isSuccess = ev.outcome === 'Success' || ev.outcome === 'Point';
        if (ev.statType === 'Attack') {
          attacks += 1;
          buckets.attackAll.push(idx);
          if (isSuccess) {
            attackPts += 1;
            buckets.attackKill.push(idx);
          } else {
            buckets.attackDug.push(idx);
          }
          if (ev.outcome === 'Blocked' || ev.zone === 'Blocked') intoBlock += 1;
          if (ev.zone === 'Center') {
            if (isSuccess) centerS += 1;
            else centerF += 1;
          } else if (ev.zone === 'Line') {
            if (isSuccess) lineS += 1;
            else lineF += 1;
          }
        } else if (ev.statType === 'Block') {
          if (ev.outcome === 'Kill' || ev.outcome === 'Success') {
            blockKill += 1;
            buckets.blockKill.push(idx);
          } else if (ev.outcome === 'Soft') {
            blockSoft += 1;
          }
        } else if (ev.statType === 'Serve') {
          if (ev.outcome === 'Ace') {
            aces += 1;
            buckets.ace.push(idx);
          } else if (ev.outcome === 'Fail') {
            badServe += 1;
            buckets.badServe.push(idx);
          }
        } else if (ev.statType === 'Opponent Error') {
          oppErr += 1;
          buckets.oppErr.push(idx);
        } else if (ev.statType === 'Point Conceded') {
          ptConceded += 1;
          buckets.ptConceded.push(idx);
        } else if (ev.statType === 'Unforced Error') {
          unfErr += 1;
          buckets.unfErr.push(idx);
        } else if (ev.statType === 'Bad Pass') {
          badPass += 1;
          buckets.badPass.push(idx);
        } else if (ev.statType === 'No Coverage') {
          noCoverage += 1;
          buckets.noCoverage.push(idx);
        } else if (ev.statType === 'Touch Out') {
          touchOut += 1;
          buckets.touchOut.push(idx);
        } else if (ev.statType === 'Unknown') {
          if (ev.outcome === 'Opp Point') {
            unknownOpp += 1;
            buckets.unknownOpp.push(idx);
          } else {
            unknownOur += 1;
            buckets.unknownOur.push(idx);
          }
        }
      });

      const earnedPts = attackPts + blockKill + aces;
      const givenPts = unfErr + badServe + badPass + noCoverage + touchOut;
      const ourPts = earnedPts + oppErr + unknownOur;
      const oppPts = ptConceded + givenPts + unknownOpp;
      return {
        attackPts, attacks, centerS, centerF, lineS, lineF, intoBlock,
        blockKill, blockSoft, aces, badServe, oppErr, unknownOur,
        ptConceded, unfErr, badPass, noCoverage, touchOut, unknownOpp,
        earnedPts, givenPts, ourPts, oppPts,
        attackConversionPct: pctNum(attackPts, attacks),
        killPct: pctNum(centerS + lineS, centerS + centerF + lineS + lineF),
        centerPct: pctNum(centerS, centerS + centerF),
        linePct: pctNum(lineS, lineS + lineF),
        buckets
      };
    };

    const activeSum = calc(activeItems);
    const setSum = calc(setItems);

    // Serve & Side-out analytics (over setItems)
    let side = startingServeSide === 'opp' ? 'opp' : 'us';
    let lastSet = null;
    let curServeRun = 0;
    let curRecStuck = 0;
    let curServer = '';
    let bestOverallRun = { run: 0, player: '' };
    let worstOverallRec = { run: 0, rot: 0 };
    let serveRallies = 0;
    let ptsWonOnServe = 0;
    let receiveRallies = 0;
    let sideOuts = 0;
    const serversMap = new Map();
    const rotRunMap = { 1: { srv: 0, rec: 0 }, 2: { srv: 0, rec: 0 }, 3: { srv: 0, rec: 0 }, 4: { srv: 0, rec: 0 }, 5: { srv: 0, rec: 0 }, 6: { srv: 0, rec: 0 } };

    const ensureSrv = (num, name) => {
      const k = String(num || 'Team');
      if (!serversMap.has(k)) {
        serversMap.set(k, { number: k, name: k === 'Team' ? 'Unassigned' : name || '', aces: 0, badServes: 0, rallies: 0, ptsWon: 0, bestRun: 0, indices: [] });
      }
      const r = serversMap.get(k);
      if (name && !r.name) r.name = name;
      return r;
    };

    setItems.forEach(({ ev, idx }) => {
      if (ev.statType === 'Substitution' || ev.statType === 'Timeout' || ev.statType === 'Set End') return;
      const sNum = Number(ev.set) || 1;
      if (lastSet !== null && sNum !== lastSet) {
        side = startingServeSide === 'opp' ? 'opp' : 'us';
        curServeRun = 0;
        curRecStuck = 0;
        curServer = '';
      }
      lastSet = sNum;

      const rot = Math.min(6, Math.max(1, Number(ev.rotation) || 1));
      const zm = parseRowMap(ev.frontRow, ev.backRow);
      let srvNum = '';
      let srvName = '';
      if (ev.statType === 'Serve' && ev.player && ev.player !== 'Team') {
        srvNum = String(ev.player);
        srvName = ev.playerName || '';
      } else if (zm[1] && zm[1].number) {
        srvNum = zm[1].number;
        srvName = zm[1].name || '';
      }

      if (ev.statType === 'Serve') {
        const rec = ensureSrv(srvNum || 'Team', srvName);
        if (ev.outcome === 'Ace') rec.aces += 1;
        else if (ev.outcome === 'Fail') rec.badServes += 1;
        rec.indices.push(idx);
      }

      const our = isOurPt(ev);
      const opp = isOppPt(ev);
      if (!our && !opp) return;

      if (side === 'us') {
        serveRallies += 1;
        const rec = ensureSrv(srvNum || 'Team', srvName);
        rec.rallies += 1;
        if (!rec.indices.includes(idx)) rec.indices.push(idx);
        if (our) {
          ptsWonOnServe += 1;
          rec.ptsWon += 1;
          if (srvNum && curServer && srvNum !== curServer) curServeRun = 0;
          if (srvNum) curServer = srvNum;
          curServeRun += 1;
          curRecStuck = 0;
          if (curServeRun > rec.bestRun) rec.bestRun = curServeRun;
          if (curServeRun > rotRunMap[rot].srv) rotRunMap[rot].srv = curServeRun;
          if (curServeRun > bestOverallRun.run) bestOverallRun = { run: curServeRun, player: srvNum || curServer };
        } else {
          side = 'opp';
          curServeRun = 0;
          curServer = '';
        }
      } else {
        receiveRallies += 1;
        if (our) {
          sideOuts += 1;
          side = 'us';
          curServeRun = 0;
          curRecStuck = 0;
          curServer = '';
        } else {
          curRecStuck += 1;
          if (curRecStuck > rotRunMap[rot].rec) rotRunMap[rot].rec = curRecStuck;
          if (curRecStuck > worstOverallRec.run) worstOverallRec = { run: curRecStuck, rot };
        }
      }
    });

    const servers = Array.from(serversMap.values())
      .filter((s) => s.rallies > 0 || s.aces > 0 || s.badServes > 0)
      .sort((a, b) => (b.ptsWon - a.ptsWon) || (b.aces - a.aces) || (b.bestRun - a.bestRun));

    // Positions Z1-Z6
    const zoneMeta = {
      4: { label: 'Front Left', row: 'Front' },
      3: { label: 'Front Mid', row: 'Front' },
      2: { label: 'Front Right', row: 'Front' },
      5: { label: 'Back Left', row: 'Back' },
      6: { label: 'Back Mid', row: 'Back' },
      1: { label: 'Back Right · Srv', row: 'Back' }
    };
    const zones = {};
    [1, 2, 3, 4, 5, 6].forEach((z) => {
      zones[z] = { zone: z, ...zoneMeta[z], attacks: 0, kills: 0, blocks: 0, aces: 0, ptsWon: 0, ptsLost: 0, noCoverage: 0, indices: [] };
    });
    setItems.forEach(({ ev, idx }) => {
      const z = getZoneNumForEvent(ev);
      if (!z || !zones[z]) return;
      const rec = zones[z];
      rec.indices.push(idx);
      const isSuccess = ev.outcome === 'Success' || ev.outcome === 'Point';
      if (ev.statType === 'Attack') {
        rec.attacks += 1;
        if (isSuccess) rec.kills += 1;
      } else if (ev.statType === 'Block' && (ev.outcome === 'Kill' || ev.outcome === 'Success')) {
        rec.blocks += 1;
      } else if (ev.statType === 'Serve' && ev.outcome === 'Ace') {
        rec.aces += 1;
      } else if (ev.statType === 'No Coverage') {
        rec.noCoverage += 1;
      }
      if (isOurPt(ev)) rec.ptsWon += 1;
      else if (isOppPt(ev)) rec.ptsLost += 1;
    });

    // Players
    const pMap = new Map();
    setItems.forEach(({ ev, idx }) => {
      if (!ev.player || ev.player === 'Team') return;
      const k = String(ev.player);
      if (!pMap.has(k)) {
        pMap.set(k, { number: k, name: ev.playerName || '', attacks: 0, attackPts: 0, blockKill: 0, aces: 0, errors: 0, noCoverage: 0, netImpact: 0, indices: [] });
      }
      const p = pMap.get(k);
      if (ev.playerName && !p.name) p.name = ev.playerName;
      p.indices.push(idx);
      const isSuccess = ev.outcome === 'Success' || ev.outcome === 'Point';
      if (ev.statType === 'Attack') {
        p.attacks += 1;
        if (isSuccess) p.attackPts += 1;
      } else if (ev.statType === 'Block' && (ev.outcome === 'Kill' || ev.outcome === 'Success')) {
        p.blockKill += 1;
      } else if (ev.statType === 'Serve' && ev.outcome === 'Ace') {
        p.aces += 1;
      } else if (
        (ev.statType === 'Serve' && ev.outcome === 'Fail') ||
        ev.statType === 'Unforced Error' ||
        ev.statType === 'Bad Pass' ||
        ev.statType === 'No Coverage' ||
        ev.statType === 'Touch Out'
      ) {
        p.errors += 1;
        if (ev.statType === 'No Coverage') p.noCoverage += 1;
      }
    });
    const players = Array.from(pMap.values()).map((p) => ({
      ...p,
      netImpact: p.attackPts + p.blockKill + p.aces - p.errors,
      convPct: pctNum(p.attackPts, p.attacks)
    })).sort((a, b) => (b.netImpact - a.netImpact) || (b.attackPts - a.attackPts));

    // Lineups / Rotations R1-R6
    const rots = {};
    [1, 2, 3, 4, 5, 6].forEach((r) => {
      rots[r] = { rotation: r, ourPts: 0, oppPts: 0, attacks: 0, kills: 0, frontRow: '', backRow: '', srvRun: rotRunMap[r].srv, recStuck: rotRunMap[r].rec, indices: [] };
    });
    setItems.forEach(({ ev, idx }) => {
      const r = Math.min(6, Math.max(1, Number(ev.rotation) || 1));
      const rec = rots[r];
      rec.indices.push(idx);
      if (ev.frontRow && !rec.frontRow) rec.frontRow = ev.frontRow;
      if (ev.backRow && !rec.backRow) rec.backRow = ev.backRow;
      if (ev.statType === 'Attack') {
        rec.attacks += 1;
        if (ev.outcome === 'Success' || ev.outcome === 'Point') rec.kills += 1;
      }
      if (isOurPt(ev)) rec.ourPts += 1;
      else if (isOppPt(ev)) rec.oppPts += 1;
    });

    const perSetConversion = [1, 2, 3].map((s) => {
      const evs = indexedEvents.filter(({ ev }) => Number(ev.set || 1) === s && (playerFilter === 'all' || String(ev.player) === String(playerFilter)));
      const cs = calc(evs);
      return { set: s, kills: cs.attackPts, total: cs.attacks, pct: cs.attackConversionPct };
    });

    return {
      activeSum,
      setSum,
      serveRallies,
      ptsWonOnServe,
      servePointWinPct: pctNum(ptsWonOnServe, serveRallies),
      receiveRallies,
      sideOuts,
      sideOutPct: pctNum(sideOuts, receiveRallies),
      bestOverallRun,
      worstOverallRec,
      servers,
      zones,
      players,
      rots,
      perSetConversion
    };
  }, [activeItems, setItems, indexedEvents, playerFilter, startingServeSide]);

  function triggerPlaylist(label, indices) {
    if (!onPlayPlaylist || !indices || !indices.length) return;
    onPlayPlaylist({ label, indices });
  }

  function downloadShareCardPng() {
    const sum = stats.activeSum;
    const W = 1080;
    const H = 1280;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    const roundRect = (x, y, w, h, r, fill, stroke) => {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
      if (fill) { ctx.fillStyle = fill; ctx.fill(); }
      if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 2; ctx.stroke(); }
    };

    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, W, H);

    // Header
    roundRect(48, 40, W - 96, 175, 28, '#0b2239');
    ctx.fillStyle = '#5eead4';
    ctx.font = 'bold 24px system-ui, -apple-system, sans-serif';
    ctx.fillText('BOSTONET CATCHBALL · VIDEO ROOM SUMMARY', 88, 96);
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 44px system-ui, -apple-system, sans-serif';
    ctx.fillText(String(matchName || 'Match Review').slice(0, 28), 88, 152);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '600 22px system-ui, -apple-system, sans-serif';
    ctx.fillText(`${matchDate || ''} · ${tier || ''} · ${events.length} tagged plays`, 88, 190);

    roundRect(W - 310, 74, 220, 108, 22, '#0ea5e9');
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.font = '900 48px system-ui, -apple-system, sans-serif';
    ctx.fillText(`${sum.ourPts} - ${sum.oppPts}`, W - 200, 136);
    ctx.font = 'bold 18px system-ui, -apple-system, sans-serif';
    ctx.fillText('US  vs  OPP', W - 200, 168);
    ctx.textAlign = 'left';

    // Points breakdown
    roundRect(48, 245, W - 96, 430, 28, '#ffffff', '#e2e8f0');
    ctx.fillStyle = '#0f172a';
    ctx.font = '900 36px system-ui, -apple-system, sans-serif';
    ctx.fillText('Where did our points come from?', 88, 306);
    ctx.fillStyle = '#64748b';
    ctx.font = '600 22px system-ui, -apple-system, sans-serif';
    ctx.fillText(`Breakdown of ${sum.ourPts} detected points won`, 88, 342);

    const bars = [
      { label: 'Attack', count: sum.attackPts, color: '#f97316' },
      { label: 'Block', count: sum.blockKill, color: '#84cc16' },
      { label: 'Serve (Ace)', count: sum.aces, color: '#38bdf8' },
      { label: 'Opponent Error', count: sum.oppErr, color: '#f59e0b' },
      { label: 'Unknown', count: sum.unknownOur, color: '#94a3b8' }
    ];
    bars.forEach((b, i) => {
      const y = 394 + i * 52;
      const pct = sum.ourPts ? Math.round((b.count / sum.ourPts) * 100) : 0;
      ctx.fillStyle = '#334155';
      ctx.font = 'bold 24px system-ui, -apple-system, sans-serif';
      ctx.fillText(b.label, 88, y);
      roundRect(320, y - 20, 480, 24, 12, '#f1f5f9');
      if (b.count > 0) roundRect(320, y - 20, Math.max(24, Math.round(4.8 * pct)), 24, 12, b.color);
      ctx.fillStyle = '#0f172a';
      ctx.font = '900 24px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(`${b.count} (${pct}%)`, W - 88, y);
      ctx.textAlign = 'left';
    });

    // Orange conversion card
    roundRect(48, 705, W - 96, 300, 28, '#fb923c');
    ctx.fillStyle = '#0f172a';
    ctx.font = '900 34px system-ui, -apple-system, sans-serif';
    ctx.fillText('How many attacks turned into points?', 88, 768);
    ctx.font = '900 72px system-ui, -apple-system, sans-serif';
    ctx.fillText(`${sum.attackPts} of ${sum.attacks}`, 88, 868);
    ctx.font = 'bold 26px system-ui, -apple-system, sans-serif';
    ctx.fillText(`tagged attacks converted · Ctr ${sum.centerPct}% / Line ${sum.linePct}%`, 88, 916);
    ctx.font = '700 22px system-ui, -apple-system, sans-serif';
    ctx.fillText(`Side-Out ${stats.sideOutPct}%  ·  Pts Won on Serve ${stats.servePointWinPct}%  ·  Best Serve Run ${stats.bestOverallRun.run}`, 88, 964);

    const cx = W - 205;
    const cy = 860;
    const rad = 86;
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 22;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, rad, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (sum.attackConversionPct / 100));
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 22;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.fillStyle = '#0f172a';
    ctx.textAlign = 'center';
    ctx.font = '900 44px system-ui, -apple-system, sans-serif';
    ctx.fillText(`${sum.attackConversionPct}%`, cx, cy + 15);
    ctx.textAlign = 'left';

    // Footer highlights
    const topP = stats.players[0];
    const bestR = Object.values(stats.rots).sort((a, b) => (b.ourPts - b.oppPts) - (a.ourPts - a.oppPts))[0];
    roundRect(48, 1035, (W - 120) / 2, 195, 24, '#ffffff', '#e2e8f0');
    roundRect(72 + (W - 120) / 2, 1035, (W - 120) / 2, 195, 24, '#ffffff', '#e2e8f0');

    ctx.fillStyle = '#64748b';
    ctx.font = 'bold 20px system-ui, -apple-system, sans-serif';
    ctx.fillText('TOP IMPACT PLAYER', 84, 1084);
    ctx.fillStyle = '#0f172a';
    ctx.font = '900 34px system-ui, -apple-system, sans-serif';
    ctx.fillText(topP ? `#${topP.number} ${topP.name || ''}`.trim().slice(0, 18) : '—', 84, 1138);
    ctx.fillStyle = '#0d9488';
    ctx.font = 'bold 22px system-ui, -apple-system, sans-serif';
    ctx.fillText(topP ? `Net ${topP.netImpact >= 0 ? '+' : ''}${topP.netImpact} · ${topP.attackPts}/${topP.attacks} Atk · ${topP.blockKill} Blk` : '', 84, 1184);

    const rx = 108 + (W - 120) / 2;
    ctx.fillStyle = '#64748b';
    ctx.font = 'bold 20px system-ui, -apple-system, sans-serif';
    ctx.fillText('STRONGEST ROTATION', rx, 1084);
    ctx.fillStyle = '#0f172a';
    ctx.font = '900 34px system-ui, -apple-system, sans-serif';
    ctx.fillText(bestR ? `Rotation R${bestR.rotation} (${bestR.ourPts}-${bestR.oppPts})` : '—', rx, 1138);
    ctx.fillStyle = '#e11d48';
    ctx.font = 'bold 22px system-ui, -apple-system, sans-serif';
    ctx.fillText(`Errors Given: ${sum.givenPts} (NC ${sum.noCoverage} · TO ${sum.touchOut})`, rx, 1184);

    const safeName = String(matchName || 'match').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'match';
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `bostonet-video-summary-${safeName}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, 'image/png');
  }

  const sum = stats.activeSum;
  const setSum = stats.setSum;
  const filterLabel = `${setFilter === 'all' ? 'All Sets' : `Set ${setFilter}`} · ${playerFilter === 'all' ? 'Full Team' : `#${playerFilter}`}`;

  const ourPointBars = [
    { label: 'Attack', count: sum.attackPts, bar: 'bg-orange-500', indices: sum.buckets.attackKill },
    { label: 'Block', count: sum.blockKill, bar: 'bg-lime-500', indices: sum.buckets.blockKill },
    { label: 'Serve (Ace)', count: sum.aces, bar: 'bg-sky-400', indices: sum.buckets.ace },
    { label: 'Opponent Error', count: sum.oppErr, bar: 'bg-amber-400', indices: sum.buckets.oppErr },
    { label: 'Unknown', count: sum.unknownOur, bar: 'bg-slate-400', indices: sum.buckets.unknownOur }
  ];
  const topOur = ourPointBars.slice().sort((a, b) => b.count - a.count)[0];
  const topOurPct = sum.ourPts ? Math.round((topOur.count / sum.ourPts) * 100) : 0;

  const oppPointBars = [
    { label: 'Point Conceded', count: sum.ptConceded, bar: 'bg-rose-500', indices: sum.buckets.ptConceded },
    { label: 'Unforced Error', count: sum.unfErr, bar: 'bg-red-600', indices: sum.buckets.unfErr },
    { label: 'No Coverage', count: sum.noCoverage, bar: 'bg-fuchsia-600', indices: sum.buckets.noCoverage },
    { label: 'Bad Pass', count: sum.badPass, bar: 'bg-orange-600', indices: sum.buckets.badPass },
    { label: 'Touch Out', count: sum.touchOut, bar: 'bg-amber-600', indices: sum.buckets.touchOut },
    { label: 'Bad Serve', count: sum.badServe, bar: 'bg-pink-500', indices: sum.buckets.badServe },
    ...(sum.unknownOpp > 0 ? [{ label: 'Unknown', count: sum.unknownOpp, bar: 'bg-slate-400', indices: sum.buckets.unknownOpp }] : [])
  ];
  const topOpp = oppPointBars.slice().sort((a, b) => b.count - a.count)[0];
  const topOppPct = sum.oppPts ? Math.round((topOpp.count / sum.oppPts) * 100) : 0;

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="inline-flex flex-wrap items-center gap-1 rounded-full bg-slate-900 p-1 shadow-inner">
          {[
            ['points', 'Points'],
            ['metrics', 'Metrics'],
            ['serve', 'Serve'],
            ['positions', 'Positions'],
            ['players', 'Players'],
            ['lineups', 'Lineups']
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setSubTab(key)}
              className={`px-3 py-1.5 rounded-full text-xs font-extrabold transition ${
                subTab === key
                  ? 'bg-lime-300 text-slate-950 shadow-sm'
                  : 'text-slate-200 hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={setFilter}
            onChange={(e) => setSetFilter(e.target.value)}
            className="text-xs font-bold bg-slate-100 border border-slate-200 rounded-xl px-2.5 py-1.5 text-navy-900"
          >
            <option value="all">All Sets</option>
            <option value="1">Set 1</option>
            <option value="2">Set 2</option>
            <option value="3">Set 3</option>
          </select>
          <select
            value={playerFilter}
            onChange={(e) => setPlayerFilter(e.target.value)}
            className="text-xs font-bold bg-slate-100 border border-slate-200 rounded-xl px-2.5 py-1.5 text-navy-900"
          >
            <option value="all">All Players</option>
            {playerOptions.map((o) => (
              <option key={o.num} value={o.num}>{o.label}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={downloadShareCardPng}
            disabled={!events.length}
            className="px-3 py-1.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-extrabold shadow-sm disabled:opacity-40"
          >
            Share Card (PNG)
          </button>
        </div>
      </div>

      {!events.length ? (
        <div className="rounded-xl bg-slate-50 border border-slate-200 p-6 text-center text-xs text-slate-500">
          Analyze a match video to populate the 6-tab Visual Statistics Dashboard.
        </div>
      ) : subTab === 'points' ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-2xl border border-slate-200 bg-slate-50/40 p-4 flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div>
                <h3 className="text-lg sm:text-xl font-black text-slate-900 tracking-tight">Where did our points come from?</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {sum.ourPts} points won · {filterLabel}{mediaAvailable ? ' · Click any row to watch clips' : ''}
                </p>
              </div>
              <div className="space-y-2">
                {ourPointBars.map((row) => {
                  const pct = sum.ourPts ? (row.count / sum.ourPts) * 100 : 0;
                  const pctTxt = sum.ourPts ? (pct % 1 === 0 ? `${pct.toFixed(0)}%` : `${pct.toFixed(1)}%`) : '0%';
                  const clickable = mediaAvailable && row.indices.length > 0;
                  return (
                    <button
                      key={row.label}
                      type="button"
                      disabled={!clickable}
                      onClick={() => triggerPlaylist(`${row.label} (${row.indices.length} clips)`, row.indices)}
                      className={`w-full grid grid-cols-12 items-center gap-2 text-xs sm:text-sm rounded-lg px-1.5 py-1 text-left transition ${
                        clickable ? 'hover:bg-white hover:shadow-xs cursor-pointer' : 'cursor-default'
                      }`}
                    >
                      <div className="col-span-4 font-bold text-slate-700 truncate flex items-center gap-1">
                        {clickable && <span className="text-[10px] text-sky-600">▶</span>}
                        <span>{row.label}</span>
                      </div>
                      <div className="col-span-5 h-3.5 rounded-full bg-slate-100 overflow-hidden">
                        <div className={`${row.bar} h-full rounded-full`} style={{ width: `${Math.max(row.count > 0 ? 4 : 0, Math.round(pct))}%` }} />
                      </div>
                      <div className="col-span-3 text-right font-extrabold tabular-nums text-navy-900">
                        {row.count} <span className="text-[11px] font-semibold text-slate-500">({pctTxt})</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="rounded-2xl bg-orange-400/90 text-slate-950 px-4 py-3 flex items-center justify-between gap-2 shadow-sm">
              <span className="text-xs sm:text-sm font-extrabold">
                {sum.ourPts ? `${topOurPct}% of our points came from ${topOur.label}` : 'No points scored in this filter yet'}
              </span>
              <span className="text-xl sm:text-2xl font-black tabular-nums">{sum.ourPts ? `${topOurPct}%` : '—'}</span>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-slate-50/40 p-4 flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div>
                <h3 className="text-lg sm:text-xl font-black text-slate-900 tracking-tight">Where did we lose points?</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {sum.oppPts} opponent points · {filterLabel}{mediaAvailable ? ' · Click any row to watch clips' : ''}
                </p>
              </div>
              <div className="space-y-2">
                {oppPointBars.map((row) => {
                  const pct = sum.oppPts ? (row.count / sum.oppPts) * 100 : 0;
                  const pctTxt = sum.oppPts ? (pct % 1 === 0 ? `${pct.toFixed(0)}%` : `${pct.toFixed(1)}%`) : '0%';
                  const clickable = mediaAvailable && row.indices.length > 0;
                  return (
                    <button
                      key={row.label}
                      type="button"
                      disabled={!clickable}
                      onClick={() => triggerPlaylist(`${row.label} (${row.indices.length} clips)`, row.indices)}
                      className={`w-full grid grid-cols-12 items-center gap-2 text-xs sm:text-sm rounded-lg px-1.5 py-1 text-left transition ${
                        clickable ? 'hover:bg-white hover:shadow-xs cursor-pointer' : 'cursor-default'
                      }`}
                    >
                      <div className="col-span-4 font-bold text-slate-700 truncate flex items-center gap-1">
                        {clickable && <span className="text-[10px] text-rose-600">▶</span>}
                        <span>{row.label}</span>
                      </div>
                      <div className="col-span-5 h-3.5 rounded-full bg-slate-100 overflow-hidden">
                        <div className={`${row.bar} h-full rounded-full`} style={{ width: `${Math.max(row.count > 0 ? 4 : 0, Math.round(pct))}%` }} />
                      </div>
                      <div className="col-span-3 text-right font-extrabold tabular-nums text-navy-900">
                        {row.count} <span className="text-[11px] font-semibold text-slate-500">({pctTxt})</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="rounded-2xl bg-rose-100 border border-rose-200 text-rose-950 px-4 py-3 flex items-center justify-between gap-2">
              <span className="text-xs sm:text-sm font-extrabold">
                {sum.oppPts ? `${topOppPct}% of lost points came from ${topOpp.label}` : 'Zero opponent points in this filter'}
              </span>
              <span className="text-xl sm:text-2xl font-black tabular-nums">{sum.oppPts ? `${topOppPct}%` : '0%'}</span>
            </div>
          </div>
        </div>
      ) : subTab === 'metrics' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-6 rounded-2xl bg-gradient-to-br from-orange-400 to-orange-500 text-slate-950 p-5 flex flex-col justify-between gap-4 shadow-sm">
            <div>
              <div className="text-[11px] font-extrabold uppercase tracking-wider text-slate-900/75">{filterLabel}</div>
              <h3 className="text-xl sm:text-2xl font-black tracking-tight mt-0.5">How many attacks turned into points?</h3>
            </div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-3xl sm:text-4xl font-black tabular-nums">
                  {sum.attackPts} <span className="text-lg font-extrabold opacity-80">of {sum.attacks}</span>
                </div>
                <div className="text-xs sm:text-sm font-bold text-slate-900/80 mt-0.5">tagged attacks converted</div>
                <div className="flex flex-wrap gap-1.5 mt-3 text-[11px] font-extrabold">
                  <span className="px-2 py-0.5 rounded-full bg-white/40">Kills: {sum.attackPts}</span>
                  <span className="px-2 py-0.5 rounded-full bg-white/40">Dug/In-Play: {Math.max(0, sum.attacks - sum.attackPts - sum.intoBlock)}</span>
                  <span className="px-2 py-0.5 rounded-full bg-white/40">Into Blk: {sum.intoBlock}</span>
                </div>
              </div>
              <Donut pct={sum.attackConversionPct} size={118} stroke="#0f172a" track="rgba(255,255,255,0.45)" textColor="#0f172a" />
            </div>
            {mediaAvailable && sum.buckets.attackAll.length > 0 && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => triggerPlaylist(`All Tagged Attacks (${sum.buckets.attackAll.length})`, sum.buckets.attackAll)}
                  className="px-3 py-1.5 rounded-xl bg-slate-950 text-white text-xs font-extrabold hover:bg-slate-800"
                >
                  ▶ Watch All {sum.buckets.attackAll.length} Attacks
                </button>
                {sum.buckets.attackDug.length > 0 && (
                  <button
                    type="button"
                    onClick={() => triggerPlaylist(`Non-Scoring / Dug Attacks (${sum.buckets.attackDug.length})`, sum.buckets.attackDug)}
                    className="px-3 py-1.5 rounded-xl bg-white/45 hover:bg-white/65 text-slate-950 text-xs font-extrabold"
                  >
                    ▶ Watch {sum.buckets.attackDug.length} Dug Attacks
                  </button>
                )}
              </div>
            )}
            <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-900/15 text-center">
              {stats.perSetConversion.map((sb) => (
                <div key={sb.set} className="rounded-xl bg-white/30 px-2 py-1.5">
                  <div className="text-[10px] font-extrabold uppercase">Set {sb.set}</div>
                  <div className="text-sm font-black tabular-nums">{sb.total ? `${sb.pct}%` : '—'}</div>
                  <div className="text-[10px] font-bold opacity-80">{sb.kills}/{sb.total}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-6 grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 flex flex-col items-center justify-between text-center gap-2">
              <div className="text-xs font-extrabold uppercase tracking-wider text-slate-600">Side-Out %</div>
              <Donut pct={stats.sideOutPct} size={94} stroke="#0d9488" track="#e2e8f0" />
              <div className="text-[11px] font-bold text-slate-600">{stats.sideOuts}/{stats.receiveRallies} receive rallies won</div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 flex flex-col items-center justify-between text-center gap-2">
              <div className="text-xs font-extrabold uppercase tracking-wider text-slate-600">Serve Pt Win %</div>
              <Donut pct={stats.servePointWinPct} size={94} stroke="#0284c7" track="#e2e8f0" />
              <div className="text-[11px] font-bold text-slate-600">{stats.ptsWonOnServe}/{stats.serveRallies} pts won on serve</div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 flex flex-col items-center justify-between text-center gap-2">
              <div className="text-xs font-extrabold uppercase tracking-wider text-slate-600">Earned Share</div>
              <Donut pct={pctNum(sum.earnedPts, sum.ourPts)} size={94} stroke="#16a34a" track="#e2e8f0" />
              <div className="text-[11px] font-bold text-slate-600">{sum.earnedPts}/{sum.ourPts} pts earned directly</div>
            </div>
            <div className="sm:col-span-3 rounded-2xl border border-slate-200 bg-white p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-extrabold text-navy-900">Placement Kill Rates:</span>
              <span className="px-2.5 py-1 rounded-lg bg-sky-50 text-sky-900 font-bold">Center: {sum.centerS}/{sum.centerS + sum.centerF} ({sum.centerPct}%)</span>
              <span className="px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-900 font-bold">Line: {sum.lineS}/{sum.lineS + sum.lineF} ({sum.linePct}%)</span>
              <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-900 font-bold">Block Kills: {sum.blockKill} (Soft {sum.blockSoft})</span>
            </div>
          </div>
        </div>
      ) : subTab === 'serve' ? (
        <div className="space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            <div className="rounded-2xl bg-sky-50 border border-sky-200 p-3 text-center">
              <div className="text-[10px] font-extrabold uppercase text-sky-700">Aces</div>
              <div className="text-2xl font-black text-sky-950 tabular-nums mt-0.5">{setSum.aces}</div>
            </div>
            <div className="rounded-2xl bg-rose-50 border border-rose-200 p-3 text-center">
              <div className="text-[10px] font-extrabold uppercase text-rose-700">Bad Serves</div>
              <div className="text-2xl font-black text-rose-950 tabular-nums mt-0.5">{setSum.badServe}</div>
            </div>
            <div className="rounded-2xl bg-emerald-50 border border-emerald-200 p-3 text-center">
              <div className="text-[10px] font-extrabold uppercase text-emerald-700">Serve-In %</div>
              <div className="text-2xl font-black text-emerald-950 tabular-nums mt-0.5">
                {pctNum(Math.max(0, stats.serveRallies - setSum.badServe), stats.serveRallies)}%
              </div>
            </div>
            <div className="rounded-2xl bg-teal-50 border border-teal-200 p-3 text-center">
              <div className="text-[10px] font-extrabold uppercase text-teal-700">Best Serve Run</div>
              <div className="text-2xl font-black text-teal-950 tabular-nums mt-0.5">{stats.bestOverallRun.run}</div>
              <div className="text-[10px] font-semibold text-teal-800">{stats.bestOverallRun.player ? `#${stats.bestOverallRun.player}` : '—'}</div>
            </div>
            <div className="col-span-2 sm:col-span-1 rounded-2xl bg-amber-50 border border-amber-200 p-3 text-center">
              <div className="text-[10px] font-extrabold uppercase text-amber-800">Pts Won on Srv</div>
              <div className="text-2xl font-black text-amber-950 tabular-nums mt-0.5">{stats.servePointWinPct}%</div>
              <div className="text-[10px] font-semibold text-amber-800">{stats.ptsWonOnServe}/{stats.serveRallies} rallies</div>
            </div>
          </div>
          <div className="overflow-x-auto rounded-2xl border border-slate-200">
            <table className="w-full text-xs sm:text-sm border-collapse">
              <thead className="bg-slate-900 text-white text-[11px] uppercase tracking-wider">
                <tr>
                  <th className="py-2 px-3 text-left">Server</th>
                  <th className="py-2 px-2 text-center">Aces</th>
                  <th className="py-2 px-2 text-center">Bad Srv</th>
                  <th className="py-2 px-2 text-center">Srv Rallies</th>
                  <th className="py-2 px-2 text-center">Pts Won</th>
                  <th className="py-2 px-2 text-center">Win %</th>
                  <th className="py-2 px-2 text-center">Best Run</th>
                  {mediaAvailable && <th className="py-2 px-2 text-center">Clips</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 tabular-nums">
                {stats.servers.length ? stats.servers.map((s) => (
                  <tr key={s.number} className="hover:bg-slate-50">
                    <td className="py-2 px-3 font-extrabold text-navy-900">
                      {s.number === 'Team' ? 'Unassigned' : `#${s.number}${s.name ? ` ${s.name}` : ''}`}
                    </td>
                    <td className="py-2 px-2 text-center font-bold text-sky-700">{s.aces}</td>
                    <td className="py-2 px-2 text-center font-bold text-rose-700">{s.badServes}</td>
                    <td className="py-2 px-2 text-center text-slate-700">{s.rallies}</td>
                    <td className="py-2 px-2 text-center font-bold text-emerald-700">{s.ptsWon}</td>
                    <td className="py-2 px-2 text-center font-extrabold">{pctNum(s.ptsWon, s.rallies)}%</td>
                    <td className="py-2 px-2 text-center">
                      <span className="px-2 py-0.5 rounded-full bg-teal-100 text-teal-900 font-extrabold">{s.bestRun}</span>
                    </td>
                    {mediaAvailable && (
                      <td className="py-2 px-2 text-center">
                        <button
                          type="button"
                          onClick={() => triggerPlaylist(`Server ${s.number === 'Team' ? 'Unassigned' : '#' + s.number} (${s.indices.length} clips)`, s.indices)}
                          className="px-2 py-0.5 rounded-lg bg-sky-100 hover:bg-sky-200 text-sky-900 text-[11px] font-bold"
                        >
                          ▶ {s.indices.length}
                        </button>
                      </td>
                    )}
                  </tr>
                )) : (
                  <tr>
                    <td colSpan={mediaAvailable ? 8 : 7} className="py-4 text-center text-slate-400">No serve rallies in this filter yet.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : subTab === 'positions' ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-slate-700">
              Court Position Breakdown (<code className="bg-slate-100 px-1 rounded">Z1–Z6</code>){mediaAvailable ? ' · Click any zone to watch clips' : ''}
            </span>
            <div className="flex flex-wrap gap-2">
              <span className="px-2.5 py-1 rounded-full bg-sky-100 text-sky-900 font-extrabold">
                Front Row: +{[4, 3, 2].reduce((a, z) => a + stats.zones[z].ptsWon, 0)} / -{[4, 3, 2].reduce((a, z) => a + stats.zones[z].ptsLost, 0)}
              </span>
              <span className="px-2.5 py-1 rounded-full bg-indigo-100 text-indigo-900 font-extrabold">
                Back Row: +{[5, 6, 1].reduce((a, z) => a + stats.zones[z].ptsWon, 0)} / -{[5, 6, 1].reduce((a, z) => a + stats.zones[z].ptsLost, 0)}
              </span>
            </div>
          </div>
          <div className="rounded-2xl border-2 border-navy-900/20 bg-amber-50/70 p-3 space-y-2.5">
            <div className="text-center text-[10px] font-black uppercase tracking-[0.25em] text-white bg-navy-900 rounded-lg py-1">NET</div>
            {[[4, 3, 2], [5, 6, 1]].map((rowZones, rIdx) => (
              <React.Fragment key={rIdx}>
                {rIdx === 1 && <div className="border-t-2 border-dashed border-amber-400/80 my-1" />}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {rowZones.map((z) => {
                    const r = stats.zones[z];
                    const net = r.ptsWon - r.ptsLost;
                    const clickable = mediaAvailable && r.indices.length > 0;
                    return (
                      <div
                        key={z}
                        onClick={() => clickable && triggerPlaylist(`Zone Z${z} · ${r.label} (${r.indices.length} clips)`, r.indices)}
                        className={`rounded-xl border-2 p-3 bg-white/95 flex flex-col justify-between gap-2 transition ${
                          r.noCoverage >= 2 ? 'border-fuchsia-400' : net > 0 ? 'border-emerald-300' : net < 0 ? 'border-rose-300' : 'border-slate-200'
                        } ${clickable ? 'cursor-pointer hover:shadow-md' : ''}`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <div>
                            <span className="inline-block px-1.5 py-0.5 rounded bg-navy-900 text-white text-[10px] font-black">Z{z}</span>
                            <span className="text-[11px] font-extrabold text-slate-700 ml-1">{r.label}</span>
                          </div>
                          <span className={`text-xs font-black px-2 py-0.5 rounded-full ${net > 0 ? 'bg-emerald-100 text-emerald-800' : net < 0 ? 'bg-rose-100 text-rose-800' : 'bg-slate-100 text-slate-600'}`}>
                            {net > 0 ? `+${net}` : net}
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-1 text-center text-[11px]">
                          <div className="rounded-lg bg-orange-50 py-1">
                            <div className="text-[9px] font-bold text-orange-700 uppercase">Kills</div>
                            <div className="font-black text-orange-950">{r.kills}/{r.attacks}</div>
                          </div>
                          <div className="rounded-lg bg-emerald-50 py-1">
                            <div className="text-[9px] font-bold text-emerald-700 uppercase">Won</div>
                            <div className="font-black text-emerald-950">{r.ptsWon}</div>
                          </div>
                          <div className="rounded-lg bg-rose-50 py-1">
                            <div className="text-[9px] font-bold text-rose-700 uppercase">Lost</div>
                            <div className="font-black text-rose-950">{r.ptsLost}</div>
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-1 text-[10px] font-bold text-slate-500">
                          <span>Kill {pctNum(r.kills, r.attacks)}%{r.noCoverage > 0 ? ` · NC ${r.noCoverage}` : ''}</span>
                          {clickable && <span className="text-sky-700 font-extrabold">▶ {r.indices.length} clips</span>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </React.Fragment>
            ))}
          </div>
        </div>
      ) : subTab === 'players' ? (
        stats.players.length ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {stats.players.map((p) => (
              <div key={p.number} className="rounded-2xl border border-slate-200 bg-slate-50/50 p-3.5 flex items-center justify-between gap-3">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    <span className="px-2 py-0.5 rounded-lg bg-navy-900 text-white text-xs font-black">#{p.number}</span>
                    <span className="font-extrabold text-sm text-navy-900 truncate">{p.name || 'Player'}</span>
                  </div>
                  <div className="text-[11px] font-bold text-slate-600">
                    Atk {p.attackPts}/{p.attacks} · Blk {p.blockKill} · Ace {p.aces} · Err {p.errors}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-extrabold">
                    <span className={`px-2 py-0.5 rounded-full ${p.netImpact > 0 ? 'bg-emerald-100 text-emerald-800' : p.netImpact < 0 ? 'bg-rose-100 text-rose-800' : 'bg-slate-200 text-slate-700'}`}>
                      Net {p.netImpact > 0 ? `+${p.netImpact}` : p.netImpact}
                    </span>
                    {mediaAvailable && p.indices.length > 0 && (
                      <button
                        type="button"
                        onClick={() => triggerPlaylist(`#${p.number} ${p.name || ''} (${p.indices.length} clips)`.trim(), p.indices)}
                        className="px-2 py-0.5 rounded-full bg-sky-100 hover:bg-sky-200 text-sky-900"
                      >
                        ▶ Watch {p.indices.length}
                      </button>
                    )}
                  </div>
                </div>
                <Donut pct={p.convPct} size={66} stroke="#f97316" track="#e2e8f0" />
              </div>
            ))}
          </div>
        ) : (
          <div className="rounded-xl bg-slate-50 p-5 text-center text-xs text-slate-400">No individual player actions in this filter yet.</div>
        )
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {[1, 2, 3, 4, 5, 6].map((r) => {
            const row = stats.rots[r];
            const diff = row.ourPts - row.oppPts;
            return (
              <div
                key={r}
                className={`rounded-2xl border p-3.5 space-y-2 ${
                  diff > 0 ? 'bg-emerald-50/40 border-emerald-200' : diff < 0 ? 'bg-rose-50/40 border-rose-200' : 'bg-slate-50/60 border-slate-200'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-black text-navy-900">Rotation R{r}</span>
                  <span className={`px-2.5 py-0.5 rounded-full text-xs font-black ${diff > 0 ? 'bg-emerald-600 text-white' : diff < 0 ? 'bg-rose-600 text-white' : 'bg-slate-200 text-slate-700'}`}>
                    {row.ourPts} - {row.oppPts} ({diff > 0 ? `+${diff}` : diff})
                  </span>
                </div>
                <div className="text-[11px] font-bold text-slate-700 space-y-0.5">
                  <div className="truncate"><span className="text-sky-700">Front:</span> {row.frontRow || '—'}</div>
                  <div className="truncate"><span className="text-indigo-700">Back:</span> {row.backRow || '—'}</div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10px] font-extrabold pt-1 border-t border-slate-200/70">
                  <div className="flex flex-wrap gap-1">
                    <span className="px-2 py-0.5 rounded bg-white border border-slate-200">Atk {row.kills}/{row.attacks}</span>
                    <span className="px-2 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200">Srv Run {row.srvRun}</span>
                    <span className="px-2 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-200">Rec Stuck {row.recStuck}</span>
                  </div>
                  {mediaAvailable && row.indices.length > 0 && (
                    <button
                      type="button"
                      onClick={() => triggerPlaylist(`Rotation R${r} (${row.indices.length} clips)`, row.indices)}
                      className="px-2 py-0.5 rounded-lg bg-sky-100 hover:bg-sky-200 text-sky-900"
                    >
                      ▶ {row.indices.length}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
