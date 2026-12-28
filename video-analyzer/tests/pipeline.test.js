import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyDeterministicLineups,
  buildOverlappingWindows,
  deduplicateWindowEvents,
  detectCoverageGaps,
  formatMMSS,
  normalizeChunkTimestamps,
  orchestrateWindowAnalysis,
  parseTimestampSec,
  parseYouTubeUrl,
  sanitizeEvents,
  summarizeEvents
} from '../pipeline.js';

test('parseTimestampSec handles MM:SS, H:MM:SS, decimals, raw seconds, and rallyEndSec fallback', () => {
  assert.equal(parseTimestampSec('00:00'), 0);
  assert.equal(parseTimestampSec('04:25'), 265);
  assert.equal(parseTimestampSec('12:34.6'), 755);
  assert.equal(parseTimestampSec('01:02:05'), 3725);
  assert.equal(parseTimestampSec('145s'), 145);
  assert.equal(parseTimestampSec(92), 92);
  assert.equal(parseTimestampSec('bad-ts', 310), 310);
  assert.equal(parseTimestampSec('', 42), 42);
});

test('buildOverlappingWindows covers 100% of every second with overlap at every boundary', () => {
  const dur = 1010;
  const windows = buildOverlappingWindows(dur, 45, 6, 45);
  assert.ok(windows.length >= 25, `Expected >=25 windows for 1010s, got ${windows.length}`);
  assert.equal(windows[0].startSec, 0);
  assert.equal(windows[windows.length - 1].endSec, dur);
  assert.equal(windows[windows.length - 1].isFinal, true);

  // Every single second 0..dur-1 must be covered by at least 1 window
  for (let s = 0; s < dur; s++) {
    const covering = windows.filter((w) => s >= w.startSec && s <= w.endSec);
    assert.ok(covering.length >= 1, `Second ${s} is NOT covered by any window`);
  }
  // Every consecutive pair overlaps by at least 5 seconds
  for (let i = 1; i < windows.length; i++) {
    const overlap = windows[i - 1].endSec - windows[i].startSec;
    assert.ok(overlap >= 5, `Insufficient overlap (${overlap}s) between window ${i - 1} and ${i}`);
  }
});

test('normalizeChunkTimestamps converts segment-relative timestamps while preserving full-video timestamps', () => {
  const w = { startSec: 300, endSec: 345 };
  const relRaw = [
    { timestamp: '00:08', clipStartSec: 2, clipEndSec: 10, statType: 'Attack', outcome: 'Fail' },
    { timestamp: '00:32', clipStartSec: 26, clipEndSec: 35, statType: 'Attack', outcome: 'Success' }
  ];
  const relNorm = normalizeChunkTimestamps(relRaw, w, 900);
  assert.equal(relNorm[0].sec, 308);
  assert.equal(relNorm[0].ev.timestamp, '05:08');
  assert.equal(relNorm[1].sec, 332);
  assert.equal(relNorm[1].ev.timestamp, '05:32');

  const absRaw = [
    { timestamp: '05:08', clipStartSec: 302, clipEndSec: 310, statType: 'Attack', outcome: 'Fail' },
    { timestamp: '05:32', clipStartSec: 326, clipEndSec: 335, statType: 'Attack', outcome: 'Success' }
  ];
  const absNorm = normalizeChunkTimestamps(absRaw, w, 900);
  assert.equal(absNorm[0].sec, 308);
  assert.equal(absNorm[1].sec, 332);
});

