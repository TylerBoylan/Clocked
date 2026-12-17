#!/usr/bin/env node
// Capture every NHL game at the final horn, then diff that baseline against the morning feed.
// Public NHL API only (api-web.nhle.com). One schedule read and one scoreboard read per slate
// date, then one play-by-play per game that still needs a snapshot.
const fs = require("fs");
const path = require("path");
const Audit = require("../gigs/audit.js");

const ROOT = path.join(__dirname, "..");
const AUDIT_DIR = path.join(ROOT, "gigs", "audits");
const FALLBACK_DIR = path.join(ROOT, "apps/clocked/fallback/audits");
const CONFIG_PATH = path.join(AUDIT_DIR, "config.json");
const SCHEDULE_PATH = path.join(ROOT, "gigs", "schedule.json");
const UA = "Clocked/overnight-changes (https://github.com/TylerBoylan/Penalty-Tracker)";

function arg(name, fallback) {
  const i = process.argv.indexOf("--" + name);
  if (i === -1) return fallback;
  const v = process.argv[i + 1];
  if (v == null || v.startsWith("--")) return true;
  return v;
}
function has(name) { return process.argv.indexOf("--" + name) !== -1; }

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (e) { return fallback; }
}
function writeJson(file, data, compact) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = compact ? JSON.stringify(data) : JSON.stringify(data, null, 2);
  fs.writeFileSync(file, body + "\n");
}
async function getJson(url) {
  const res = await fetch(url, { headers: { "User-Agent": UA, "Accept": "application/json" } });
  if (!res.ok) throw new Error(res.status + " " + url);
  return res.json();
}
function gameDir(id) { return path.join(AUDIT_DIR, String(id)); }
function loadSide(id, kind) {
  return readJson(path.join(gameDir(id), kind + ".json"), null);
}
function abbrev(team) {
  return team && (team.abbrev || team.teamAbbrev) || null;
}

function trackedSchedule(sched, patterns) {
  return sched && Audit.roleTracked(sched.role, patterns) ? sched : null;
}

async function discoverSlate(date) {
  const scheduleUrl = "https://api-web.nhle.com/v1/schedule/" + date;
  console.log("GET " + scheduleUrl);
  const schedule = await getJson(scheduleUrl);
  const day = (schedule.gameWeek || []).find(d => d.date === date);
  const fromSchedule = ((day && day.games) || []).map(g => Object.assign({ gameDate: g.gameDate || date }, g));
  let fromScore = [];
  try {
    const scoreUrl = "https://api-web.nhle.com/v1/score/" + date;
    console.log("GET " + scoreUrl);
    const score = await getJson(scoreUrl);
    fromScore = (score.games || []).map(g => Object.assign({ gameDate: g.gameDate || date }, g));
  } catch (e) {
    console.warn("Scoreboard unavailable, using the schedule states: " + (e && e.message || e));
  }
  const byId = new Map();
  fromSchedule.forEach(g => { if (g && g.id != null) byId.set(g.id, g); });
  fromScore.forEach(g => {
    if (!g || g.id == null) return;
    const prev = byId.get(g.id);
    if (!prev) byId.set(g.id, g);
    else byId.set(g.id, Object.assign({}, prev, g, { gameDate: g.gameDate || prev.gameDate || date }));
  });
  const games = [...byId.values()].filter(Audit.includeSlateGame);
  games.sort((a, b) => String(a.startTimeUTC || "").localeCompare(String(b.startTimeUTC || "")) || (a.id - b.id));
  return games;
}

function snapshotDoc(norm, kind, extra) {
  const capturedAt = new Date().toISOString();
  return Object.assign({
    gameId: norm.gameId,
    date: norm.date,
    away: norm.away,
    home: norm.home,
    gameState: norm.gameState,
    capturedAt: capturedAt,
    capturedAtET: Audit.formatET(capturedAt),
    kind: kind,
    sample: false,
    late: false,
    eventCount: norm.events.length,
    events: norm.events
  }, extra || {});
}

