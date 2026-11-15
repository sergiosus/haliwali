// Regression tests for Task 2 auth hardening:
//  - /api/auth/login rate limiting + generic INVALID_CREDENTIALS (no enumeration)
//  - consumePasswordResetToken atomicity + session invalidation
//  - change-password session revocation is covered indirectly via destroyAllSessionsForUser.
//
// Runs the real TypeScript sources through the `typescript` compiler with a
// require hook for ".ts" files. Executes with cwd = a temp dir so all ".data"
// JSON stores are created there, never in the repo. No DATABASE_URL is set,
// so the JSON (development) storage paths are exercised.
// Usage: node scripts/test-auth-security.mjs

import { test, before } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import Module from "node:module";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const require = createRequire(join(repoRoot, "package.json"));

// --- temp working dir: module-level DATA_DIR constants resolve to tmp/.data ---
const tmp = mkdtempSync(join(tmpdir(), "haliwali-auth-test-"));
process.chdir(tmp);
mkdirSync(join(tmp, ".data"), { recursive: true });

// Never let a developer's .env-derived DATABASE_URL leak into these tests —
// they exercise the JSON (development) storage paths only.
delete process.env.DATABASE_URL;

// Mutable session token backing the next/headers cookies() stub, so tests can
// exercise getUserIdFromSessionCookie (admin-only session gate).
let currentSessionToken = "";

// --- stub next/* modules so route/lib code loads outside the Next.js runtime ---
function stubNextModule(spec, exports_) {
  let p;
  try {
    p = require.resolve(spec);
  } catch {
    return;
  }
  const m = new Module(p, null);
  m.filename = p;
  m.loaded = true;
  m.exports = exports_;
  require.cache[p] = m;
}

stubNextModule("next/server", {
  NextResponse: {
    json(body, init) {
      const res = {
        kind: "NextResponse.json",
        body,
        status: init?.status ?? 200,
        headers: init?.headers ?? {},
        cookies: {
          set: (name, value, opts) => {
            (res.__cookies ??= []).push({ name, value, opts });
          },
        },
      };
      return res;
    },
  },
});
stubNextModule("next/headers", {
  cookies: async () => ({
    get: (name) =>
      name === "haliwali_session" && currentSessionToken
        ? { value: currentSessionToken }
        : undefined,
    set: () => {},
  }),
});

// --- require hook: transpile .ts on the fly ---
Module._extensions[".ts"] = function (mod, filename) {
  const src = readFileSync(filename, "utf8");
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
    fileName: filename,
  });
  mod._compile(outputText, filename);
};

const bcrypt = require("bcryptjs");
const { POST: loginPOST } = require(join(repoRoot, "app", "api", "auth", "login", "route.ts"));
const { POST: verifyCodePOST } = require(join(repoRoot, "app", "api", "verify-code", "route.ts"));
const { consumePasswordResetToken } = require(join(repoRoot, "app", "lib", "serverPasswordReset.ts"));
const { getUserIdFromSessionCookie } = require(join(repoRoot, "app", "lib", "serverSession.ts"));
const { userLoginAllowed } = require(join(repoRoot, "app", "lib", "serverAdminIdentity.ts"));

const DATA = join(tmp, ".data");
const USERS_PATH = join(DATA, "verified-users.json");
const TOKENS_PATH = join(DATA, "password-reset-tokens.json");
const SESSIONS_PATH = join(DATA, "sessions.json");

function readJson(p, fallback) {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return fallback;
  }
}
function writeJson(p, data) {
  writeFileSync(p, JSON.stringify(data, null, 2), "utf8");
}
function sha256Hex(s) {
  return createHash("sha256").update(s).digest("hex");
}
function reqLogin(value, password, ip) {
  return new Request("http://localhost/api/auth/login", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": ip,
    },
    body: JSON.stringify({ value, password }),
  });
}

const now = Date.now();
const hashCorrect = bcrypt.hashSync("correct horse battery", 10);
const hashNew = bcrypt.hashSync("brand new password", 10);
const hashAdmin = bcrypt.hashSync("admin secret pass", 10);

before(() => {
  // Public login enabled for the pre-existing suite; admin-only tests toggle it.
  process.env.PUBLIC_LOGIN_ENABLED = "true";
  // users: u1 active regular user, u2 soft-deleted, admin-user allowlisted admin
  writeJson(USERS_PATH, {
    usersById: {
      u1: {
        userId: "u1",
        email: "user1@example.com",
        phone: "",
        passwordHash: hashCorrect,
        createdAt: now,
      },
      u2: {
        userId: "u2",
        email: "gone@example.com",
        phone: "",
        passwordHash: bcrypt.hashSync("gone pass", 10),
        createdAt: now,
        deletionStatus: "deleted",
      },
      "admin-user": {
        userId: "admin-user",
        email: "admin@example.com",
        phone: "",
        passwordHash: hashAdmin,
        createdAt: now,
      },
    },
    emailIndex: {
      "user1@example.com": "u1",
      "gone@example.com": "u2",
      "admin@example.com": "admin-user",
    },
    phoneIndex: {},
  });
});

