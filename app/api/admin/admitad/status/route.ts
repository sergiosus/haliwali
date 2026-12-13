import { NextResponse } from "next/server";
import { admitadGetGuard } from "../shared";
import { getAdmitadStatus } from "../../../../lib/serverAdmitad";

export const runtime = "nodejs";

export async function GET() {
  const guard = await admitadGetGuard();
  if (!guard.ok) return guard.response;
  try {
    const status = await getAdmitadStatus();
    return NextResponse.json(status);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "ADMITAD_STATUS_FAILED" },
      { status: 500 },
    );
  }
}
