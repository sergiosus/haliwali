import { NextResponse } from "next/server";
import { appendAdminAuditLog } from "../../../../lib/serverAdminAuditLog";
import { admitadRateLimitOk, syncAdmitadCampaigns } from "../../../../lib/serverAdmitad";
import { admitadPostGuard } from "../shared";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const guard = await admitadPostGuard(req);
  if (!guard.ok) return guard.response;
  if (!(await admitadRateLimitOk())) {
    return NextResponse.json({ error: "RATE_LIMITED" }, { status: 429 });
  }
  try {
    const result = await syncAdmitadCampaigns();
    await appendAdminAuditLog({
      adminUserId: guard.adminUserId,
      targetUserId: "admitad",
      action: "admitad_campaigns_synced",
      reason: `synced=${result.synced} website_id=${result.websiteId}`,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "ADMITAD_SYNC_FAILED" },
      { status: 502 },
    );
  }
}
