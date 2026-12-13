#!/usr/bin/env node
// Capture a game-night baseline and a next-morning play-by-play, then write the diff.
// Public NHL API only. A few requests per run: one scoreboard per date, one feed per game that needs a snapshot.
const fs = require("fs");
const path = require("path");
const Audit = require("../gigs/audit.js");

const ROOT = path.join(__dirname, "..");
const AUDIT_DIR = path.join(ROOT, "gigs", "audits");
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
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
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

function trackedGames(schedule, patterns, now, lookback, onlyDate) {
  const games = (schedule && schedule.games) || [];
  return games.filter(g => {
    if (!Audit.roleTracked(g.role, patterns)) return false;
    if (onlyDate) return g.date === onlyDate;
    if (!g.date) return false;
    if (g.date > now.date) return false;
    const oldest = Audit.addDays(now.date, -lookback);
    return g.date >= oldest && g.date <= now.date;
  });
}

function findScoreGame(games, sched) {
  const id = Audit.nhlGameId(sched.gameNumber, sched.date);
  const byId = id ? games.find(g => g.id === id) : null;
  const byTeam = games.find(g => g.awayTeam && g.homeTeam && g.awayTeam.abbrev === sched.away && g.homeTeam.abbrev === sched.home);
  if (byTeam && byId && byTeam.id !== byId.id) {
    console.warn("Game number " + sched.gameNumber + " maps to " + id + " but " + sched.away + " @ " + sched.home + " is " + byTeam.id + ". Using the team match.");
    return byTeam;
  }
  return byTeam || byId || null;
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
  const counts = Audit.countChanges(changes);
  return {
    gameId: baseline.gameId,
    scheduleId: scheduleMeta && scheduleMeta.id || null,
    date: baseline.date || morning.date,
    away: baseline.away || morning.away,
    home: baseline.home || morning.home,
    role: scheduleMeta && scheduleMeta.role || null,
    sample: !!(morning.sample || baseline.sample),
    baselineCapturedAt: baseline.capturedAt,
    baselineCapturedAtET: baseline.capturedAtET,
    morningCapturedAt: morning.capturedAt,
    morningCapturedAtET: morning.capturedAtET,
    counts: counts,
    headline: Audit.headline(changes),
    changes: changes
  };
}

function rebuildIndex() {
  const games = [];
  if (fs.existsSync(AUDIT_DIR)) {
    fs.readdirSync(AUDIT_DIR).forEach(name => {
      if (name === "config.json" || name === "index.json") return;
      const status = readJson(path.join(AUDIT_DIR, name, "status.json"), null);
      if (status && status.gameId) games.push(status);
    });
  }
  games.sort((a, b) => String(b.date).localeCompare(String(a.date)) || (b.gameId - a.gameId));
  const updated = new Date().toISOString();
  const index = { updated: updated, updatedET: Audit.formatET(updated), games: games };
  writeJson(path.join(AUDIT_DIR, "index.json"), index);
  return index;
}

