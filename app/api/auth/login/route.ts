import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import path from "node:path";
import { mkdir } from "node:fs/promises";
import { finalizePendingDeletionIfDue } from "../../../lib/serverAccountDeletion";
import { normalizeEmail, normalizePhone } from "../../../lib/identity";
import { readUsersDb, touchUserLastSeen } from "../../../lib/serverUsersStore";
import { createUserSession, setUserSessionCookie } from "../../../lib/serverSession";
import { userLoginAllowed } from "../../../lib/serverAdminIdentity";
import { denyIfMutationOriginForbidden } from "../../../lib/serverCsrf";
import { isUserLoginDenied } from "../../../lib/serverUserSoftDelete";
import { toUserPublicDTO } from "../../../lib/dto";
import {
  checkIdentifierRateLimit,
  checkIpRateLimit,
  extractIp,
  logSuspicious,
} from "../../../lib/serverAbuse";

const DATA_DIR = path.join(process.cwd(), ".data");
const USERS_PATH = path.join(DATA_DIR, "verified-users.json");
const LOGIN_IP_RATE_PATH = path.join(DATA_DIR, "login-ip-rate.json");
const ABUSE_LOG_PATH = path.join(DATA_DIR, "suspicious-activity.log.jsonl");

const RATE_WINDOW_MS = 10 * 60 * 1000;
const IP_RATE_LIMIT = 20;
const IDENTIFIER_RATE_LIMIT = 5;

/**
 * Valid bcrypt hash compared against when the account does not exist, so
 * unknown-identifier and wrong-password attempts take the same code path.
 */
const DUMMY_PASSWORD_HASH = "$2b$10$kdfl0UGNtB0HdcCLqYrnQOpOKWW9AuSO198GJ1VTQ5gMZ3.Nt4MWi";

function authFailure() {
  // Single generic failure for unknown account, wrong password, and removed accounts.
  return NextResponse.json({ error: "INVALID_CREDENTIALS" }, { status: 401 });
}

export async function POST(req: Request) {
  const csrf = denyIfMutationOriginForbidden(req);
  if (csrf) return csrf;

  const body = (await req.json().catch(() => ({}))) as { value?: string; password?: string };
  const valueRaw = (body.value ?? "").trim();
  const password = String(body.password ?? "");
  if (!valueRaw || password.length < 1) return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });

  await mkdir(DATA_DIR, { recursive: true });

  const ip = extractIp(req);
  const ipRl = await checkIpRateLimit({
    path: LOGIN_IP_RATE_PATH,
    ip,
    limit: IP_RATE_LIMIT,
    windowMs: RATE_WINDOW_MS,
  });
  if (!ipRl.ok) {
    await logSuspicious(ABUSE_LOG_PATH, { type: "login_ip_limit", ip }).catch(() => undefined);
    return NextResponse.json({ error: "RATE_LIMIT" }, { status: 429 });
  }

  const db = await readUsersDb(USERS_PATH);

  const isEmail = valueRaw.includes("@");
  const key = isEmail ? normalizeEmail(valueRaw) : normalizePhone(valueRaw);
  if (!key) return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });

  // Identifier-scoped limit is PostgreSQL-backed; skipped in development like registration.
  if (process.env.NODE_ENV === "production") {
    const idRl = await checkIdentifierRateLimit({
      scope: "login_identifier",
      identifier: key,
      limit: IDENTIFIER_RATE_LIMIT,
      windowMs: RATE_WINDOW_MS,
    });
    if (!idRl.ok) {
      return NextResponse.json({ error: "RATE_LIMIT" }, { status: 429 });
    }
  }

  const userId = isEmail ? (db.emailIndex[key] ?? "") : (db.phoneIndex[key] ?? "");
  const user = userId ? db.usersById[userId] : null;

  const passwordHash = user?.passwordHash ?? DUMMY_PASSWORD_HASH;
  const ok = await bcrypt.compare(password, passwordHash);
  if (!ok || !user) return authFailure();

  const overdue = await finalizePendingDeletionIfDue(USERS_PATH, user.userId);
  if (overdue) return authFailure();

  const db2 = await readUsersDb(USERS_PATH);
  const fresh = db2.usersById[user.userId];
  if (!fresh || isUserLoginDenied(fresh)) return authFailure();

  // Admin-only mode: non-admin accounts get the same generic failure — no
  // session, no cookie, and no signal that the account exists.
  if (!(await userLoginAllowed(user.userId))) return authFailure();

  await touchUserLastSeen(USERS_PATH, user.userId);
  const { token, maxAgeSec } = await createUserSession(user.userId);
  const res = NextResponse.json({ ok: true, user: toUserPublicDTO(fresh) });
  await setUserSessionCookie(res, token, maxAgeSec);
  return res;
}
