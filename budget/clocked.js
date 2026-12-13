/* Read-only view of Clocked (gigs/) pay. The payday, hours, and gross rules are copied from
   gigs/index.html (periodFor, hoursOf, grossOf, defaultHours). Do not invent a different split.
   This file only reads gt_shifts, gt_pays, and gt_set. It never writes them. */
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
function job2Expect(l, mk) {
  const slot = l && job2Slot(l.name);
  if (!slot || !mk) return null;
  const c = readClocked();
  if (!c) return null;
  const payday = job2Payday(mk, slot);
  let gross = 0, hours = 0, games = 0;
  for (const s of c.shifts) {
    if (!s || !s.date || periodFor(s.date, c.set).payday !== payday) continue;
    gross += grossOf(s, c.set); hours += hoursOf(s); games++;
  }
  if (!games) return null; // no shifts for this payday: caller keeps the line's planned amount
  const rec = c.pays && c.pays[payday];
  const paid = rec && isFinite(+rec.amount) ? r2c(rec.amount) : 0;
  return { payday, gross: r2c(gross), hours: r2c(hours), games, paid };
}
