import { requireIdentity } from "../../../../cursor/identity";
import { importBackupOnce } from "../../../lib/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const PRIVATE = { "content-type": "application/json", "cache-control": "private, no-store" };

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: PRIVATE });
}

function allowsWrite(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site === "same-origin" || site === "none") return true;
  if (site != null && site !== "") return false;
  const origin = request.headers.get("origin");
  return origin != null && origin !== "" && origin !== "null";
}

export async function POST(request: Request) {
  if (!allowsWrite(request)) return json({ error: "forbidden" }, 403);
  const identity = await requireIdentity(request);
  if (identity instanceof Response) return identity;
  if (identity.kind !== "person") return json({ error: "unauthorized" }, 401);
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.includes("application/json")) return json({ error: "bad content type" }, 415);
  const raw = await request.text();
  if (raw.length > 1_500_000) return json({ error: "too large" }, 413);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return json({ error: "bad_backup" }, 400);
  }
  const owner = (identity.stage === "preview" ? "preview" : "production") + ":" + identity.sub;
  const result = await importBackupOnce(owner, parsed);
  if (!result.ok) {
    const status = result.error === "already_imported" ? 409 : 400;
    return json({ error: result.error }, status);
  }
  return json({ records: result.records });
}
