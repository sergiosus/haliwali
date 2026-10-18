import { NextResponse } from "next/server";
import { getPlatformModeSnapshot } from "../../lib/platformMode";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public read-only flags for UI (enforcement is always server-side). */
export async function GET() {
  const mode = getPlatformModeSnapshot();
  const res = NextResponse.json({ ok: true, ...mode });
  res.headers.set("Cache-Control", "no-store, max-age=0");
  return res;
}
