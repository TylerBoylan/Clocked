import { backupToRecords } from "./backup.mjs";
import { COUNT_SQL, SELECT_SQL, UPSERT_SQL } from "./sync-sql.mjs";
import { sql } from "./db";

const COLLECTIONS = new Set(["shifts", "pays", "set", "calls", "imported", "audit_seen"]);

export type SyncRecord = {
  collection: string;
  id: string;
  gameId?: string;
  body: Record<string, unknown>;
  updatedAt: string;
  deleted: boolean;
};

type StoredRow = {
  collection: string;
  record_id: string;
  body: unknown;
  updated_at: Date | string;
  deleted: boolean;
};

function asObject(body: unknown): Record<string, unknown> {
  if (typeof body === "string") {
    try {
      const parsed = JSON.parse(body) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  return {};
}

function iso(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString();
}

export function normalizeRecord(input: unknown): SyncRecord | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  if (typeof raw.collection !== "string" || !COLLECTIONS.has(raw.collection)) return null;
  if (typeof raw.id !== "string" || raw.id.length < 1 || raw.id.length > 200 || /[\u0000-\u001f]/.test(raw.id)) return null;
  if (typeof raw.updatedAt !== "string" || !Number.isFinite(Date.parse(raw.updatedAt))) return null;
  const deleted = raw.deleted === true;
  let body: Record<string, unknown> = {};
  if (!deleted) {
    if (!raw.body || typeof raw.body !== "object" || Array.isArray(raw.body)) return null;
    body = raw.body as Record<string, unknown>;
  }
  let gameId: string | undefined;
  if (raw.collection === "calls" && !deleted) {
    if (typeof raw.gameId !== "string" || raw.gameId.length < 1 || raw.gameId.length > 200) return null;
    gameId = raw.gameId;
    body = { gameId, call: body };
  }
  if (JSON.stringify(body).length > 100_000) return null;
  return {
    collection: raw.collection,
    id: raw.id,
    gameId,
    body,
    updatedAt: new Date(raw.updatedAt).toISOString(),
    deleted,
  };
}

function toClient(row: StoredRow): SyncRecord {
  const body = asObject(row.body);
  if (row.collection === "calls" && body.call && typeof body.call === "object" && !Array.isArray(body.call)) {
    const gameId = typeof body.gameId === "string" ? body.gameId : undefined;
    return {
      collection: "calls",
      id: row.record_id,
      gameId,
      body: body.call as Record<string, unknown>,
      updatedAt: iso(row.updated_at),
      deleted: row.deleted === true,
    };
  }
  return {
    collection: row.collection,
    id: row.record_id,
    body,
    updatedAt: iso(row.updated_at),
    deleted: row.deleted === true,
  };
}

export async function importBackupOnce(owner: string, backup: unknown): Promise<
  { ok: true; records: SyncRecord[] } | { ok: false; error: "bad_backup" | "already_imported" }
> {
  const built = backupToRecords(backup);
  if (!built) return { ok: false, error: "bad_backup" };
  const existing = await sql<{ n: number }>(COUNT_SQL, [owner]);
  if ((existing[0]?.n ?? 0) > 0) return { ok: false, error: "already_imported" };
  for (const record of built.records) {
    await sql(UPSERT_SQL, [
      owner,
      record.collection,
      record.id,
      JSON.stringify(record.body),
      record.updatedAt,
      false,
    ]);
  }
  const rows = await sql<StoredRow>(SELECT_SQL, [owner]);
  return { ok: true, records: rows.map(toClient) };
}

export async function mergeForOwner(owner: string, incoming: SyncRecord[]): Promise<SyncRecord[]> {
  for (const record of incoming) {
    await sql(UPSERT_SQL, [
      owner,
      record.collection,
      record.id,
      JSON.stringify(record.body),
      record.updatedAt,
      record.deleted,
    ]);
  }
  const rows = await sql<StoredRow>(SELECT_SQL, [owner]);
  return rows.map(toClient);
}