function writeStatus(meta) {
  writeJson(path.join(gameDir(meta.gameId), "status.json"), meta);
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
  if (mode === "sample" && !gameArg) {
    console.error("Sample mode needs a game id (--game or the workflow game input).");
    process.exit(2);
  }
  const config = readJson(CONFIG_PATH, {});
  const patterns = config.trackedRolePatterns || Audit.DEFAULT_ROLE_PATTERNS;
  const lookback = config.lookbackDays || 2;
  const now = Audit.etParts(new Date());
  const schedule = readJson(SCHEDULE_PATH, { games: [] });

  console.log("Mode " + mode + (write ? " (write)" : " (dry run)") + " · now " + now.date + " " + String(now.hour).padStart(2, "0") + ":" + String(now.minute).padStart(2, "0") + " ET");
  console.log("Tracked roles: " + patterns.join(", "));

  let wrote = false;
  const jobs = [];
  if (gameArg) {
    const id = Number(gameArg);
    const sched = (schedule.games || []).find(g => Audit.nhlGameId(g.gameNumber, g.date) === id || (dateArg && g.date === dateArg && String(g.gameNumber) === String(gameArg)));
    jobs.push({ gameId: id, schedule: sched || null, date: (sched && sched.date) || dateArg || null });
  } else {
    const candidates = trackedGames(schedule, patterns, now, lookback, dateArg || null);
    console.log("Tracked games in window: " + (candidates.length ? candidates.map(g => g.date + " " + g.away + "@" + g.home + " (" + g.role + ")").join("; ") : "none"));
    const dates = [...new Set(candidates.map(g => g.date))];
    const boards = {};
    for (const date of dates) {
      const url = "https://api-web.nhle.com/v1/score/" + date;
      console.log("GET " + url);
      boards[date] = await getJson(url);
    }
    candidates.forEach(sched => {
      const board = boards[sched.date];
      const found = findScoreGame((board && board.games) || [], sched);
      if (!found) {
        console.log("No scoreboard game for " + sched.away + " @ " + sched.home + " on " + sched.date);
        return;
      }
      jobs.push({ gameId: found.id, schedule: sched, date: sched.date, score: found });
    });
  }

  if (!jobs.length) {
    console.log("Nothing to snapshot.");
    return;
  }

  for (const job of jobs) {
    const id = job.gameId;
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
    if (!score && mode !== "sample") {
      await loadPbp();
      score = { id: pbp.id, gameState: pbp.gameState, gameDate: pbp.gameDate };
    }
    if (mode === "sample" || gameArg) {
      await loadPbp();
      if (!score) score = { id: pbp.id, gameState: pbp.gameState, gameDate: pbp.gameDate };
      job.date = job.date || pbp.gameDate;
    }
    const gameDate = job.date || (pbp && pbp.gameDate) || (baseline && baseline.date);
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
      force: force
    });
    const label = (job.schedule ? job.schedule.away + " @ " + job.schedule.home : id) + " " + (gameDate || "");
    console.log(label + " · state " + ((score && score.gameState) || "?") + " · " + decision.action + " — " + decision.reason);

    if (!write) continue;
    if (decision.action === "wait" || decision.action === "done") continue;

    const sched = job.schedule;
    if (decision.action === "missed-baseline") {
      writeStatus({
        gameId: id,
        scheduleId: sched && sched.id || null,
        date: gameDate,
        away: (sched && sched.away) || (baseline && baseline.away) || null,
        home: (sched && sched.home) || (baseline && baseline.home) || null,
        role: sched && sched.role || null,
        status: "missed-baseline",
        sample: false,
        baselineLate: false,
        message: "The game-night baseline was missed, so overnight changes cannot be compared.",
        counts: null,
        headline: ""
      });
      wrote = true;
      console.log("Recorded missed baseline for " + id);
      continue;
    }

    await loadPbp();
    const norm = Audit.normalizeGame(pbp);
    const phase = Audit.phaseFor(norm.date, now);
    const late = phase !== "night";

    if (decision.action === "baseline" || (decision.action === "sample" && !baseline)) {
      const doc = snapshotDoc(norm, "baseline", {
        late: late,
        source: "https://api-web.nhle.com/v1/gamecenter/" + id + "/play-by-play"
      });
      writeJson(path.join(gameDir(id), "baseline.json"), doc);
      wrote = true;
      console.log("Wrote baseline · " + doc.eventCount + " events · " + doc.capturedAtET + (doc.late ? " (after the 6:00 AM ET window)" : ""));
      if (decision.action === "baseline") {
        writeStatus({
          gameId: id,
          scheduleId: sched && sched.id || null,
          date: norm.date,
          away: norm.away,
          home: norm.home,
          role: sched && sched.role || null,
          status: "baseline",
          sample: false,
          baselineLate: !!doc.late,
          baselineAt: doc.capturedAt,
          baselineAtET: doc.capturedAtET,
          counts: null,
          headline: "",
          message: doc.late
            ? "The game-night run never saved a baseline. This copy was taken " + doc.capturedAtET + ", after 6:00 AM ET, so it is not a pre-review snapshot and there is no overnight diff."
            : "Baseline saved " + doc.capturedAtET + ". The morning diff is taken around 6–7 AM ET."
        });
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
      writeJson(path.join(gameDir(id), "morning.json"), morningDoc);
      wrote = true;
      const diff = diffDoc(baseNow, morningDoc, sched);
      writeJson(path.join(gameDir(id), "diff.json"), diff);
      const status = decision.action === "sample" ? "sample" : "ready";
      writeStatus({
        gameId: id,
        scheduleId: sched && sched.id || null,
        date: norm.date,
        away: norm.away,
        home: norm.home,
        role: sched && sched.role || null,
        status: status,
        sample: diff.sample,
        baselineLate: !!(baseNow && baseNow.late),
        baselineAt: baseNow && baseNow.capturedAt,
        baselineAtET: baseNow && baseNow.capturedAtET,
        morningAt: morningDoc.capturedAt,
        morningAtET: morningDoc.capturedAtET,
        counts: diff.counts,
        headline: diff.headline,
        message: diff.sample
          ? "Sample diff for " + norm.away + " @ " + norm.home + ". The baseline is the live public feed. The morning side is a few edited events, not an NHL review."
          : ""
      });
      console.log("Wrote " + status + " diff · removed " + diff.counts.removed + " · added " + diff.counts.added + " · changed " + diff.counts.changed);
      if (diff.headline) console.log("Top: " + diff.headline);
    }
  }

  if (write && wrote) {
    const index = rebuildIndex();
    console.log("Index has " + index.games.length + " game(s).");
  }
}

main().catch(err => {
  console.error(err && err.stack || err);
  process.exit(1);
});
