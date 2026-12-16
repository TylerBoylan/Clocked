import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { backupToRecords } from "../src/lib/backup.mjs";
import { COUNT_SQL, SELECT_SQL, UPSERT_SQL } from "../src/lib/sync-sql.mjs";

async function fresh() {
  const db = new PGlite();
  await db.exec(await readFile(new URL("../migrations/001_clocked_records.sql", import.meta.url), "utf8"));
  return db;
}

test("schema starts empty", async () => {
  const db = await fresh();
  const { rows } = await db.query(COUNT_SQL, ["production:person"]);
  assert.equal(rows[0].n, 0);
  await db.close();
});

test("backup conversion rejects a file that is not Clocked", () => {
  assert.equal(backupToRecords(null), null);
  assert.equal(backupToRecords({ app: "other", gt_shifts: [] }), null);
  assert.equal(backupToRecords({ app: "clocked", gt_shifts: [] }), null);
});

test("a first import writes records and a second one is refused", async () => {
  const built = backupToRecords({
    app: "clocked",
    gt_shifts: [{ id: "t1", date: "2026-01-02", status: "worked", notes: "sample" }],
    gt_pays: { "2026-01-15": { amount: 1, at: "2026-01-16" } },
    gt_set: { rate: 1, lastSync: "2026-01-02T00:00:00.000Z" },
    gt_calls: { "game-a": [{ id: "c1", note: "sample call" }] },
    gt_imported: ["game-a"],
    gt_audit_seen: { "1": "2026-01-03T00:00:00.000Z" },
  });
  assert.ok(built);
  assert.equal(built.records.length, 6);
  const db = await fresh();
  const owner = "production:person";
  const existing = await db.query(COUNT_SQL, [owner]);
  assert.equal(existing.rows[0].n, 0);
  for (const record of built.records) {
    await db.query(UPSERT_SQL, [owner, record.collection, record.id, JSON.stringify(record.body), record.updatedAt, false]);
  }
  const after = await db.query(SELECT_SQL, [owner]);
  assert.equal(after.rows.length, 6);
  const again = await db.query(COUNT_SQL, [owner]);
  assert.ok(again.rows[0].n > 0);
  await db.query(UPSERT_SQL, [owner, "shifts", "t1", JSON.stringify({ id: "t1", notes: "older" }), "2025-01-01T00:00:00.000Z", false]);
  const kept = (await db.query(SELECT_SQL, [owner])).rows.find((row) => row.collection === "shifts");
  assert.equal(kept.body.notes, "sample");
  await db.close();
});