test('deduplicateWindowEvents preserves mid-rally non-scoring attacks while deduplicating overlap points', () => {
  const tagged = [
    // Mid-rally dug attacks at 72s and 75s before the kill at 78s
    { ev: { timestamp: '01:12', player: '7', statType: 'Attack', zone: 'Center', outcome: 'Fail' }, sec: 72, edgeMargin: 15 },
    { ev: { timestamp: '01:15', player: '12', statType: 'Attack', zone: 'Line', outcome: 'Fail' }, sec: 75, edgeMargin: 18 },
    // Duplicate scoring kill detected in both adjacent windows (edgeMargin 3 vs 18)
    { ev: { timestamp: '01:18', player: '7', statType: 'Attack', zone: 'Line', outcome: 'Success', note: 'edge' }, sec: 78, edgeMargin: 3 },
    { ev: { timestamp: '01:19', player: '7', statType: 'Attack', zone: 'Line', outcome: 'Success', note: 'center' }, sec: 79, edgeMargin: 18 },
    // Duplicate non-scoring attack within 1s from overlap window
    { ev: { timestamp: '01:12', player: '7', statType: 'Attack', zone: 'Center', outcome: 'Fail' }, sec: 72, edgeMargin: 2 }
  ];
  const deduped = deduplicateWindowEvents(tagged);
  assert.equal(deduped.length, 3);
  assert.equal(deduped[0].outcome, 'Fail');
  assert.equal(deduped[1].outcome, 'Fail');
  assert.equal(deduped[2].outcome, 'Success');
  assert.equal(deduped[2].note, 'center', 'Should keep the detection with larger window edgeMargin');
});

test('applyDeterministicLineups advances rotation only on side-out and correlates Z1-Z6 No Coverage', () => {
  const roster = [
    { number: '1', name: 'A' },
    { number: '2', name: 'B' },
    { number: '3', name: 'C' },
    { number: '4', name: 'D' },
    { number: '5', name: 'E' },
    { number: '6', name: 'F' }
  ];
  const meta = {
    startingRotation: 1,
    startingServeSide: 'us',
    startingLineup: { 1: '1', 2: '2', 3: '3', 4: '4', 5: '5', 6: '6' }
  };
  const raw = sanitizeEvents([
    // Serve hold (us -> us): stays R1
    { timestamp: '00:10', player: '4', statType: 'Attack', zone: 'Center', outcome: 'Fail' }, // 0 pts, stays R1
    { timestamp: '00:14', player: '4', statType: 'Attack', zone: 'Center', outcome: 'Success' }, // +1 Us while serving -> stays R1
    // Opponent scores via No Coverage in Z6 -> switches to opp serving, still R1 during play
    { timestamp: '00:35', player: 'Team', statType: 'No Coverage', dropX: 50, dropY: 75, coverageRow: 'Back', outcome: 'Point Lost' },
    // We side-out (opp -> us) -> rotates to R2 AFTER this rally!
    { timestamp: '00:55', player: '2', statType: 'Attack', zone: 'Line', outcome: 'Success' },
    // Next rally runs in R2
    { timestamp: '01:15', player: '3', statType: 'Block', outcome: 'Kill' }
  ], meta, roster);

  const lined = applyDeterministicLineups(raw, meta, roster);
  assert.equal(lined[0].rotation, 1);
  assert.equal(lined[1].rotation, 1);
  assert.equal(lined[2].rotation, 1);
  assert.equal(lined[2].dropZone, 'Z6');
  assert.equal(lined[2].responsiblePlayer, '6', 'Z6 in R1 should correlate to player #6');
  assert.equal(lined[3].rotation, 1, 'Side-out rally itself happens in R1 before rotating');
  assert.equal(lined[4].rotation, 2, 'Next rally after side-out should be in R2');
});

