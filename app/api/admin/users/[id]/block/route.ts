import { NextResponse } from "next/server";
import { appendAdminAuditLog } from "../../../../../lib/serverAdminAuditLog";
import { getAdminPrivilegedFailure, restDenyPrivilegedAdminResponse } from "../../../../../lib/serverAdminSession";
import { denyIfMutationOriginForbidden } from "../../../../../lib/serverCsrf";
import { setUserModerationBlocked } from "../../../../../lib/serverModerationBlockedStore";
import { getUserIdFromSessionCookie } from "../../../../../lib/serverSession";

export const runtime = "nodejs";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const csrf = denyIfMutationOriginForbidden(req);
  if (csrf) return csrf;

  const deny = restDenyPrivilegedAdminResponse(await getAdminPrivilegedFailure());
  if (deny) return deny;

  const { id: raw } = await ctx.params;
  const id = decodeURIComponent(raw ?? "").trim();
  if (!id) return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });

  const body = (await req.json().catch(() => ({}))) as { reason?: unknown };
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
  const adminUserId = ((await getUserIdFromSessionCookie()) ?? "").trim() || "admin";

  await setUserModerationBlocked(id, true, { reason, blockedBy: adminUserId });
  await appendAdminAuditLog({
    adminUserId,
    targetUserId: id,
    action: "user_blocked",
    ...(reason ? { reason } : {}),
  });
  return NextResponse.json({ ok: true });
}
