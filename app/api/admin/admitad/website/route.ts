import { NextResponse } from "next/server";
import { appendAdminAuditLog } from "../../../../lib/serverAdminAuditLog";
import { selectAdmitadWebsite } from "../../../../lib/serverAdmitad";
import { admitadPostGuard } from "../shared";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const guard = await admitadPostGuard(req);
  if (!guard.ok) return guard.response;
  const body = (await req.json().catch(() => ({}))) as { websiteId?: unknown };
  const websiteId = Number(body.websiteId);
  if (!Number.isFinite(websiteId) || websiteId <= 0) {
    return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });
  }
  try {
    const { website } = await selectAdmitadWebsite(websiteId, guard.adminUserId);
    await appendAdminAuditLog({
      adminUserId: guard.adminUserId,
      targetUserId: "admitad",
      action: "admitad_website_selected",
      reason: `website_id=${website.id} ${website.name}`.slice(0, 500),
    });
    return NextResponse.json({ ok: true, website });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "ADMITAD_WEBSITE_SELECT_FAILED" },
      { status: 502 },
    );
  }
}