test('orchestrateWindowAnalysis achieves 100% recall on simulated 40-point + 20-dug-attack set with 429 retries and relative timestamps', async () => {
  const durationSec = 960; // 16 minutes
  // Ground truth: 40 scoring points (every 23s starting at 12s) + 20 mid-rally dug attacks (5s before every even point)
  const groundTruth = [];
  for (let i = 0; i < 40; i++) {
    const ptSec = 12 + i * 23;
    if (i % 2 === 0) {
      groundTruth.push({
        sec: ptSec - 5,
        player: '7',
        statType: 'Attack',
        zone: 'Center',
        outcome: 'Fail',
        confidence: 'high',
        note: `Dug attack before pt ${i + 1}`
      });
    }
    groundTruth.push({
      sec: ptSec,
      player: i % 2 === 0 ? '7' : 'Team',
      statType: i % 2 === 0 ? 'Attack' : 'Point Conceded',
      zone: i % 2 === 0 ? 'Line' : '',
      outcome: i % 2 === 0 ? 'Success' : 'Opp Point',
      confidence: 'high',
      note: `Point ${i + 1}`
    });
  }

  const attemptsByWindow = new Map();
  const result = await orchestrateWindowAnalysis({
    durationSec,
    meta: { matchName: 'Sim Test', matchDate: '2026-12-27', setNumber: 1, startingRotation: 1, startingServeSide: 'us' },
    rosterList: [{ number: '7', name: 'TestPlayer' }],
    windowSec: 45,
    overlapSec: 6,
    concurrency: 4,
    maxRetries: 3,
    retryDelayMs: 1,
    callSegment: async (w, _fps) => {
      const key = `${w.startSec}-${w.endSec}`;
      const attempt = (attemptsByWindow.get(key) || 0) + 1;
      attemptsByWindow.set(key, attempt);
      // Inject transient 429 failures on 3 windows on first attempt
      if ((w.startSec === 78 || w.startSec === 312 || w.startSec === 585) && attempt === 1) {
        throw new Error('429 RESOURCE_EXHAUSTED');
      }
      const inWin = groundTruth.filter((g) => g.sec >= w.startSec && g.sec <= w.endSec);
      // Simulate odd windows returning segment-relative timestamps
      const useRelative = Math.floor(w.startSec / 39) % 2 === 1 && w.startSec >= 39;
      return {
        parsed: {
          coachSummary: `Window ${formatMMSS(w.startSec)}`,
          events: inWin.map((g) => ({
            timestamp: formatMMSS(useRelative ? g.sec - w.startSec : g.sec),
            rallyStartSec: Math.max(0, (useRelative ? g.sec - w.startSec : g.sec) - 4),
            rallyEndSec: (useRelative ? g.sec - w.startSec : g.sec) + 2,
            set: 1,
            rotation: 1,
            player: g.player,
            statType: g.statType,
            zone: g.zone,
            outcome: g.outcome,
            confidence: g.confidence,
            note: g.note
          }))
        },
        reachedEnd: false,
        mediaEndSec: null
      };
    }
  });

  const summary = summarizeEvents(result.events);
  assert.equal(result.coverage.failedWindows.length, 0, 'All transient 429 windows should recover via retry');
  assert.equal(summary.ourPts, 20, 'Should capture all 20 Our Points');
  assert.equal(summary.oppPts, 20, 'Should capture all 20 Opponent Points');
  assert.equal(summary.attackKills, 20, 'Should capture all 20 Attack Kills');
  assert.equal(summary.attackAttempts, 40, 'Should capture all 20 Kills + 20 Dug Attacks = 40 total attacks');
  assert.equal(summary.attackConversionPct, 50);
  assert.equal(result.coverage.gaps.length, 0, 'Should have zero >75s coverage gaps');

  // Verify strict chronological order
  for (let i = 1; i < result.events.length; i++) {
    const prevSec = parseTimestampSec(result.events[i - 1].timestamp);
    const curSec = parseTimestampSec(result.events[i].timestamp);
    assert.ok(curSec >= prevSec, `Out of chronological order at index ${i}: ${result.events[i - 1].timestamp} > ${result.events[i].timestamp}`);
  }
});

