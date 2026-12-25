/**
 * Catchball Match Stats Tracker — Generic Google Apps Script Backend
 * Works with ANY copy of the Catchball Match Stats Tracker spreadsheet!
 *
 * Tabs read/written automatically:
 *   - Roster    (A1:D -> Player #, Player Name, Team, Active)
 *   - Matches   (A1:K -> Date, Time, Opponent, Tier, S1 Us, S1 Opp, S2 Us, S2 Opp, S3 Us, S3 Opp, Result Note)
 *   - Match Log (A4:L4 headers, data starts at row 5; K:L optional Front/Back Row lineups)
 *
 * Deploy via: Extensions -> Apps Script -> Deploy -> New deployment
 *   Type: Web app | Execute as: Me | Who has access: Anyone
 */

const SHEET_LOG = 'Match Log';
const SHEET_ROSTER = 'Roster';
const SHEET_MATCHES = 'Matches';
const LOG_START_ROW = 5;
const LOG_COLS = 12;
const LOG_LINEUP_HEADERS = ['Front Row (Z4·Z3·Z2)', 'Back Row (Z5·Z6·Z1)'];

function getSpreadsheet_() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function hasLegacyLegendInL_(sh) {
  if (!sh) return false;
  const hdr = sh.getRange(4, 11, 1, 2).getValues()[0];
  return String(hdr[0] || '').trim() === '' && String(hdr[1] || '').trim() === 'Stat Type';
}

