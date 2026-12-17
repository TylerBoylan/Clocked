#!/usr/bin/env node
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function source(file) {
  const html = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const start = html.indexOf('const AUDIT_ORIGIN="https://clocked-overnight-audits.tylerboylan.workers.dev";');
  const end = html.indexOf("function ensureDiff");
  assert.ok(start > 0 && end > start, file);
  return html.slice(start, end);
}

function load(fetchImpl) {
  const context = { fetch: fetchImpl };
  vm.createContext(context);
  vm.runInContext(source("gigs/index.html") + "\nthis.fetchAudit = fetchAudit;", context);
  return context.fetchAudit;
}

let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log("ok  " + name);
  } catch (e) {
    failed++;
    console.error("FAIL " + name + "\n" + (e && e.stack || e));
  }
}

(async () => {
  await test("both Overnight pages share the worker-first audit fetch", () => {
    assert.strictEqual(source("gigs/index.html"), source("apps/clocked/ui/index.html"));
  });

  await test("a live worker response is used and the relative file is not read", async () => {
    const calls = [];
    const fetchAudit = load(async (url) => {
      calls.push(String(url));
      assert.ok(String(url).startsWith("https://clocked-overnight-audits.tylerboylan.workers.dev/audits/index.json?t="));
      return { ok: true, json: async () => ({ from: "worker" }) };
    });
    assert.deepStrictEqual(await fetchAudit("index.json"), { from: "worker" });
    assert.strictEqual(calls.length, 1);
  });

  await test("an unreachable worker falls back to relative audits", async () => {
    const calls = [];
    const fetchAudit = load(async (url) => {
      calls.push(String(url));
      if (String(url).includes("workers.dev")) throw new TypeError("offline");
      return { ok: true, json: async () => ({ from: "local" }) };
    });
    assert.deepStrictEqual(await fetchAudit("config.json"), { from: "local" });
    assert.strictEqual(calls.length, 2);
    assert.match(calls[1], /^audits\/config\.json\?t=\d+$/);
  });

  await test("an HTTP error from the worker is not replaced with a stale local file", async () => {
    const calls = [];
    const fetchAudit = load(async (url) => {
      calls.push(String(url));
      return { ok: false, status: 404, json: async () => ({}) };
    });
    await assert.rejects(fetchAudit("1/diff.json"), (err) => err === 0);
    assert.strictEqual(calls.length, 1);
  });

  if (failed) {
    console.error(failed + " failed");
    process.exit(1);
  }
  console.log("all passed");
})();
