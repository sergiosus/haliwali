import path from "node:path";
import { NextResponse } from "next/server";
import { appendAdminAuditLog } from "../../../../../lib/serverAdminAuditLog";
import { immediateAccountDeletion } from "../../../../../lib/serverAccountDeletion";
import { getAdminPrivilegedFailure, restDenyPrivilegedAdminResponse } from "../../../../../lib/serverAdminSession";
import { denyIfMutationOriginForbidden } from "../../../../../lib/serverCsrf";
import { setUserModerationBlocked } from "../../../../../lib/serverModerationBlockedStore";
import { getUserIdFromSessionCookie } from "../../../../../lib/serverSession";
import { isLastActivePrivilegedAdmin } from "../../../../../lib/serverUserSoftDelete";

export const runtime = "nodejs";

const USERS_PATH = path.join(process.cwd(), ".data", "verified-users.json");

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const csrf = denyIfMutationOriginForbidden(req);
  if (csrf) return csrf;

  const deny = restDenyPrivilegedAdminResponse(await getAdminPrivilegedFailure());
  if (deny) return deny;

  const { id: raw } = await ctx.params;
  const id = decodeURIComponent(raw ?? "").trim();
  if (!id) return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });

  const adminUserId = ((await getUserIdFromSessionCookie()) ?? "").trim();

  // Same guards as soft-delete: no self-anonymize, no removing the last admin.
  if (adminUserId && adminUserId === id) {
    return NextResponse.json({ error: "SELF_ANONYMIZE" }, { status: 409 });
  }
  if (await isLastActivePrivilegedAdmin(id, USERS_PATH)) {
    return NextResponse.json({ error: "LAST_ADMIN" }, { status: 409 });
  }

  await setUserModerationBlocked(id, false);
  await immediateAccountDeletion(USERS_PATH, id);
  await appendAdminAuditLog({
    adminUserId: adminUserId || "admin",
    targetUserId: id,
    action: "user_anonymized",
  });
  return NextResponse.json({ ok: true });
}