test('orchestrateWindowAnalysis falls back to progressive 45s windows when duration probe returns 0', async () => {
  const trueEnd = 160;
  const truth = [
    { sec: 15, statType: 'Attack', zone: 'Center', outcome: 'Success', player: '7' },
    { sec: 60, statType: 'Point Conceded', zone: '', outcome: 'Opp Point', player: 'Team' },
    { sec: 110, statType: 'Serve', zone: '', outcome: 'Ace', player: '7' },
    { sec: 148, statType: 'Unforced Error', zone: '', outcome: 'Error', player: '7' }
  ];

  const result = await orchestrateWindowAnalysis({
    durationSec: 0, // Simulate ffmpeg probe timeout
    meta: { matchName: 'Zero Probe Test', matchDate: '2026-12-27', setNumber: 1 },
    rosterList: [{ number: '7', name: 'TestPlayer' }],
    windowSec: 45,
    overlapSec: 6,
    retryDelayMs: 1,
    callSegment: async (w) => {
      if (w.startSec >= trueEnd) {
        throw new Error(`start_offset (${w.startSec}s) is at or after the end of the media (${trueEnd}.0s).`);
      }
      const inWin = truth.filter((g) => g.sec >= w.startSec && g.sec <= Math.min(w.endSec, trueEnd));
      return {
        parsed: {
          coachSummary: 'ok',
          events: inWin.map((g) => ({
            timestamp: formatMMSS(g.sec),
            rallyStartSec: Math.max(0, g.sec - 5),
            rallyEndSec: g.sec + 2,
            set: 1,
            rotation: 1,
            player: g.player,
            statType: g.statType,
            zone: g.zone,
            outcome: g.outcome,
            confidence: 'high'
          }))
        },
        reachedEnd: w.endSec >= trueEnd,
        mediaEndSec: w.endSec >= trueEnd ? trueEnd : null
      };
    }
  });

  const sum = summarizeEvents(result.events);
  assert.equal(sum.ourPts + sum.oppPts, 4, 'Progressive fallback should recover all 4 points even when probe returned 0');
  assert.equal(result.durationSec, trueEnd);
});

test('detectCoverageGaps flags long dead stretches without scoring points', () => {
  const evs = [
    { timestamp: '00:20', statType: 'Attack', outcome: 'Success' },
    { timestamp: '03:00', statType: 'Point Conceded', outcome: 'Opp Point' }
  ];
  const gaps = detectCoverageGaps(evs, 200, 75);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].startSec, 20);
  assert.equal(gaps[0].endSec, 180);
});

test('parseYouTubeUrl validates watch, youtu.be, live, shorts, embed, and rejects non-YouTube URLs', () => {
  assert.deepEqual(parseYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s'), {
    videoId: 'dQw4w9WgXcQ',
    canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
  });
  assert.deepEqual(parseYouTubeUrl('https://youtu.be/dQw4w9WgXcQ?si=abc'), {
    videoId: 'dQw4w9WgXcQ',
    canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
  });
  assert.deepEqual(parseYouTubeUrl('https://m.youtube.com/watch?v=dQw4w9WgXcQ'), {
    videoId: 'dQw4w9WgXcQ',
    canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
  });
  assert.deepEqual(parseYouTubeUrl('https://www.youtube.com/live/dQw4w9WgXcQ'), {
    videoId: 'dQw4w9WgXcQ',
    canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
  });
  assert.deepEqual(parseYouTubeUrl('https://www.youtube.com/shorts/dQw4w9WgXcQ'), {
    videoId: 'dQw4w9WgXcQ',
    canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
  });
  assert.equal(parseYouTubeUrl('https://www.facebook.com/watch/?v=12345678901'), null);
  assert.equal(parseYouTubeUrl('https://youtube.com/watch?v=short'), null);
  assert.equal(parseYouTubeUrl('not a url'), null);
});

test('buildOverlappingWindows supports slicing a single set range inside a longer YouTube video', () => {
  // Set 2 runs from 18:00 (1080s) to 28:00 (1680s) inside a 45-min (2700s) match video
  const windows = buildOverlappingWindows(2700, 45, 6, 45, 1080, 1680);
  assert.ok(windows.length >= 15);
  assert.equal(windows[0].startSec, 1080);
  assert.equal(windows[windows.length - 1].endSec, 1680);
  assert.equal(windows[windows.length - 1].isFinal, false, 'Custom end before video end must keep endOffset bounded');
  for (let s = 1080; s < 1680; s++) {
    assert.ok(windows.some((w) => s >= w.startSec && s <= w.endSec), `Second ${s} not covered in Set 2 range`);
  }
});

