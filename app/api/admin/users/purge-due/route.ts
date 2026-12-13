import path from "node:path";
import { NextResponse } from "next/server";
import { getAdminPrivilegedFailure, restDenyPrivilegedAdminResponse } from "../../../../lib/serverAdminSession";
import { denyIfMutationOriginForbidden } from "../../../../lib/serverCsrf";
import { getUserIdFromSessionCookie } from "../../../../lib/serverSession";
import { listSoftDeletedUsersDueForPurge, purgeSoftDeletedUser } from "../../../../lib/serverUserSoftDelete";

export const runtime = "nodejs";

const USERS_PATH = path.join(process.cwd(), ".data", "verified-users.json");

/**
 * Runs the soft-delete retention purge for all users whose `purge_after`
 * deadline has passed. This is the in-app trigger for the 10-day retention
 * policy (previously only reachable via the external script).
 */
export async function POST(req: Request) {
  const csrf = denyIfMutationOriginForbidden(req);
  if (csrf) return csrf;

  const deny = restDenyPrivilegedAdminResponse(await getAdminPrivilegedFailure());
  if (deny) return deny;

  const due = await listSoftDeletedUsersDueForPurge();
  const adminUserId = ((await getUserIdFromSessionCookie()) ?? "").trim() || "system";

  let purged = 0;
  let failed = 0;
  for (const userId of due) {
    try {
      const result = await purgeSoftDeletedUser({
        usersPath: USERS_PATH,
        targetUserId: userId,
        adminUserId,
        reason: "retention_purge_due",
      });
      if (result === "ok") purged += 1;
      else failed += 1;
    } catch {
      failed += 1;
    }
  }

  return NextResponse.json({ ok: true, due: due.length, purged, failed });
}