function diffDoc(baseline, morning, scheduleMeta) {
  const changes = Audit.diffEvents(baseline.events, morning.events);
  const away = baseline.away || morning.away;
  const home = baseline.home || morning.home;
  changes.forEach(c => { c.roles = Audit.changeRoles(c, away, home); });
  const counts = Audit.countChanges(changes);
  const roles = Audit.roleCounts(changes, away, home);
  return {
    gameId: baseline.gameId,
    scheduleId: scheduleMeta && scheduleMeta.id || null,
    date: baseline.date || morning.date,
    away: away,
    home: home,
    role: scheduleMeta && scheduleMeta.role || null,
    sample: !!(morning.sample || baseline.sample),
    baselineCapturedAt: baseline.capturedAt,
    baselineCapturedAtET: baseline.capturedAtET,
    morningCapturedAt: morning.capturedAt,
    morningCapturedAtET: morning.capturedAtET,
    counts: counts,
    roles: roles,
    headline: Audit.headline(changes),
    changes: changes
  };
}

function sameChanges(saved, next) {
  if (!saved || !next) return false;
  return JSON.stringify(saved.changes || []) === JSON.stringify(next.changes || []);
}

function rebuildIndex() {
  const games = [];
  if (fs.existsSync(AUDIT_DIR)) {
    fs.readdirSync(AUDIT_DIR).forEach(name => {
      if (name === "config.json" || name === "index.json") return;
      const status = readJson(path.join(AUDIT_DIR, name, "status.json"), null);
      if (!status || !status.gameId) return;
      const entry = Object.assign({}, status, {
        hasDiff: fs.existsSync(path.join(AUDIT_DIR, name, "diff.json"))
      });
      games.push(entry);
    });
  }
  games.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || String(a.startTimeUTC || "").localeCompare(String(b.startTimeUTC || "")) || (a.gameId - b.gameId));
  const nights = [];
  games.forEach(g => {
    const last = nights[nights.length - 1];
    if (!last || last.date !== g.date) nights.push({ date: g.date, games: [g] });
    else last.games.push(g);
  });
  const updated = new Date().toISOString();
  const index = { updated: updated, updatedET: Audit.formatET(updated), nights: nights, games: games };
  writeJson(path.join(AUDIT_DIR, "index.json"), index);
  writeJson(path.join(FALLBACK_DIR, "index.json"), index);
  return index;
}

function puckET(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit"
  }).format(date) + " ET";
}

function writeStatus(meta) {
  writeJson(path.join(gameDir(meta.gameId), "status.json"), meta);
  writeJson(path.join(FALLBACK_DIR, String(meta.gameId), "status.json"), meta);
}

function pendingDoc(job, away, home) {
  return Object.assign({
    gameId: job.gameId,
    date: job.date,
    away: away,
    home: home,
    status: "pending",
    sample: false,
    baselineLate: false,
    startTimeUTC: job.startTimeUTC || null,
    startET: puckET(job.startTimeUTC),
    counts: null,
    roles: null,
    headline: "",
    message: "Waiting for the final horn"
  }, mineFields(job.schedule, away, home));
}

function samePending(saved, next) {
  if (!saved || saved.status !== "pending" || !next) return false;
  const keys = ["date", "away", "home", "startTimeUTC", "startET", "message", "scheduleId", "role", "position", "mine", "inPerson"];
  return keys.every(key => (saved[key] == null ? null : saved[key]) === (next[key] == null ? null : next[key]));
}

// A game that is not final stays in the Overnight list with no baseline and no diff.
function writePending(job, away, home) {
  const next = pendingDoc(job, away, home);
  const saved = readJson(path.join(gameDir(job.gameId), "status.json"), null);
  if (saved && saved.status !== "pending" && saved.status !== "waiting") return false;
  if (samePending(saved, next)) return false;
  writeStatus(next);
  console.log("Waiting · " + (away || "?") + " @ " + (home || "?") + " " + (job.date || "") + (next.startET ? " · " + next.startET : "") + " · no baseline");
  return true;
}

function mineFields(sched, away, home) {
  const mine = !!sched;
  return {
    scheduleId: sched && sched.id || null,
    role: sched && sched.role || null,
    position: sched ? Audit.positionForRole(sched.role) : null,
    mine: mine,
    inPerson: mine ? Audit.inPersonGame(sched, home || (sched && sched.home)) : false
  };
}

