import { requireIdentity } from "../../../../cursor/identity";
import { mergeForOwner, normalizeRecord, type SyncRecord } from "../../../lib/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const PRIVATE = { "content-type": "application/json", "cache-control": "private, no-store" };

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: PRIVATE });
}

// Sec-Fetch-Site is sent by current browsers. Do not compare Origin to Host:
// on the published host those headers are the platform address, not the public origin.
function allowsWrite(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site === "same-origin" || site === "none") return true;
  if (site != null && site !== "") return false;
  const origin = request.headers.get("origin");
  return origin != null && origin !== "" && origin !== "null";
}

async function sync(request: Request, incoming: Array<SyncRecord | null>) {
  const identity = await requireIdentity(request);
  if (identity instanceof Response) return identity;
  if (identity.kind !== "person") return json({ error: "unauthorized" }, 401);
  const records: SyncRecord[] = [];
  for (const record of incoming) {
    if (!record) return json({ error: "bad record" }, 400);
    records.push(record);
  }
  // Preview and production hosts share a database. Keep their rows apart.
  const owner = (identity.stage === "preview" ? "preview" : "production") + ":" + identity.sub;
  const merged = await mergeForOwner(owner, records);
  return json({ records: merged });
}

export async function GET(request: Request) {
  return sync(request, []);
}

export async function POST(request: Request) {
  if (!allowsWrite(request)) return json({ error: "forbidden" }, 403);
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.includes("application/json")) return json({ error: "bad content type" }, 415);
  const raw = await request.text();
  if (raw.length > 1_500_000) return json({ error: "too large" }, 413);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return json({ error: "bad json" }, 400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json({ error: "bad json" }, 400);
  const list = (parsed as { records?: unknown }).records;
  if (!Array.isArray(list)) return json({ error: "bad json" }, 400);
  if (list.length > 2000) return json({ error: "too large" }, 413);
  return sync(request, list.map((item) => normalizeRecord(item)));
}
