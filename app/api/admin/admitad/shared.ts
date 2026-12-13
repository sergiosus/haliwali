import { NextResponse } from "next/server";
import { denyIfMutationOriginForbidden } from "../../../lib/serverCsrf";
import { getAdminPrivilegedFailure, restDenyPrivilegedAdminResponse } from "../../../lib/serverAdminSession";
import { getUserIdFromSessionCookie } from "../../../lib/serverSession";

/** Full guard for POST handlers: CSRF origin check needs the real request. */
export async function admitadPostGuard(
  req: Request,
): Promise<{ ok: true; adminUserId: string } | { ok: false; response: NextResponse }> {
  const csrf = denyIfMutationOriginForbidden(req);
  if (csrf) return { ok: false, response: csrf };
  const deny = restDenyPrivilegedAdminResponse(await getAdminPrivilegedFailure());
  if (deny) return { ok: false, response: deny };
  const adminUserId = ((await getUserIdFromSessionCookie()) ?? "").trim() || "admin";
  return { ok: true, adminUserId };
}

export async function admitadGetGuard(): Promise<
  { ok: true } | { ok: false; response: NextResponse }
> {
  const deny = restDenyPrivilegedAdminResponse(await getAdminPrivilegedFailure());
  if (deny) return { ok: false, response: deny };
  return { ok: true };
}
