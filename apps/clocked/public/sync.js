/* Phone and computer sync for the hosted Clocked copy.
   localStorage stays the offline cache. Each record keeps an updated-at time in gt_sync_meta.
   The server merges last-write-wins. The Clocked screens still read the same gt_ keys. */
(function () {
  var KEYS = ["gt_shifts", "gt_pays", "gt_set", "gt_calls", "gt_imported", "gt_audit_seen"];
  var META_KEY = "gt_sync_meta";
  var FACTORY_AT = "1970-01-01T00:00:00.000Z";
  var orig = localStorage.setItem.bind(localStorage);
  var origGet = localStorage.getItem.bind(localStorage);
  var applying = false;
  var ready = false;
  var timer = 0;
  var pushing = false;
  var again = false;
  var meta = emptyMeta();

  function emptyMeta() {
    return {
      shifts: {}, pays: {}, calls: {}, imported: {}, audit: {},
      tomb: { shifts: {}, pays: {}, calls: {}, imported: {}, audit: {} },
      set: null, acked: false, factory: false
    };
  }
  function loadMeta() {
    var m = parse(origGet(META_KEY));
    if (!m || typeof m !== "object") return emptyMeta();
    var base = emptyMeta();
    ["shifts", "pays", "calls", "imported", "audit"].forEach(function (k) { if (m[k] && typeof m[k] === "object") base[k] = m[k]; });
    if (m.tomb && typeof m.tomb === "object") {
      ["shifts", "pays", "calls", "imported", "audit"].forEach(function (k) { if (m.tomb[k] && typeof m.tomb[k] === "object") base.tomb[k] = m.tomb[k]; });
    }
    base.set = m.set || null;
    base.acked = !!m.acked;
    base.factory = !!m.factory;
    return base;
  }
  function saveMeta() { orig(META_KEY, JSON.stringify(meta)); }
  function parse(raw) { if (raw == null || raw === "") return null; try { return JSON.parse(raw); } catch (e) { return null; } }
  function stable(v) {
    if (v === null || typeof v !== "object") return JSON.stringify(v);
    if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
    return "{" + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ":" + stable(v[k]); }).join(",") + "}";
  }
  function withoutLastSync(set) {
    var o = {};
    Object.keys(set || {}).forEach(function (k) { if (k !== "lastSync") o[k] = set[k]; });
    return o;
  }
  function stamp() { return meta.factory ? FACTORY_AT : new Date().toISOString(); }
  function arm() {
    if (!meta.factory) return;
    meta.factory = false;
    saveMeta();
  }

  function noteShifts() {
    var list = parse(origGet("gt_shifts")) || [];
    var seen = {}, dirty = false, now = stamp();
    list.forEach(function (s) {
      if (!s || !s.id) return;
      var h = stable(s);
      seen[s.id] = 1;
      var prev = meta.shifts[s.id];
      if (!prev || prev.h !== h) { meta.shifts[s.id] = { t: now, h: h }; delete meta.tomb.shifts[s.id]; dirty = true; }
    });
    Object.keys(meta.shifts).forEach(function (id) {
      if (seen[id]) return;
      delete meta.shifts[id];
      meta.tomb.shifts[id] = now;
      dirty = true;
    });
    return dirty;
  }
  function notePays() {
    var pays = parse(origGet("gt_pays")) || {};
    var seen = {}, dirty = false, now = stamp();
    Object.keys(pays).forEach(function (id) {
      var h = stable(pays[id]);
      seen[id] = 1;
      var prev = meta.pays[id];
      if (!prev || prev.h !== h) { meta.pays[id] = { t: now, h: h }; delete meta.tomb.pays[id]; dirty = true; }
    });
    Object.keys(meta.pays).forEach(function (id) {
      if (seen[id]) return;
      delete meta.pays[id];
      meta.tomb.pays[id] = now;
      dirty = true;
    });
    return dirty;
  }
  function noteSet() {
    var body = withoutLastSync(parse(origGet("gt_set")) || {});
    var h = stable(body);
    if (!meta.set || meta.set.h !== h) { meta.set = { t: stamp(), h: h }; return true; }
    return false;
  }
  function noteCalls() {
    var calls = parse(origGet("gt_calls")) || {};
    var seen = {}, dirty = false, now = stamp();
    Object.keys(calls).forEach(function (gameId) {
      (calls[gameId] || []).forEach(function (c) {
        if (!c || !c.id) return;
        var h = stable(c);
        seen[c.id] = 1;
        var prev = meta.calls[c.id];
        if (!prev || prev.h !== h || prev.gameId !== gameId) {
          meta.calls[c.id] = { t: now, h: h, gameId: gameId };
          delete meta.tomb.calls[c.id];
          dirty = true;
        }
      });
    });
    Object.keys(meta.calls).forEach(function (id) {
      if (seen[id]) return;
      delete meta.calls[id];
      meta.tomb.calls[id] = now;
      dirty = true;
    });
    return dirty;
  }
  function noteImported() {
    var ids = parse(origGet("gt_imported")) || [];
    var seen = {}, dirty = false, now = stamp();
    ids.forEach(function (id) {
      if (typeof id !== "string") return;
      seen[id] = 1;
      if (!meta.imported[id]) { meta.imported[id] = { t: now }; delete meta.tomb.imported[id]; dirty = true; }
    });
    Object.keys(meta.imported).forEach(function (id) {
      if (seen[id]) return;
      delete meta.imported[id];
      meta.tomb.imported[id] = now;
      dirty = true;
    });
    return dirty;
  }
  function noteAudit() {
    var audit = parse(origGet("gt_audit_seen")) || {};
    var seen = {}, dirty = false, now = stamp();
    Object.keys(audit).forEach(function (id) {
      var h = stable(audit[id]);
      seen[id] = 1;
      var prev = meta.audit[id];
      if (!prev || prev.h !== h) { meta.audit[id] = { t: now, h: h }; delete meta.tomb.audit[id]; dirty = true; }
    });
    Object.keys(meta.audit).forEach(function (id) {
      if (seen[id]) return;
      delete meta.audit[id];
      meta.tomb.audit[id] = now;
      dirty = true;
    });
    return dirty;
  }
  function noteChange(key) {
    var dirty = false;
    if (key === "gt_shifts") dirty = noteShifts();
    else if (key === "gt_pays") dirty = notePays();
    else if (key === "gt_set") dirty = noteSet();
    else if (key === "gt_calls") dirty = noteCalls();
    else if (key === "gt_imported") dirty = noteImported();
    else if (key === "gt_audit_seen") dirty = noteAudit();
    if (dirty) saveMeta();
    return dirty;
  }

  function collect() {
    var records = [];
    (parse(origGet("gt_shifts")) || []).forEach(function (s) {
      if (!s || !s.id || !meta.shifts[s.id]) return;
      records.push({ collection: "shifts", id: s.id, body: s, updatedAt: meta.shifts[s.id].t, deleted: false });
    });
    Object.keys(meta.tomb.shifts).forEach(function (id) {
      records.push({ collection: "shifts", id: id, body: {}, updatedAt: meta.tomb.shifts[id], deleted: true });
    });
    var pays = parse(origGet("gt_pays")) || {};
    Object.keys(meta.pays).forEach(function (id) {
      if (!Object.prototype.hasOwnProperty.call(pays, id)) return;
      records.push({ collection: "pays", id: id, body: pays[id], updatedAt: meta.pays[id].t, deleted: false });
    });
    Object.keys(meta.tomb.pays).forEach(function (id) {
      records.push({ collection: "pays", id: id, body: {}, updatedAt: meta.tomb.pays[id], deleted: true });
    });
    if (meta.set) {
      records.push({ collection: "set", id: "settings", body: withoutLastSync(parse(origGet("gt_set")) || {}), updatedAt: meta.set.t, deleted: false });
    }
    var calls = parse(origGet("gt_calls")) || {};
    Object.keys(meta.calls).forEach(function (id) {
      var info = meta.calls[id];
      var list = calls[info.gameId] || [];
      var call = null;
      for (var i = 0; i < list.length; i++) if (list[i] && list[i].id === id) call = list[i];
      if (!call) return;
      records.push({ collection: "calls", id: id, gameId: info.gameId, body: call, updatedAt: info.t, deleted: false });
    });
    Object.keys(meta.tomb.calls).forEach(function (id) {
      records.push({ collection: "calls", id: id, body: {}, updatedAt: meta.tomb.calls[id], deleted: true });
    });
    var imported = parse(origGet("gt_imported")) || [];
    Object.keys(meta.imported).forEach(function (id) {
      if (imported.indexOf(id) < 0) return;
      records.push({ collection: "imported", id: id, body: {}, updatedAt: meta.imported[id].t, deleted: false });
    });
    Object.keys(meta.tomb.imported).forEach(function (id) {
      records.push({ collection: "imported", id: id, body: {}, updatedAt: meta.tomb.imported[id], deleted: true });
    });
    var audit = parse(origGet("gt_audit_seen")) || {};
    Object.keys(meta.audit).forEach(function (id) {
      if (!Object.prototype.hasOwnProperty.call(audit, id)) return;
      records.push({ collection: "audit_seen", id: id, body: { value: audit[id] }, updatedAt: meta.audit[id].t, deleted: false });
    });
    Object.keys(meta.tomb.audit).forEach(function (id) {
      records.push({ collection: "audit_seen", id: id, body: {}, updatedAt: meta.tomb.audit[id], deleted: true });
    });
    return records;
  }

  function applySnapshot(data) {
    var records = (data && data.records) || [];
    var next = emptyMeta();
    next.acked = true;
    var shifts = [], pays = {}, calls = {}, imported = [], audit = {}, setBody = null, setTime = null;
    records.forEach(function (r) {
      if (!r || !r.collection || !r.id) return;
      if (r.collection === "shifts") {
        if (r.deleted) next.tomb.shifts[r.id] = r.updatedAt;
        else { shifts.push(r.body); next.shifts[r.id] = { t: r.updatedAt, h: stable(r.body) }; }
      } else if (r.collection === "pays") {
        if (r.deleted) next.tomb.pays[r.id] = r.updatedAt;
        else { pays[r.id] = r.body; next.pays[r.id] = { t: r.updatedAt, h: stable(r.body) }; }
      } else if (r.collection === "set" && !r.deleted) {
        setBody = r.body || {};
        setTime = r.updatedAt;
      } else if (r.collection === "calls") {
        if (r.deleted) next.tomb.calls[r.id] = r.updatedAt;
        else if (r.gameId && r.body) {
          (calls[r.gameId] = calls[r.gameId] || []).push(r.body);
          next.calls[r.id] = { t: r.updatedAt, h: stable(r.body), gameId: r.gameId };
        }
      } else if (r.collection === "imported") {
        if (r.deleted) next.tomb.imported[r.id] = r.updatedAt;
        else { imported.push(r.id); next.imported[r.id] = { t: r.updatedAt }; }
      } else if (r.collection === "audit_seen") {
        if (r.deleted) next.tomb.audit[r.id] = r.updatedAt;
        else {
          audit[r.id] = r.body && r.body.value != null ? r.body.value : "";
          next.audit[r.id] = { t: r.updatedAt, h: stable(audit[r.id]) };
        }
      }
    });
    applying = true;
    try {
      var prevSet = parse(origGet("gt_set"));
      if (setBody) {
        if (prevSet && prevSet.lastSync) setBody = Object.assign({}, setBody, { lastSync: prevSet.lastSync });
        next.set = { t: setTime, h: stable(withoutLastSync(setBody)) };
        orig("gt_set", JSON.stringify(setBody));
      } else orig("gt_set", origGet("gt_set") || "{}");
      shifts.sort(function (a, b) { return String(a.date || "").localeCompare(String(b.date || "")) || String(a.id).localeCompare(String(b.id)); });
      imported.sort();
      orig("gt_shifts", JSON.stringify(shifts));
      orig("gt_pays", JSON.stringify(pays));
      orig("gt_calls", JSON.stringify(calls));
      orig("gt_imported", JSON.stringify(imported));
      orig("gt_audit_seen", JSON.stringify(audit));
      meta = next;
      saveMeta();
    } finally {
      applying = false;
    }
  }

  function post(records) {
  var opts = {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ records: records }),
    cache: "no-store"
  };
  if (typeof AbortSignal !== "undefined" && AbortSignal.timeout) opts.signal = AbortSignal.timeout(8000);
  return fetch("/api/sync", opts).then(function (r) {
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    });
  }

  function runPush() {
    if (pushing) { again = true; return; }
    pushing = true;
    again = false;
    post(collect()).catch(function () {}).then(function () {
      pushing = false;
      if (again) schedulePush();
    });
  }
  function schedulePush() {
    if (!ready || applying || meta.factory) return;
    clearTimeout(timer);
    timer = setTimeout(runPush, 350);
  }

  try { meta = loadMeta(); } catch (e) { meta = emptyMeta(); }
  localStorage.setItem = function (k, v) {
    orig(k, v);
    try {
      if (applying || !ready) return;
      if (KEYS.indexOf(k) === -1) return;
      if (noteChange(k)) schedulePush();
    } catch (e) {}
  };
  document.addEventListener("pointerdown", arm, true);
  document.addEventListener("keydown", arm, true);

  function hasLocalShifts() {
    var list = parse(origGet("gt_shifts"));
    return Array.isArray(list) && list.length > 0;
  }
  function askImport() {
    return new Promise(function (resolve) {
      var wrap = document.createElement("div");
      wrap.id = "clocked-import";
      wrap.style.cssText = "position:fixed;inset:0;z-index:40;background:#000;color:#fff;padding:28px 18px;font-family:-apple-system,BlinkMacSystemFont,system-ui,sans-serif";
      wrap.innerHTML = '<h1 style="font-size:22px;margin:0 0 12px">Clocked</h1>'
        + '<p style="color:#9a9a9a;font-size:15px;line-height:1.4">No shifts are saved for this sign-in yet. Import a Clocked backup JSON from this device. The file is not stored in the app until you pick it.</p>'
        + '<label style="display:block;margin:18px 0 8px;font-size:12px;color:#9a9a9a">Backup JSON</label>'
        + '<input id="clocked-import-file" type="file" accept="application/json,.json" style="color:#fff">'
        + '<button type="button" data-skip style="display:block;margin-top:18px;background:#1a1a1a;color:#fff;border:0;border-radius:12px;min-height:46px;padding:0 14px;font:inherit;font-weight:600">Start empty</button>'
        + '<p data-err style="color:#f0c;min-height:1.2em;font-size:14px"></p>';
      document.body.appendChild(wrap);
      var file = wrap.querySelector("#clocked-import-file");
      var err = wrap.querySelector("[data-err]");
      wrap.querySelector("[data-skip]").onclick = function () { wrap.remove(); resolve(null); };
      file.onchange = function () {
        var chosen = file.files && file.files[0];
        if (!chosen) return;
        err.textContent = "";
        chosen.text().then(function (text) {
          return fetch("/api/import", {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: text,
            cache: "no-store"
          });
        }).then(function (r) {
          if (r.status === 409) throw new Error("This sign-in already has shifts.");
          if (!r.ok) throw new Error("That file is not a Clocked backup.");
          return r.json();
        }).then(function (data) {
          wrap.remove();
          resolve(data);
        }).catch(function (e) {
          err.textContent = (e && e.message) || "Import failed.";
        });
      };
    });
  }

  window.clockedPrepare = function () {
    return post(collect()).then(function (data) {
      var records = (data && data.records) || [];
      if (!records.length && !hasLocalShifts()) {
        return askImport().then(function (imported) {
          if (imported) applySnapshot(imported);
          ready = true;
        });
      }
      applySnapshot(data);
      ready = true;
    }).catch(function () {
      if (!meta.acked) { meta.factory = true; try { saveMeta(); } catch (e) {} }
      ready = true;
    });
  };
})();
