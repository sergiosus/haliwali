import { NextResponse } from "next/server";
import { adminPrivilegesActive } from "../../../lib/serverAdminSession";
import { getUserIdFromSessionCookie } from "../../../lib/serverSession";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Whether the current session has privileged admin rights (for UI affordances). */
export async function GET() {
  const userId = ((await getUserIdFromSessionCookie()) ?? "").trim();
  const privileged = await adminPrivilegesActive();
  const res = NextResponse.json({
    ok: true,
    privileged,
    signedIn: Boolean(userId),
  });
  res.headers.set("Cache-Control", "no-store, max-age=0");
  return res;
}
