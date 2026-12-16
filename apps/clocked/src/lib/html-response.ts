import { readFile } from "node:fs/promises";
import path from "node:path";

export async function htmlResponse(): Promise<Response> {
  const html = await readFile(path.join(process.cwd(), "ui", "index.html"));
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
