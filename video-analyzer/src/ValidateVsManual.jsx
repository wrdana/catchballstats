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
  ) return true;
  if (ev.statType === 'Serve' && ev.outcome === 'Fail') return true;
  if (ev.statType === 'Unknown' && ev.outcome === 'Opp Point') return true;
  return false;
}

function pctNum(num, den) {
  return den > 0 ? Math.round((num / den) * 100) : 0;
}

function splitCsvLine(line, sep) {
  if (sep === '\t') return line.split('\t').map((s) => s.trim());
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseManualText(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return [];
  // Support JSON export from Manual Tracker
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.events)
          ? parsed.events
          : [];
      return list
        .filter((e) => e && e.statType)
        .map((e, i) => ({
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
    } catch {
      // fall through to TSV/CSV
    }
  }

  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const sep = lines[0].includes('\t') ? '\t' : ',';
  const rows = lines.map((l) => splitCsvLine(l, sep));
  const out = [];
  rows.forEach((cols, idx) => {
    if (!cols.length) return;
    // Skip header rows
    const joined = cols.join(' ').toLowerCase();
    if (idx === 0 && (joined.includes('stat type') || joined.includes('outcome') || joined.includes('rotation'))) {
      return;
    }
    // Standard 10-12 col Match Log: Date, Match, Tier, Set, Rotation, Player #, Name, Stat Type, Zone, Outcome, Front, Back
    if (cols.length >= 10) {
      const statType = cols[7] || '';
      if (!statType) return;
      out.push({
        id: `m_${idx + 1}`,
        date: cols[0] || '',
        match: cols[1] || '',
        tier: cols[2] || '',
        set: Number(cols[3]) || 1,
        rotation: Number(cols[4]) || 1,
        player: String(cols[5] || 'Team').replace(/^#/, '').trim() || 'Team',
        playerName: cols[6] || '',
        statType,
        zone: cols[8] || '',
        outcome: cols[9] || ''
      });
    } else if (cols.length >= 5) {
      // Compact 5-6 col format: Set, Rot, Player, Stat Type, Zone, Outcome
      const statType = cols[3] || '';
      if (!statType) return;
      out.push({
        id: `m_${idx + 1}`,
        date: '',
        match: 'Pasted Set',
        tier: '',
        set: Number(cols[0]) || 1,
        rotation: Number(cols[1]) || 1,
        player: String(cols[2] || 'Team').replace(/^#/, '').trim() || 'Team',
        playerName: '',
        statType,
        zone: cols[4] || '',
        outcome: cols[5] || ''
      });
    }
  });
  return out;
}

function tallyEvents(events) {
  const c = {
    ourPts: 0,
    oppPts: 0,
    totalPts: 0,
    attackTotal: 0,
    attackKill: 0,
    attackDug: 0,
    attackBlocked: 0,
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
    byPlayer: new Map()
  };

  const ensureP = (num, name) => {
    const k = String(num || 'Team');
    if (!c.byPlayer.has(k)) {
      c.byPlayer.set(k, { number: k, name: name || '', attacks: 0, kills: 0, dug: 0, blocks: 0, aces: 0, errors: 0 });
    }
    const r = c.byPlayer.get(k);
    if (name && !r.name) r.name = name;
    return r;
  };

  events.forEach((ev) => {
    if (!ev || ev.statType === 'Substitution' || ev.statType === 'Timeout' || ev.statType === 'Set End') return;
    if (isOurPt(ev)) c.ourPts += 1;
    else if (isOppPt(ev)) c.oppPts += 1;

    const p = ev.player && ev.player !== 'Team' ? ensureP(ev.player, ev.playerName) : null;
    const isSuccess = ev.outcome === 'Success' || ev.outcome === 'Point';

    if (ev.statType === 'Attack') {
      c.attackTotal += 1;
      if (p) p.attacks += 1;
      if (isSuccess) {
        c.attackKill += 1;
        if (p) p.kills += 1;
      } else if (ev.outcome === 'Blocked' || ev.zone === 'Blocked') {
        c.attackBlocked += 1;
      } else {
        c.attackDug += 1;
        if (p) p.dug += 1;
      }
    } else if (ev.statType === 'Block') {
      if (ev.outcome === 'Kill' || ev.outcome === 'Success') {
        c.blockKill += 1;
        if (p) p.blocks += 1;
      } else if (ev.outcome === 'Soft') {
        c.blockSoft += 1;
      }
    } else if (ev.statType === 'Serve') {
      if (ev.outcome === 'Ace') {
        c.serveAce += 1;
        if (p) p.aces += 1;
      } else if (ev.outcome === 'Fail') {
        c.serveFail += 1;
        if (p) p.errors += 1;
      }
    } else if (ev.statType === 'Opponent Error') {
      c.oppErr += 1;
    } else if (ev.statType === 'Unforced Error') {
      c.unfErr += 1;
      if (p) p.errors += 1;
    } else if (ev.statType === 'Bad Pass') {
      c.badPass += 1;
      if (p) p.errors += 1;
    } else if (ev.statType === 'No Coverage') {
      c.noCoverage += 1;
      if (p) p.errors += 1;
    } else if (ev.statType === 'Touch Out') {
      c.touchOut += 1;
      if (p) p.errors += 1;
    } else if (ev.statType === 'Point Conceded') {
      c.ptConceded += 1;
    } else if (ev.statType === 'Unknown') {
      if (ev.outcome === 'Opp Point') c.unknownOpp += 1;
      else c.unknownOur += 1;
    }
  });

  c.totalPts = c.ourPts + c.oppPts;
  c.attackConvPct = pctNum(c.attackKill, c.attackTotal);
  return c;
}

export default function ValidateVsManual({
  aiEvents = [],
  jobMatchName = '',
  jobSetNumber = 1,
  sheetExecUrl = '',
  onLoadSheetLog,
  onApplyCalibrationHint,
  onNotify
}) {
  const [manualEventsAll, setManualEventsAll] = useState([]);
  const [selectedSliceKey, setSelectedSliceKey] = useState('all');
  const [aiSetFilter, setAiSetFilter] = useState(String(jobSetNumber || 'all'));
  const [pasteText, setPasteText] = useState('');
  const [loadingSheet, setLoadingSheet] = useState(false);

  const manualSlices = useMemo(() => {
    const map = new Map();
    manualEventsAll.forEach((ev) => {
      const key = `${ev.date || ''}|${ev.match || 'Manual Log'}|S${ev.set || 1}`;
      if (!map.has(key)) {
        map.set(key, {
          key,
          label: `${ev.date ? `${ev.date} · ` : ''}${ev.match || 'Manual Log'} · Set ${ev.set || 1}`,
          count: 0
        });
      }
      map.get(key).count += 1;
    });
    return Array.from(map.values());
  }, [manualEventsAll]);

  const manualSliceEvents = useMemo(() => {
    if (selectedSliceKey === 'all') return manualEventsAll;
    return manualEventsAll.filter((ev) => `${ev.date || ''}|${ev.match || 'Manual Log'}|S${ev.set || 1}` === selectedSliceKey);
  }, [manualEventsAll, selectedSliceKey]);

  const aiSliceEvents = useMemo(() => {
    if (aiSetFilter === 'all') return aiEvents;
    return aiEvents.filter((ev) => String(ev.set || 1) === String(aiSetFilter));
  }, [aiEvents, aiSetFilter]);

  const aiTally = useMemo(() => tallyEvents(aiSliceEvents), [aiSliceEvents]);
  const manTally = useMemo(() => tallyEvents(manualSliceEvents), [manualSliceEvents]);

  async function handleFetchSheet() {
    if (!onLoadSheetLog) return;
    setLoadingSheet(true);
    try {
      const evs = await onLoadSheetLog();
      setManualEventsAll(evs);
      // Auto-select closest matching match+set
      const targetMatch = String(jobMatchName || '').trim().toLowerCase();
      const slices = new Map();
      evs.forEach((ev) => {
        const key = `${ev.date || ''}|${ev.match || 'Manual Log'}|S${ev.set || 1}`;
        slices.set(key, { key, match: String(ev.match || '').toLowerCase(), set: Number(ev.set) || 1 });
      });
      const sliceList = Array.from(slices.values());
      const exact = sliceList.find((s) => targetMatch && s.match.includes(targetMatch) && s.set === Number(jobSetNumber))
        || sliceList.find((s) => targetMatch && s.match.includes(targetMatch))
        || sliceList[sliceList.length - 1];
      setSelectedSliceKey(exact ? exact.key : 'all');
      if (exact) setAiSetFilter(String(exact.set));
      onNotify?.('success', `Loaded ${evs.length} manual log rows from your connected Google Sheet.`);
    } catch (err) {
      onNotify?.('error', err?.message || 'Could not load manual log from Google Sheet.');
    } finally {
      setLoadingSheet(false);
    }
  }

  function handleParsePaste() {
    const parsed = parseManualText(pasteText);
    if (!parsed.length) {
      onNotify?.('error', 'Could not parse any rows. Paste Match Log TSV/CSV (columns A:J or A:L) or JSON export.');
      return;
    }
    setManualEventsAll(parsed);
    const first = parsed[0];
    const firstKey = `${first.date || ''}|${first.match || 'Manual Log'}|S${first.set || 1}`;
    const uniqueSets = new Set(parsed.map((e) => `${e.date || ''}|${e.match || 'Manual Log'}|S${e.set || 1}`));
    setSelectedSliceKey(uniqueSets.size === 1 ? firstKey : 'all');
    onNotify?.('success', `Loaded ${parsed.length} manual events for validation.`);
  }

  function handleFileUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const txt = String(reader.result || '');
      setPasteText(txt.slice(0, 60000));
      const parsed = parseManualText(txt);
      if (!parsed.length) {
        onNotify?.('error', 'Uploaded file had no recognizable Match Log rows.');
        return;
      }
      setManualEventsAll(parsed);
      const uniqueSets = new Set(parsed.map((ev) => `${ev.date || ''}|${ev.match || 'Manual Log'}|S${ev.set || 1}`));
      if (uniqueSets.size === 1) {
        setSelectedSliceKey(Array.from(uniqueSets)[0]);
      } else {
        setSelectedSliceKey('all');
      }
      onNotify?.('success', `Imported ${parsed.length} manual events from ${file.name}.`);
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  const statRows = [
    { label: 'Attack Kills (Success, +1)', ai: aiTally.attackKill, man: manTally.attackKill, highlight: true },
    { label: 'Attack Dug / In-Play (Fail, 0 pt)', ai: aiTally.attackDug, man: manTally.attackDug, highlight: true },
    { label: 'Attack Into Block (Blocked, 0 pt)', ai: aiTally.attackBlocked, man: manTally.attackBlocked, highlight: true },
    { label: 'Block Kills (+1)', ai: aiTally.blockKill, man: manTally.blockKill },
    { label: 'Serve Aces (+1)', ai: aiTally.serveAce, man: manTally.serveAce },
    { label: 'Opponent Errors (+1)', ai: aiTally.oppErr, man: manTally.oppErr },
    { label: 'Bad Serves (-1)', ai: aiTally.serveFail, man: manTally.serveFail },
    { label: 'Unforced Errors (-1)', ai: aiTally.unfErr, man: manTally.unfErr },
    { label: 'Bad Pass (-1)', ai: aiTally.badPass, man: manTally.badPass },
    { label: 'No Coverage (-1)', ai: aiTally.noCoverage, man: manTally.noCoverage },
    { label: 'Touch Out (-1)', ai: aiTally.touchOut, man: manTally.touchOut },
    { label: 'Point Conceded (-1)', ai: aiTally.ptConceded, man: manTally.ptConceded },
    { label: 'Unknown (Needs Review)', ai: aiTally.unknownOur + aiTally.unknownOpp, man: manTally.unknownOur + manTally.unknownOpp }
  ];

  const allPlayerNums = useMemo(() => {
    const s = new Set([...aiTally.byPlayer.keys(), ...manTally.byPlayer.keys()]);
    return Array.from(s).sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
  }, [aiTally, manTally]);

  function buildValidationReportText() {
    const lines = [
      `=== CATCHBALL VIDEO AI VALIDATION REPORT ===`,
      `Match: ${jobMatchName || 'Current Video'} (AI Set: ${aiSetFilter} vs Manual Slice: ${selectedSliceKey})`,
      `Score: AI ${aiTally.ourPts}-${aiTally.oppPts} (${aiTally.totalPts} pts) vs Manual ${manTally.ourPts}-${manTally.oppPts} (${manTally.totalPts} pts) -> Points Recall: ${pctNum(aiTally.totalPts, manTally.totalPts)}%`,
      `Total Attacks: AI ${aiTally.attackTotal} vs Manual ${manTally.attackTotal} -> Attack Recall: ${pctNum(aiTally.attackTotal, manTally.attackTotal)}%`,
      `Attack Conversion: AI ${aiTally.attackKill}/${aiTally.attackTotal} (${aiTally.attackConvPct}%) vs Manual ${manTally.attackKill}/${manTally.attackTotal} (${manTally.attackConvPct}%)`,
      `Non-Scoring Dug Attacks: AI ${aiTally.attackDug} vs Manual ${manTally.attackDug} (Diff: ${aiTally.attackDug - manTally.attackDug})`,
      '',
      'Stat Breakdown (AI vs Manual):',
      ...statRows.map((r) => `- ${r.label}: AI ${r.ai} vs Manual ${r.man} (${r.ai - r.man >= 0 ? '+' : ''}${r.ai - r.man})`),
      '',
      'Player Attack Breakdown (AI vs Manual):',
      ...allPlayerNums.map((num) => {
        const a = aiTally.byPlayer.get(num) || { attacks: 0, kills: 0, errors: 0, name: '' };
        const m = manTally.byPlayer.get(num) || { attacks: 0, kills: 0, errors: 0, name: '' };
        const nm = m.name || a.name || '';
        return `- #${num} ${nm}: Attacks AI ${a.attacks} vs Man ${m.attacks} | Kills AI ${a.kills} vs Man ${m.kills} | Err AI ${a.errors} vs Man ${m.errors}`;
      })
    ];
    return lines.join('\n');
  }

  function handleCopyReport() {
    const txt = buildValidationReportText();
    navigator.clipboard?.writeText(txt).then(
      () => onNotify?.('success', 'Copied Validation Report to clipboard!'),
      () => onNotify?.('error', 'Clipboard copy failed.')
    );
  }

  function handleApplyHint() {
    const hints = [];
    if (aiTally.attackDug < manTally.attackDug - 3) {
      hints.push(`Log ALL non-scoring dug attacks (manual had ${manTally.attackDug} dug attacks vs AI ${aiTally.attackDug}).`);
    }
    if (aiTally.totalPts < manTally.totalPts - 3) {
      hints.push(`Watch closely for quick points (manual had ${manTally.totalPts} total points vs AI ${aiTally.totalPts}).`);
    }
    const missedPlayers = allPlayerNums
      .map((num) => {
        const a = aiTally.byPlayer.get(num)?.attacks || 0;
        const m = manTally.byPlayer.get(num)?.attacks || 0;
        return { num, diff: m - a };
      })
      .filter((x) => x.diff >= 3)
      .sort((a, b) => b.diff - a.diff)
      .slice(0, 3);
    if (missedPlayers.length) {
      hints.push(`Pay extra attention to attacks by ${missedPlayers.map((x) => `#${x.num}`).join(', ')}.`);
    }
    const finalHint = hints.join(' ') || `Calibrate against manual ground truth (${manTally.ourPts}-${manTally.oppPts}, ${manTally.attackTotal} attacks).`;
    onApplyCalibrationHint?.(finalHint);
  }

  const hasManual = manualSliceEvents.length > 0;
  const ptsRecall = pctNum(aiTally.totalPts, manTally.totalPts);
  const atkRecall = pctNum(aiTally.attackTotal, manTally.attackTotal);
  const dugRecall = pctNum(aiTally.attackDug, manTally.attackDug);

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base sm:text-lg font-black text-navy-900">
            Validate Video AI vs. Manual Tagging
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Compare this AI-analyzed set against your manual Match Log (Google Sheet, TSV paste, or CSV/JSON export) to measure exact <strong>Points Recall</strong>, <strong>Attack Attempts Recall</strong>, and <strong>Player Attribution</strong>.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loadingSheet || !sheetExecUrl.trim()}
            onClick={handleFetchSheet}
            title={!sheetExecUrl.trim() ? 'Paste your Apps Script /exec URL in Step 1 first' : 'Load manual Match Log directly from your connected Google Sheet'}
            className="px-3 py-1.5 rounded-xl bg-aqua-500 hover:bg-aqua-600 text-white text-xs font-extrabold shadow-sm disabled:opacity-40"
          >
            {loadingSheet ? 'Loading Sheet...' : 'Load from Connected Sheet'}
          </button>
          <label className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-navy-900 text-xs font-bold cursor-pointer">
            <span>Upload CSV / JSON</span>
            <input type="file" accept=".csv,.tsv,.txt,.json" onChange={handleFileUpload} className="hidden" />
          </label>
        </div>
      </div>

      {/* Paste Box */}
      <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-bold text-slate-700">
            Or paste Match Log rows directly from Google Sheets (columns A:J or A:L) / Manual Tracker Copy TSV:
          </span>
          <button
            type="button"
            onClick={handleParsePaste}
            disabled={!pasteText.trim()}
            className="px-3 py-1 rounded-lg bg-navy-900 hover:bg-navy-800 text-white text-[11px] font-extrabold disabled:opacity-40"
          >
            Compare Pasted Rows
          </button>
        </div>
        <textarea
          rows={3}
          value={pasteText}
          onChange={(e) => setPasteText(e.target.value)}
          placeholder="2026-12-26	vs. Opponent	Gold	1	1	7	Maya	Attack	Center	Fail ..."
          className="w-full px-2.5 py-1.5 text-[11px] font-mono bg-white border border-slate-200 rounded-lg"
        />
      </div>

      {hasManual && (
        <>
          {/* Slice Selectors */}
          <div className="flex flex-wrap items-center justify-between gap-2 bg-indigo-50/70 border border-indigo-200 rounded-xl p-2.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-extrabold text-indigo-950">Manual Set:</span>
              <select
                value={selectedSliceKey}
                onChange={(e) => setSelectedSliceKey(e.target.value)}
                className="px-2.5 py-1 rounded-lg bg-white border border-indigo-200 text-xs font-bold text-navy-900"
              >
                <option value="all">All Loaded Rows ({manualEventsAll.length})</option>
                {manualSlices.map((s) => (
                  <option key={s.key} value={s.key}>{s.label} ({s.count} rows)</option>
                ))}
              </select>
              <span className="font-extrabold text-indigo-950 ml-1">AI Set:</span>
              <select
                value={aiSetFilter}
                onChange={(e) => setAiSetFilter(e.target.value)}
                className="px-2.5 py-1 rounded-lg bg-white border border-indigo-200 text-xs font-bold text-navy-900"
              >
                <option value="all">All AI Events ({aiEvents.length})</option>
                <option value="1">Set 1</option>
                <option value="2">Set 2</option>
                <option value="3">Set 3</option>
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleApplyHint}
                className="px-3 py-1 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-[11px] font-extrabold"
              >
                Add Calibration Hint to Step 1
              </button>
              <button
                type="button"
                onClick={handleCopyReport}
                className="px-3 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-bold"
              >
                Copy Report
              </button>
            </div>
          </div>

          {/* Top Scorecard KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3">
              <div className="text-[10px] font-extrabold uppercase text-slate-500">Score (AI vs Manual)</div>
              <div className="text-xl font-black text-navy-900 tabular-nums mt-0.5">
                {aiTally.ourPts}-{aiTally.oppPts} <span className="text-sm font-bold text-slate-500">vs {manTally.ourPts}-{manTally.oppPts}</span>
              </div>
              <div className="text-[11px] font-bold text-slate-600 mt-0.5">
                Points Recall: <span className={ptsRecall >= 85 ? 'text-emerald-700' : 'text-rose-700'}>{aiTally.totalPts}/{manTally.totalPts} ({ptsRecall}%)</span>
              </div>
            </div>

            <div className="rounded-2xl border border-orange-200 bg-orange-50 p-3">
              <div className="text-[10px] font-extrabold uppercase text-orange-800">Total Attack Attempts</div>
              <div className="text-xl font-black text-orange-950 tabular-nums mt-0.5">
                {aiTally.attackTotal} <span className="text-sm font-bold text-orange-700">vs {manTally.attackTotal}</span>
              </div>
              <div className="text-[11px] font-bold text-orange-900 mt-0.5">
                Attack Recall: {atkRecall}% ({aiTally.attackTotal - manTally.attackTotal >= 0 ? '+' : ''}{aiTally.attackTotal - manTally.attackTotal})
              </div>
            </div>

            <div className="rounded-2xl border border-rose-200 bg-rose-50 p-3">
              <div className="text-[10px] font-extrabold uppercase text-rose-800">Non-Scoring Dug Attacks</div>
              <div className="text-xl font-black text-rose-950 tabular-nums mt-0.5">
                {aiTally.attackDug} <span className="text-sm font-bold text-rose-700">vs {manTally.attackDug}</span>
              </div>
              <div className="text-[11px] font-bold text-rose-900 mt-0.5">
                Dug Attack Recall: {dugRecall}%
              </div>
            </div>

            <div className="rounded-2xl border border-sky-200 bg-sky-50 p-3">
              <div className="text-[10px] font-extrabold uppercase text-sky-800">Attack Conversion %</div>
              <div className="text-xl font-black text-sky-950 tabular-nums mt-0.5">
                {aiTally.attackConvPct}% <span className="text-sm font-bold text-sky-700">vs {manTally.attackConvPct}%</span>
              </div>
              <div className="text-[11px] font-bold text-sky-900 mt-0.5">
                Diff: {aiTally.attackConvPct - manTally.attackConvPct >= 0 ? '+' : ''}{aiTally.attackConvPct - manTally.attackConvPct} pts
              </div>
            </div>
          </div>

          {/* Side-by-Side Tables */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 overflow-x-auto rounded-2xl border border-slate-200">
              <table className="w-full text-xs border-collapse">
                <thead className="bg-slate-900 text-white text-[11px] uppercase">
                  <tr>
                    <th className="py-2 px-3 text-left">Stat Category</th>
                    <th className="py-2 px-2 text-center">AI Video</th>
                    <th className="py-2 px-2 text-center">Manual</th>
                    <th className="py-2 px-2 text-center">Diff</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums">
                  {statRows.map((r) => {
                    const diff = r.ai - r.man;
                    return (
                      <tr key={r.label} className={r.highlight ? 'bg-orange-50/45 font-bold' : ''}>
                        <td className="py-1.5 px-3 text-navy-900">{r.label}</td>
                        <td className="py-1.5 px-2 text-center font-extrabold text-sky-900">{r.ai}</td>
                        <td className="py-1.5 px-2 text-center font-extrabold text-slate-800">{r.man}</td>
                        <td className={`py-1.5 px-2 text-center font-black ${diff === 0 ? 'text-emerald-700' : Math.abs(diff) <= 2 ? 'text-amber-700' : 'text-rose-700'}`}>
                          {diff > 0 ? `+${diff}` : diff}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="lg:col-span-5 overflow-x-auto rounded-2xl border border-slate-200">
              <table className="w-full text-xs border-collapse">
                <thead className="bg-slate-900 text-white text-[11px] uppercase">
                  <tr>
                    <th className="py-2 px-2.5 text-left">Player</th>
                    <th className="py-2 px-2 text-center">Atk (AI/Man)</th>
                    <th className="py-2 px-2 text-center">Kill (AI/Man)</th>
                    <th className="py-2 px-2 text-center">Err (AI/Man)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums">
                  {allPlayerNums.length ? allPlayerNums.map((num) => {
                    const a = aiTally.byPlayer.get(num) || { attacks: 0, kills: 0, errors: 0, name: '' };
                    const m = manTally.byPlayer.get(num) || { attacks: 0, kills: 0, errors: 0, name: '' };
                    const nm = m.name || a.name || '';
                    return (
                      <tr key={num} className="hover:bg-slate-50">
                        <td className="py-1.5 px-2.5 font-extrabold text-navy-900">#{num} {nm}</td>
                        <td className="py-1.5 px-2 text-center font-bold">{a.attacks} / {m.attacks}</td>
                        <td className="py-1.5 px-2 text-center font-bold text-emerald-800">{a.kills} / {m.kills}</td>
                        <td className="py-1.5 px-2 text-center font-bold text-rose-800">{a.errors} / {m.errors}</td>
                      </tr>
                    );
                  }) : (
                    <tr><td colSpan={4} className="py-4 text-center text-slate-400">No player rows to compare.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
