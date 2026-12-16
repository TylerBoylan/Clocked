// Turn a Clocked backup object into sync records. The file is chosen by the signed-in person.
const COLLECTIONS = ["shifts", "pays", "set", "calls", "imported", "audit_seen"];

function isObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function cleanId(value) {
  if (typeof value !== "string") return "";
  const id = value.trim();
  if (id.length < 1 || id.length > 200 || /[\u0000-\u001f]/.test(id)) return "";
  return id;
}

function stampFrom(backup) {
  const last = isObject(backup.gt_set) ? backup.gt_set.lastSync : "";
  if (typeof last === "string" && Number.isFinite(Date.parse(last))) return new Date(last).toISOString();
  return new Date().toISOString();
}

export function backupToRecords(backup) {
  if (!isObject(backup) || backup.app !== "clocked" || !Array.isArray(backup.gt_shifts)) return null;
  if (backup.gt_shifts.length > 2000) return null;
  const updatedAt = stampFrom(backup);
  const records = [];
  const seen = new Set();
  function add(collection, id, body) {
    const key = collection + "\n" + id;
    if (seen.has(key)) return;
    if (JSON.stringify(body).length > 100_000) return;
    seen.add(key);
    records.push({ collection, id, body, updatedAt, deleted: false });
  }
  for (const shift of backup.gt_shifts) {
    if (!isObject(shift)) continue;
    const id = cleanId(shift.id);
    if (!id) continue;
    add("shifts", id, shift);
  }
  if (isObject(backup.gt_pays)) {
    for (const id of Object.keys(backup.gt_pays)) {
      const clean = cleanId(id);
      if (!clean || !isObject(backup.gt_pays[id])) continue;
      add("pays", clean, backup.gt_pays[id]);
    }
  }
  if (isObject(backup.gt_set)) add("set", "settings", backup.gt_set);
  if (isObject(backup.gt_calls)) {
    for (const gameId of Object.keys(backup.gt_calls)) {
      const game = cleanId(gameId);
      const list = backup.gt_calls[gameId];
      if (!game || !Array.isArray(list)) continue;
      for (const call of list) {
        if (!isObject(call)) continue;
        const id = cleanId(call.id);
        if (!id) continue;
        add("calls", id, { gameId: game, call });
      }
    }
  }
  if (Array.isArray(backup.gt_imported)) {
    for (const id of backup.gt_imported) {
      const clean = cleanId(id);
      if (clean) add("imported", clean, {});
    }
  }
  if (isObject(backup.gt_audit_seen)) {
    for (const id of Object.keys(backup.gt_audit_seen)) {
      const clean = cleanId(id);
      if (!clean) continue;
      add("audit_seen", clean, { value: backup.gt_audit_seen[id] });
    }
  }
  if (!records.some((record) => record.collection === "shifts")) return null;
  if (records.length > 5000) return null;
  return { records, collections: COLLECTIONS };
}
