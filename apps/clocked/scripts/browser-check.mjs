import { mkdir, readFile } from "node:fs/promises";
import vm from "node:vm";
import { chromium } from "playwright-core";

const backupPath = process.env.CLOCKED_BACKUP;
if (!backupPath) {
  console.error("Set CLOCKED_BACKUP to a Clocked backup JSON file. The file is not part of this repo.");
  process.exit(1);
}
const base = process.env.CLOCKED_URL || "http://127.0.0.1:4173";
const out = "/opt/cursor/artifacts";
const today = "2026-12-16";
const noteA = "Sync check alpha";
const noteB = "Sync check beta";
const backup = JSON.parse(await readFile(backupPath, "utf8"));

function assert(cond, message) {
  if (!cond) throw new Error(message);
}
function pad(n) { return String(n).padStart(2, "0"); }
function hm(t) {
  const m = String(t || "").trim().match(/^(\d{1,2}):(\d{2})/);
  return m ? (+m[1]) * 60 + (+m[2]) : null;
}
function t12(mins) {
  const h = Math.floor(mins / 60);
  return (h % 12 || 12) + ":" + pad(mins % 60) + (h < 12 ? " AM" : " PM");
}
function shown(shift) {
  const game = hm(shift.gameTime);
  if (game != null) return t12(game);
  const start = hm(shift.start);
  return start == null ? "" : t12(start);
}

const html = await readFile(new URL("../ui/index.html", import.meta.url), "utf8");
const logic = html.slice(html.indexOf("/*LOGIC-START*/"), html.indexOf("/*LOGIC-END*/"));
const ctx = { module: { exports: {} } };
vm.createContext(ctx);
vm.runInContext(logic + "\nthis.api=module.exports;", ctx);
const api = ctx.api;
const set = Object.assign({}, api.DEF_SET, backup.gt_set || {});
const totals = api.totals(backup.gt_shifts, set, today);
const gross = "$" + totals.nextPay.g.toFixed(2);
const payId = Object.keys(backup.gt_pays || {})[0];
const payAmount = backup.gt_pays[payId].amount;
const payText = Number(payAmount).toFixed(2);
const upcoming = backup.gt_shifts.filter((s) => s.status !== "worked" && s.date >= today)
  .sort((a, b) => (a.date + (a.start || "")).localeCompare(b.date + (b.start || "")));
const first = upcoming[0];
const remote = upcoming.find((s) => s.mode !== "In-person" && hm(s.gameTime) != null);
const callGame = Object.keys(backup.gt_calls || [])[0];
const callList = (backup.gt_calls && backup.gt_calls[callGame]) || [];
const callNote = (callList.find((c) => c.note) || {}).note || "";
const callShift = backup.gt_shifts.find((s) => s.id === callGame);
const expected = {
  shifts: backup.gt_shifts.length,
  worked: backup.gt_shifts.filter((s) => s.status === "worked").length,
  upcoming: backup.gt_shifts.filter((s) => s.status !== "worked").length,
  calls: callList.length,
  imported: (backup.gt_imported || []).length,
  audit: backup.gt_audit_seen,
  rate: backup.gt_set.rate,
  stubRate: backup.gt_set.stubRate,
  fedRate: backup.gt_set.fedRate,
  paRate: backup.gt_set.paRate,
  localRate: backup.gt_set.localRate,
  split: backup.gt_set.split,
};

