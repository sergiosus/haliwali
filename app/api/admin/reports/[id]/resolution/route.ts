import { NextResponse } from "next/server";
import { getAdminPrivilegedFailure, restDenyPrivilegedAdminResponse } from "../../../../../lib/serverAdminSession";
import { denyIfMutationOriginForbidden } from "../../../../../lib/serverCsrf";
import { setReportResolution } from "../../../../../lib/serverTrustStore";

export const runtime = "nodejs";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const csrf = denyIfMutationOriginForbidden(req);
  if (csrf) return csrf;

  const deny = restDenyPrivilegedAdminResponse(await getAdminPrivilegedFailure());
  if (deny) return deny;

  const { id: raw } = await ctx.params;
  const id = decodeURIComponent(raw ?? "").trim();
  const body = (await req.json().catch(() => ({}))) as { resolution?: string };
  const resolution = body.resolution === "reviewed" || body.resolution === "resolved" ? body.resolution : "";
  if (!id || !resolution) return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });

  const ok = await setReportResolution(id, resolution);
  if (!ok) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