async function main() {
  const envMode = process.env.AUDIT_MODE;
  const envGame = process.env.AUDIT_GAME;
  const envDate = process.env.AUDIT_DATE;
  const envSample = process.env.AUDIT_SAMPLE;
  let mode = arg("mode", envMode || "auto");
  if (envSample === "true" || arg("sample", false) === true || arg("sample", "") === "true") mode = "sample";
  const gameArg = arg("game", envGame || "");
  const dateArg = arg("date", envDate || "");
  const write = has("write") || process.env.AUDIT_WRITE === "1";
  const force = has("force");
  const refresh = has("refresh") || process.env.AUDIT_REFRESH === "1" || process.env.AUDIT_REFRESH === "true";
  if (mode === "sample" && !gameArg) {
    console.error("Sample mode needs a game id (--game or the workflow game input).");
    process.exit(2);
  }
  const config = readJson(CONFIG_PATH, {});
  const patterns = config.trackedRolePatterns || Audit.DEFAULT_ROLE_PATTERNS;
  const firstSlate = config.firstSlateDate || "2026-12-16";
  const now = Audit.etParts(new Date());
  if (mode === "auto") mode = (now.hour >= 6 && now.hour < 12) ? "morning" : "horn";
  const schedule = readJson(SCHEDULE_PATH, { games: [] });

  console.log("Mode " + mode + (refresh ? " (refresh)" : "") + (write ? " (write)" : " (dry run)") + " · now " + now.date + " " + String(now.hour).padStart(2, "0") + ":" + String(now.minute).padStart(2, "0") + " ET");

  let wrote = false;
  let failures = 0;
  const jobs = [];
  if (gameArg) {
    const id = Number(gameArg);
    const sched = Audit.matchScheduleGame(schedule.games || [], { id: id, date: dateArg || null });
    const knownDate = (sched && sched.date) || dateArg || null;
    if (Audit.beforeFirstSlate(knownDate, firstSlate)) {
      console.log("Skipping " + id + (knownDate ? " on " + knownDate : "") + ". First final-horn night is " + firstSlate + ".");
      return;
    }
    jobs.push({
      gameId: id,
      schedule: trackedSchedule(sched, patterns),
      date: knownDate,
      score: null,
      startTimeUTC: null
    });
  } else {
    const slateDate = dateArg || Audit.slateDate(now, mode === "baseline" ? "horn" : mode);
    console.log("Slate " + slateDate);
    if (Audit.beforeFirstSlate(slateDate, firstSlate)) {
      console.log("Slate " + slateDate + " is before " + firstSlate + ", the first night with a final-horn baseline. Nothing to snapshot.");
      return;
    }
    const slate = await discoverSlate(slateDate);
    console.log("Games on the slate: " + (slate.length ? slate.map(g => abbrev(g.awayTeam) + "@" + abbrev(g.homeTeam) + " " + (g.gameState || "?")).join("; ") : "none"));
    slate.forEach(score => {
      const sched = Audit.matchScheduleGame(schedule.games || [], {
        id: score.id,
        date: score.gameDate,
        away: abbrev(score.awayTeam),
        home: abbrev(score.homeTeam)
      });
      jobs.push({
        gameId: score.id,
        schedule: trackedSchedule(sched, patterns),
        date: score.gameDate || slateDate,
        score: score,
        startTimeUTC: score.startTimeUTC || null
      });
    });
  }

  if (!jobs.length) {
    console.log("Nothing to snapshot.");
    return;
  }

  for (const job of jobs) {
    const id = job.gameId;
    try {
      const baseline = loadSide(id, "baseline");
      const morning = loadSide(id, "morning");
      let score = job.score;
      let pbp = null;
      async function loadPbp() {
        if (pbp) return pbp;
        const url = "https://api-web.nhle.com/v1/gamecenter/" + id + "/play-by-play";
        console.log("GET " + url);
        pbp = await getJson(url);
        return pbp;
      }
      if ((!score || !score.gameState) && mode !== "sample") {
        await loadPbp();
        score = {
          id: pbp.id,
          gameState: pbp.gameState,
          gameDate: pbp.gameDate,
          awayTeam: pbp.awayTeam,
          homeTeam: pbp.homeTeam,
          startTimeUTC: pbp.startTimeUTC || null
        };
        job.startTimeUTC = job.startTimeUTC || pbp.startTimeUTC || null;
      }
      if (mode === "sample" || (gameArg && !score)) {
        await loadPbp();
        if (!score) score = { id: pbp.id, gameState: pbp.gameState, gameDate: pbp.gameDate, awayTeam: pbp.awayTeam, homeTeam: pbp.homeTeam };
        job.date = job.date || pbp.gameDate;
        job.startTimeUTC = job.startTimeUTC || pbp.startTimeUTC || null;
      }
      const gameDate = job.date || (score && score.gameDate) || (pbp && pbp.gameDate) || (baseline && baseline.date);
      const away = abbrev(score && score.awayTeam) || (baseline && baseline.away) || (job.schedule && job.schedule.away) || null;
      const home = abbrev(score && score.homeTeam) || (baseline && baseline.home) || (job.schedule && job.schedule.home) || null;
      if (Audit.beforeFirstSlate(gameDate, firstSlate)) {
        console.log((away && home ? away + " @ " + home : id) + " " + (gameDate || "") + " is before " + firstSlate + ". Skipping.");
        continue;
      }
      const final = Audit.isFinalState(score && score.gameState);
      const decision = Audit.decideAction({
        mode: mode,
        gameDate: gameDate,
        now: now,
        final: final,
        hasBaseline: !!baseline,
        hasMorning: !!morning,
        baselineLate: !!(baseline && baseline.late),
        morningSample: !!(morning && morning.sample),
        force: force,
        refresh: refresh
      });
      const label = (away && home ? away + " @ " + home : id) + " " + (gameDate || "");
      console.log(label + " · state " + ((score && score.gameState) || "?") + " · " + decision.action + " — " + decision.reason);

      if (decision.action === "wait" && !baseline && !morning && !Audit.beforeFirstSlate(gameDate, firstSlate)) {
        if (write) {
          if (writePending(job, away, home)) wrote = true;
        } else {
          console.log("Would list " + label + " as waiting, with no baseline.");
        }
      }
      if (!write) continue;
      if (decision.action === "wait" || decision.action === "done") continue;

      const sched = job.schedule;
      const who = mineFields(sched, away, home);
      if (decision.action === "missed-baseline") {
        const existing = readJson(path.join(gameDir(id), "status.json"), null);
        if (existing && existing.status === "missed-baseline" && !force) {
          console.log("Missed baseline already recorded for " + id);
          continue;
        }
        writeStatus(Object.assign({
          gameId: id,
          date: gameDate,
          away: away,
          home: home,
          status: "missed-baseline",
          sample: false,
          baselineLate: false,
          startTimeUTC: job.startTimeUTC || null,
          message: "The game-night baseline was missed, so overnight changes cannot be compared.",
          counts: null,
          roles: null,
          headline: ""
        }, who));
        wrote = true;
        console.log("Recorded missed baseline for " + id);
        continue;
      }

      await loadPbp();
      const norm = Audit.normalizeGame(pbp);
      const phase = Audit.phaseFor(norm.date || gameDate, now);
      const late = phase !== "night";
      const teams = mineFields(sched, norm.away, norm.home);

      if (decision.action === "baseline" || (decision.action === "sample" && !baseline)) {
        const doc = snapshotDoc(norm, "baseline", {
          late: late,
          source: "https://api-web.nhle.com/v1/gamecenter/" + id + "/play-by-play"
        });
        writeJson(path.join(gameDir(id), "baseline.json"), Audit.compactValue(doc), true);
        wrote = true;
        console.log("Wrote baseline · " + doc.eventCount + " events · " + doc.capturedAtET + (doc.late ? " (after the night window)" : ""));
        if (decision.action === "baseline") {
          writeStatus(Object.assign({
            gameId: id,
            date: norm.date,
            away: norm.away,
            home: norm.home,
            status: "baseline",
            sample: false,
            baselineLate: !!doc.late,
            baselineAt: doc.capturedAt,
            baselineAtET: doc.capturedAtET,
            startTimeUTC: job.startTimeUTC || pbp.startTimeUTC || null,
            counts: null,
            roles: null,
            headline: "",
            message: doc.late
              ? "Baseline saved " + doc.capturedAtET + ", after the night window, so this is not a final-horn snapshot."
              : "Baseline saved " + doc.capturedAtET + ". The morning diff is taken around 7 AM ET."
          }, teams));
        }
      }

      const baseNow = loadSide(id, "baseline");
      if (decision.action === "morning" || decision.action === "sample") {
        let morningDoc;
        if (decision.action === "sample") {
          const source = baseNow || snapshotDoc(norm, "baseline", { late: late });
          morningDoc = snapshotDoc(norm, "morning", {
            sample: true,
            late: false,
            events: Audit.buildSampleEvents(source.events),
            note: "Sample morning feed. The baseline is the public play-by-play at capture time. A few events were edited so the diff view has something to show. This is not an NHL overnight review."
          });
          morningDoc.eventCount = morningDoc.events.length;
          morningDoc.sample = true;
        } else {
          morningDoc = snapshotDoc(norm, "morning", { sample: false, late: phase === "late" });
        }
        const diff = diffDoc(baseNow, morningDoc, sched);
        if (decision.action === "morning" && refresh && !force && sameChanges(morning && readJson(path.join(gameDir(id), "diff.json"), null), diff)) {
          console.log("Morning unchanged · SAH " + diff.roles.SAH + " · SAV " + diff.roles.SAV + " · EA " + diff.roles.EA);
          continue;
        }
        const storedMorning = Object.assign({}, morningDoc);
        if (!storedMorning.sample) delete storedMorning.events;
        writeJson(path.join(gameDir(id), "morning.json"), storedMorning, !storedMorning.sample);
        writeJson(path.join(gameDir(id), "diff.json"), diff);
        wrote = true;
        const status = decision.action === "sample" ? "sample" : "ready";
        const lateBaseline = !!(baseNow && baseNow.late);
        writeStatus(Object.assign({
          gameId: id,
          date: norm.date,
          away: norm.away,
          home: norm.home,
          status: status,
          sample: diff.sample,
          baselineLate: lateBaseline,
          baselineAt: baseNow && baseNow.capturedAt,
          baselineAtET: baseNow && baseNow.capturedAtET,
          morningAt: morningDoc.capturedAt,
          morningAtET: morningDoc.capturedAtET,
          startTimeUTC: job.startTimeUTC || pbp.startTimeUTC || null,
          counts: diff.counts,
          roles: diff.roles,
          headline: diff.headline,
          message: diff.sample
            ? "Sample diff for " + norm.away + " @ " + norm.home + ". The baseline is the live public feed. The morning side is a few edited events, not an NHL review."
            : (lateBaseline
              ? "Baseline saved " + ((baseNow && baseNow.capturedAtET) || "") + ", after the night window, so this is not a final-horn snapshot."
              : "")
        }, teams));
        console.log("Wrote " + status + " diff · SAH " + diff.roles.SAH + " · SAV " + diff.roles.SAV + " · EA " + diff.roles.EA + " · removed " + diff.counts.removed + " · added " + diff.counts.added + " · changed " + diff.counts.changed);
        if (diff.headline) console.log("Top: " + diff.headline);
      }
    } catch (e) {
      failures++;
      console.error("Failed " + id + ": " + (e && e.stack || e));
    }
  }

  if (!gameArg && !dateArg && mode === "morning" && !Audit.beforeFirstSlate(now.date, firstSlate)) {
    const upcoming = await discoverSlate(now.date);
    console.log("Upcoming slate " + now.date + ": " + (upcoming.length ? upcoming.map(g => abbrev(g.awayTeam) + "@" + abbrev(g.homeTeam) + " " + (g.gameState || "?")).join("; ") : "none"));
    for (const score of upcoming) {
      const gameDate = score.gameDate || now.date;
      if (Audit.beforeFirstSlate(gameDate, firstSlate) || Audit.isFinalState(score.gameState)) continue;
      if (loadSide(score.id, "baseline") || loadSide(score.id, "morning")) continue;
      const awayName = abbrev(score.awayTeam);
      const homeName = abbrev(score.homeTeam);
      const sched = trackedSchedule(Audit.matchScheduleGame(schedule.games || [], {
        id: score.id,
        date: gameDate,
        away: awayName,
        home: homeName
      }), patterns);
      const pendingJob = { gameId: score.id, date: gameDate, startTimeUTC: score.startTimeUTC || null, schedule: sched };
      if (write) {
        if (writePending(pendingJob, awayName, homeName)) wrote = true;
      } else {
        console.log("Would list " + awayName + " @ " + homeName + " " + gameDate + " as waiting, with no baseline.");
      }
    }
  }

  if (write && wrote) {
    const index = rebuildIndex();
    const nights = index.nights.length;
    const pending = index.games.filter(g => g.status === "pending").length;
    console.log("Index has " + index.games.length + " game(s) across " + nights + " night(s), " + pending + " waiting for the final horn.");
  }
  if (failures) {
    console.error(failures + " game(s) failed.");
    process.exit(1);
  }
}

main().catch(err => {
  console.error(err && err.stack || err);
  process.exit(1);
});