async function shot(page, name) {
  await page.screenshot({ path: `${out}/${name}.png` });
}
async function importBackup(page) {
  await page.addInitScript((day) => { window.__TODAY__ = day; }, today);
  await page.goto(base + "/", { waitUntil: "domcontentloaded" });
  await page.locator("#clocked-import-file").setInputFiles(backupPath);
  await page.waitForSelector("#v-dash .big", { timeout: 20000 });
}
async function openSynced(page) {
  await page.addInitScript((day) => { window.__TODAY__ = day; }, today);
  await page.goto(base + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#v-dash .big", { timeout: 20000 });
}

const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome",
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
await mkdir(out, { recursive: true });
const desktop = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const desk = await desktop.newPage();
const mobile = await phone.newPage();
const report = { expected: { shifts: expected.shifts, worked: expected.worked, upcoming: expected.upcoming, calls: expected.calls, imported: expected.imported } };
try {
  await importBackup(desk);
  const home = await desk.locator("#v-dash").innerText();
  assert(home.includes(gross), "desktop next payday gross");
  assert(home.includes(shown(first)), "desktop shows puck drop");
  assert(!home.includes("Remote"), "desktop cards do not say Remote");
  assert(home.includes("pays "), "cards keep pays date");
  const opacity = await desk.locator("#v-dash .ngc").first().evaluate((el) => getComputedStyle(el).opacity);
  assert(opacity === "1", "upcoming opacity " + opacity);
  const counts = await desk.evaluate(() => {
    const shifts = JSON.parse(localStorage.gt_shifts);
    const settings = JSON.parse(localStorage.gt_set);
    const calls = JSON.parse(localStorage.gt_calls);
    return {
      shifts: shifts.length,
      worked: shifts.filter((s) => s.status === "worked").length,
      upcoming: shifts.filter((s) => s.status !== "worked").length,
      pays: JSON.parse(localStorage.gt_pays),
      rate: settings.rate, stubRate: settings.stubRate, fedRate: settings.fedRate,
      paRate: settings.paRate, localRate: settings.localRate, split: settings.split,
      calls: Object.values(calls).reduce((n, list) => n + list.length, 0),
      imported: JSON.parse(localStorage.gt_imported).length,
      audit: JSON.parse(localStorage.gt_audit_seen),
    };
  });
  assert(counts.shifts === expected.shifts && counts.worked === expected.worked && counts.upcoming === expected.upcoming, "shift counts");
  assert(counts.pays[payId].amount === payAmount, "pay amount");
  assert(counts.rate === expected.rate && counts.stubRate === expected.stubRate && counts.fedRate === expected.fedRate, "rates");
  assert(counts.paRate === expected.paRate && counts.localRate === expected.localRate && counts.split === expected.split, "tax and split");
  assert(counts.calls === expected.calls, "calls");
  assert(counts.imported === expected.imported, "imported");
  assert(JSON.stringify(counts.audit) === JSON.stringify(expected.audit), "audit seen");
  report.loaded = { shifts: counts.shifts, worked: counts.worked, upcoming: counts.upcoming, calls: counts.calls, imported: counts.imported };
  await shot(desk, "clocked-desktop-home");

  await openSynced(mobile);
  const mobileHome = await mobile.locator("#v-dash").innerText();
  assert(mobileHome.includes(gross) && mobileHome.includes(shown(first)) && !mobileHome.includes("Remote"), "phone home");
  await shot(mobile, "clocked-mobile-home");
  await mobile.locator("#v-dash .ngc", { hasText: remote.away }).click();
  await mobile.waitForSelector("#f-start");
  assert(await mobile.locator("#f-start").inputValue() === remote.start, "remote clock-in stays in the edit field");
  await mobile.locator('nav [data-v="dash"]').click();

  await desk.locator('nav [data-v="cal"]').click();
  await desk.waitForSelector(`[data-day="${first.date}"]`);
  const fly = await desk.locator(`[data-day="${first.date}"]`).evaluate((el) => getComputedStyle(el).backgroundColor);
  const rem = await desk.locator(`[data-day="${remote.date}"]`).evaluate((el) => getComputedStyle(el).backgroundColor);
  assert(fly === "rgb(208, 104, 0)", "in-person day " + fly);
  assert(rem === "rgb(196, 42, 36)", "remote day " + rem);
  await shot(desk, "clocked-desktop-calendar");

  await desk.locator('nav [data-v="pay"]').click();
  await desk.waitForFunction((amount) => document.body.innerText.includes(amount), payText);
  await shot(desk, "clocked-desktop-pay");
  await desk.locator("#gear").click();
  await desk.waitForSelector("#c-rate");
  assert(await desk.locator("#c-rate").inputValue() === String(expected.rate), "rate field");
  assert(await desk.locator("#c-split").inputValue() === String(expected.split), "split field");

  if (callNote && callShift) {
    await desk.locator('nav [data-v="audit"]').click();
    await desk.locator("#v-audit .ngc", { hasText: callShift.away }).click();
    await desk.waitForFunction((note) => document.body.innerText.includes(note), callNote);
    assert(await desk.locator("#v-audit [data-adel]").count() === expected.calls, "visible calls");
  }
  await desk.locator('nav [data-v="dash"]').click();
  await desk.locator("#v-dash .ngc").first().click();
  await desk.waitForSelector("#f-start");
  assert(await desk.locator("#f-start").inputValue() === first.start, "in-person clock-in stays in the edit field");
  await shot(desk, "clocked-desktop-edit-start");
  await desk.locator("#f-notes").fill(noteA);
  const saved = desk.waitForResponse((res) => res.url().includes("/api/sync") && res.request().method() === "POST" && res.status() === 200);
  await desk.locator("#f-save").click();
  await saved;

  await mobile.reload({ waitUntil: "domcontentloaded" });
  await mobile.waitForSelector("#v-dash .big", { timeout: 20000 });
  await mobile.locator('nav [data-v="shifts"]').click();
  await mobile.waitForFunction((note) => {
    const view = document.querySelector("#v-shifts");
    return !!(view && view.innerText.includes(note));
  }, noteA);
  const shiftText = await mobile.locator("#v-shifts").innerText();
  assert(!shiftText.includes("Remote") && shiftText.includes("pays ") && shiftText.includes(shown(first)), "phone shift list");
  await shot(mobile, "clocked-mobile-sync");
  await mobile.locator('nav [data-v="dash"]').click();
  await mobile.locator("#v-dash .ngc").first().click();
  await mobile.waitForFunction((note) => {
    const field = document.querySelector("#f-notes");
    return !!(field && field.value === note);
  }, noteA);
  await mobile.locator("#f-notes").fill(noteB);
  const savedPhone = mobile.waitForResponse((res) => res.url().includes("/api/sync") && res.request().method() === "POST" && res.status() === 200);
  await mobile.locator("#f-save").click();
  await savedPhone;

  await desk.reload({ waitUntil: "domcontentloaded" });
  await desk.waitForSelector("#v-dash .big", { timeout: 20000 });
  await desk.locator('nav [data-v="shifts"]').click();
  await desk.waitForFunction((note) => {
    const view = document.querySelector("#v-shifts");
    return !!(view && view.innerText.includes(note));
  }, noteB);
  await shot(desk, "clocked-desktop-sync");
  report.sync = "round trip";
  console.log(JSON.stringify(report));
} finally {
  await browser.close();
}
