import { NextResponse } from "next/server";
import { normalizeCatalogReportStatus } from "../../../../../lib/catalogTypes";
import { deleteCatalogReportAdmin, updateCatalogReportStatusAdmin } from "../../../../../lib/serverCatalogStore";
import { getAdminPrivilegedFailure, restDenyPrivilegedAdminResponse } from "../../../../../lib/serverAdminSession";
import { denyIfMutationOriginForbidden } from "../../../../../lib/serverCsrf";

export const runtime = "nodejs";

function parseReportId(raw: string): number | null {
  const id = Number(decodeURIComponent(raw ?? "").trim());
  return Number.isFinite(id) && id > 0 ? id : null;
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const csrf = denyIfMutationOriginForbidden(req);
  if (csrf) return csrf;

  const deny = restDenyPrivilegedAdminResponse(await getAdminPrivilegedFailure());
  if (deny) return deny;

  const { id: raw } = await ctx.params;
  const id = parseReportId(raw ?? "");
  if (id == null) return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });

  const body = (await req.json().catch(() => ({}))) as { status?: unknown };
  const status = normalizeCatalogReportStatus(body.status);
  if (!status) return NextResponse.json({ error: "BAD_STATUS" }, { status: 400 });

  const ok = await updateCatalogReportStatusAdmin(id, status);
  if (!ok) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  return NextResponse.json({ ok: true, status });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const csrf = denyIfMutationOriginForbidden(req);
  if (csrf) return csrf;

  const deny = restDenyPrivilegedAdminResponse(await getAdminPrivilegedFailure());
  if (deny) return deny;

  const { id: raw } = await ctx.params;
  const id = parseReportId(raw ?? "");
  if (id == null) return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });

  const ok = await deleteCatalogReportAdmin(id);
  if (!ok) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
