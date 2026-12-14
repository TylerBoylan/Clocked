/* Job 2 pay for Stacked. Payday, hours, and gross match gigs/index.html.
   Prefer rows Clocked wrote to the Job2Expected sheet tab (cached in this app's own storage).
   If that tab has no row for the payday, read gt_shifts / gt_pays / gt_set on this origin.
   This file never writes those Clocked keys, and it never writes the spreadsheet. */
'use strict';
function ckPad(n) { return String(n).padStart(2, '0'); }
function ckParseD(s) { const [a, b, c] = String(s).split('-').map(Number); return new Date(a, b - 1, c); }
function ckLastDay(y, m) { return new Date(y, m + 1, 0).getDate(); } // m 0-based
function ckSecondPay(y, m) { return Math.min(30, ckLastDay(y, m)); }
function defaultHours(mode) { return mode === 'In-person' ? 5 : 4; }
function hoursOf(s) {
  if (s.hours !== '' && s.hours != null && !isNaN(+s.hours)) return +s.hours;
  if (s.start && s.end) {
    const [a, b] = s.start.split(':').map(Number), [c, d] = s.end.split(':').map(Number);
    let m = (c * 60 + d) - (a * 60 + b); if (m < 0) m += 1440; return m / 60;
  }
  return defaultHours(s && s.mode);
}
function grossOf(s, set) { return hoursOf(s) * (s.rate != null && s.rate !== '' ? +s.rate : set.rate); }
// Days 1..split pay on the 30th (last day in Feb). Later days pay on the 15th of the next month.
function periodFor(dateStr, set) {
  const d = ckParseD(dateStr), y = d.getFullYear(), m = d.getMonth(), day = d.getDate(), sp = Math.min(set.split, ckLastDay(y, m) - 1);
  if (day <= sp) return { key: y + '-' + ckPad(m + 1) + '-A', payday: y + '-' + ckPad(m + 1) + '-' + ckPad(ckSecondPay(y, m)) };
  let py = y, pm = m + 1; if (pm > 11) { pm = 0; py++; }
  return { key: y + '-' + ckPad(m + 1) + '-B', payday: py + '-' + ckPad(pm + 1) + '-15' };
}
function readClocked() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const shifts = JSON.parse(localStorage.getItem('gt_shifts') || 'null');
    if (!Array.isArray(shifts) || !shifts.length) return null;
    const setRaw = JSON.parse(localStorage.getItem('gt_set') || '{}') || {};
    const pays = JSON.parse(localStorage.getItem('gt_pays') || '{}') || {};
    return { shifts, pays, set: Object.assign({ rate: 29, split: 15 }, setRaw) };
  } catch (e) { return null; }
}
function job2Slot(name) {
  const n = String(name || '').trim().toLowerCase();
  if (n === 'job 2 paycheck 1') return 1;
  if (n === 'job 2 paycheck 2') return 2;
  return 0;
}
// Paycheck 1 is the 15th. Paycheck 2 is the 30th, or February's last day. Same dates Clocked uses.
function job2Payday(mk, slot) {
  if (!mk || String(mk).length < 7) return '';
  const [y, m1] = mk.split('-').map(Number);
  if (slot === 1) return mk + '-15';
  return mk + '-' + ckPad(Math.min(30, new Date(y, m1, 0).getDate()));
}
function r2c(n) { return Math.round((+n || 0) * 100) / 100; }
let JOB2_SHEET = null;
function setJob2Sheet(rows) {
  JOB2_SHEET = Array.isArray(rows) ? rows : null;
  try { if (JOB2_SHEET) localStorage.setItem('stacked_job2_rows', JSON.stringify(JOB2_SHEET)); } catch (e) {}
}
function job2SheetRows() {
  if (Array.isArray(JOB2_SHEET)) return JOB2_SHEET;
  try {
    const c = JSON.parse(localStorage.getItem('stacked_job2_rows') || 'null');
    if (Array.isArray(c)) { JOB2_SHEET = c; return c; }
  } catch (e) {}
  return null;
}
function parseJob2Values(values) {
  return (values || []).map(r => {
    const pay = String(r[0] == null ? '' : r[0]).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(pay)) return null;
    return { pay_date: pay, month: String(r[1] || pay.slice(0, 7)), gross: r2c(r[2]), est: r2c(r[3]), games: +r[4] || 0, updated_at: String(r[5] || '') };
  }).filter(Boolean);
}
// Read only the Job2Expected tab. A missing tab is empty, not an error.
async function pullJob2Sheet(sheetId, token) {
  const url = 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(sheetId) + '/values/' + encodeURIComponent('Job2Expected!A2:F') + '?valueRenderOption=UNFORMATTED_VALUE';
  const r = await fetch(url, { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' });
  if (r.status === 400 || r.status === 404) {
    JOB2_SHEET = null;
    try { localStorage.removeItem('stacked_job2_rows'); } catch (e) {}
    return null;
  }
  if (!r.ok) throw new Error('Job2Expected ' + r.status);
  const j = await r.json();
  const rows = parseJob2Values(j.values || []);
  setJob2Sheet(rows);
  return rows;
}
function job2Expect(l, mk) {
  const slot = l && job2Slot(l.name);
  if (!slot || !mk) return null;
  const payday = job2Payday(mk, slot);
  const rows = job2SheetRows();
  if (rows) {
    const row = rows.find(x => x.pay_date === payday);
    if (row && row.games > 0) return { payday, gross: row.gross, games: row.games, paid: 0, est: row.est, fromSheet: true };
  }
  const c = readClocked();
  if (!c) return null;
  let gross = 0, hours = 0, games = 0;
  for (const s of c.shifts) {
    if (!s || !s.date || periodFor(s.date, c.set).payday !== payday) continue;
    gross += grossOf(s, c.set); hours += hoursOf(s); games++;
  }
  if (!games) return null; // no shifts for this payday: caller keeps the line's planned amount
  const rec = c.pays && c.pays[payday];
  const paid = rec && isFinite(+rec.amount) ? r2c(rec.amount) : 0;
  return { payday, gross: r2c(gross), hours: r2c(hours), games, paid, est: 0 };
}
