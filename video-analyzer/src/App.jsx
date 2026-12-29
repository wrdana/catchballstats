import React, { useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { collection, doc, onSnapshot, query, setDoc, where } from 'firebase/firestore';
import {
  auth,
  clearPhotosAccessToken,
  db,
  getPhotosAccessToken,
  handleFirestoreError,
  normalizeLocalhostUrl,
  OperationType,
  signInWithGoogle,
  signOutUser
} from './firebase';
import VideoRoomStats from './VideoRoomStats';
import ValidateVsManual from './ValidateVsManual';
import YouTubeClipPlayer from './YouTubeClipPlayer';

function extractYouTubeId(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const url = new URL(s.startsWith('http://') || s.startsWith('https://') ? s : `https://${s}`);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    let id = '';
    if (host === 'youtu.be') {
      id = url.pathname.split('/').filter(Boolean)[0] || '';
    } else if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
      const segs = url.pathname.split('/').filter(Boolean);
      if (segs[0] === 'watch') id = url.searchParams.get('v') || '';
      else if (['shorts', 'live', 'embed', 'v'].includes(segs[0]) && segs[1]) id = segs[1];
      else id = url.searchParams.get('v') || '';
    }
    return /^[A-Za-z0-9_-]{11}$/.test(id.trim()) ? id.trim() : '';
  } catch {
    return '';
  }
}

const STAT_TYPES = [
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
];

const OUTCOME_SUGGESTIONS = {
  Attack: ['Success', 'Fail', 'Blocked'],
  Block: ['Kill', 'Soft', 'Ineffective'],
  Serve: ['Ace', 'Fail'],
  'Unforced Error': ['Error'],
  'Bad Pass': ['Point Lost'],
  'No Coverage': ['Point Lost'],
  'Touch Out': ['Point Lost'],
  'Opponent Error': ['Our Point'],
  'Point Conceded': ['Opp Point'],
  Unknown: ['Our Point', 'Opp Point', 'Unclear'],
  Substitution: ['In: # / Out: #'],
  Timeout: ['Our Timeout', 'Opp Timeout', 'Timeout'],
  'Set End': ['Set Won', 'Set Lost', 'End of Set']
};

