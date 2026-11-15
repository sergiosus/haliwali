import { isDebugAuthServer } from "./debugAuth";
import { usesPostgres } from "./pgPool";
import { isPublicLoginEnabled } from "./platformMode";
import { pgFetchUserAdminPrivileges, type PgUserAdminRow } from "./serverUsersPg";

/**
 * Single source of truth for "is this user an administrator".
 *
 * Admin identity = `HALIWALI_ADMIN_USER_IDS` allowlist OR PostgreSQL
 * `users.is_admin` / legacy `users.role = 'admin'`. This module intentionally
 * does NOT import serverSession/serverAdminSession so it can be used from
 * session resolution without circular imports.
 */

function devAdminLog(event: string, payload: Record<string, unknown>) {
  if (!isDebugAuthServer()) return;
  console.log(event, payload);
}

export function parseHalwaliAdminUserAllowlist(): { active: boolean; ids: Set<string> } {
  const raw = (process.env.HALIWALI_ADMIN_USER_IDS ?? "").trim();
  if (!raw) return { active: false, ids: new Set<string>() };
  const ids = new Set(
    raw
      .split(/[\s,]+/)
      .map((x) => x.trim())
      .filter(Boolean),
  );
  return { active: true, ids };
}

/** Unified admin marker: PostgreSQL `is_admin` OR legacy `role = 'admin'` (allowlist is handled separately). */
export function computeUserIsAdmin(user: Partial<PgUserAdminRow> | null | undefined): boolean {
  const isAdmin = user?.is_admin === true;
  const role = typeof user?.role === "string" ? user.role.trim() : "";
  return isAdmin || role === "admin";
}

/** Whether the given user id carries admin privileges (allowlist or DB flags). */
export async function userSessionGrantsAdminPrivileges(uid: string): Promise<boolean> {
  const trimmed = (uid ?? "").trim();
  if (!trimmed) return false;

  const { active, ids } = parseHalwaliAdminUserAllowlist();
  const allowlistConfigured = active && ids.size > 0;
  if (allowlistConfigured && ids.has(trimmed)) {
    if (isDebugAuthServer()) {
      devAdminLog("ADMIN CHECK", { privileged: true, via: "HALIWALI_ADMIN_USER_IDS" });
    }
    return true;
  }

  if (!usesPostgres()) {
    if (isDebugAuthServer()) {
      devAdminLog("ADMIN CHECK", { privileged: false, via: "non-postgres-no-db-flags" });
    }
    return false;
  }

  const row = await pgFetchUserAdminPrivileges(trimmed);
  const isAdmin = computeUserIsAdmin(row);
  if (isDebugAuthServer()) {
    if (row) {
      devAdminLog("ADMIN CHECK", { privileged: isAdmin, via: "postgres", hasDbRow: true });
    } else {
      devAdminLog("ADMIN CHECK", { privileged: false, via: "postgres", note: "no_pg_row" });
    }
  }
  return isAdmin;
}

/**
 * Login/session policy: when public login is disabled (admin-only mode), only
 * administrator accounts may authenticate or use an existing session.
 * Public browsing is unaffected — this only gates authenticated identity.
 */
export async function userLoginAllowed(userId: string): Promise<boolean> {
  if (isPublicLoginEnabled()) return true;
  return userSessionGrantsAdminPrivileges(userId);
}