// ---------- login: enumeration resistance ----------

test("login: unknown account and wrong password return identical INVALID_CREDENTIALS", async () => {
  const ip = "10.0.0.1";
  const r1 = await loginPOST(reqLogin("ghost@nowhere.dev", "whatever", ip));
  const r2 = await loginPOST(reqLogin("user1@example.com", "wrong password", ip));
  assert.equal(r1.status, 401);
  assert.equal(r2.status, 401);
  assert.deepEqual(r1.body, { error: "INVALID_CREDENTIALS" });
  assert.deepEqual(r2.body, { error: "INVALID_CREDENTIALS" });
});

test("login: removed account with correct password gets generic failure", async () => {
  const r = await loginPOST(reqLogin("gone@example.com", "gone pass", "10.0.0.2"));
  assert.equal(r.status, 401);
  assert.deepEqual(r.body, { error: "INVALID_CREDENTIALS" });
});

test("login: correct credentials succeed and set session cookie", async () => {
  const r = await loginPOST(reqLogin("user1@example.com", "correct horse battery", "10.0.0.3"));
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.user.userId, "u1");
  const cookie = (r.__cookies ?? []).find((c) => c.name === "haliwali_session");
  assert.ok(cookie, "session cookie must be set");
  const sessions = readJson(SESSIONS_PATH, {});
  assert.ok(Object.values(sessions).some((s) => s.userId === "u1"), "session persisted");
});

test("login: IP rate limit returns 429 RATE_LIMIT", async () => {
  const ip = "10.9.9.9";
  let last;
  for (let i = 0; i < 21; i++) {
    last = await loginPOST(reqLogin("user1@example.com", "wrong", ip));
  }
  assert.equal(last.status, 429);
  assert.deepEqual(last.body, { error: "RATE_LIMIT" });
});

test("login: bad request still returns 400", async () => {
  const r = await loginPOST(reqLogin("", "", "10.0.0.4"));
  assert.equal(r.status, 400);
});

// ---------- password reset: atomic consume + session revocation ----------

function seedResetScenario(tag, { expired = false } = {}) {
  const raw = `raw-token-${tag}`;
  const tokenHash = sha256Hex(raw);
  const expiresAt = expired ? now - 1000 : now + 60_000;
  writeJson(TOKENS_PATH, {
    tokens: [{ id: `t-${tag}`, userId: "u1", tokenHash, expiresAt, createdAt: now }],
  });
  writeJson(SESSIONS_PATH, {
    [`sess-${tag}-u1`]: { userId: "u1", createdAt: now, expiresAt: now + 999_999 },
    [`sess-${tag}-u2`]: { userId: "u2", createdAt: now, expiresAt: now + 999_999 },
  });
  return raw;
}

test("consumePasswordResetToken: success updates password, burns token, revokes sessions", async () => {
  const raw = seedResetScenario("ok");
  const res = await consumePasswordResetToken({ rawToken: raw, newPasswordHash: hashNew });
  assert.deepEqual(res, { ok: true });

  const users = readJson(USERS_PATH, { usersById: {} });
  assert.ok(await bcrypt.compare("brand new password", users.usersById.u1.passwordHash));

  const tokens = readJson(TOKENS_PATH, { tokens: [] });
  assert.equal(tokens.tokens.length, 0, "token must be deleted");

  const sessions = readJson(SESSIONS_PATH, {});
  assert.equal(sessions["sess-ok-u1"], undefined, "user sessions must be revoked");
  assert.ok(sessions["sess-ok-u2"], "other users' sessions must remain");
});

test("consumePasswordResetToken: expired token rejected and removed", async () => {
  const raw = seedResetScenario("exp", { expired: true });
  const res = await consumePasswordResetToken({ rawToken: raw, newPasswordHash: hashNew });
  assert.deepEqual(res, { ok: false, error: "EXPIRED" });
  const tokens = readJson(TOKENS_PATH, { tokens: [] });
  assert.equal(tokens.tokens.length, 0);
});

test("consumePasswordResetToken: unknown token rejected", async () => {
  const res = await consumePasswordResetToken({ rawToken: "does-not-exist", newPasswordHash: hashNew });
  assert.deepEqual(res, { ok: false, error: "BAD_TOKEN" });
});

test("consumePasswordResetToken: concurrent consumes allow exactly one success", async () => {
  const raw = seedResetScenario("race");
  const [a, b] = await Promise.all([
    consumePasswordResetToken({ rawToken: raw, newPasswordHash: hashNew }),
    consumePasswordResetToken({ rawToken: raw, newPasswordHash: hashNew }),
  ]);
  const results = [a, b];
  assert.equal(results.filter((r) => r.ok === true).length, 1, "exactly one consume may succeed");
  assert.equal(results.filter((r) => r.ok === false).length, 1);
});

