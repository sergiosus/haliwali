import type { UsersDb } from "./serverUsersStore";

/**
 * Login-OTP delivery gate for email identifiers: only deliver a code when the
 * normalized email maps to an existing server user. Callers must still apply
 * anti-enumeration response shaping (identical success payload, no send).
 */
export function otpLoginEmailRegistered(usersDb: UsersDb, normalizedEmail: string): boolean {
  const email = (normalizedEmail ?? "").trim();
  if (!email) return false;
  const userId = (usersDb.emailIndex[email] ?? "").trim();
  return Boolean(userId && usersDb.usersById[userId]);
}