const ZONE_SUGGESTIONS = {
  Attack: ['Center', 'Line', 'Blocked'],
  Substitution: ['Z1', 'Z2', 'Z3', 'Z4', 'Z5', 'Z6'],
  Timeout: ['~60s', '~45s', '~90s'],
  'Set End': ['Side Switch', 'Match End']
};

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseRoster(text) {
  const out = [];
  const seen = new Set();
  String(text || '')
    .split(/\r?\n/)
    .forEach((raw) => {
      const line = raw.trim();
      if (!line) return;
      const m = line.match(/^#?(\d+[A-Za-z]?)\s*[-:,\t ]+\s*([^(\-|]+?)(?:\s*[-|(]\s*(.+?)\)?)?$/);
      if (m) {
        const num = m[1].trim();
        if (seen.has(num)) return;
        seen.add(num);
        out.push({ number: num, name: m[2].trim(), hint: (m[3] || '').trim() });
      } else {
        const n = line.match(/^#?(\d+[A-Za-z]?)$/);
        if (n && !seen.has(n[1])) {
          seen.add(n[1]);
          out.push({ number: n[1], name: '', hint: '' });
        }
      }
    });
  return out;
}

function isOurPoint(ev) {
  if (!ev) return false;
  if (ev.statType === 'Attack' && (ev.outcome === 'Success' || ev.outcome === 'Point')) return true;
  if (ev.statType === 'Block' && (ev.outcome === 'Kill' || ev.outcome === 'Success')) return true;
  if (ev.statType === 'Serve' && ev.outcome === 'Ace') return true;
  if (ev.statType === 'Opponent Error') return true;
  if (ev.statType === 'Unknown' && ev.outcome === 'Our Point') return true;
  return false;
}

function isOppPoint(ev) {
  if (!ev) return false;
  if (ev.statType === 'Point Conceded' || ev.statType === 'Unforced Error' || ev.statType === 'Bad Pass' || ev.statType === 'No Coverage' || ev.statType === 'Touch Out') return true;
  if (ev.statType === 'Serve' && ev.outcome === 'Fail') return true;
  if (ev.statType === 'Unknown' && ev.outcome === 'Opp Point') return true;
  return false;
}

const ZONE_CENTERS = {
  4: { x: 17, y: 25, row: 'Front' },
  3: { x: 50, y: 25, row: 'Front' },
  2: { x: 83, y: 25, row: 'Front' },
  5: { x: 17, y: 75, row: 'Back' },
  6: { x: 50, y: 75, row: 'Back' },
  1: { x: 83, y: 75, row: 'Back' }
};

function zoneInfoFromCoords(x, y) {
  const cx = Math.max(0, Math.min(100, Math.round(Number(x))));
  const cy = Math.max(0, Math.min(100, Math.round(Number(y))));
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  const isFront = cy < 50;
  const col = cx < 33.34 ? 0 : cx < 66.67 ? 1 : 2;
  const zoneNum = isFront ? [4, 3, 2][col] : [5, 6, 1][col];
  let seamZoneNum = null;
  if (Math.abs(cx - 33.34) <= 7) {
    seamZoneNum = isFront ? (col === 0 ? 3 : 4) : (col === 0 ? 6 : 5);
  } else if (Math.abs(cx - 66.67) <= 7) {
    seamZoneNum = isFront ? (col === 1 ? 2 : 3) : (col === 1 ? 1 : 6);
  } else if (Math.abs(cy - 50) <= 7) {
    seamZoneNum = isFront ? [5, 6, 1][col] : [4, 3, 2][col];
  }
  return { x: cx, y: cy, row: isFront ? 'Front' : 'Back', zoneNum, zoneLabel: `Z${zoneNum}`, seamZoneNum };
}

function parseNoCoverageZone(ev) {
  if (!ev) return null;
  if (Number.isFinite(Number(ev.dropX)) && Number.isFinite(Number(ev.dropY)) && ev.dropX !== '' && ev.dropY !== '') {
    return zoneInfoFromCoords(Number(ev.dropX), Number(ev.dropY));
  }
  const s = String(ev.zone || '').trim();
  const full = s.match(/^(Front|Back)\s+Z([1-6])\s*\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i);
  if (full) return zoneInfoFromCoords(Number(full[3]), Number(full[4]));
  const zOnly = s.match(/(?:(Front|Back)\s+)?Z([1-6])/i);
  if (zOnly) {
    const z = Number(zOnly[2]);
    const c = ZONE_CENTERS[z];
    if (c) return zoneInfoFromCoords(c.x, c.y);
  }
  if (/^Front$/i.test(s)) return zoneInfoFromCoords(50, 25);
  if (/^Back$/i.test(s)) return zoneInfoFromCoords(50, 75);
  return null;
}

function parseCourtRowPlayers(rowStr) {
  return String(rowStr || '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
    .map((raw) => {
      const m = raw.match(/^#?(\d+[A-Za-z]?)\s*(.*)$/);
      return m ? { number: m[1].trim(), name: (m[2] || '').trim(), label: raw } : { number: '', name: raw, label: raw };
    });
}

function getZonePlayerMapForEvent(ev) {
  const f = parseCourtRowPlayers(ev?.frontRow);
  const b = parseCourtRowPlayers(ev?.backRow);
  return {
    4: f[0] || null,
    3: f[1] || null,
    2: f[2] || null,
    5: b[0] || null,
    6: b[1] || null,
    1: b[2] || null
  };
}

function buildDelimited(events, job, sep) {
  const headers = [
    'Date', 'Match / Opponent', 'Tier', 'Set', 'Rotation',
    'Player #', 'Player Name', 'Stat Type', 'Zone / Placement', 'Outcome',
    'Front Row (Z4·Z3·Z2)', 'Back Row (Z5·Z6·Z1)'
  ];
  const esc = (v) => {
    const s = String(v ?? '');
    if (sep === ',') {
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }
    return s.replace(/\t|\r?\n/g, ' ');
  };
  const rows = events.map((e) => [
    e.date || job.matchDate,
    e.match || job.matchName,
    e.tier || job.tier || 'Gold',
    e.set || job.setNumber || 1,
    e.rotation || 1,
    e.player || 'Team',
    e.player === 'Team' ? '' : (e.playerName || ''),
    e.statType || '',
    e.zone || '',
    e.outcome || '',
    e.frontRow || '',
    e.backRow || ''
  ]);
  return [headers.map(esc).join(sep), ...rows.map((r) => r.map(esc).join(sep))].join('\n');
}

function GoogleIcon() {
  return (
    <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" className="h-4 w-4 shrink-0" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [authFallbackUrl, setAuthFallbackUrl] = useState('');
  const [photosAuthorized, setPhotosAuthorized] = useState(false);

  // Team & Match Setup
  const [teamName, setTeamName] = useState('');
  const [sheetExecUrl, setSheetExecUrl] = useState('');
  const [sheetMatches, setSheetMatches] = useState([]);
  const [rosterText, setRosterText] = useState('');
  const [startingLineup, setStartingLineup] = useState({ 1: '', 2: '', 3: '', 4: '', 5: '', 6: '' });
  const [liberoNumber, setLiberoNumber] = useState('');
  const [visualHints, setVisualHints] = useState('');

  const [matchName, setMatchName] = useState('vs. Opponent');
  const [matchDate, setMatchDate] = useState(todayISO());
  const [tier, setTier] = useState('Gold');
  const [setNumber, setSetNumber] = useState(1);
  const [startingRotation, setStartingRotation] = useState(1);
  const [startingServeSide, setStartingServeSide] = useState('us');
  const [ourSide, setOurSide] = useState('near');
  const [ourJerseyColor, setOurJerseyColor] = useState('');
  const [oppJerseyColor, setOppJerseyColor] = useState('');
  const [ruleset, setRuleset] = useState('mamanet');
  const [model, setModel] = useState('gemini-3.8-flash');

  // Video source state
  const [videoTab, setVideoTab] = useState('photos'); // 'photos' | 'youtube' | 'upload'
  const [pickerSession, setPickerSession] = useState(null);
  const [pickedItems, setPickedItems] = useState([]);
  const [pollingPicker, setPollingPicker] = useState(false);
  const [localFile, setLocalFile] = useState(null);
  const [ytUrl, setYtUrl] = useState('');
  const [ytRangeStart, setYtRangeStart] = useState('');
  const [ytRangeEnd, setYtRangeEnd] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [retryingJobId, setRetryingJobId] = useState('');
  const [lastFailedAttempt, setLastFailedAttempt] = useState(null);
  const [loadingSheet, setLoadingSheet] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);

  // Jobs & Review state
  const [jobs, setJobs] = useState([]);
  const [activeJobId, setActiveJobId] = useState('');
  const [editEvents, setEditEvents] = useState([]);
  const [hasUnsavedEdits, setHasUnsavedEdits] = useState(false);
  const [savingEdits, setSavingEdits] = useState(false);
  const [filterReviewOnly, setFilterReviewOnly] = useState(false);
  const [tableSortBy, setTableSortBy] = useState('time'); // 'time' | 'set' | 'rotation' | 'player' | 'statType' | 'outcome' | 'confidence'
  const [tableSortDir, setTableSortDir] = useState('asc'); // 'asc' | 'desc'
  const [tableSetFilter, setTableSetFilter] = useState('all');
  const [tableStatFilter, setTableStatFilter] = useState('all');
  const [tablePlayerFilter, setTablePlayerFilter] = useState('all');
  const [tableKindFilter, setTableKindFilter] = useState('all'); // 'all' | 'scoring' | 'our' | 'opp' | 'nonscoring' | 'review'
  const [tableSearch, setTableSearch] = useState('');
  const [selectedDropIdx, setSelectedDropIdx] = useState(null);
  const [showCourtMap, setShowCourtMap] = useState(true);

  // Rally Clip Studio & Video Room state
  const [mediaInfo, setMediaInfo] = useState({
    available: false,
    sourceType: '',
    youtubeVideoId: '',
    youtubeUrl: '',
    durationSec: 0,
    videoUrl: '',
    clipBaseUrl: ''
  });
  const [showClipPlayer, setShowClipPlayer] = useState(false);
  const [activeClipIdx, setActiveClipIdx] = useState(null);
  const [loopClip, setLoopClip] = useState(true);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [clipCoachHint, setClipCoachHint] = useState('');
  const [reclassifyingClip, setReclassifyingClip] = useState(false);
  const [videoRoomMode, setVideoRoomMode] = useState('stats'); // 'stats' | 'offense' | 'defense' | 'table' | 'validate'
  const [activePlaylist, setActivePlaylist] = useState(null); // { label, indices: number[] }
  const [useCompatClip, setUseCompatClip] = useState(false);
  const [videoPlayerErr, setVideoPlayerErr] = useState('');

  // Confirmation modal for Sheet Sync
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [syncMode, setSyncMode] = useState('replace_match');
  const [syncingSheet, setSyncingSheet] = useState(false);

  // Banner / Toast
  const [alertMsg, setAlertMsg] = useState(null); // { type: 'error' | 'success' | 'info', text }

  const pollTimerRef = useRef(null);
  const videoRef = useRef(null);
  const ytPlayerRef = useRef(null);
  const clipSectionRef = useRef(null);
  const parsedRoster = useMemo(() => parseRoster(rosterText), [rosterText]);
  const activeJob = useMemo(() => jobs.find((j) => j.id === activeJobId) || jobs[0] || null, [jobs, activeJobId]);

  useEffect(() => {
    const standaloneUrl = normalizeLocalhostUrl();
    if (!standaloneUrl) return;
    if (window.self !== window.top) {
      setAuthFallbackUrl(standaloneUrl.toString());
    }
  }, []);

  useEffect(() => {
    let unsubConfig = null;
    let unsubJobs = null;

    const unsubAuth = onAuthStateChanged(auth, (u) => {
      unsubConfig?.();
      unsubJobs?.();
      unsubConfig = null;
      unsubJobs = null;

      setUser(u);
      setAuthReady(true);
      if (!u) {
        clearPhotosAccessToken();
        setPhotosAuthorized(false);
        setJobs([]);
        return;
      }

      setPhotosAuthorized(Boolean(getPhotosAccessToken()));

      const cfgRef = doc(db, 'teamConfigs', u.uid);
      unsubConfig = onSnapshot(
        cfgRef,
        (snap) => {
          if (!snap.exists()) return;
          const d = snap.data();
          if (typeof d.teamName === 'string') setTeamName(d.teamName);
          if (typeof d.sheetExecUrl === 'string') setSheetExecUrl(d.sheetExecUrl);
          if (typeof d.rosterText === 'string') setRosterText(d.rosterText);
          if (d.startingLineup && typeof d.startingLineup === 'object') {
            setStartingLineup({
              1: String(d.startingLineup[1] || ''),
              2: String(d.startingLineup[2] || ''),
              3: String(d.startingLineup[3] || ''),
              4: String(d.startingLineup[4] || ''),
              5: String(d.startingLineup[5] || ''),
              6: String(d.startingLineup[6] || '')
            });
          }
          if (typeof d.liberoNumber === 'string') setLiberoNumber(d.liberoNumber);
          if (typeof d.ourJerseyColor === 'string') setOurJerseyColor(d.ourJerseyColor);
          if (d.ruleset === 'mamanet' || d.ruleset === 'catchball_association') setRuleset(d.ruleset);
          if (typeof d.visualHints === 'string') setVisualHints(d.visualHints);
        },
        (err) => handleFirestoreError(err, OperationType.GET, `teamConfigs/${u.uid}`)
      );

      const qJobs = query(collection(db, 'videoJobs'), where('ownerId', '==', u.uid));
      unsubJobs = onSnapshot(
        qJobs,
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...d.data() }))
            .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
          setJobs(list);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'videoJobs')
      );
    });

    return () => {
      unsubAuth();
      unsubConfig?.();
      unsubJobs?.();
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!activeJob) {
      setEditEvents([]);
      setHasUnsavedEdits(false);
      setMediaInfo({
        available: false,
        sourceType: '',
        youtubeVideoId: '',
        youtubeUrl: '',
        durationSec: 0,
        videoUrl: '',
        clipBaseUrl: ''
      });
      setActiveClipIdx(null);
      return;
    }
    if (!hasUnsavedEdits) {
      setEditEvents(Array.isArray(activeJob.events) ? activeJob.events.map((e) => ({ ...e })) : []);
    }
  }, [activeJob?.id, activeJob?.updatedAt]);

  useEffect(() => {
    let cancelled = false;
    async function loadMediaToken() {
      const isYt = activeJob?.sourceType === 'youtube' && Boolean(activeJob?.youtubeVideoId);
      if (!activeJob || !auth.currentUser || (!activeJob.tempObjectPath && !isYt)) {
        setMediaInfo({
          available: false,
          sourceType: activeJob?.sourceType || '',
          youtubeVideoId: '',
          youtubeUrl: '',
          durationSec: Number(activeJob?.videoDurationSec) || 0,
          videoUrl: '',
          clipBaseUrl: ''
        });
        return;
      }
      if (isYt) {
        setMediaInfo({
          available: true,
          sourceType: 'youtube',
          youtubeVideoId: activeJob.youtubeVideoId,
          youtubeUrl: activeJob.youtubeUrl || `https://www.youtube.com/watch?v=${activeJob.youtubeVideoId}`,
          durationSec: Number(activeJob.videoDurationSec) || 0,
          videoUrl: '',
          clipBaseUrl: ''
        });
        return;
      }
      try {
        const idToken = await auth.currentUser.getIdToken();
        const resp = await fetch(`/api/jobs/${encodeURIComponent(activeJob.id)}/media-token`, {
          headers: { Authorization: `Bearer ${idToken}` }
        });
        if (!resp.ok) return;
        const data = await resp.json();
        if (!cancelled) {
          setMediaInfo({
            available: Boolean(data.available),
            sourceType: data.sourceType || activeJob.sourceType || 'gcs',
            youtubeVideoId: data.youtubeVideoId || '',
            youtubeUrl: data.youtubeUrl || '',
            durationSec: Number(data.durationSec) || Number(activeJob.videoDurationSec) || 0,
            videoUrl: data.videoUrl || '',
            clipBaseUrl: data.clipBaseUrl || ''
          });
        }
      } catch {}
    }
    loadMediaToken();
    return () => { cancelled = true; };
  }, [activeJob?.id, activeJob?.tempObjectPath, activeJob?.youtubeVideoId, activeJob?.sourceType, activeJob?.status]);

  function parseTsSec(ts) {
    const parts = String(ts || '0:00').split(':').map((n) => Number(n) || 0);
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return Math.max(0, Number(ts) || 0);
  }

  function fmtSec(totalSec) {
    const s = Math.max(0, Math.floor(Number(totalSec) || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  function getClipBounds(ev) {
    const ts = parseTsSec(ev?.timestamp);
    const start = Number.isFinite(Number(ev?.clipStartSec)) ? Math.max(0, Math.floor(Number(ev.clipStartSec))) : Math.max(0, ts - 7);
    const end = Number.isFinite(Number(ev?.clipEndSec)) && Number(ev.clipEndSec) > start
      ? Math.ceil(Number(ev.clipEndSec))
      : Math.max(start + 6, ts + 3);
    return { start, end };
  }

  function seekActivePlayer(startSec) {
    if (mediaInfo.sourceType === 'youtube') {
      ytPlayerRef.current?.seekAndPlay?.(startSec);
      return;
    }
    const v = videoRef.current;
    if (v) {
      try {
        v.playbackRate = playbackRate;
        if (!useCompatClip) {
          v.currentTime = startSec;
        }
        v.play().catch(() => {});
      } catch {}
    }
  }

  function playRallyClip(idx, { preservePlaylist = false } = {}) {
    if (!preservePlaylist) setActivePlaylist(null);
    setActiveClipIdx(idx);
    setShowClipPlayer(true);
    setVideoPlayerErr('');
    const ev = editEvents[idx];
    if (!ev) return;
    const { start } = getClipBounds(ev);
    setTimeout(() => {
      clipSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      seekActivePlayer(start);
    }, 90);
  }

  function startPlaylist(playlist) {
    if (!playlist || !Array.isArray(playlist.indices) || !playlist.indices.length) return;
    setActivePlaylist(playlist);
    setActiveClipIdx(playlist.indices[0]);
    setShowClipPlayer(true);
    setVideoPlayerErr('');
    const ev = editEvents[playlist.indices[0]];
    const start = ev ? getClipBounds(ev).start : 0;
    setTimeout(() => {
      clipSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      seekActivePlayer(start);
    }, 90);
  }

  function stepClip(delta) {
    if (activePlaylist && activePlaylist.indices.length > 0) {
      const pos = activePlaylist.indices.indexOf(activeClipIdx);
      const nextPos = pos < 0 ? 0 : Math.max(0, Math.min(activePlaylist.indices.length - 1, pos + delta));
      playRallyClip(activePlaylist.indices[nextPos], { preservePlaylist: true });
      return;
    }
    if (!editEvents.length) return;
    const nextIdx = activeClipIdx === null
      ? 0
      : Math.max(0, Math.min(editEvents.length - 1, activeClipIdx + delta));
    playRallyClip(nextIdx);
  }

  function adjustClipBounds(idx, dStart, dEnd) {
    const ev = editEvents[idx];
    if (!ev) return;
    const { start, end } = getClipBounds(ev);
    const nextStart = Math.max(0, start + dStart);
    const maxDur = mediaInfo.durationSec > 0 ? mediaInfo.durationSec : 36000;
    const nextEnd = Math.min(maxDur, Math.max(nextStart + 3, end + dEnd));
    updateEventRow(idx, { clipStartSec: nextStart, clipEndSec: nextEnd });
    if (activeClipIdx === idx) {
      seekActivePlayer(nextStart);
    }
  }

  async function handleAnalyzeYouTube() {
    const vidId = extractYouTubeId(ytUrl);
    if (!vidId) {
      notify('error', 'Paste a valid Public or Unlisted YouTube URL (youtube.com/watch?v=... or youtu.be/...).');
      return;
    }
    setAnalyzing(true);
    setAlertMsg(null);
    try {
      const { idToken } = await ensureSignedIn(false);
      notify('info', 'Connecting directly to YouTube video and analyzing across 3-FPS segments (zero upload needed)...');
      const resp = await fetch('/api/jobs/analyze-youtube', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          youtubeUrl: ytUrl.trim(),
          rangeStart: ytRangeStart.trim(),
          rangeEnd: ytRangeEnd.trim(),
          matchName,
          matchDate,
          tier,
          setNumber,
          startingRotation,
          startingServeSide,
          ourSide,
          ourJerseyColor,
          oppJerseyColor,
          ruleset,
          rosterText,
          startingLineup,
          liberoNumber,
          visualHints,
          model
        })
      });
      const data = await resp.json();
      if (!resp.ok) {
        if (data.jobId) setActiveJobId(data.jobId);
        throw new Error(data.error || 'YouTube video analysis failed.');
      }
      if (data.jobId) setActiveJobId(data.jobId);
      setHasUnsavedEdits(false);
      notify('success', `YouTube analysis complete! Extracted ${data.summary?.totalEvents ?? 0} plays (${data.summary?.ourPts ?? 0} - ${data.summary?.oppPts ?? 0}).`);
    } catch (err) {
      notify('error', err?.message || 'YouTube analysis failed. Make sure the video is Public or Unlisted.');
    } finally {
      setAnalyzing(false);
    }
  }

  async function handleReclassifyActiveClip(idx) {
    if (!activeJob || !mediaInfo.available || reclassifyingClip) return;
    const ev = editEvents[idx];
    if (!ev) return;
    const { start, end } = getClipBounds(ev);
    setReclassifyingClip(true);
    try {
      const { idToken } = await ensureSignedIn(false);
      notify('info', `Inspecting cut rally clip (${fmtSec(start)}–${fmtSec(end)}) at 4 FPS with deep Catchball reasoning...`);
      const resp = await fetch(`/api/jobs/${encodeURIComponent(activeJob.id)}/reclassify-clip`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          startSec: start,
          endSec: end,
          rotation: ev.rotation || 1,
          rosterText,
          coachHint: clipCoachHint
        })
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Clip re-classification failed.');
      if (!data.event) {
        notify('info', 'No scoring rally found inside this exact clip window. Try expanding the clip start/end by ±2s.');
        return;
      }
      const next = data.event;
      updateEventRow(idx, {
        timestamp: next.timestamp || ev.timestamp,
        clipStartSec: start,
        clipEndSec: end,
        player: next.player,
        playerName: next.playerName,
        statType: next.statType,
        zone: next.zone,
        outcome: next.outcome,
        dropX: next.dropX,
        dropY: next.dropY,
        coverageRow: next.coverageRow,
        dropZone: next.dropZone,
        confidence: next.confidence,
        note: next.note
      });
      notify('success', `Re-classified at 4 FPS: ${next.player === 'Team' ? 'Team' : `#${next.player} ${next.playerName || ''}`} · ${next.statType} (${next.outcome}). Click Save Edits to keep.`);
    } catch (err) {
      notify('error', err?.message || 'Failed to re-classify clip.');
    } finally {
      setReclassifyingClip(false);
    }
  }

  async function handleAddMissedRallyAtCurrentTime() {
    if (!activeJob || !mediaInfo.available || reclassifyingClip) return;
    const rawTime = mediaInfo.sourceType === 'youtube'
      ? (ytPlayerRef.current?.getCurrentTime?.() || 0)
      : (videoRef.current?.currentTime || 0);
    const curSec = Math.floor(rawTime);
    const start = Math.max(0, curSec - 8);
    const end = Math.min(mediaInfo.durationSec || (curSec + 4), curSec + 4);
    setReclassifyingClip(true);
    try {
      const { idToken } = await ensureSignedIn(false);
      notify('info', `Analyzing missed rally around ${fmtSec(curSec)} (${fmtSec(start)}–${fmtSec(end)}) at 4 FPS...`);
      const resp = await fetch(`/api/jobs/${encodeURIComponent(activeJob.id)}/reclassify-clip`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          startSec: start,
          endSec: end,
          rotation: startingRotation || 1,
          rosterText,
          coachHint: clipCoachHint
        })
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Could not classify missed rally.');
      const added = data.event || {
        id: `v_${Date.now()}`,
        timestamp: fmtSec(curSec),
        clipStartSec: start,
        clipEndSec: end,
        date: activeJob.matchDate,
        match: activeJob.matchName,
        tier: activeJob.tier || 'Gold',
        set: activeJob.setNumber || 1,
        rotation: startingRotation || 1,
        player: 'Team',
        playerName: '',
        statType: 'Opponent Error',
        zone: '',
        outcome: 'Our Point',
        frontRow: '',
        backRow: '',
        confidence: 'medium',
        note: 'Added from video timestamp'
      };
      added.id = `v_${Date.now()}`;
      added.clipStartSec = start;
      added.clipEndSec = end;
      let insertIdx = 0;
      setEditEvents((prev) => {
        const nextList = [...prev, added].sort((a, b) => parseTsSec(a.timestamp) - parseTsSec(b.timestamp));
        insertIdx = nextList.findIndex((x) => x.id === added.id);
        return nextList;
      });
      setHasUnsavedEdits(true);
      setTimeout(() => setActiveClipIdx(insertIdx), 30);
      notify('success', `Added missed rally at ${added.timestamp}: ${added.statType} (${added.outcome}). Click Save Edits to persist.`);
    } catch (err) {
      notify('error', err?.message || 'Failed to classify missed rally.');
    } finally {
      setReclassifyingClip(false);
    }
  }

  function notify(type, text) {
    setAlertMsg({ type, text });
  }

  async function ensureSignedIn(requirePhotos = false) {
    if (auth.currentUser && (!requirePhotos || getPhotosAccessToken())) {
      const idToken = await auth.currentUser.getIdToken();
      return { user: auth.currentUser, idToken, photosToken: getPhotosAccessToken() };
    }
    try {
      const res = await signInWithGoogle(true, Boolean(auth.currentUser && requirePhotos));
      setPhotosAuthorized(Boolean(res.photosToken));
      const idToken = await res.user.getIdToken();
      return { user: res.user, idToken, photosToken: res.photosToken };
    } catch (err) {
      const code = err?.code || '';
      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/unauthorized-domain'
      ) {
        setAuthFallbackUrl(window.location.href);
      }
      throw new Error(err?.message || 'Google Sign-In was cancelled or blocked.');
    }
  }

  async function handleSaveTeamConfig() {
    setSavingConfig(true);
    setAlertMsg(null);
    try {
      const { user: u } = await ensureSignedIn(false);
      const cleanLineup = {};
      for (let z = 1; z <= 6; z++) {
        cleanLineup[String(z)] = String(startingLineup[z] || '').trim().slice(0, 16);
      }
      const payload = {
        ownerId: u.uid,
        teamName: teamName.trim().slice(0, 80),
        sheetExecUrl: sheetExecUrl.trim().slice(0, 512),
        rosterText: rosterText.slice(0, 4000),
        startingLineup: cleanLineup,
        liberoNumber: liberoNumber.trim().slice(0, 16),
        ourJerseyColor: ourJerseyColor.trim().slice(0, 60),
        ruleset: ruleset === 'catchball_association' ? 'catchball_association' : 'mamanet',
        visualHints: visualHints.trim().slice(0, 1500),
        updatedAt: new Date().toISOString()
      };
      await setDoc(doc(db, 'teamConfigs', u.uid), payload);
      notify('success', 'Saved team preset (roster, ruleset, jersey color, lineup, and sheet link).');
    } catch (err) {
      notify('error', err?.message || 'Failed to save team setup.');
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleLoadFromSheet() {
    if (!sheetExecUrl.trim()) {
      notify('error', 'Paste your Catchball Google Sheet Apps Script /exec URL first.');
      return;
    }
    setLoadingSheet(true);
    setAlertMsg(null);
    try {
      const { idToken } = await ensureSignedIn(false);
      const resp = await fetch('/api/sheet/load', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ execUrl: sheetExecUrl.trim() })
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Could not load from sheet.');
      if (data.teamName) setTeamName(data.teamName);
      if (Array.isArray(data.roster) && data.roster.length > 0) {
        setRosterText(data.roster.map((p) => `#${p.number} ${p.name || ''}`.trim()).join('\n'));
      }
      if (Array.isArray(data.matches)) {
        setSheetMatches(data.matches);
      }
      notify('success', `Loaded ${data.roster?.length || 0} players and ${data.matches?.length || 0} matches from "${data.sheetTitle || 'Sheet'}".`);
    } catch (err) {
      notify('error', err?.message || 'Failed to load roster from sheet.');
    } finally {
      setLoadingSheet(false);
    }
  }

  async function handleOpenPhotosPicker() {
    setAlertMsg(null);
    try {
      const { idToken, photosToken } = await ensureSignedIn(true);
      if (!photosToken) {
        notify('error', 'Google Photos permission was not granted. Please tap Authorize Google Photos and allow read-only picker access.');
        return;
      }
      const resp = await fetch('/api/photos/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'X-Photos-Access-Token': photosToken,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ photosToken })
      });
      const data = await resp.json();
      if (resp.status === 401 || resp.status === 403) {
        clearPhotosAccessToken();
        setPhotosAuthorized(false);
        throw new Error(
          resp.status === 403
            ? 'Google Photos permission was not granted (make sure the Google Photos Picker checkbox is checked on the sign-in screen). Tap again to re-authorize.'
            : 'Google Photos session expired. Tap Pick from Google Photos again to re-authorize.'
        );
      }
      if (!resp.ok) throw new Error(data.error || 'Could not start Google Photos Picker.');

      setPickerSession(data);
      setPickedItems([]);
      setPollingPicker(true);

      // Open Google Photos Picker in a new window/tab (Google Photos Picker cannot be embedded in an iframe)
      window.open(data.pickerUri, '_blank', 'noopener,noreferrer');

      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      const sessionId = data.id;
      let attempts = 0;
      pollTimerRef.current = setInterval(async () => {
        attempts += 1;
        if (attempts > 120) {
          clearInterval(pollTimerRef.current);
          setPollingPicker(false);
          notify('info', 'Picker timed out after 6 minutes. Click Check Selection or start a new picker.');
          return;
        }
        await checkPickerSession(sessionId, true);
      }, 3000);
    } catch (err) {
      notify('error', err?.message || 'Failed to open Google Photos Picker.');
    }
  }

  async function checkPickerSession(sessionId, silent = false) {
    try {
      const tok = getPhotosAccessToken();
      if (!auth.currentUser || !tok) return;
      const idToken = await auth.currentUser.getIdToken();
      const resp = await fetch(`/api/photos/sessions/${encodeURIComponent(sessionId)}`, {
        headers: {
          Authorization: `Bearer ${idToken}`,
          'X-Photos-Access-Token': tok
        }
      });
      const data = await resp.json();
      if (!resp.ok) {
        if (!silent) notify('error', data.error || 'Could not check Google Photos selection.');
        return;
      }
      if (data.mediaItemsSet) {
        if (pollTimerRef.current) clearInterval(pollTimerRef.current);
        setPollingPicker(false);
        setPickedItems(Array.isArray(data.items) ? data.items : []);
        const vidCount = (data.items || []).filter((i) => i.isVideo).length;
        notify('success', vidCount ? `Selected ${vidCount} video${vidCount === 1 ? '' : 's'} from Google Photos. Ready to analyze!` : 'Selection received, but no video file was picked.');
      }
    } catch (err) {
      if (!silent) notify('error', err?.message || 'Failed to poll Google Photos Picker.');
    }
  }

  async function handleAnalyzePickedVideo(item) {
    setAnalyzing(true);
    setAlertMsg(null);
    try {
      const { idToken, photosToken } = await ensureSignedIn(true);
      if (!photosToken) throw new Error('Google Photos authorization expired. Re-authorize and pick the video again.');

      notify('info', `Streaming "${item.filename}" directly from Google Photos and analyzing rallies... This usually takes 30-90 seconds for a full set.`);
      const resp = await fetch('/api/jobs/analyze-photos', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'X-Photos-Access-Token': photosToken,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          photosToken,
          mediaItem: item,
          sessionId: pickerSession?.id || '',
          matchName,
          matchDate,
          tier,
          setNumber,
          startingRotation,
          startingServeSide,
          ourSide,
          ourJerseyColor,
          oppJerseyColor,
          ruleset,
          rosterText,
          startingLineup,
          liberoNumber,
          visualHints,
          model
        })
      });
      const data = await resp.json();
      if (!resp.ok) {
        setLastFailedAttempt({ type: 'photos', item, jobId: data.jobId || '' });
        if (data.jobId) setActiveJobId(data.jobId);
        throw new Error(data.error || 'Video analysis failed.');
      }
      setLastFailedAttempt(null);
      setActiveJobId(data.jobId);
      setHasUnsavedEdits(false);
      setPickerSession(null);
      setPickedItems([]);
      notify('success', `Analysis complete! Extracted ${data.events?.length || 0} rallies (${data.summary?.ourPts || 0}-${data.summary?.oppPts || 0}). Review below before syncing.`);
    } catch (err) {
      setLastFailedAttempt((prev) => prev || { type: 'photos', item });
      notify('error', err?.message || 'Analysis failed.');
    } finally {
      setAnalyzing(false);
    }
  }

  async function handleAnalyzeLocalFile(overrideFile = null) {
    const fileToUse = overrideFile || localFile;
    if (!fileToUse) {
      notify('error', 'Choose a video file (.mp4 or .mov) first.');
      return;
    }
    setAnalyzing(true);
    setAlertMsg(null);
    try {
      const { idToken } = await ensureSignedIn(false);
      const form = new FormData();
      form.append('video', fileToUse);
      form.append('matchName', matchName);
      form.append('matchDate', matchDate);
      form.append('tier', tier);
      form.append('setNumber', String(setNumber));
      form.append('startingRotation', String(startingRotation));
      form.append('startingServeSide', startingServeSide);
      form.append('ourSide', ourSide);
      form.append('ourJerseyColor', ourJerseyColor);
      form.append('oppJerseyColor', oppJerseyColor);
      form.append('ruleset', ruleset);
      form.append('rosterText', rosterText);
      form.append('startingLineup', JSON.stringify(startingLineup));
      form.append('liberoNumber', liberoNumber);
      form.append('visualHints', visualHints);
      form.append('model', model);

      notify('info', `Uploading "${fileToUse.name}" and analyzing rallies...`);
      const resp = await fetch('/api/jobs/upload-analyze', {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}` },
        body: form
      });
      const data = await resp.json();
      if (!resp.ok) {
        setLastFailedAttempt({ type: 'upload', file: fileToUse, jobId: data.jobId || '' });
        if (data.jobId) setActiveJobId(data.jobId);
        throw new Error(data.error || 'Video analysis failed.');
      }
      setLastFailedAttempt(null);
      setActiveJobId(data.jobId);
      setHasUnsavedEdits(false);
      setLocalFile(null);
      notify('success', `Analysis complete! Extracted ${data.events?.length || 0} rallies (${data.summary?.ourPts || 0}-${data.summary?.oppPts || 0}).`);
    } catch (err) {
      setLastFailedAttempt((prev) => prev || { type: 'upload', file: fileToUse });
      notify('error', err?.message || 'Upload analysis failed.');
    } finally {
      setAnalyzing(false);
    }
  }

  async function handleRetryJob(job) {
    if (!job || analyzing) return;
    setAnalyzing(true);
    setRetryingJobId(job.id);
    setActiveJobId(job.id);
    setAlertMsg(null);
    try {
      const { idToken } = await ensureSignedIn(false);
      const photosToken = getPhotosAccessToken() || '';
      const matchedPicked =
        pickedItems.find((i) => i.isVideo && i.filename === job.videoFilename) ||
        (lastFailedAttempt?.type === 'photos' && lastFailedAttempt.item?.filename === job.videoFilename
          ? lastFailedAttempt.item
          : null);

      notify('info', `Retrying analysis for "${job.videoFilename || job.matchName}"...`);
      const headers = {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json'
      };
      if (photosToken) headers['X-Photos-Access-Token'] = photosToken;

      const resp = await fetch(`/api/jobs/${encodeURIComponent(job.id)}/retry`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          photosToken: photosToken || undefined,
          mediaItem: matchedPicked || undefined,
          model,
          ourSide,
          ourJerseyColor,
          oppJerseyColor,
          ruleset,
          rosterText: rosterText || undefined,
          startingLineup,
          liberoNumber,
          visualHints
        })
      });
      const data = await resp.json();

      if (resp.status === 410 && data.code === 'VIDEO_EXPIRED') {
        const matchedLocalFile =
          (localFile && localFile.name === job.videoFilename && localFile) ||
          (lastFailedAttempt?.type === 'upload' && lastFailedAttempt.file?.name === job.videoFilename
            ? lastFailedAttempt.file
            : null);
        if (matchedLocalFile) {
          setAnalyzing(false);
          setRetryingJobId('');
          return handleAnalyzeLocalFile(matchedLocalFile);
        }
        if (matchedPicked) {
          setAnalyzing(false);
          setRetryingJobId('');
          return handleAnalyzePickedVideo(matchedPicked);
        }
        if (job.sourceType === 'upload') setVideoTab('upload');
        else setVideoTab('photos');
        notify('error', 'Temporary video expired. Please re-select the video above to run it again.');
        return;
      }

      if (!resp.ok) throw new Error(data.error || 'Retry failed.');
      setLastFailedAttempt(null);
      setHasUnsavedEdits(false);
      notify('success', `Retry succeeded! Extracted ${data.events?.length || 0} rallies (${data.summary?.ourPts || 0}-${data.summary?.oppPts || 0}).`);
    } catch (err) {
      notify('error', err?.message || 'Retry failed.');
    } finally {
      setAnalyzing(false);
      setRetryingJobId('');
    }
  }

  function handleRetryLastAttempt() {
    if (!lastFailedAttempt || analyzing) return;
    if (lastFailedAttempt.jobId) {
      const existingJob = jobs.find((j) => j.id === lastFailedAttempt.jobId);
      if (existingJob) {
        handleRetryJob(existingJob);
        return;
      }
    }
    if (lastFailedAttempt.type === 'upload' && lastFailedAttempt.file) {
      handleAnalyzeLocalFile(lastFailedAttempt.file);
    } else if (lastFailedAttempt.type === 'photos' && lastFailedAttempt.item) {
      handleAnalyzePickedVideo(lastFailedAttempt.item);
    }
  }

  function updateEventRow(idx, patch) {
    setEditEvents((prev) => {
      const next = prev.slice();
      next[idx] = { ...next[idx], ...patch };
      return next;
    });
    setHasUnsavedEdits(true);
  }

  function removeEventRow(idx) {
    setEditEvents((prev) => prev.filter((_, i) => i !== idx));
    setHasUnsavedEdits(true);
  }

  function addBlankEventRow() {
    if (!activeJob) return;
    setEditEvents((prev) => [
      ...prev,
      {
        id: `v_${Date.now()}`,
        timestamp: '00:00',
        date: activeJob.matchDate,
        match: activeJob.matchName,
        tier: activeJob.tier || 'Gold',
        set: activeJob.setNumber || 1,
        rotation: 1,
        player: 'Team',
        playerName: '',
        statType: 'Opponent Error',
        zone: '',
        outcome: 'Our Point',
        frontRow: '',
        backRow: '',
        confidence: 'high',
        note: 'Added manually'
      }
    ]);
    setHasUnsavedEdits(true);
  }

  async function handleSaveEdits() {
    if (!activeJob) return;
    setSavingEdits(true);
    try {
      const { idToken } = await ensureSignedIn(false);
      const resp = await fetch(`/api/jobs/${encodeURIComponent(activeJob.id)}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          matchName: activeJob.matchName,
          matchDate: activeJob.matchDate,
          tier: activeJob.tier,
          rosterText,
          events: editEvents
        })
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Could not save edits.');
      setEditEvents(data.events || []);
      setHasUnsavedEdits(false);
      notify('success', 'Saved rally edits.');
    } catch (err) {
      notify('error', err?.message || 'Failed to save edits.');
    } finally {
      setSavingEdits(false);
    }
  }

  async function handleDeleteJob(jobId) {
    try {
      const { idToken } = await ensureSignedIn(false);
      const resp = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${idToken}` }
      });
      if (!resp.ok) throw new Error('Could not delete analysis.');
      if (activeJobId === jobId) {
        setActiveJobId('');
        setHasUnsavedEdits(false);
      }
      notify('success', 'Deleted saved video analysis.');
    } catch (err) {
      notify('error', err?.message || 'Failed to delete analysis.');
    }
  }

  async function handleConfirmSyncToSheet() {
    if (!activeJob) return;
    setSyncingSheet(true);
    try {
      if (hasUnsavedEdits) {
        await handleSaveEdits();
      }
      const { idToken } = await ensureSignedIn(false);
      const resp = await fetch(`/api/jobs/${encodeURIComponent(activeJob.id)}/sync-sheet`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          execUrl: sheetExecUrl.trim(),
          mode: syncMode
        })
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Sheet sync failed.');
      setSyncModalOpen(false);
      notify('success', `Synced ${data.added} rally rows to your Catchball Google Sheet!`);
    } catch (err) {
      notify('error', err?.message || 'Failed to sync to Google Sheet.');
    } finally {
      setSyncingSheet(false);
    }
  }

  function handleCopyTsv() {
    if (!activeJob || !editEvents.length) return;
    const tsv = buildDelimited(editEvents, activeJob, '\t');
    navigator.clipboard.writeText(tsv).then(
      () => notify('success', 'Copied 12-column Match Log TSV (paste into cell A5 of Match Log).'),
      () => notify('error', 'Clipboard copy blocked by browser.')
    );
  }

  function handleDownloadCsv() {
    if (!activeJob || !editEvents.length) return;
    const csv = buildDelimited(editEvents, activeJob, ',');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(activeJob.matchName || 'catchball').toLowerCase().replace(/[^a-z0-9]+/g, '_')}_set${activeJob.setNumber || 1}_video_log.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const liveScore = useMemo(() => {
    let us = 0;
    let opp = 0;
    let review = 0;
    editEvents.forEach((e) => {
      if (isOurPoint(e)) us += 1;
      else if (isOppPoint(e)) opp += 1;
      if (e.confidence !== 'high') review += 1;
    });
    return { us, opp, review };
  }, [editEvents]);

  const offenseIndices = useMemo(() => {
    const out = [];
    editEvents.forEach((ev, idx) => {
      if (ev.statType === 'Attack' || (ev.statType === 'Serve' && ev.outcome === 'Ace')) out.push(idx);
    });
    return out;
  }, [editEvents]);

  const defenseIndices = useMemo(() => {
    const out = [];
    editEvents.forEach((ev, idx) => {
      if (
        ev.statType === 'Block' ||
        ev.statType === 'Bad Pass' ||
        ev.statType === 'No Coverage' ||
        ev.statType === 'Touch Out' ||
        ev.statType === 'Point Conceded' ||
        ev.statType === 'Unforced Error'
      ) {
        out.push(idx);
      }
    });
    return out;
  }, [editEvents]);

  const unknownIndices = useMemo(() => {
    const out = [];
    editEvents.forEach((ev, idx) => {
      if (ev.statType === 'Unknown') out.push(idx);
    });
    return out;
  }, [editEvents]);

  const tablePlayerOptions = useMemo(() => {
    const map = new Map();
    editEvents.forEach((ev) => {
      const key = String(ev.player || 'Team');
      if (!map.has(key)) {
        map.set(key, key === 'Team' ? 'Team' : `#${key}${ev.playerName ? ` ${ev.playerName}` : ''}`);
      }
    });
    return Array.from(map.entries()).sort((a, b) => {
      if (a[0] === 'Team') return 1;
      if (b[0] === 'Team') return -1;
      return (Number(a[0]) || 0) - (Number(b[0]) || 0) || a[0].localeCompare(b[0]);
    });
  }, [editEvents]);

  function toggleTableSort(col) {
    if (tableSortBy === col) {
      setTableSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setTableSortBy(col);
      setTableSortDir('asc');
    }
  }

  const hasActiveTableFilters =
    tableSetFilter !== 'all' ||
    tableStatFilter !== 'all' ||
    tablePlayerFilter !== 'all' ||
    tableKindFilter !== 'all' ||
    tableSearch.trim() !== '' ||
    filterReviewOnly;

  function resetTableFilters() {
    setTableSetFilter('all');
    setTableStatFilter('all');
    setTablePlayerFilter('all');
    setTableKindFilter('all');
    setTableSearch('');
    setFilterReviewOnly(false);
    setTableSortBy('time');
    setTableSortDir('asc');
  }

  function addBreakAtRange(statType, startSec, endSec) {
    const s = Math.max(0, Math.round(Number(startSec) || 0));
    const e = Math.max(s + (statType === 'Set End' ? 90 : 60), Math.round(Number(endSec) || 0));
    const dur = e - s;
    const durLabel = dur >= 60
      ? `~${Math.floor(dur / 60)}m${dur % 60 ? `${String(dur % 60).padStart(2, '0')}s` : ''}`
      : `~${dur}s`;
    const prevEv = editEvents
      .map((ev) => ({ ev, sec: parseTsSec(ev.timestamp) }))
      .filter((x) => x.sec <= s)
      .sort((a, b) => b.sec - a.sec)[0]?.ev;
    const newRow = {
      id: `brk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: fmtSec(s),
      clipStartSec: s,
      clipEndSec: e,
      date: activeJob?.matchDate || matchDate,
      match: activeJob?.matchName || matchName,
      tier: activeJob?.tier || tier,
      set: Number(prevEv?.set) || Number(activeJob?.setNumber) || setNumber || 1,
      rotation: Number(prevEv?.rotation) || startingRotation || 1,
      player: 'Team',
      playerName: '',
      statType,
      zone: durLabel,
      outcome: statType === 'Set End' ? 'End of Set' : 'Timeout',
      frontRow: prevEv?.frontRow || '',
      backRow: prevEv?.backRow || '',
      confidence: 'high',
      note: statType === 'Set End' ? 'Players left court / set ended' : 'Players off court (~1 min timeout)'
    };
    setEditEvents((prev) => [...prev, newRow]);
    setDirty(true);
    notify('success', `Marked ${statType} at ${fmtSec(s)} (${durLabel}). Click "Save Edits" to keep.`);
  }

  const displayedEvents = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    const confRank = { low: 0, medium: 1, high: 2 };
    const filtered = editEvents
      .map((ev, idx) => ({ ev, idx, sec: parseTsSec(ev.timestamp) }))
      .filter(({ ev, idx }) => {
        if (filterReviewOnly && ev.confidence === 'high' && ev.statType !== 'Unknown') return false;
        if (videoRoomMode === 'offense' && !offenseIndices.includes(idx)) return false;
        if (videoRoomMode === 'defense' && !defenseIndices.includes(idx)) return false;
        if (tableSetFilter !== 'all' && String(ev.set || 1) !== String(tableSetFilter)) return false;
        if (tableStatFilter !== 'all' && String(ev.statType || '') !== String(tableStatFilter)) return false;
        if (tablePlayerFilter !== 'all' && String(ev.player || 'Team') !== String(tablePlayerFilter)) return false;
        if (tableKindFilter === 'scoring' && !isOurPoint(ev) && !isOppPoint(ev)) return false;
        if (tableKindFilter === 'our' && !isOurPoint(ev)) return false;
        if (tableKindFilter === 'opp' && !isOppPoint(ev)) return false;
        if (tableKindFilter === 'nonscoring' && (isOurPoint(ev) || isOppPoint(ev) || ev.statType === 'Timeout' || ev.statType === 'Set End' || ev.statType === 'Substitution')) return false;
        if (tableKindFilter === 'breaks' && ev.statType !== 'Timeout' && ev.statType !== 'Set End') return false;
        if (tableKindFilter === 'review' && ev.confidence === 'high' && ev.statType !== 'Unknown') return false;
        if (q) {
          const hay = `${ev.timestamp || ''} ${ev.player || ''} ${ev.playerName || ''} ${ev.statType || ''} ${ev.zone || ''} ${ev.outcome || ''} ${ev.note || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

    const dir = tableSortDir === 'desc' ? -1 : 1;
    filtered.sort((a, b) => {
      let cmp = 0;
      if (tableSortBy === 'time') {
        cmp = a.sec - b.sec;
        if (cmp === 0) {
          // Put non-scoring mid-rally attacks before terminal scoring events at the same timestamp
          const aScore = isOurPoint(a.ev) || isOppPoint(a.ev) ? 1 : 0;
          const bScore = isOurPoint(b.ev) || isOppPoint(b.ev) ? 1 : 0;
          cmp = aScore - bScore;
        }
      } else if (tableSortBy === 'set') {
        cmp = (Number(a.ev.set) || 1) - (Number(b.ev.set) || 1);
      } else if (tableSortBy === 'rotation') {
        cmp = (Number(a.ev.rotation) || 1) - (Number(b.ev.rotation) || 1);
      } else if (tableSortBy === 'player') {
        cmp = String(a.ev.player || '').localeCompare(String(b.ev.player || ''), undefined, { numeric: true });
      } else if (tableSortBy === 'statType') {
        cmp = String(a.ev.statType || '').localeCompare(String(b.ev.statType || ''));
      } else if (tableSortBy === 'outcome') {
        cmp = String(a.ev.outcome || '').localeCompare(String(b.ev.outcome || ''));
      } else if (tableSortBy === 'confidence') {
        cmp = (confRank[a.ev.confidence] ?? 1) - (confRank[b.ev.confidence] ?? 1);
      }
      if (cmp === 0) cmp = a.sec - b.sec;
      if (cmp === 0) cmp = a.idx - b.idx;
      return cmp * dir;
    });

    return filtered;
  }, [
    editEvents,
    filterReviewOnly,
    videoRoomMode,
    offenseIndices,
    defenseIndices,
    tableSetFilter,
    tableStatFilter,
    tablePlayerFilter,
    tableKindFilter,
    tableSearch,
    tableSortBy,
    tableSortDir
  ]);

  const noCovDrops = useMemo(() => {
    const drops = [];
    editEvents.forEach((ev, idx) => {
      if (ev.statType !== 'No Coverage') return;
      const info = parseNoCoverageZone(ev);
      const zoneMap = getZonePlayerMapForEvent(ev);
      const primary = info ? zoneMap[info.zoneNum] : null;
      const seam = info && info.seamZoneNum ? zoneMap[info.seamZoneNum] : null;
      drops.push({
        idx,
        markerNum: drops.length + 1,
        ev,
        info,
        zoneMap,
        primary,
        seam
      });
    });
    return drops;
  }, [editEvents]);

  const noCovStats = useMemo(() => {
    let front = 0;
    let back = 0;
    let unmapped = 0;
    const byPlayer = new Map();
    const byZone = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };

    noCovDrops.forEach((d) => {
      if (d.info) {
        if (d.info.row === 'Front') front += 1;
        else back += 1;
        byZone[d.info.zoneNum] = (byZone[d.info.zoneNum] || 0) + 1;
      } else {
        unmapped += 1;
      }
      const pNum = d.ev.player && d.ev.player !== 'Team'
        ? d.ev.player
        : (d.primary?.number || 'Team');
      const pName = pNum === 'Team'
        ? 'Team / Seam'
        : (d.ev.playerName || d.primary?.name || '');
      const key = pNum === 'Team' ? 'Team' : `#${pNum}`;
      const rec = byPlayer.get(key) || {
        key,
        label: pNum === 'Team' ? 'Team / Unassigned' : `#${pNum}${pName ? ' ' + pName : ''}`,
        total: 0,
        front: 0,
        back: 0,
        zones: new Set(),
        drops: []
      };
      rec.total += 1;
      if (d.info?.row === 'Front') rec.front += 1;
      else if (d.info?.row === 'Back') rec.back += 1;
      if (d.info?.zoneLabel) rec.zones.add(d.info.zoneLabel);
      rec.drops.push(d);
      byPlayer.set(key, rec);
    });

    const players = Array.from(byPlayer.values()).sort((a, b) => b.total - a.total);
    return { total: noCovDrops.length, front, back, unmapped, byZone, players };
  }, [noCovDrops]);

  const activeDrop = useMemo(() => {
    if (!noCovDrops.length) return null;
    return noCovDrops.find((d) => d.idx === selectedDropIdx) || noCovDrops[0];
  }, [noCovDrops, selectedDropIdx]);

  function handleCourtMapClick(e) {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(100, Math.round(((e.clientX - rect.left) / rect.width) * 100)));
    const y = Math.max(0, Math.min(100, Math.round(((e.clientY - rect.top) / rect.height) * 100)));
    const info = zoneInfoFromCoords(x, y);
    if (!info) return;

    if (activeDrop) {
      const zoneMap = getZonePlayerMapForEvent(activeDrop.ev);
      const corr = zoneMap[info.zoneNum];
      const patch = {
        dropX: info.x,
        dropY: info.y,
        coverageRow: info.row,
        dropZone: info.zoneLabel,
        zone: `${info.row} ${info.zoneLabel} (${info.x},${info.y})`
      };
      if (corr && corr.number) {
        patch.player = corr.number;
        patch.playerName = corr.name || '';
        patch.responsiblePlayer = corr.number;
        patch.responsiblePlayerName = corr.name || '';
      }
      updateEventRow(activeDrop.idx, patch);
      setSelectedDropIdx(activeDrop.idx);
    } else if (activeJob) {
      // Create a new No Coverage event right where the coach tapped!
      const rosterMap = new Map(parsedRoster.map((p) => [String(p.number), p.name || '']));
      const fmt = (z) => {
        const n = startingLineup[z];
        if (!n) return '';
        const nm = rosterMap.get(String(n)) || '';
        return nm ? `#${n} ${nm}` : `#${n}`;
      };
      const frontRow = [fmt(4), fmt(3), fmt(2)].filter(Boolean).join(', ');
      const backRow = [fmt(5), fmt(6), fmt(1)].filter(Boolean).join(', ');
      const corrNum = startingLineup[info.zoneNum] || 'Team';
      const corrName = corrNum === 'Team' ? '' : (rosterMap.get(String(corrNum)) || '');
      const newIdx = editEvents.length;
      setEditEvents((prev) => [
        ...prev,
        {
          id: `v_${Date.now()}`,
          timestamp: '00:00',
          date: activeJob.matchDate,
          match: activeJob.matchName,
          tier: activeJob.tier || 'Gold',
          set: activeJob.setNumber || 1,
          rotation: startingRotation || 1,
          player: String(corrNum),
          playerName: corrName,
          statType: 'No Coverage',
          zone: `${info.row} ${info.zoneLabel} (${info.x},${info.y})`,
          outcome: 'Point Lost',
          frontRow,
          backRow,
          dropX: info.x,
          dropY: info.y,
          coverageRow: info.row,
          dropZone: info.zoneLabel,
          responsiblePlayer: corrNum === 'Team' ? '' : String(corrNum),
          responsiblePlayerName: corrName,
          confidence: 'high',
          note: `${info.row} row drop in ${info.zoneLabel}${info.seamZoneNum ? ` (seam Z${info.zoneNum}/Z${info.seamZoneNum})` : ''}`
        }
      ]);
      setHasUnsavedEdits(true);
      setSelectedDropIdx(newIdx);
    }
  }

  function addNoCoverageDropRow() {
    if (!activeJob) return;
    const rosterMap = new Map(parsedRoster.map((p) => [String(p.number), p.name || '']));
    const fmt = (z) => {
      const n = startingLineup[z];
      if (!n) return '';
      const nm = rosterMap.get(String(n)) || '';
      return nm ? `#${n} ${nm}` : `#${n}`;
    };
    const frontRow = [fmt(4), fmt(3), fmt(2)].filter(Boolean).join(', ');
    const backRow = [fmt(5), fmt(6), fmt(1)].filter(Boolean).join(', ');
    const corrNum = startingLineup[6] || 'Team';
    const corrName = corrNum === 'Team' ? '' : (rosterMap.get(String(corrNum)) || '');
    const newIdx = editEvents.length;
    setEditEvents((prev) => [
      ...prev,
      {
        id: `v_${Date.now()}`,
        timestamp: '00:00',
        date: activeJob.matchDate,
        match: activeJob.matchName,
        tier: activeJob.tier || 'Gold',
        set: activeJob.setNumber || 1,
        rotation: startingRotation || 1,
        player: String(corrNum),
        playerName: corrName,
        statType: 'No Coverage',
        zone: 'Back Z6 (50,75)',
        outcome: 'Point Lost',
        frontRow,
        backRow,
        dropX: 50,
        dropY: 75,
        coverageRow: 'Back',
        dropZone: 'Z6',
        confidence: 'high',
        note: 'Click the court map to place exact ball drop'
      }
    ]);
    setHasUnsavedEdits(true);
    setSelectedDropIdx(newIdx);
    setShowCourtMap(true);
  }

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      {/* Header */}
      <header className="sticky top-0 z-30 bg-navy-900 text-white shadow-md">
        <div className="max-w-7xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-aqua-500 flex items-center justify-center font-extrabold text-sm shadow-sm">
              CV
            </div>
            <div>
              <h1 className="text-base sm:text-lg font-extrabold tracking-tight leading-tight">
                Catchball Video Stats Analyzer
              </h1>
              <p className="text-[11px] text-aqua-200">
                Pick a match video from Google Photos, review AI-detected rallies, and sync straight to your Match Log
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <a
              href="https://wrdana.github.io/catchballstats/"
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 rounded-xl bg-navy-700 hover:bg-navy-800 border border-slate-600/60 text-xs font-bold text-slate-100"
            >
              Live Tracker ↗
            </a>
            {user ? (
              <div className="flex items-center gap-2 bg-navy-800 border border-slate-700 rounded-xl px-2.5 py-1">
                <span className="text-xs font-semibold text-slate-200 max-w-[160px] truncate">{user.email}</span>
                <button
                  type="button"
                  onClick={() => signOutUser()}
                  className="text-[11px] font-bold px-2 py-0.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-white"
                >
                  Sign Out
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={!authReady}
                onClick={() => ensureSignedIn(true).catch((e) => notify('error', e.message))}
                className="gsi-material-button inline-flex items-center gap-2 rounded-xl bg-white hover:bg-slate-100 text-navy-900 px-3.5 py-1.5 text-xs font-bold shadow-sm"
              >
                <GoogleIcon />
                <span>Sign in with Google</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="max-w-7xl w-full mx-auto px-4 py-5 space-y-5 flex-1">
        {authFallbackUrl && !user && (
          <div role="alert" className="bg-amber-50 border border-amber-300 rounded-2xl px-4 py-3 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
            <span>Sign-in popup blocked or running inside an embedded preview? Open directly in a browser tab to sign in:</span>
            <a
              href={authFallbackUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 rounded-lg bg-navy-900 text-white font-bold"
            >
              Open in Browser to Sign In ↗
            </a>
          </div>
        )}

        {alertMsg && (
          <div
            role="alert"
            className={`rounded-2xl border px-4 py-3 text-xs sm:text-sm font-medium flex items-start justify-between gap-3 ${
              alertMsg.type === 'error'
                ? 'bg-rose-50 border-rose-300 text-rose-900'
                : alertMsg.type === 'success'
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                  : 'bg-sky-50 border-sky-300 text-sky-900'
            }`}
          >
            <span className="flex-1 break-words">{alertMsg.text}</span>
            <div className="flex items-center gap-2 shrink-0">
              {alertMsg.type === 'error' && lastFailedAttempt && (
                <button
                  type="button"
                  disabled={analyzing}
                  onClick={handleRetryLastAttempt}
                  className="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-sm disabled:opacity-50"
                >
                  {analyzing ? 'Retrying...' : 'Retry'}
                </button>
              )}
              <button type="button" onClick={() => setAlertMsg(null)} className="font-bold opacity-70 hover:opacity-100">
                ✕
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* LEFT COLUMN: Match Context, Roster, Starting 6 */}
          <section className="lg:col-span-7 space-y-4">
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-extrabold uppercase tracking-wider text-navy-900">
                    1. Match &amp; Lineup Context
                  </h2>
                  <p className="text-xs text-slate-500">
                    Giving your roster, starting 6, and Libero jersey dramatically boosts player &amp; rotation accuracy.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={savingConfig}
                  onClick={handleSaveTeamConfig}
                  className="px-3 py-1.5 rounded-xl bg-aqua-500 hover:bg-aqua-600 text-white text-xs font-bold shadow-sm disabled:opacity-60"
                >
                  {savingConfig ? 'Saving...' : 'Save Team Preset'}
                </button>
              </div>

              {/* Catchball Google Sheet Connection */}
              <div className="bg-ice-50 border border-ice-200 rounded-xl p-3 space-y-2">
                <label className="block text-[11px] font-bold uppercase tracking-wider text-navy-900">
                  Connected Catchball Google Sheet Web App URL (Optional)
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="url"
                    value={sheetExecUrl}
                    onChange={(e) => setSheetExecUrl(e.target.value)}
                    placeholder="https://script.google.com/macros/s/.../exec"
                    className="flex-1 px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-aqua-500"
                  />
                  <button
                    type="button"
                    disabled={loadingSheet}
                    onClick={handleLoadFromSheet}
                    className="px-3.5 py-2 rounded-xl bg-navy-900 hover:bg-navy-800 text-white text-xs font-bold whitespace-nowrap disabled:opacity-60"
                  >
                    {loadingSheet ? 'Loading...' : 'Load Roster from Sheet'}
                  </button>
                </div>
                {sheetMatches.length > 0 && (
                  <div className="flex items-center gap-2 pt-1">
                    <span className="text-[11px] font-bold text-slate-600">Fill from schedule:</span>
                    <select
                      onChange={(e) => {
                        const m = sheetMatches.find((x) => x.id === e.target.value);
                        if (m) {
                          setMatchName(m.name || 'vs. Opponent');
                          if (m.date) setMatchDate(m.date);
                          if (m.tier) setTier(m.tier);
                        }
                      }}
                      className="text-xs bg-white border border-slate-300 rounded-lg px-2 py-1"
                    >
                      <option value="">-- Choose Match --</option>
                      {sheetMatches.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.date} · {m.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {/* Match Metadata */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="col-span-2">
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Match / Opponent</label>
                  <input
                    type="text"
                    value={matchName}
                    onChange={(e) => setMatchName(e.target.value)}
                    className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Date</label>
                  <input
                    type="date"
                    value={matchDate}
                    onChange={(e) => setMatchDate(e.target.value)}
                    className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Tier</label>
                  <select value={tier} onChange={(e) => setTier(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-xl bg-white">
                    <option value="Gold">Gold</option>
                    <option value="Silver">Silver</option>
                    <option value="Friendly">Friendly</option>
                    <option value="Practice">Practice</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Set #</label>
                  <select value={setNumber} onChange={(e) => setSetNumber(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-xl bg-white">
                    <option value={1}>Set 1</option>
                    <option value={2}>Set 2</option>
                    <option value={3}>Set 3</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Start Rotation</label>
                  <select value={startingRotation} onChange={(e) => setStartingRotation(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-xl bg-white">
                    {[1, 2, 3, 4, 5, 6].map((r) => (
                      <option key={r} value={r}>R{r}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">First Serve</label>
                  <select value={startingServeSide} onChange={(e) => setStartingServeSide(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-xl bg-white">
                    <option value="us">We Serve</option>
                    <option value="opp">Opponent Serves</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Analysis Mode</label>
                  <select value={model} onChange={(e) => setModel(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-xl bg-white">
                    <option value="gemini-3.8-flash">High Accuracy · 2-Pass High FPS (Recommended)</option>
                    <option value="gemini-3.5-flash-lite">Fast · Lower Cost</option>
                  </select>
                </div>
              </div>

              {/* Court Orientation, Ruleset & Jersey Colors (major accuracy boost) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 bg-slate-50 border border-slate-200 rounded-xl p-2.5">
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-600 mb-1">Team Ruleset</label>
                  <select
                    value={ruleset}
                    onChange={(e) => setRuleset(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-semibold"
                    title="Saved with your Team Preset"
                  >
                    <option value="mamanet">Mamanet (21 pts · Default)</option>
                    <option value="catchball_association">Catchball Assoc (25 pts)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-600 mb-1">Our Side of Net</label>
                  <select
                    value={ourSide}
                    onChange={(e) => setOurSide(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-semibold"
                  >
                    <option value="near">Near Side (Closest to Camera)</option>
                    <option value="far">Far Side (Across the Net)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-600 mb-1">Our Jersey Color</label>
                  <input
                    type="text"
                    value={ourJerseyColor}
                    onChange={(e) => setOurJerseyColor(e.target.value)}
                    placeholder="e.g. Royal Blue"
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-600 mb-1">Opponent Jersey Color</label>
                  <input
                    type="text"
                    value={oppJerseyColor}
                    onChange={(e) => setOppJerseyColor(e.target.value)}
                    placeholder="e.g. White / Black"
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                  />
                </div>
              </div>

              {/* Roster + Starting 6 */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-[11px] font-bold text-slate-600">
                      Roster + Optional Visual Cues (1 per line)
                    </label>
                    <span className="text-[10px] font-semibold text-aqua-700">{parsedRoster.length} players</span>
                  </div>
                  <textarea
                    rows={6}
                    value={rosterText}
                    onChange={(e) => setRosterText(e.target.value)}
                    placeholder={'#13 Dana - ponytail, white shoes\n#7 Maya - knee pads\n#8 Liv - black libero jersey'}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl font-mono focus:outline-none focus:ring-2 focus:ring-aqua-500"
                  />
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Libero #</label>
                      <input
                        type="text"
                        value={liberoNumber}
                        onChange={(e) => setLiberoNumber(e.target.value)}
                        placeholder="e.g. 8"
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-xl"
                      />
                    </div>
                    <div className="col-span-2">
                      <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Camera / Uniform Notes</label>
                      <input
                        type="text"
                        value={visualHints}
                        onChange={(e) => setVisualHints(e.target.value)}
                        placeholder="e.g. Our team is in blue on the near side"
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-xl"
                      />
                    </div>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-slate-600">Starting 6 on Court (Start of Clip)</span>
                    <span className="text-[10px] text-slate-400">Net at top</span>
                  </div>
                  <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-2.5 space-y-2">
                    <div className="text-center text-[10px] font-extrabold uppercase tracking-widest text-navy-900 border-b-2 border-dashed border-navy-900/50 pb-1">
                      Net — Front Row (Z4 · Z3 · Z2)
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {[4, 3, 2].map((z) => (
                        <div key={z} className="bg-white rounded-lg border border-slate-200 p-1.5">
                          <div className="text-[10px] font-extrabold text-aqua-700 mb-0.5">Z{z}</div>
                          <select
                            value={startingLineup[z] || ''}
                            onChange={(e) => setStartingLineup((prev) => ({ ...prev, [z]: e.target.value }))}
                            className="w-full text-[11px] bg-slate-50 border border-slate-200 rounded px-1 py-1"
                          >
                            <option value="">--</option>
                            {parsedRoster.map((p) => (
                              <option key={p.number} value={p.number}>
                                #{p.number} {p.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      ))}
                    </div>
                    <div className="text-center text-[10px] font-bold uppercase tracking-wider text-slate-500 pt-1">
                      Back Row (Z5 · Z6 · Z1 Server)
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {[5, 6, 1].map((z) => (
                        <div key={z} className={`bg-white rounded-lg border p-1.5 ${z === 1 ? 'border-amber-400 bg-amber-50/40' : 'border-slate-200'}`}>
                          <div className="text-[10px] font-extrabold text-navy-900 mb-0.5">
                            Z{z}{z === 1 ? ' (Srv)' : ''}
                          </div>
                          <select
                            value={startingLineup[z] || ''}
                            onChange={(e) => setStartingLineup((prev) => ({ ...prev, [z]: e.target.value }))}
                            className="w-full text-[11px] bg-slate-50 border border-slate-200 rounded px-1 py-1"
                          >
                            <option value="">--</option>
                            {parsedRoster.map((p) => (
                              <option key={p.number} value={p.number}>
                                #{p.number} {p.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* RIGHT COLUMN: Pick Video from Google Photos + Saved Analyses */}
          <section className="lg:col-span-5 space-y-4">
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-extrabold uppercase tracking-wider text-navy-900">
                  2. Select Match Video
                </h2>
                <div className="inline-flex rounded-xl bg-slate-100 p-0.5 border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setVideoTab('photos')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${videoTab === 'photos' ? 'bg-navy-900 text-white' : 'text-slate-600'}`}
                  >
                    Google Photos
                  </button>
                  <button
                    type="button"
                    onClick={() => setVideoTab('youtube')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${videoTab === 'youtube' ? 'bg-red-600 text-white' : 'text-slate-600'}`}
                  >
                    YouTube
                  </button>
                  <button
                    type="button"
                    onClick={() => setVideoTab('upload')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${videoTab === 'upload' ? 'bg-navy-900 text-white' : 'text-slate-600'}`}
                  >
                    Local Clip
                  </button>
                </div>
              </div>

              {videoTab === 'photos' ? (
                <div className="space-y-3">
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Pick a match video straight from your <strong>Google Photos</strong> library—nothing downloads to or re-uploads from your device. Temporary video copies stay cached for 24h for clip review and are cleaned up automatically.
                  </p>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={analyzing}
                      onClick={handleOpenPhotosPicker}
                      className="gsi-material-button inline-flex items-center gap-2.5 px-4 py-2.5 rounded-xl bg-navy-900 hover:bg-navy-800 text-white text-xs font-bold shadow-sm disabled:opacity-60"
                    >
                      <GoogleIcon />
                      <span>{photosAuthorized ? 'Open Google Photos Picker' : 'Authorize & Pick from Google Photos'}</span>
                    </button>

                    {pickerSession && (
                      <button
                        type="button"
                        onClick={() => checkPickerSession(pickerSession.id, false)}
                        className="px-3 py-2 rounded-xl bg-ice-100 hover:bg-ice-200 text-navy-900 text-xs font-bold border border-ice-200"
                      >
                        Check Selection
                      </button>
                    )}
                  </div>

                  {pickerSession && pollingPicker && (
                    <div className="bg-sky-50 border border-sky-200 rounded-xl p-3 text-xs text-sky-900 space-y-1.5">
                      <div className="font-bold">Waiting for your Google Photos selection...</div>
                      <p className="text-[11px]">
                        Select a set video in the Google Photos tab and tap <strong>Done</strong>. Didn&apos;t see the tab open?{' '}
                        <a
                          href={pickerSession.pickerUri}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="underline font-bold"
                        >
                          Open Google Photos Picker ↗
                        </a>
                      </p>
                    </div>
                  )}

                  {pickedItems.length > 0 && (
                    <div className="space-y-2 pt-1">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Picked from Google Photos
                      </div>
                      {pickedItems.map((item) => (
                        <div key={item.id} className="border border-slate-200 rounded-xl p-3 flex items-center justify-between gap-2 bg-slate-50">
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-navy-900 truncate">{item.filename}</div>
                            <div className="text-[11px] text-slate-500">
                              {item.isVideo ? 'Video' : 'Photo'} · {item.width && item.height ? `${item.width}×${item.height}` : item.mimeType}
                              {item.processingStatus && item.processingStatus !== 'READY' ? ` · Status: ${item.processingStatus}` : ''}
                            </div>
                          </div>
                          {item.isVideo ? (
                            <button
                              type="button"
                              disabled={analyzing}
                              onClick={() => handleAnalyzePickedVideo(item)}
                              className="px-3.5 py-2 rounded-xl bg-aqua-500 hover:bg-aqua-600 text-white text-xs font-bold shrink-0 shadow-sm disabled:opacity-60"
                            >
                              {analyzing ? 'Analyzing...' : 'Analyze Set'}
                            </button>
                          ) : (
                            <span className="text-[11px] font-semibold text-amber-700">Not a video</span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : videoTab === 'youtube' ? (() => {
                const ytPreviewId = extractYouTubeId(ytUrl);
                return (
                  <div className="space-y-3">
                    <p className="text-xs text-slate-600 leading-relaxed">
                      Paste any <strong>Public</strong> or <strong>Unlisted</strong> YouTube link—analyzed directly with zero upload wait, and rally clips stay playable indefinitely in the Video Room.
                    </p>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">YouTube Video URL</label>
                      <input
                        type="url"
                        value={ytUrl}
                        onChange={(e) => setYtUrl(e.target.value)}
                        placeholder="https://www.youtube.com/watch?v=... or https://youtu.be/..."
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-500"
                      />
                    </div>

                    {ytPreviewId && (
                      <div className="flex items-center gap-3 p-2 rounded-xl bg-slate-50 border border-slate-200">
                        <img
                          src={`https://i.ytimg.com/vi/${ytPreviewId}/hqdefault.jpg`}
                          alt="YouTube preview"
                          className="w-24 h-14 object-cover rounded-lg border border-slate-200 shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-extrabold text-emerald-700">Valid YouTube Video Ready</div>
                          <div className="text-[11px] font-mono text-slate-500 truncate">ID: {ytPreviewId}</div>
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Optional Set Start (MM:SS)</label>
                        <input
                          type="text"
                          value={ytRangeStart}
                          onChange={(e) => setYtRangeStart(e.target.value)}
                          placeholder="e.g. 00:00 or 18:00"
                          className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-xl"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Optional Set End (MM:SS)</label>
                        <input
                          type="text"
                          value={ytRangeEnd}
                          onChange={(e) => setYtRangeEnd(e.target.value)}
                          placeholder="Leave blank for full video"
                          className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-xl"
                        />
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={analyzing || !ytPreviewId}
                      onClick={handleAnalyzeYouTube}
                      className="w-full px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-extrabold shadow-sm disabled:opacity-50"
                    >
                      {analyzing ? 'Analyzing YouTube Video...' : 'Analyze YouTube Video'}
                    </button>
                  </div>
                );
              })() : (
                <div className="space-y-3">
                  <p className="text-xs text-slate-600">
                    Test quickly with a short video clip (`.mp4` or `.mov`) directly from your computer or phone.
                  </p>
                  <input
                    type="file"
                    accept="video/*"
                    onChange={(e) => setLocalFile(e.target.files?.[0] || null)}
                    className="block w-full text-xs text-slate-600 file:mr-3 file:py-2 file:px-3 file:rounded-xl file:border-0 file:text-xs file:font-bold file:bg-ice-100 file:text-navy-900 hover:file:bg-ice-200"
                  />
                  <button
                    type="button"
                    disabled={analyzing || !localFile}
                    onClick={handleAnalyzeLocalFile}
                    className="w-full px-4 py-2.5 rounded-xl bg-aqua-500 hover:bg-aqua-600 text-white text-xs font-bold shadow-sm disabled:opacity-50"
                  >
                    {analyzing ? 'Uploading & Analyzing...' : 'Analyze Selected Clip'}
                  </button>
                </div>
              )}
            </div>

            {/* Saved Video Analyses */}
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-extrabold uppercase tracking-wider text-navy-900">
                  3. Recent Video Analyses
                </h2>
                <span className="text-[11px] font-bold text-slate-400">{jobs.length} saved</span>
              </div>
              {!user ? (
                <p className="text-xs text-slate-500 bg-slate-50 border border-dashed border-slate-300 rounded-xl p-3 text-center">
                  Sign in with Google to view your saved match analyses.
                </p>
              ) : jobs.length === 0 ? (
                <p className="text-xs text-slate-500 bg-slate-50 border border-dashed border-slate-300 rounded-xl p-3 text-center">
                  No match videos analyzed yet. Pick a set video above to generate your first draft Match Log.
                </p>
              ) : (
                <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                  {jobs.map((j) => {
                    const isActive = activeJob && activeJob.id === j.id;
                    return (
                      <div
                        key={j.id}
                        onClick={() => {
                          setActiveJobId(j.id);
                          setHasUnsavedEdits(false);
                        }}
                        className={`cursor-pointer rounded-xl border p-2.5 flex items-center justify-between gap-2 transition ${
                          isActive ? 'border-aqua-500 bg-aqua-50/50 ring-1 ring-aqua-200' : 'border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-navy-900 truncate">
                            {j.matchDate} · {j.matchName} (S{j.setNumber || 1})
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {j.videoFilename} · {j.summary?.totalEvents || 0} events ({j.summary?.ourPts || 0}-{j.summary?.oppPts || 0})
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {j.status === 'failed' && (
                            <button
                              type="button"
                              disabled={analyzing}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleRetryJob(j);
                              }}
                              className="px-2.5 py-0.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-extrabold shadow-sm disabled:opacity-50"
                              title="Retry failed upload / analysis"
                            >
                              {retryingJobId === j.id ? 'Retrying...' : 'Retry'}
                            </button>
                          )}
                          <span
                            className={`text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full ${
                              j.status === 'ready'
                                ? 'bg-emerald-100 text-emerald-800'
                                : j.status === 'failed'
                                  ? 'bg-rose-100 text-rose-800'
                                  : 'bg-sky-100 text-sky-800'
                            }`}
                          >
                            {j.status}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteJob(j.id);
                            }}
                            title="Delete analysis"
                            className="text-slate-400 hover:text-rose-600 text-xs px-1"
                          >
                            ✕
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>

        {/* BOTTOM SECTION: Rally Review & Sync */}
        {activeJob && (
          <section className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-sm sm:text-base font-extrabold text-navy-900">
                    4. Review Rallies — {activeJob.matchName} (Set {activeJob.setNumber || 1})
                  </h2>
                  <span className="text-xs font-extrabold px-2.5 py-0.5 rounded-full bg-navy-900 text-white tabular-nums">
                    Score {liveScore.us} - {liveScore.opp}
                  </span>
                  {liveScore.review > 0 && (
                    <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300">
                      {liveScore.review} to spot-check
                    </span>
                  )}
                  {activeJob.syncedAt && (
                    <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                      Synced to Sheet
                    </span>
                  )}
                </div>
                {activeJob.coachSummary && (
                  <p className="text-xs text-slate-600 mt-1">{activeJob.coachSummary}</p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 bg-slate-100 px-2.5 py-1.5 rounded-xl cursor-pointer">
                  <input
                    type="checkbox"
                    checked={filterReviewOnly}
                    onChange={(e) => setFilterReviewOnly(e.target.checked)}
                    className="rounded"
                  />
                  <span>Needs Review Only</span>
                </label>
                {mediaInfo.available && activeJob.status === 'ready' && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setShowClipPlayer((v) => !v);
                        if (activeClipIdx === null && editEvents.length > 0) setActiveClipIdx(0);
                      }}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold border ${
                        showClipPlayer
                          ? 'bg-navy-900 border-navy-900 text-white'
                          : 'bg-sky-50 border-sky-300 text-sky-900 hover:bg-sky-100'
                      }`}
                    >
                      {showClipPlayer ? 'Hide Clip Player' : '▶ Watch & Cut Clips'}
                    </button>
                    <button
                      type="button"
                      disabled={analyzing}
                      onClick={() => handleRetryJob(activeJob)}
                      className="px-3 py-1.5 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-950 border border-amber-300 text-xs font-bold disabled:opacity-50"
                      title="Re-run full-coverage analysis on this cached video using your current Step 1 settings"
                    >
                      {retryingJobId === activeJob.id ? 'Re-Analyzing...' : 'Re-Analyze Video'}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setShowCourtMap((v) => !v)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border ${
                    showCourtMap
                      ? 'bg-fuchsia-50 border-fuchsia-300 text-fuchsia-900'
                      : 'bg-slate-100 border-slate-200 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {showCourtMap ? 'Hide' : 'Show'} No-Cov Map ({noCovStats.total})
                </button>
                <button
                  type="button"
                  onClick={addNoCoverageDropRow}
                  className="px-3 py-1.5 rounded-xl bg-fuchsia-600 hover:bg-fuchsia-700 text-white text-xs font-bold shadow-sm"
                >
                  + Plot No-Cov Drop
                </button>
                <button
                  type="button"
                  onClick={addBlankEventRow}
                  className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-navy-900 text-xs font-bold"
                >
                  + Add Rally
                </button>
                {hasUnsavedEdits && (
                  <button
                    type="button"
                    disabled={savingEdits}
                    onClick={handleSaveEdits}
                    className="px-3.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold shadow-sm"
                  >
                    {savingEdits ? 'Saving...' : 'Save Edits'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleCopyTsv}
                  className="px-3 py-1.5 rounded-xl bg-ice-100 hover:bg-ice-200 text-navy-900 border border-ice-200 text-xs font-bold"
                >
                  Copy 12-Col TSV
                </button>
                <button
                  type="button"
                  onClick={handleDownloadCsv}
                  className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold"
                >
                  Download CSV
                </button>
                <button
                  type="button"
                  disabled={!editEvents.length}
                  onClick={() => {
                    if (!sheetExecUrl.trim()) {
                      notify('error', 'Paste your Catchball Google Sheet Apps Script /exec URL in Step 1 first.');
                      return;
                    }
                    setSyncModalOpen(true);
                  }}
                  className="px-4 py-1.5 rounded-xl bg-aqua-500 hover:bg-aqua-600 text-white text-xs font-extrabold shadow-sm disabled:opacity-50"
                >
                  Push to Google Sheet
                </button>
              </div>
            </div>

            {activeJob.status === 'failed' && (
              <div className="bg-rose-50 border border-rose-300 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="text-xs font-extrabold uppercase tracking-wider text-rose-900">
                    Upload / Analysis Failed
                  </div>
                  <p className="text-xs text-rose-800 break-words">
                    {activeJob.errorMessage || 'An error occurred while processing this video.'}
                  </p>
                  {activeJob.tempObjectPath ? (
                    <p className="text-[11px] text-rose-700/80">
                      Your video is still cached temporarily—click Retry to re-run analysis without re-uploading.
                    </p>
                  ) : (
                    <p className="text-[11px] text-rose-700/80">
                      Click Retry to re-run using your currently selected video, or pick the video again above.
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={analyzing}
                    onClick={() => handleRetryJob(activeJob)}
                    className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold shadow-sm disabled:opacity-50"
                  >
                    {retryingJobId === activeJob.id ? 'Retrying...' : 'Retry Analysis'}
                  </button>
                </div>
              </div>
            )}

            {activeJob.status === 'downloading' || activeJob.status === 'analyzing' ? (
              <div className="bg-sky-50 border border-sky-200 rounded-xl p-6 text-center space-y-1.5">
                <div className="text-sm font-bold text-sky-900">
                  {activeJob.progressMessage ||
                    (activeJob.status === 'downloading'
                      ? 'Streaming match video from Google Photos...'
                      : 'Analyzing full match across overlapping high-FPS segments...')}
                </div>
                <div className="text-[11px] text-sky-700">
                  Every 75-second slice of your match is inspected at high FPS with Catchball rules so short rallies and quick errors aren&apos;t missed.
                </div>
              </div>
            ) : (
              <>
                {/* Video Room Mode Bar (Statistics · Offense · Defense · Review Table + Unknowns Queue) */}
                <div className="bg-slate-50 border border-slate-200 rounded-2xl p-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-black uppercase tracking-wider text-navy-900 px-2">Video Room</span>
                    <button
                      type="button"
                      onClick={() => setVideoRoomMode('stats')}
                      className={`px-3 py-1.5 rounded-full text-xs font-extrabold transition flex items-center gap-1.5 ${
                        videoRoomMode === 'stats'
                          ? 'bg-slate-900 text-white shadow-sm'
                          : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span className="w-2 h-2 rounded-full bg-lime-400" />
                      <span>Statistics</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setVideoRoomMode('offense');
                        if (mediaInfo.available && offenseIndices.length) {
                          startPlaylist({ label: `Offense (${offenseIndices.length} clips)`, indices: offenseIndices });
                        }
                      }}
                      className={`px-3 py-1.5 rounded-full text-xs font-extrabold transition flex items-center gap-1.5 ${
                        videoRoomMode === 'offense'
                          ? 'bg-orange-500 text-white shadow-sm'
                          : 'bg-white border border-slate-200 text-slate-700 hover:bg-orange-50'
                      }`}
                    >
                      <span className="w-2 h-2 rounded-full bg-orange-400" />
                      <span>Offense ({offenseIndices.length})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setVideoRoomMode('defense');
                        if (mediaInfo.available && defenseIndices.length) {
                          startPlaylist({ label: `Defense (${defenseIndices.length} clips)`, indices: defenseIndices });
                        }
                      }}
                      className={`px-3 py-1.5 rounded-full text-xs font-extrabold transition flex items-center gap-1.5 ${
                        videoRoomMode === 'defense'
                          ? 'bg-sky-600 text-white shadow-sm'
                          : 'bg-white border border-slate-200 text-slate-700 hover:bg-sky-50'
                      }`}
                    >
                      <span className="w-2 h-2 rotate-45 bg-sky-300" />
                      <span>Defense ({defenseIndices.length})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setVideoRoomMode('table');
                        setActivePlaylist(null);
                      }}
                      className={`px-3 py-1.5 rounded-full text-xs font-extrabold transition ${
                        videoRoomMode === 'table'
                          ? 'bg-navy-900 text-white shadow-sm'
                          : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      All Rallies ({editEvents.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setVideoRoomMode('validate')}
                      className={`px-3 py-1.5 rounded-full text-xs font-extrabold transition ${
                        videoRoomMode === 'validate'
                          ? 'bg-indigo-600 text-white shadow-sm'
                          : 'bg-indigo-50 border border-indigo-200 text-indigo-900 hover:bg-indigo-100'
                      }`}
                    >
                      Validate vs. Manual
                    </button>
                  </div>

                  {unknownIndices.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setPlaybackRate(0.75);
                        if (mediaInfo.available) {
                          startPlaylist({ label: `Unknown Points to Review (${unknownIndices.length})`, indices: unknownIndices });
                        } else {
                          setFilterReviewOnly(true);
                          setVideoRoomMode('table');
                        }
                      }}
                      className="px-3 py-1.5 rounded-full bg-amber-100 hover:bg-amber-200 border border-amber-300 text-amber-950 text-xs font-extrabold"
                    >
                      ▶ Review {unknownIndices.length} Unknown{unknownIndices.length === 1 ? '' : 's'}
                    </button>
                  )}
                </div>

                {/* 6-Tab Visual Statistics Dashboard (Points · Metrics · Serve · Positions · Players · Lineups) */}
                {videoRoomMode === 'stats' && (
                  <VideoRoomStats
                    events={editEvents}
                    matchName={activeJob.matchName || matchName}
                    matchDate={activeJob.matchDate || matchDate}
                    tier={activeJob.tier || tier}
                    startingServeSide={activeJob.analysisConfig?.startingServeSide || startingServeSide}
                    ruleset={activeJob.analysisConfig?.ruleset || ruleset}
                    mediaAvailable={mediaInfo.available}
                    onPlayPlaylist={startPlaylist}
                  />
                )}

                {/* Ground-Truth Set Validation vs. Manual Tagging */}
                {videoRoomMode === 'validate' && (
                  <ValidateVsManual
                    aiEvents={editEvents}
                    jobMatchName={activeJob.matchName || matchName}
                    jobSetNumber={activeJob.setNumber || setNumber}
                    sheetExecUrl={sheetExecUrl}
                    onNotify={notify}
                    onLoadSheetLog={async () => {
                      const { idToken } = await ensureSignedIn(false);
                      const resp = await fetch('/api/sheets/read-log', {
                        method: 'POST',
                        headers: {
                          Authorization: `Bearer ${idToken}`,
                          'Content-Type': 'application/json'
                        },
                        body: JSON.stringify({ execUrl: sheetExecUrl.trim() })
                      });
                      const data = await resp.json();
                      if (!resp.ok) throw new Error(data.error || 'Could not read Google Sheet.');
                      return Array.isArray(data.events) ? data.events : [];
                    }}
                    onApplyCalibrationHint={(hint) => {
                      setVisualHints((prev) => (prev ? `${prev.trim()} ${hint}` : hint));
                      notify('success', 'Added calibration hint to Step 1 Coach Visual Hints! Click "Re-Analyze Video" to re-run with it.');
                    }}
                  />
                )}

                {/* Rally Clip Player, Cutter & 4-FPS Re-Classifier */}
                {showClipPlayer && mediaInfo.available && (() => {
                  const isYouTube = mediaInfo.sourceType === 'youtube' && Boolean(mediaInfo.youtubeVideoId);
                  const curEv = activeClipIdx !== null ? editEvents[activeClipIdx] : null;
                  const bounds = curEv ? getClipBounds(curEv) : { start: 0, end: Math.min(12, mediaInfo.durationSec || 12) };
                  const downloadClipHref = `${mediaInfo.clipBaseUrl}&start=${bounds.start}&end=${bounds.end}&download=1`;
                  const compatClipUrl = `${mediaInfo.clipBaseUrl}&start=${bounds.start}&end=${bounds.end}&compat=1`;
                  const activeVideoSrc = useCompatClip ? compatClipUrl : mediaInfo.videoUrl;
                  const ytTimestampUrl = isYouTube ? `https://youtu.be/${mediaInfo.youtubeVideoId}?t=${Math.max(0, Math.floor(bounds.start))}` : '';
                  const playlistPos = activePlaylist ? activePlaylist.indices.indexOf(activeClipIdx) : -1;
                  const canPrev = activePlaylist ? playlistPos > 0 : (activeClipIdx !== null && activeClipIdx > 0);
                  const canNext = activePlaylist
                    ? (playlistPos >= 0 && playlistPos < activePlaylist.indices.length - 1)
                    : (editEvents.length > 0 && (activeClipIdx === null || activeClipIdx < editEvents.length - 1));
                  return (
                    <div ref={clipSectionRef} className="bg-navy-900 text-white rounded-2xl p-4 space-y-3 shadow-md">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-xs sm:text-sm font-extrabold uppercase tracking-wider text-aqua-200">
                              Rally Clip Studio {curEv ? `— Rally #${activeClipIdx + 1} (${fmtSec(bounds.start)} – ${fmtSec(bounds.end)})` : '— Full Match Scrubber'}
                            </h3>
                            {isYouTube && (
                              <span className="px-2 py-0.5 rounded-full bg-red-600/30 border border-red-400/50 text-red-200 text-[10px] font-extrabold">
                                YouTube Player
                              </span>
                            )}
                            {activePlaylist && (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-orange-500/25 border border-orange-400/50 text-orange-200 text-[11px] font-bold">
                                <span>{activePlaylist.label} · {playlistPos >= 0 ? `${playlistPos + 1}/${activePlaylist.indices.length}` : ''}</span>
                                <button
                                  type="button"
                                  onClick={() => setActivePlaylist(null)}
                                  className="hover:text-white font-black ml-0.5"
                                  title="Clear playlist filter"
                                >
                                  ×
                                </button>
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-300 mt-0.5">
                            {isYouTube
                              ? 'Watch rallies in slow-mo, share timestamped YouTube links, re-classify tricky points at 4 FPS, or scrub to add any missed rally.'
                              : 'Watch cut rallies in slow-mo, download standalone MP4 clips, re-classify tricky points at 4 FPS, or scrub to add any missed rally.'}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={!canPrev}
                            onClick={() => stepClip(-1)}
                            className="px-2.5 py-1 rounded-lg bg-navy-800 hover:bg-navy-700 border border-slate-700 text-xs font-bold disabled:opacity-40"
                          >
                            ◀ Prev
                          </button>
                          <button
                            type="button"
                            disabled={!canNext}
                            onClick={() => stepClip(1)}
                            className="px-2.5 py-1 rounded-lg bg-navy-800 hover:bg-navy-700 border border-slate-700 text-xs font-bold disabled:opacity-40"
                          >
                            Next ▶
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowClipPlayer(false)}
                            className="px-2 py-1 rounded-lg bg-slate-700 hover:bg-slate-600 text-xs font-bold"
                          >
                            ✕
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                        <div className="lg:col-span-7 space-y-2">
                          {isYouTube ? (
                            <YouTubeClipPlayer
                              ref={ytPlayerRef}
                              videoId={mediaInfo.youtubeVideoId}
                              startSec={bounds.start}
                              endSec={bounds.end}
                              loopClip={Boolean(loopClip && curEv)}
                              playbackRate={playbackRate}
                            />
                          ) : (
                            <video
                              key={useCompatClip ? compatClipUrl : mediaInfo.videoUrl}
                              ref={videoRef}
                              src={activeVideoSrc}
                              controls
                              playsInline
                              preload="metadata"
                              loop={useCompatClip && loopClip}
                              onLoadedMetadata={(e) => {
                                setVideoPlayerErr('');
                                e.currentTarget.playbackRate = playbackRate;
                                if (!useCompatClip && curEv) e.currentTarget.currentTime = bounds.start;
                              }}
                              onTimeUpdate={(e) => {
                                if (!useCompatClip && loopClip && curEv && e.currentTarget.currentTime >= bounds.end) {
                                  e.currentTarget.currentTime = bounds.start;
                                }
                              }}
                              onError={() => {
                                if (!useCompatClip) {
                                  setUseCompatClip(true);
                                  setVideoPlayerErr('Switched automatically to browser-compatible H.264 rally clip mode.');
                                } else {
                                  setVideoPlayerErr('Could not decode this clip in the browser. You can still use Cut & Download MP4.');
                                }
                              }}
                              className="w-full max-h-[340px] rounded-xl bg-black border border-slate-700"
                            />
                          )}
                          {!isYouTube && videoPlayerErr && (
                            <div className="text-[11px] text-amber-300 font-semibold">{videoPlayerErr}</div>
                          )}
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <div className="flex flex-wrap items-center gap-3">
                              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={loopClip}
                                  onChange={(e) => setLoopClip(e.target.checked)}
                                  className="rounded"
                                />
                                <span>Loop rally ({fmtSec(bounds.start)}–{fmtSec(bounds.end)})</span>
                              </label>
                              {!isYouTube && (
                                <div className="inline-flex rounded-lg bg-navy-800 border border-slate-700 p-0.5">
                                  <button
                                    type="button"
                                    onClick={() => { setUseCompatClip(false); setVideoPlayerErr(''); }}
                                    className={`px-2 py-0.5 rounded font-bold ${!useCompatClip ? 'bg-sky-600 text-white' : 'text-slate-300 hover:text-white'}`}
                                    title="Stream full match video with instant seeking"
                                  >
                                    Full Video
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => { setUseCompatClip(true); setVideoPlayerErr(''); }}
                                    className={`px-2 py-0.5 rounded font-bold ${useCompatClip ? 'bg-sky-600 text-white' : 'text-slate-300 hover:text-white'}`}
                                    title="Transcode just this rally to universal H.264 for HEVC/iPhone videos"
                                  >
                                    H.264 Clip
                                  </button>
                                </div>
                              )}
                            </div>
                            <div className="flex items-center gap-1">
                              <span className="text-slate-400">Speed:</span>
                              {[0.5, 0.75, 1].map((spd) => (
                                <button
                                  key={spd}
                                  type="button"
                                  onClick={() => {
                                    setPlaybackRate(spd);
                                    if (isYouTube) ytPlayerRef.current?.setSpeed?.(spd);
                                    else if (videoRef.current) videoRef.current.playbackRate = spd;
                                  }}
                                  className={`px-2 py-0.5 rounded font-bold ${
                                    playbackRate === spd ? 'bg-aqua-500 text-white' : 'bg-navy-800 text-slate-300 hover:bg-navy-700'
                                  }`}
                                >
                                  {spd}x
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>

                        <div className="lg:col-span-5 space-y-2.5 bg-navy-800/80 border border-slate-700 rounded-xl p-3">
                          {curEv ? (
                            <>
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-extrabold text-white">
                                  {curEv.timestamp} · {curEv.player === 'Team' ? 'Team' : `#${curEv.player} ${curEv.playerName || ''}`} · {curEv.statType} ({curEv.outcome})
                                </span>
                              </div>
                              {curEv.note && (
                                <p className="text-[11px] text-slate-300">{curEv.note}</p>
                              )}

                              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                <span className="text-slate-400 font-semibold">Trim clip:</span>
                                <button type="button" onClick={() => adjustClipBounds(activeClipIdx, -2, 0)} className="px-2 py-0.5 rounded bg-navy-900 hover:bg-slate-700 border border-slate-600 font-bold">Start -2s</button>
                                <button type="button" onClick={() => adjustClipBounds(activeClipIdx, 2, 0)} className="px-2 py-0.5 rounded bg-navy-900 hover:bg-slate-700 border border-slate-600 font-bold">Start +2s</button>
                                <button type="button" onClick={() => adjustClipBounds(activeClipIdx, 0, -2)} className="px-2 py-0.5 rounded bg-navy-900 hover:bg-slate-700 border border-slate-600 font-bold">End -2s</button>
                                <button type="button" onClick={() => adjustClipBounds(activeClipIdx, 0, 2)} className="px-2 py-0.5 rounded bg-navy-900 hover:bg-slate-700 border border-slate-600 font-bold">End +2s</button>
                              </div>

                              <div className="space-y-1.5 pt-1">
                                <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-300">
                                  Optional Coach Hint for 4-FPS Re-Check
                                </label>
                                <input
                                  type="text"
                                  value={clipCoachHint}
                                  onChange={(e) => setClipCoachHint(e.target.value)}
                                  placeholder="e.g. Check if #7 touched it out, or who dropped in Z6"
                                  className="w-full px-2.5 py-1.5 rounded-lg bg-navy-900 border border-slate-600 text-xs text-white placeholder-slate-400"
                                />
                                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                                  <button
                                    type="button"
                                    disabled={reclassifyingClip}
                                    onClick={() => handleReclassifyActiveClip(activeClipIdx)}
                                    className="flex-1 px-3 py-2 rounded-xl bg-aqua-500 hover:bg-aqua-600 text-white text-xs font-extrabold shadow-sm disabled:opacity-50"
                                  >
                                    {reclassifyingClip ? 'Checking at 4 FPS...' : 'Re-Classify Clip (4 FPS)'}
                                  </button>
                                  {isYouTube ? (
                                    <div className="flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          navigator.clipboard?.writeText(ytTimestampUrl).then(
                                            () => notify('success', `Copied YouTube link at ${fmtSec(bounds.start)}!`),
                                            () => notify('error', 'Could not copy link.')
                                          );
                                        }}
                                        className="px-3 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold whitespace-nowrap"
                                      >
                                        Copy Link ({fmtSec(bounds.start)})
                                      </button>
                                      <a
                                        href={ytTimestampUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="px-2.5 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-white text-xs font-bold"
                                        title="Open on YouTube"
                                      >
                                        ↗
                                      </a>
                                    </div>
                                  ) : (
                                    <a
                                      href={downloadClipHref}
                                      download
                                      className="px-3 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-white text-xs font-bold whitespace-nowrap"
                                    >
                                      Cut &amp; Download MP4
                                    </a>
                                  )}
                                </div>
                              </div>
                            </>
                          ) : (
                            <p className="text-xs text-slate-300">
                              Click <strong>▶</strong> on any rally row below to inspect its cut clip, or scrub the video above to find a missed point.
                            </p>
                          )}

                          <div className="border-t border-slate-700 pt-2.5 flex items-center justify-between gap-2">
                            <span className="text-[11px] text-slate-300">Spotted a missed point while scrubbing?</span>
                            <button
                              type="button"
                              disabled={reclassifyingClip}
                              onClick={handleAddMissedRallyAtCurrentTime}
                              className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-navy-900 text-[11px] font-extrabold shrink-0 disabled:opacity-50"
                            >
                              {reclassifyingClip ? 'Analyzing...' : '+ AI-Classify Missed Point Here'}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {/* Interactive No-Coverage Court Drop Map & Responsible Player Correlation */}
                {showCourtMap && (
                  <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-xs sm:text-sm font-extrabold uppercase tracking-wider text-navy-900">
                          No-Coverage Court Drop Map &amp; Responsible Player
                        </h3>
                        <p className="text-[11px] text-slate-500">
                          Click anywhere on our court to place or move the selected drop marker — automatically maps <strong>Front vs. Back Row</strong>, <strong>Z1–Z6</strong>, and the active covering player.
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px] font-bold">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-orange-100 text-orange-900 border border-orange-300">
                          <span className="w-2 h-2 rounded-full bg-orange-500" />
                          Front Row: {noCovStats.front}
                        </span>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-fuchsia-100 text-fuchsia-900 border border-fuchsia-300">
                          <span className="w-2 h-2 rounded-full bg-fuchsia-600" />
                          Back Row: {noCovStats.back}
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                      {/* Left: Interactive 2x3 Catchball Court */}
                      <div className="lg:col-span-6 space-y-2">
                        <div className="text-center text-[10px] font-extrabold uppercase tracking-widest text-white bg-navy-900 rounded-t-xl py-1.5 px-2">
                          Net — Our Side of Court (Tap to Plot Ball Drop)
                        </div>
                        <div
                          onClick={handleCourtMapClick}
                          role="button"
                          tabIndex={0}
                          aria-label="Catchball court drop map. Click to mark where the ball fell."
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') addNoCoverageDropRow();
                          }}
                          className="relative w-full aspect-[4/3] -mt-2 rounded-b-xl border-2 border-navy-900 overflow-hidden cursor-crosshair select-none bg-amber-50 shadow-inner"
                        >
                          {/* 2x3 Court Zone Grid */}
                          <div className="absolute inset-0 grid grid-cols-3 grid-rows-2 pointer-events-none">
                            {[
                              { z: 4, row: 'Front', pos: 'Front Left' },
                              { z: 3, row: 'Front', pos: 'Front Mid' },
                              { z: 2, row: 'Front', pos: 'Front Right' },
                              { z: 5, row: 'Back', pos: 'Back Left' },
                              { z: 6, row: 'Back', pos: 'Back Mid' },
                              { z: 1, row: 'Back', pos: 'Back Right' }
                            ].map((cell) => {
                              const p = activeDrop?.zoneMap?.[cell.z] || null;
                              const isHighlightedZone = activeDrop?.info?.zoneNum === cell.z;
                              return (
                                <div
                                  key={cell.z}
                                  className={`border border-navy-900/20 p-2 flex flex-col justify-between ${
                                    cell.row === 'Front' ? 'bg-orange-100/45 border-b-2 border-b-navy-900/45' : 'bg-fuchsia-100/35'
                                  } ${isHighlightedZone ? 'ring-2 ring-inset ring-amber-500 bg-amber-100/60' : ''}`}
                                >
                                  <div className="flex items-center justify-between">
                                    <span className="text-[10px] font-extrabold text-navy-900/75">Z{cell.z}</span>
                                    <span className="text-[9px] font-bold uppercase text-slate-500">{cell.row}</span>
                                  </div>
                                  <div className="text-center">
                                    {p ? (
                                      <span className="inline-block text-[10px] font-extrabold text-navy-900 bg-white/85 border border-slate-200 rounded-md px-1.5 py-0.5 max-w-full truncate">
                                        {p.number ? `#${p.number}` : ''}{p.name ? ` ${p.name}` : ''}
                                      </span>
                                    ) : (
                                      <span className="text-[10px] text-slate-400">{cell.pos}</span>
                                    )}
                                  </div>
                                  <div className="text-right text-[9px] font-bold text-slate-500">
                                    {noCovStats.byZone[cell.z] ? `${noCovStats.byZone[cell.z]} drop${noCovStats.byZone[cell.z] > 1 ? 's' : ''}` : ''}
                                  </div>
                                </div>
                              );
                            })}
                          </div>

                          {/* Drop Markers */}
                          {noCovDrops.map((d) => {
                            if (!d.info) return null;
                            const isSelected = activeDrop && activeDrop.idx === d.idx;
                            const isFront = d.info.row === 'Front';
                            return (
                              <button
                                key={d.idx}
                                type="button"
                                onClick={(evClick) => {
                                  evClick.stopPropagation();
                                  setSelectedDropIdx(d.idx);
                                }}
                                style={{ left: `${d.info.x}%`, top: `${d.info.y}%` }}
                                title={`#${d.markerNum} · ${d.ev.timestamp || ''} · ${d.info.row} ${d.info.zoneLabel} (${d.info.x},${d.info.y}) · ${d.ev.player === 'Team' ? 'Team' : `#${d.ev.player} ${d.ev.playerName || ''}`}`}
                                className={`absolute -translate-x-1/2 -translate-y-1/2 w-6 h-6 rounded-full text-[10px] font-extrabold text-white flex items-center justify-center shadow-md border-2 transition ${
                                  isFront ? 'bg-orange-500 border-white' : 'bg-fuchsia-600 border-white'
                                } ${isSelected ? 'scale-125 ring-4 ring-amber-400 z-20' : 'opacity-90 hover:scale-110 z-10'}`}
                              >
                                {d.markerNum}
                              </button>
                            );
                          })}
                        </div>

                        {noCovDrops.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[10px] font-bold uppercase text-slate-500">Select drop:</span>
                            {noCovDrops.map((d) => {
                              const isSel = activeDrop && activeDrop.idx === d.idx;
                              return (
                                <button
                                  key={d.idx}
                                  type="button"
                                  onClick={() => setSelectedDropIdx(d.idx)}
                                  className={`px-2 py-0.5 rounded-lg text-[10px] font-bold border ${
                                    isSel
                                      ? 'bg-navy-900 text-white border-navy-900'
                                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                                  }`}
                                >
                                  #{d.markerNum} {d.ev.timestamp || ''} {d.info ? `· ${d.info.row[0]}/${d.info.zoneLabel}` : '· Unplaced'}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {/* Right: Selected Drop Inspector + Coverage Breakdown by Player */}
                      <div className="lg:col-span-6 space-y-3">
                        {activeDrop ? (
                          <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="text-xs font-extrabold text-navy-900">
                                Selected Drop #{activeDrop.markerNum} ({activeDrop.ev.timestamp || '00:00'} · R{activeDrop.ev.rotation || 1})
                              </div>
                              {activeDrop.info ? (
                                <span
                                  className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full ${
                                    activeDrop.info.row === 'Front'
                                      ? 'bg-orange-100 text-orange-900'
                                      : 'bg-fuchsia-100 text-fuchsia-900'
                                  }`}
                                >
                                  {activeDrop.info.row} Row · {activeDrop.info.zoneLabel} ({activeDrop.info.x},{activeDrop.info.y})
                                </span>
                              ) : (
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900">
                                  Click court to place marker
                                </span>
                              )}
                            </div>

                            <div className="text-xs text-slate-700 space-y-1">
                              <div>
                                <strong>Logged Player:</strong>{' '}
                                {activeDrop.ev.player === 'Team'
                                  ? 'Team / Seam'
                                  : `#${activeDrop.ev.player} ${activeDrop.ev.playerName || ''}`.trim()}
                              </div>
                              {activeDrop.primary && (
                                <div>
                                  <strong>Zone {activeDrop.info?.zoneLabel} Covering Player:</strong>{' '}
                                  <span className="font-bold text-navy-900">
                                    #{activeDrop.primary.number} {activeDrop.primary.name}
                                  </span>
                                  {activeDrop.seam && (
                                    <span className="text-slate-500">
                                      {' '}· Seam with #{activeDrop.seam.number} {activeDrop.seam.name} (Z{activeDrop.info?.seamZoneNum})
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 pt-1">
                              {activeDrop.primary?.number && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateEventRow(activeDrop.idx, {
                                      player: activeDrop.primary.number,
                                      playerName: activeDrop.primary.name || '',
                                      responsiblePlayer: activeDrop.primary.number,
                                      responsiblePlayerName: activeDrop.primary.name || ''
                                    })
                                  }
                                  className="px-2.5 py-1 rounded-lg bg-aqua-500 hover:bg-aqua-600 text-white text-[11px] font-bold"
                                >
                                  Assign #{activeDrop.primary.number} {activeDrop.primary.name}
                                </button>
                              )}
                              {activeDrop.seam?.number && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateEventRow(activeDrop.idx, {
                                      player: activeDrop.seam.number,
                                      playerName: activeDrop.seam.name || '',
                                      responsiblePlayer: activeDrop.seam.number,
                                      responsiblePlayerName: activeDrop.seam.name || ''
                                    })
                                  }
                                  className="px-2.5 py-1 rounded-lg bg-ice-100 hover:bg-ice-200 text-navy-900 border border-ice-200 text-[11px] font-bold"
                                >
                                  Assign Seam #{activeDrop.seam.number}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  updateEventRow(activeDrop.idx, {
                                    player: 'Team',
                                    playerName: ''
                                  })
                                }
                                className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold"
                              >
                                Assign Team (Seam)
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="bg-white border border-dashed border-slate-300 rounded-xl p-3 text-xs text-slate-500">
                            No <strong>No Coverage</strong> drops logged in this clip yet. Click anywhere on the court (or click <strong>+ Plot No-Cov Drop</strong>) to drop a marker and link it to the covering player.
                          </div>
                        )}

                        {/* Breakdown by Responsible Player */}
                        <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-[11px] font-extrabold uppercase tracking-wider text-navy-900">
                              Coverage Gaps by Player
                            </span>
                            <span className="text-[11px] font-bold text-slate-500">
                              {noCovStats.total} total ({noCovStats.front} Front · {noCovStats.back} Back)
                            </span>
                          </div>
                          {noCovStats.players.length === 0 ? (
                            <p className="text-[11px] text-slate-400">No coverage gaps recorded for this set.</p>
                          ) : (
                            <div className="space-y-1.5">
                              {noCovStats.players.map((p) => (
                                <div key={p.key} className="flex items-center justify-between gap-2 text-xs bg-slate-50 rounded-lg px-2.5 py-1.5 border border-slate-100">
                                  <div className="font-bold text-navy-900 truncate">{p.label}</div>
                                  <div className="flex items-center gap-1.5 shrink-0 text-[10px] font-bold">
                                    {p.front > 0 && (
                                      <span className="px-1.5 py-0.5 rounded bg-orange-100 text-orange-900">
                                        Front {p.front}
                                      </span>
                                    )}
                                    {p.back > 0 && (
                                      <span className="px-1.5 py-0.5 rounded bg-fuchsia-100 text-fuchsia-900">
                                        Back {p.back}
                                      </span>
                                    )}
                                    {p.zones.size > 0 && (
                                      <span className="text-slate-500">{Array.from(p.zones).join(', ')}</span>
                                    )}
                                    <span className="px-1.5 py-0.5 rounded bg-navy-900 text-white">{p.total}</span>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Segment Coverage & Silent-Gap Diagnostics */}
                {activeJob.coverage && (() => {
                  const cov = activeJob.coverage;
                  const failed = Array.isArray(cov.failedWindows) ? cov.failedWindows : [];
                  const rawGaps = Array.isArray(cov.gaps) ? cov.gaps : [];
                  const breakSpans = editEvents
                    .filter((e) => e.statType === 'Timeout' || e.statType === 'Set End')
                    .map((e) => {
                      const s = parseTsSec(e.timestamp);
                      const bStart = Number.isFinite(Number(e.clipStartSec)) ? Number(e.clipStartSec) : s;
                      const bEnd = Number.isFinite(Number(e.clipEndSec)) ? Number(e.clipEndSec) : (s + (e.statType === 'Set End' ? 90 : 60));
                      return { start: Math.min(s, bStart), end: Math.max(s, bEnd) };
                    });
                  const timeoutCount = editEvents.filter((e) => e.statType === 'Timeout').length;
                  const setEndCount = editEvents.filter((e) => e.statType === 'Set End').length;
                  const gaps = rawGaps.filter((g) => !breakSpans.some((b) => b.end >= g.startSec - 10 && b.start <= g.endSec + 10));
                  const hasIssue = failed.length > 0 || gaps.length > 0;
                  return (
                    <div className={`rounded-xl border px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] ${
                      hasIssue ? 'bg-amber-50 border-amber-300 text-amber-950' : 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
                    }`}>
                      <div className="font-bold">
                        Timeline Coverage: <strong>{cov.segmentsSucceeded}/{cov.segmentsTotal}</strong> segments analyzed
                        {timeoutCount > 0 && ` · ${timeoutCount} Timeout${timeoutCount === 1 ? '' : 's'}`}
                        {setEndCount > 0 && ` · ${setEndCount} Set End${setEndCount === 1 ? '' : 's'}`}
                        {failed.length > 0 && ` · ${failed.length} failed (${failed.map((f) => f.label).join(', ')})`}
                        {gaps.length > 0 && ` · ${gaps.length} quiet stretch${gaps.length === 1 ? '' : 'es'} (>75s without a point)`}
                      </div>
                      {(failed.length > 0 || gaps.length > 0) && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {gaps.slice(0, 4).map((g, gi) => (
                            <span key={`gap_${gi}`} className="inline-flex items-center gap-1 bg-amber-100/90 border border-amber-300 rounded-lg px-1.5 py-0.5">
                              {mediaInfo.available && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActivePlaylist(null);
                                    setActiveClipIdx(null);
                                    setShowClipPlayer(true);
                                    setUseCompatClip(false);
                                    setTimeout(() => {
                                      clipSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                                      seekActivePlayer(Math.max(0, g.startSec + 10));
                                    }, 80);
                                  }}
                                  className="px-1.5 py-0.5 rounded bg-amber-200/80 hover:bg-amber-300 text-amber-950 font-extrabold"
                                  title="Jump video player into this quiet stretch to inspect for missed points or off-court timeout"
                                >
                                  ▶ {fmtSec(g.startSec)}–{fmtSec(g.endSec)}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => addBreakAtRange('Timeout', g.startSec, g.endSec)}
                                className="px-1.5 py-0.5 rounded bg-teal-600 hover:bg-teal-700 text-white font-bold"
                                title="Mark this off-court stretch as a Timeout (~1 min)"
                              >
                                + Timeout
                              </button>
                              <button
                                type="button"
                                onClick={() => addBreakAtRange('Set End', g.startSec, g.endSec)}
                                className="px-1.5 py-0.5 rounded bg-purple-600 hover:bg-purple-700 text-white font-bold"
                                title="Mark this stretch as a Set End / Side Switch"
                              >
                                + Set End
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Rally Table Filter & Sort Controls */}
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <select
                      value={tableSetFilter}
                      onChange={(e) => setTableSetFilter(e.target.value)}
                      className="text-xs font-bold bg-white border border-slate-200 rounded-lg px-2 py-1 text-navy-900"
                      title="Filter by Set"
                    >
                      <option value="all">All Sets</option>
                      <option value="1">Set 1</option>
                      <option value="2">Set 2</option>
                      <option value="3">Set 3</option>
                    </select>
                    <select
                      value={tableStatFilter}
                      onChange={(e) => setTableStatFilter(e.target.value)}
                      className="text-xs font-bold bg-white border border-slate-200 rounded-lg px-2 py-1 text-navy-900"
                      title="Filter by Stat Type"
                    >
                      <option value="all">All Stat Types</option>
                      {STAT_TYPES.map((st) => (
                        <option key={st} value={st}>{st}</option>
                      ))}
                    </select>
                    <select
                      value={tablePlayerFilter}
                      onChange={(e) => setTablePlayerFilter(e.target.value)}
                      className="text-xs font-bold bg-white border border-slate-200 rounded-lg px-2 py-1 text-navy-900"
                      title="Filter by Player"
                    >
                      <option value="all">All Players</option>
                      {tablePlayerOptions.map(([key, label]) => (
                        <option key={key} value={key}>{label}</option>
                      ))}
                    </select>
                    <select
                      value={tableKindFilter}
                      onChange={(e) => setTableKindFilter(e.target.value)}
                      className="text-xs font-bold bg-white border border-slate-200 rounded-lg px-2 py-1 text-navy-900"
                      title="Filter by Scoring / Action Kind"
                    >
                      <option value="all">All Plays</option>
                      <option value="scoring">Scoring Points Only (+1 / -1)</option>
                      <option value="our">Our Points (+1)</option>
                      <option value="opp">Opponent Points (-1)</option>
                      <option value="nonscoring">Non-Scoring Attempts (0 pt)</option>
                      <option value="breaks">Timeouts &amp; Set Ends</option>
                      <option value="review">Needs Review / Unknown</option>
                    </select>
                    <input
                      type="text"
                      value={tableSearch}
                      onChange={(e) => setTableSearch(e.target.value)}
                      placeholder="Search note, zone, #..."
                      className="w-36 sm:w-44 text-xs bg-white border border-slate-200 rounded-lg px-2.5 py-1 text-navy-900 placeholder-slate-400"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold text-slate-600">
                    <span>
                      Showing <strong className="text-navy-900">{displayedEvents.length}</strong> of {editEvents.length}
                    </span>
                    <button
                      type="button"
                      onClick={() => toggleTableSort('time')}
                      className={`px-2 py-1 rounded-lg border text-[11px] font-extrabold ${
                        tableSortBy === 'time'
                          ? 'bg-navy-900 text-white border-navy-900'
                          : 'bg-white text-navy-900 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      Sort: Time {tableSortBy === 'time' ? (tableSortDir === 'asc' ? '↑' : '↓') : ''}
                    </button>
                    {(hasActiveTableFilters || tableSortBy !== 'time' || tableSortDir !== 'asc') && (
                      <button
                        type="button"
                        onClick={resetTableFilters}
                        className="px-2 py-1 rounded-lg bg-slate-200 hover:bg-slate-300 text-slate-800 text-[11px] font-bold"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </div>

                <div className="overflow-x-auto border border-slate-200 rounded-xl">
                  <table className="w-full text-xs border-collapse min-w-[980px] tabular-nums">
                    <thead className="bg-slate-100 text-slate-600 font-bold">
                      <tr>
                        <th
                          onClick={() => toggleTableSort('time')}
                          className="py-2 px-2 text-left cursor-pointer hover:bg-slate-200/70 select-none whitespace-nowrap"
                          title="Sort chronologically by video timestamp"
                        >
                          Time {tableSortBy === 'time' ? (tableSortDir === 'asc' ? '↑' : '↓') : '↕'}
                        </th>
                        <th
                          onClick={() => toggleTableSort('set')}
                          className="py-2 px-1.5 text-center cursor-pointer hover:bg-slate-200/70 select-none whitespace-nowrap"
                        >
                          Set {tableSortBy === 'set' ? (tableSortDir === 'asc' ? '↑' : '↓') : ''}
                        </th>
                        <th
                          onClick={() => toggleTableSort('rotation')}
                          className="py-2 px-1.5 text-center cursor-pointer hover:bg-slate-200/70 select-none whitespace-nowrap"
                        >
                          Rot {tableSortBy === 'rotation' ? (tableSortDir === 'asc' ? '↑' : '↓') : ''}
                        </th>
                        <th
                          onClick={() => toggleTableSort('player')}
                          className="py-2 px-2 text-left cursor-pointer hover:bg-slate-200/70 select-none whitespace-nowrap"
                        >
                          Player # {tableSortBy === 'player' ? (tableSortDir === 'asc' ? '↑' : '↓') : ''}
                        </th>
                        <th
                          onClick={() => toggleTableSort('statType')}
                          className="py-2 px-2 text-left cursor-pointer hover:bg-slate-200/70 select-none whitespace-nowrap"
                        >
                          Stat Type {tableSortBy === 'statType' ? (tableSortDir === 'asc' ? '↑' : '↓') : ''}
                        </th>
                        <th className="py-2 px-2 text-left">Zone / Drop Spot</th>
                        <th
                          onClick={() => toggleTableSort('outcome')}
                          className="py-2 px-2 text-left cursor-pointer hover:bg-slate-200/70 select-none whitespace-nowrap"
                        >
                          Outcome {tableSortBy === 'outcome' ? (tableSortDir === 'asc' ? '↑' : '↓') : ''}
                        </th>
                        <th className="py-2 px-2 text-left">Front Row (Z4·Z3·Z2)</th>
                        <th className="py-2 px-2 text-left">Back Row (Z5·Z6·Z1)</th>
                        <th
                          onClick={() => toggleTableSort('confidence')}
                          className="py-2 px-2 text-left cursor-pointer hover:bg-slate-200/70 select-none whitespace-nowrap"
                        >
                          Confidence &amp; Play Note {tableSortBy === 'confidence' ? (tableSortDir === 'asc' ? '↑' : '↓') : ''}
                        </th>
                        <th className="py-2 px-1.5 text-center">Del</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {displayedEvents.length === 0 ? (
                        <tr>
                          <td colSpan={11} className="py-6 text-center text-slate-400">
                            No rallies match this filter.
                          </td>
                        </tr>
                      ) : (
                        displayedEvents.map(({ ev, idx }) => {
                          const isNoCov = ev.statType === 'No Coverage';
                          const isTimeout = ev.statType === 'Timeout';
                          const isSetEnd = ev.statType === 'Set End';
                          const isSelectedNoCov = isNoCov && activeDrop && activeDrop.idx === idx;
                          const isPlayingClip = showClipPlayer && activeClipIdx === idx;
                          return (
                            <tr
                              key={ev.id || idx}
                              onClick={() => {
                                if (isNoCov) {
                                  setSelectedDropIdx(idx);
                                  setShowCourtMap(true);
                                }
                              }}
                              className={
                                isPlayingClip
                                  ? 'bg-sky-50 ring-1 ring-inset ring-sky-300'
                                  : isSetEnd
                                    ? 'bg-purple-50/80 border-l-4 border-l-purple-600'
                                    : isTimeout
                                      ? 'bg-teal-50/75 border-l-4 border-l-teal-500'
                                      : isSelectedNoCov
                                        ? 'bg-fuchsia-50 ring-1 ring-inset ring-fuchsia-300'
                                        : ev.confidence === 'low'
                                          ? 'bg-rose-50/50'
                                          : ev.confidence === 'medium'
                                            ? 'bg-amber-50/40'
                                            : 'hover:bg-slate-50/70'
                              }
                            >
                              <td className="py-1.5 px-2 font-mono font-bold text-navy-900 whitespace-nowrap">
                                <div className="flex items-center gap-1">
                                  {mediaInfo.available && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        playRallyClip(idx);
                                      }}
                                      title="Watch & cut this rally clip"
                                      className={`w-6 h-6 inline-flex items-center justify-center rounded border text-[10px] font-sans transition-colors ${
                                        isPlayingClip
                                          ? 'bg-sky-600 text-white border-sky-600'
                                          : 'bg-sky-50 hover:bg-sky-100 text-sky-800 border-sky-200'
                                      }`}
                                    >
                                      ▶
                                    </button>
                                  )}
                                  <input
                                    type="text"
                                    value={ev.timestamp || ''}
                                    onChange={(e) => updateEventRow(idx, { timestamp: e.target.value })}
                                    className="w-14 px-1.5 py-1 text-[11px] border border-slate-200 rounded bg-white"
                                  />
                                </div>
                              </td>
                              <td className="py-1.5 px-1 text-center">
                                <select
                                  value={ev.set || 1}
                                  onChange={(e) => updateEventRow(idx, { set: Number(e.target.value) })}
                                  className="px-1 py-1 text-[11px] border border-slate-200 rounded bg-white"
                                >
                                  <option value={1}>1</option>
                                  <option value={2}>2</option>
                                  <option value={3}>3</option>
                                </select>
                              </td>
                              <td className="py-1.5 px-1 text-center">
                                <select
                                  value={ev.rotation || 1}
                                  onChange={(e) => updateEventRow(idx, { rotation: Number(e.target.value) })}
                                  className="px-1 py-1 text-[11px] border border-slate-200 rounded bg-white"
                                >
                                  {[1, 2, 3, 4, 5, 6].map((r) => (
                                    <option key={r} value={r}>R{r}</option>
                                  ))}
                                </select>
                              </td>
                              <td className="py-1.5 px-2">
                                <div className="flex gap-1">
                                  <input
                                    type="text"
                                    value={ev.player || ''}
                                    onChange={(e) => updateEventRow(idx, { player: e.target.value })}
                                    className="w-14 px-1.5 py-1 text-[11px] border border-slate-200 rounded bg-white font-bold"
                                    title="Jersey number or Team"
                                  />
                                  <input
                                    type="text"
                                    value={ev.playerName || ''}
                                    onChange={(e) => updateEventRow(idx, { playerName: e.target.value })}
                                    placeholder="Name"
                                    className="w-20 px-1.5 py-1 text-[11px] border border-slate-200 rounded bg-white"
                                  />
                                </div>
                              </td>
                              <td className="py-1.5 px-2">
                                <select
                                  value={ev.statType || 'Attack'}
                                  onChange={(e) => {
                                    const st = e.target.value;
                                    const sugOut = (OUTCOME_SUGGESTIONS[st] || [''])[0];
                                    const sugZone = st === 'No Coverage' ? 'Back Z6 (50,75)' : (ZONE_SUGGESTIONS[st] || [''])[0];
                                    const patch = { statType: st, outcome: sugOut, zone: sugZone };
                                    if (st === 'Timeout' || st === 'Set End') {
                                      patch.player = 'Team';
                                      patch.playerName = '';
                                    }
                                    if (st === 'No Coverage') {
                                      patch.dropX = 50;
                                      patch.dropY = 75;
                                      patch.coverageRow = 'Back';
                                      patch.dropZone = 'Z6';
                                      setSelectedDropIdx(idx);
                                      setShowCourtMap(true);
                                    }
                                    updateEventRow(idx, patch);
                                  }}
                                  className="px-1.5 py-1 text-[11px] border border-slate-200 rounded bg-white font-semibold"
                                >
                                  {STAT_TYPES.map((st) => (
                                    <option key={st} value={st}>{st}</option>
                                  ))}
                                </select>
                              </td>
                              <td className="py-1.5 px-2">
                                <input
                                  type="text"
                                  value={ev.zone || ''}
                                  onChange={(e) => updateEventRow(idx, { zone: e.target.value })}
                                  className="w-32 px-1.5 py-1 text-[11px] border border-slate-200 rounded bg-white"
                                />
                              </td>
                              <td className="py-1.5 px-2">
                                <input
                                  type="text"
                                  value={ev.outcome || ''}
                                  onChange={(e) => updateEventRow(idx, { outcome: e.target.value })}
                                  className="w-28 px-1.5 py-1 text-[11px] border border-slate-200 rounded bg-white font-semibold"
                                />
                              </td>
                              <td className="py-1.5 px-2">
                                <input
                                  type="text"
                                  value={ev.frontRow || ''}
                                  onChange={(e) => updateEventRow(idx, { frontRow: e.target.value })}
                                  className="w-40 px-1.5 py-1 text-[11px] border border-slate-200 rounded bg-white"
                                />
                              </td>
                              <td className="py-1.5 px-2">
                                <input
                                  type="text"
                                  value={ev.backRow || ''}
                                  onChange={(e) => updateEventRow(idx, { backRow: e.target.value })}
                                  className="w-40 px-1.5 py-1 text-[11px] border border-slate-200 rounded bg-white"
                                />
                              </td>
                              <td className="py-1.5 px-2 max-w-[220px]">
                                <div className="flex items-center gap-1.5">
                                  <span
                                    className={`text-[10px] font-extrabold uppercase px-1.5 py-0.5 rounded ${
                                      ev.confidence === 'high'
                                        ? 'bg-emerald-100 text-emerald-800'
                                        : ev.confidence === 'low'
                                          ? 'bg-rose-100 text-rose-800'
                                          : 'bg-amber-100 text-amber-900'
                                    }`}
                                  >
                                    {ev.confidence}
                                  </span>
                                  <span className="text-[11px] text-slate-600 truncate" title={ev.note || ''}>
                                    {ev.note || ''}
                                  </span>
                                </div>
                              </td>
                              <td className="py-1.5 px-1.5 text-center">
                                <button
                                  type="button"
                                  onClick={(evDel) => {
                                    evDel.stopPropagation();
                                    removeEventRow(idx);
                                  }}
                                  className="text-slate-400 hover:text-rose-600 font-bold"
                                  title="Remove rally"
                                >
                                  ✕
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        )}
      </main>

      {/* Confirmation Modal for Pushing Stats to Google Sheet */}
      {syncModalOpen && activeJob && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="syncModalTitle"
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200 max-w-md w-full p-5 space-y-4">
            <h3 id="syncModalTitle" className="text-base font-extrabold text-navy-900">
              Confirm Sync to Catchball Google Sheet
            </h3>
            <div className="text-xs text-slate-700 space-y-1.5 bg-slate-50 border border-slate-200 rounded-xl p-3">
              <div><strong>Action:</strong> Write {editEvents.length} rally rows (12 columns, A:L) to <code>Match Log</code></div>
              <div><strong>Match:</strong> {activeJob.matchName} ({activeJob.matchDate}, Set {activeJob.setNumber || 1})</div>
              <div><strong>Score:</strong> {liveScore.us} - {liveScore.opp}</div>
            </div>
            <div className="space-y-1.5 text-xs">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="syncMode"
                  checked={syncMode === 'append'}
                  onChange={() => setSyncMode('append')}
                />
                <span><strong>Append rows</strong> (best when syncing Set 1, Set 2, Set 3 separately)</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="syncMode"
                  checked={syncMode === 'replace_match'}
                  onChange={() => setSyncMode('replace_match')}
                />
                <span><strong>Replace entire match</strong> (overwrites existing rows for this Date + Match)</span>
              </label>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={syncingSheet}
                onClick={() => setSyncModalOpen(false)}
                className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={syncingSheet}
                onClick={handleConfirmSyncToSheet}
                className="px-4 py-2 rounded-xl bg-aqua-500 hover:bg-aqua-600 text-white text-xs font-extrabold shadow-sm disabled:opacity-60"
              >
                {syncingSheet ? 'Syncing...' : 'Confirm & Sync'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
