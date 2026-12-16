import { htmlResponse } from "../../lib/html-response";

export const dynamic = "force-dynamic";

export function GET() {
  return htmlResponse();
}
