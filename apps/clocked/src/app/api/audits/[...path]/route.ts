import { readFile } from "node:fs/promises";
import path from "node:path";

export const dynamic = "force-dynamic";

const SAFE = /^(?:index|config)\.json$|^\d+\/(?:diff|baseline|morning|status)\.json$/;
const UPSTREAM = process.env.CLOCKED_AUDITS_UPSTREAM || "https://clocked-overnight-audits.tylerboylan.workers.dev/audits";

function upstreamUrl(rel: string): string {
  return UPSTREAM.replace(/\/+$/, "") + "/" + rel;
}

function safeRelative(parts: string[]): string | null {
  if (parts.length === 0 || parts.some((part) => part === "" || part === "." || part === ".." || part.includes("\\"))) {
    return null;
  }
  const rel = parts.join("/");
  return SAFE.test(rel) ? rel : null;
}

export async function GET(_request: Request, context: { params: Promise<{ path: string[] }> }) {
  const { path: parts } = await context.params;
  const rel = safeRelative(parts);
  if (!rel) return new Response("Not found", { status: 404 });
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
  try {
    const upstream = await fetch(upstreamUrl(rel), { cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(8000) });
    if (upstream.status === 200) {
      return new Response(await upstream.arrayBuffer(), { headers });
    }
  } catch {
    // The bundled snapshot still renders the Overnight tab when the live audit worker is unreachable.
  }
  const root = path.resolve(process.cwd(), "fallback", "audits");
  const file = path.resolve(root, ...parts);
  if (file !== root && !file.startsWith(root + path.sep)) return new Response("Not found", { status: 404 });
  try {
    return new Response(await readFile(file), { headers });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
