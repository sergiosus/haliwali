import { NextResponse } from "next/server";
import { appendAdminAuditLog } from "../../../../lib/serverAdminAuditLog";
import { admitadIntegrationConfigured, admitadRateLimitOk, connectAdmitad } from "../../../../lib/serverAdmitad";
import { admitadPostGuard } from "../shared";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const guard = await admitadPostGuard(req);
  if (!guard.ok) return guard.response;
  if (!(await admitadRateLimitOk())) {
    return NextResponse.json({ error: "RATE_LIMITED" }, { status: 429 });
  }
  if (!admitadIntegrationConfigured()) {
    return NextResponse.json(
      { error: "ADMITAD_NOT_CONFIGURED", detail: "Set ADMITAD_CLIENT_ID, ADMITAD_CLIENT_SECRET and ADMITAD_TOKEN_ENCRYPTION_KEY on the server." },
      { status: 400 },
    );
  }
  try {
    const { websites } = await connectAdmitad(guard.adminUserId);
    await appendAdminAuditLog({
      adminUserId: guard.adminUserId,
      targetUserId: "admitad",
      action: "admitad_connected",
    });
    return NextResponse.json({ ok: true, websites });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "ADMITAD_CONNECT_FAILED" },
      { status: 502 },
    );
  }
}