test('Timeout and Set End merge cleanly across windows, preserve rotation, increment set, and suppress false gaps', () => {
  // Simulate a 65s timeout spanning two overlapping 45s windows (01:20–02:25)
  const rawTagged = [
    {
      sec: 65,
      edgeMargin: 15,
      ev: { timestamp: '01:05', clipStartSec: 58, clipEndSec: 68, set: 1, player: '7', statType: 'Attack', zone: 'Center', outcome: 'Success', confidence: 'high' }
    },
    {
      sec: 80,
      edgeMargin: 10,
      ev: { timestamp: '01:20', clipStartSec: 80, clipEndSec: 115, set: 1, player: 'Team', statType: 'Timeout', zone: '~35s', outcome: 'Timeout', confidence: 'high', note: 'Players walk off court to benches' }
    },
    {
      sec: 110,
      edgeMargin: 14,
      ev: { timestamp: '01:50', clipStartSec: 105, clipEndSec: 145, set: 1, player: 'Team', statType: 'Timeout', zone: '~40s', outcome: 'Our Timeout', confidence: 'high', note: 'Our team huddles at bench and returns to same side' }
    },
    {
      sec: 160,
      edgeMargin: 12,
      ev: { timestamp: '02:40', clipStartSec: 152, clipEndSec: 163, set: 1, player: 'Team', statType: 'Point Conceded', zone: '', outcome: 'Opp Point', confidence: 'high' }
    },
    {
      sec: 185,
      edgeMargin: 12,
      ev: { timestamp: '03:05', clipStartSec: 185, clipEndSec: 295, set: 1, player: 'Team', statType: 'Set End', zone: '~1m50s', outcome: 'Set Won', confidence: 'high', note: 'Teams shake hands and switch sides' }
    },
    {
      sec: 315,
      edgeMargin: 12,
      ev: { timestamp: '05:15', clipStartSec: 308, clipEndSec: 318, set: 1, player: '13', statType: 'Serve', zone: '', outcome: 'Ace', confidence: 'high' }
    }
  ];

  const deduped = deduplicateWindowEvents(rawTagged);
  const timeouts = deduped.filter((e) => e.statType === 'Timeout');
  assert.equal(timeouts.length, 1, 'Overlapping window detections of one timeout must merge into a single Timeout event');
  assert.equal(timeouts[0].outcome, 'Our Timeout', 'More specific timeout outcome should win on merge');
  assert.equal(timeouts[0].clipStartSec, 80);
  assert.equal(timeouts[0].clipEndSec, 145);
  assert.equal(timeouts[0].zone, '~1m05s');

  const meta = {
    startingRotation: 1,
    startingServeSide: 'us',
    setNumber: 1,
    startingLineup: { 1: '13', 2: '7', 3: '5', 4: '9', 5: '11', 6: '8' }
  };
  const lined = applyDeterministicLineups(deduped, meta, []);
  const sum = summarizeEvents(lined);
  assert.equal(sum.ourPts, 2, 'Timeout and Set End must not score points');
  assert.equal(sum.oppPts, 1);
  assert.equal(sum.timeoutCount, 1);
  assert.equal(sum.setEndCount, 1);

  // Rotation stays R1 through Timeout; Set End stays Set 1, and rally after Set End bumps to Set 2
  assert.equal(lined[1].statType, 'Timeout');
  assert.equal(lined[1].rotation, 1);
  assert.equal(lined[2].rotation, 1, 'Timeout must not advance rotation');
  assert.equal(lined[3].statType, 'Set End');
  assert.equal(lined[3].set, 1);
  assert.equal(lined[4].set, 2, 'Events after Set End must increment to Set 2');

  // Neither the 95s gap across the Timeout nor the 155s gap across the Set End should trigger missed-point warnings!
  const gaps = detectCoverageGaps(lined, 340, 75);
  assert.equal(gaps.length, 0, 'Explained Timeout and Set End breaks should not be flagged as unexplained coverage gaps');
});