function ensureLineupColumns_(sh) {
  if (!sh) return;
  if (hasLegacyLegendInL_(sh)) {
    sh.insertColumnsBefore(11, 2);
  }
  const hdr = sh.getRange(4, 11, 1, 2).getValues()[0];
  if (!String(hdr[0] || '').trim() || !String(hdr[1] || '').trim()) {
    try {
      sh.getRange(4, 10, 1, 1).copyTo(sh.getRange(4, 11, 1, 2), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    } catch (e) {}
    sh.getRange(4, 11, 1, 2).setValues([LOG_LINEUP_HEADERS]);
  }
}

function normalizeDateCell_(val) {
  if (!val) return '';
  if (Object.prototype.toString.call(val) === '[object Date]' && !isNaN(val.getTime())) {
    const tz = Session.getScriptTimeZone() || 'America/New_York';
    return Utilities.formatDate(val, tz, 'yyyy-MM-dd');
  }
  const s = String(val).trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : s;
}

function formatTimeCell_(val) {
  if (!val) return '';
  if (Object.prototype.toString.call(val) === '[object Date]' && !isNaN(val.getTime())) {
    const tz = Session.getScriptTimeZone() || 'America/New_York';
    return Utilities.formatDate(val, tz, 'h:mm a');
  }
  return String(val).trim();
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function readRoster_(ss) {
  const sh = ss.getSheetByName(SHEET_ROSTER);
  if (!sh) return { roster: [], teamName: '' };
  const lastRow = sh.getLastRow();
  if (lastRow < 2) return { roster: [], teamName: '' };
  const values = sh.getRange(2, 1, lastRow - 1, 4).getValues();
  const roster = [];
  let teamName = '';
  for (let i = 0; i < values.length; i++) {
    const num = String(values[i][0] || '').trim();
    const name = String(values[i][1] || '').trim();
    const team = String(values[i][2] || '').trim();
    const activeRaw = String(values[i][3] || 'YES').trim().toUpperCase();
    if (!num) continue;
    if (activeRaw === 'NO' || activeRaw === 'FALSE' || activeRaw === '0') continue;
    if (!teamName && team) teamName = team;
    roster.push({
      id: 'p_' + num,
      number: num,
      name: name,
      team: team
    });
  }
  return { roster: roster, teamName: teamName };
}

function readMatches_(ss) {
  const sh = ss.getSheetByName(SHEET_MATCHES);
  if (!sh) return [];
  const lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  const values = sh.getRange(2, 1, lastRow - 1, 11).getValues();
  const matches = [];
  for (let i = 0; i < values.length; i++) {
    const r = values[i];
    const date = normalizeDateCell_(r[0]);
    const opponent = String(r[2] || '').trim();
    if (!date && !opponent) continue;
    const time = formatTimeCell_(r[1]);
    const tier = String(r[3] || 'Gold').trim();
    const s1u = r[4] !== '' && r[4] != null ? Number(r[4]) : null;
    const s1o = r[5] !== '' && r[5] != null ? Number(r[5]) : null;
    const s2u = r[6] !== '' && r[6] != null ? Number(r[6]) : null;
    const s2o = r[7] !== '' && r[7] != null ? Number(r[7]) : null;
    const s3u = r[8] !== '' && r[8] != null ? Number(r[8]) : null;
    const s3o = r[9] !== '' && r[9] != null ? Number(r[9]) : null;
    const resultNote = String(r[10] || '').trim();

    const sets = {};
    let totalUs = 0, totalOpp = 0;
    if (s1u !== null && s1o !== null && !isNaN(s1u) && !isNaN(s1o)) { sets[1] = { us: s1u, opp: s1o }; totalUs += s1u; totalOpp += s1o; }
    if (s2u !== null && s2o !== null && !isNaN(s2u) && !isNaN(s2o)) { sets[2] = { us: s2u, opp: s2o }; totalUs += s2u; totalOpp += s2o; }
    if (s3u !== null && s3o !== null && !isNaN(s3u) && !isNaN(s3o)) { sets[3] = { us: s3u, opp: s3o }; totalUs += s3u; totalOpp += s3o; }

    const matchName = opponent.toLowerCase().indexOf('vs.') === 0 ? opponent : ('vs. ' + opponent);
    const diff = totalUs - totalOpp;
    const hasScores = Object.keys(sets).length > 0;
    const officialScore = hasScores ? {
      result: (resultNote ? resultNote + ' ' : '') + '(' + totalUs + '-' + totalOpp + ', ' + (diff > 0 ? '+' + diff : diff) + ')',
      totalUs: totalUs,
      totalOpp: totalOpp,
      sets: sets
    } : null;

    const slug = (date + '_' + opponent).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    matches.push({
      id: 'match_' + slug,
      date: date,
      time: time,
      name: matchName,
      opponent: opponent,
      tier: tier,
      officialScore: officialScore,
      resultNote: resultNote
    });
  }
  return matches;
}

function readLogEvents_(ss) {
  const sh = ss.getSheetByName(SHEET_LOG);
  if (!sh) return [];
  const lastRow = sh.getLastRow();
  if (lastRow < LOG_START_ROW) return [];
  const count = lastRow - LOG_START_ROW + 1;
  const colsToRead = hasLegacyLegendInL_(sh) ? 10 : LOG_COLS;
  const values = sh.getRange(LOG_START_ROW, 1, count, colsToRead).getValues();
  const events = [];
  for (let i = 0; i < values.length; i++) {
    const r = values[i];
    const isBlank = r.slice(0, 10).every(function (c) { return String(c || '').trim() === ''; });
    if (isBlank) continue;
    const matchStr = String(r[1] || '').trim();
    if (matchStr.indexOf('EXAMPLE') === 0) continue;
    events.push({
      id: 'gs_' + (LOG_START_ROW + i),
      date: normalizeDateCell_(r[0]),
      match: matchStr,
      tier: String(r[2] || 'Gold').trim(),
      set: Number(r[3]) || 1,
      rotation: Number(r[4]) || 1,
      player: String(r[5] || 'Team').trim(),
      playerName: String(r[6] || '').trim(),
      statType: String(r[7] || '').trim(),
      zone: String(r[8] || '').trim(),
      outcome: String(r[9] || '').trim(),
      frontRow: colsToRead >= 11 ? String(r[10] || '').trim() : '',
      backRow: colsToRead >= 12 ? String(r[11] || '').trim() : ''
    });
  }
  return events;
}

function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) ? String(e.parameter.action).toLowerCase() : 'load';
    const ss = getSpreadsheet_();
    const sheetTitle = ss.getName();
    if (action === 'ping') {
      const sh = ss.getSheetByName(SHEET_LOG);
      const rowCount = sh && sh.getLastRow() >= LOG_START_ROW ? sh.getLastRow() - LOG_START_ROW + 1 : 0;
      return jsonOut_({ ok: true, sheet: SHEET_LOG, sheetTitle: sheetTitle, rowCount: rowCount });
    }
    const rosterData = readRoster_(ss);
    const matches = readMatches_(ss);
    const events = readLogEvents_(ss);
    return jsonOut_({
      ok: true,
      sheetTitle: sheetTitle,
      teamName: rosterData.teamName,
      roster: rosterData.roster,
      matches: matches,
      events: events,
      rowCount: events.length
    });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    if (!e || !e.postData || !e.postData.contents) {
      return jsonOut_({ ok: false, error: 'Empty request body.' });
    }
    const payload = JSON.parse(e.postData.contents);
    const action = payload.action || 'replace_match';
    const ss = getSpreadsheet_();

    if (action === 'save_roster') {
      let sh = ss.getSheetByName(SHEET_ROSTER);
      if (!sh) {
        sh = ss.insertSheet(SHEET_ROSTER);
        sh.getRange(1, 1, 1, 4).setValues([['Player #', 'Player Name', 'Team', 'Active']]);
      }
      const list = Array.isArray(payload.roster) ? payload.roster : [];
      const teamName = String(payload.teamName || '').trim();
      const lastRow = sh.getLastRow();
      if (lastRow >= 2) sh.getRange(2, 1, lastRow - 1, 4).clearContent();
      const rows = list.filter(function (p) { return p && p.number != null && String(p.number).trim() !== ''; })
        .map(function (p) {
          return [String(p.number).trim(), String(p.name || '').trim(), String(p.team || teamName || '').trim(), 'YES'];
        });
      if (rows.length > 0) sh.getRange(2, 1, rows.length, 4).setValues(rows);
      return jsonOut_({ ok: true, action: action, saved: rows.length });
    }

    if (action === 'save_match') {
      let sh = ss.getSheetByName(SHEET_MATCHES);
      if (!sh) {
        sh = ss.insertSheet(SHEET_MATCHES);
        sh.getRange(1, 1, 1, 11).setValues([['Date', 'Time', 'Opponent', 'Tier', 'S1 Us', 'S1 Opp', 'S2 Us', 'S2 Opp', 'S3 Us', 'S3 Opp', 'Result Note']]);
      }
      const m = payload.match || payload;
      const date = normalizeDateCell_(m.date);
      const time = String(m.time || '').trim();
      const opp = String(m.opponent || m.name || '').replace(/^vs\.\s*/i, '').trim();
      const tier = String(m.tier || 'Gold').trim();
      const sets = (m.officialScore && m.officialScore.sets) ? m.officialScore.sets : {};
      const row = [
        date, time, opp, tier,
        sets[1] ? sets[1].us : '', sets[1] ? sets[1].opp : '',
        sets[2] ? sets[2].us : '', sets[2] ? sets[2].opp : '',
        sets[3] ? sets[3].us : '', sets[3] ? sets[3].opp : '',
        String(m.resultNote || '').trim()
      ];
      const lastRow = sh.getLastRow();
      let updated = false;
      if (lastRow >= 2 && date && opp) {
        const existing = sh.getRange(2, 1, lastRow - 1, 3).getValues();
        for (let i = 0; i < existing.length; i++) {
          if (normalizeDateCell_(existing[i][0]) === date && String(existing[i][2] || '').trim() === opp) {
            sh.getRange(2 + i, 1, 1, 11).setValues([row]);
            updated = true;
            break;
          }
        }
      }
      if (!updated) sh.getRange(Math.max(2, lastRow + 1), 1, 1, 11).setValues([row]);
      return jsonOut_({ ok: true, action: action, updated: updated });
    }

    // Default: replace_match / append on Match Log
    const sheet = ss.getSheetByName(SHEET_LOG);
    if (!sheet) throw new Error('Sheet "' + SHEET_LOG + '" not found.');
    ensureLineupColumns_(sheet);
    const incomingRows = Array.isArray(payload.rows) ? payload.rows : [];
    const cleanRows = incomingRows.map(function (r) {
      const arr = Array.isArray(r) ? r.slice(0, LOG_COLS) : [];
      while (arr.length < LOG_COLS) arr.push('');
      return arr;
    });

    let deleted = 0;
    if (action === 'replace_match') {
      const targetDate = normalizeDateCell_(payload.date);
      const targetMatch = String(payload.match || '').trim();
      if (!targetDate || !targetMatch) {
        return jsonOut_({ ok: false, error: 'replace_match requires date and match fields.' });
      }
      const lastRow = sheet.getLastRow();
      if (lastRow >= LOG_START_ROW) {
        const count = lastRow - LOG_START_ROW + 1;
        const values = sheet.getRange(LOG_START_ROW, 1, count, LOG_COLS).getValues();
        const kept = [];
        for (let i = 0; i < values.length; i++) {
          const row = values[i];
          const isBlank = row.slice(0, 10).every(function (c) { return String(c || '').trim() === ''; });
          if (isBlank) continue;
          if (normalizeDateCell_(row[0]) === targetDate && String(row[1] || '').trim() === targetMatch) {
            deleted++;
          } else {
            kept.push(row);
          }
        }
        sheet.getRange(LOG_START_ROW, 1, count, LOG_COLS).clearContent();
        const finalRows = kept.concat(cleanRows);
        if (finalRows.length > 0) {
          sheet.getRange(LOG_START_ROW, 1, finalRows.length, LOG_COLS).setValues(finalRows);
        }
        return jsonOut_({ ok: true, action: action, date: targetDate, match: targetMatch, deleted: deleted, added: cleanRows.length, totalRows: finalRows.length });
      }
    }

    if (cleanRows.length > 0) {
      const startRow = Math.max(LOG_START_ROW, sheet.getLastRow() + 1);
      sheet.getRange(startRow, 1, cleanRows.length, LOG_COLS).setValues(cleanRows);
    }
    const newLastRow = sheet.getLastRow();
    const totalRows = newLastRow >= LOG_START_ROW ? newLastRow - LOG_START_ROW + 1 : 0;
    return jsonOut_({ ok: true, action: action, deleted: deleted, added: cleanRows.length, totalRows: totalRows });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    try { lock.releaseLock(); } catch (err) {}
  }
}
