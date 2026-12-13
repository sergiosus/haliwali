import { NextResponse } from "next/server";
import { getPool, usesPostgres } from "../../lib/pgPool";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Liveness/readiness probe for the VPS process manager and uptime checks.
 * Always returns 200 for liveness; `db` reports PostgreSQL reachability so
 * orchestrators can distinguish app-up vs db-down without failing the probe.
 */
export async function GET() {
  let db: "disabled" | "up" | "down" = "disabled";
  if (usesPostgres()) {
    try {
      await getPool().query("SELECT 1");
      db = "up";
    } catch {
      db = "down";
    }
  }
  return NextResponse.json(
    { ok: true, db, ts: Date.now() },
    { headers: { "Cache-Control": "no-store" } },
  );
}