// ---------- admin-only authentication mode (PUBLIC_LOGIN_ENABLED unset/false) ----------

const ADMIN_ONLY_IP = "10.20.0.";
let adminOnlyIpSeq = 0;
function adminOnlyReq(path, body, ip) {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(body),
  });
}
function freshIp() {
  adminOnlyIpSeq += 1;
  return `${ADMIN_ONLY_IP}${adminOnlyIpSeq}`;
}

function enableAdminOnlyMode() {
  delete process.env.PUBLIC_LOGIN_ENABLED;
  process.env.HALIWALI_ADMIN_USER_IDS = "admin-user";
}
function restorePublicLogin() {
  process.env.PUBLIC_LOGIN_ENABLED = "true";
  delete process.env.HALIWALI_ADMIN_USER_IDS;
}

test("admin-only: regular user password login is blocked with generic failure", async () => {
  enableAdminOnlyMode();
  try {
    const ip = freshIp();
    const rUser = await loginPOST(reqLogin("user1@example.com", "correct horse battery", ip));
    const rGhost = await loginPOST(reqLogin("ghost@nowhere.dev", "whatever", ip));
    const rWrong = await loginPOST(reqLogin("user1@example.com", "wrong password", ip));
    for (const r of [rUser, rGhost, rWrong]) {
      assert.equal(r.status, 401);
      assert.deepEqual(r.body, { error: "INVALID_CREDENTIALS" });
      assert.equal((r.__cookies ?? []).length, 0, "no session cookie may be issued");
    }
  } finally {
    restorePublicLogin();
  }
});

test("admin-only: administrator password login succeeds", async () => {
  enableAdminOnlyMode();
  try {
    const r = await loginPOST(reqLogin("admin@example.com", "admin secret pass", freshIp()));
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.user.userId, "admin-user");
    assert.ok((r.__cookies ?? []).some((c) => c.name === "haliwali_session"));
  } finally {
    restorePublicLogin();
  }
});

test("admin-only: OTP login blocked for regular user, allowed for admin", async () => {
  enableAdminOnlyMode();
  const { otpHash } = require(join(repoRoot, "app", "lib", "serverSms.ts"));
  writeJson(join(DATA, "sms-codes.json"), [
    {
      value: "user1@example.com",
      type: "email",
      codeHash: otpHash("111111"),
      expiresAt: now + 300_000,
      attempts: 0,
      consumed: false,
      createdAt: now,
    },
    {
      value: "admin@example.com",
      type: "email",
      codeHash: otpHash("222222"),
      expiresAt: now + 300_000,
      attempts: 0,
      consumed: false,
      createdAt: now,
    },
  ]);
  try {
    const rUser = await verifyCodePOST(
      adminOnlyReq("/api/verify-code", { value: "user1@example.com", code: "111111" }, freshIp()),
    );
    assert.equal(rUser.status, 403);
    assert.equal(rUser.body.error, "ACCOUNT_UNAVAILABLE");
    assert.equal((rUser.__cookies ?? []).length, 0, "no session cookie for non-admin OTP");

    const rAdmin = await verifyCodePOST(
      adminOnlyReq("/api/verify-code", { value: "admin@example.com", code: "222222" }, freshIp()),
    );
    assert.equal(rAdmin.status, 200);
    assert.equal(rAdmin.body.ok, true);
    assert.equal(rAdmin.body.user.userId, "admin-user");
    assert.ok((rAdmin.__cookies ?? []).some((c) => c.name === "haliwali_session"));
  } finally {
    restorePublicLogin();
  }
});

test("admin-only: pre-existing non-admin session resolves as logged-out; admin session survives", async () => {
  enableAdminOnlyMode();
  writeJson(SESSIONS_PATH, {
    "tok-regular": { userId: "u1", createdAt: now, expiresAt: now + 999_999 },
    "tok-admin": { userId: "admin-user", createdAt: now, expiresAt: now + 999_999 },
  });
  try {
    currentSessionToken = "tok-regular";
    assert.equal(await getUserIdFromSessionCookie(), null, "non-admin session must not resolve");
    currentSessionToken = "tok-admin";
    assert.equal(await getUserIdFromSessionCookie(), "admin-user", "admin session must resolve");
    assert.equal(await userLoginAllowed("u1"), false);
    assert.equal(await userLoginAllowed("admin-user"), true);
  } finally {
    currentSessionToken = "";
    restorePublicLogin();
  }
});

test("public login enabled: regular user session resolves normally", async () => {
  process.env.PUBLIC_LOGIN_ENABLED = "true";
  delete process.env.HALIWALI_ADMIN_USER_IDS;
  writeJson(SESSIONS_PATH, {
    "tok-regular2": { userId: "u1", createdAt: now, expiresAt: now + 999_999 },
  });
  currentSessionToken = "tok-regular2";
  try {
    assert.equal(await getUserIdFromSessionCookie(), "u1");
    assert.equal(await userLoginAllowed("u1"), true);
  } finally {
    currentSessionToken = "";
  }
});
