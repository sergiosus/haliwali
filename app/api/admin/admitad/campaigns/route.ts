import { NextResponse } from "next/server";
import { listAdmitadCampaigns } from "../../../../lib/serverAdmitad";
import { admitadGetGuard } from "../shared";

export const runtime = "nodejs";

export async function GET() {
  const guard = await admitadGetGuard();
  if (!guard.ok) return guard.response;
  try {
    const campaigns = await listAdmitadCampaigns();
    return NextResponse.json({ campaigns });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "ADMITAD_CAMPAIGNS_FAILED" },
      { status: 500 },
    );
  }
}
