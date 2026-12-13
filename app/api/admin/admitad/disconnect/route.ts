import { NextResponse } from "next/server";
import { appendAdminAuditLog } from "../../../../lib/serverAdminAuditLog";
import { disconnectAdmitad } from "../../../../lib/serverAdmitad";
import { admitadPostGuard } from "../shared";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const guard = await admitadPostGuard(req);
  if (!guard.ok) return guard.response;
  try {
    await disconnectAdmitad();
    await appendAdminAuditLog({
      adminUserId: guard.adminUserId,
      targetUserId: "admitad",
      action: "admitad_disconnected",
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "ADMITAD_DISCONNECT_FAILED" },
      { status: 500 },
    );
  }
}
