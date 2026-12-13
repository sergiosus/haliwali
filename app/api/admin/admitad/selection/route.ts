import { NextResponse } from "next/server";
import { appendAdminAuditLog } from "../../../../lib/serverAdminAuditLog";
import { admitadRateLimitOk, setAdmitadCampaignSelection } from "../../../../lib/serverAdmitad";
import { admitadPostGuard } from "../shared";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const guard = await admitadPostGuard(req);
  if (!guard.ok) return guard.response;
  if (!(await admitadRateLimitOk())) {
    return NextResponse.json({ error: "RATE_LIMITED" }, { status: 429 });
  }
  const body = (await req.json().catch(() => ({}))) as {
    admitadCampaignId?: unknown;
    enabled?: unknown;
    notes?: unknown;
  };
  const admitadCampaignId = Number(body.admitadCampaignId);
  if (!Number.isFinite(admitadCampaignId) || admitadCampaignId <= 0 || typeof body.enabled !== "boolean") {
    return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });
  }
  const notes = typeof body.notes === "string" ? body.notes : "";
  try {
    await setAdmitadCampaignSelection(admitadCampaignId, body.enabled, guard.adminUserId, notes);
    await appendAdminAuditLog({
      adminUserId: guard.adminUserId,
      targetUserId: "admitad",
      action: "admitad_campaign_selection_changed",
      reason: `campaign=${admitadCampaignId} enabled=${body.enabled}`,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "ADMITAD_SELECTION_FAILED" },
      { status: 500 },
    );
  }
}
