// Regression tests for P0-1 upload hardening:
// streaming body cap, content-length fast-path, rate limits (fail-closed),
// per-user daily quota with advisory lock, orphan cleanup on meta failure.
// Usage: node scripts/test-upload-guards.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const require = createRequire(join(repoRoot, "package.json"));
process.chdir(mkdtempSync(join(tmpdir(), "haliwali-upload-")));
mkdirSync(join(process.cwd(), ".data"), { recursive: true });

// Patch pg.Pool before any pgPool consumer is required.
const pgModule = require("pg");
let failConnect = false;
const clients = [];
let nextClientFactory = null;

function makeClient({ failOn, sumTotal } = {}) {
  const calls = [];
  const client = {
    calls,
    released: false,
    async query(sql, params) {
      const s = String(sql);
      calls.push({ sql: s, params });
      if (failOn && s.includes(failOn)) {
        const e = new Error(`forced failure on: ${failOn}`);
        e.code = "XX000";
        throw e;
      }
      if (/SUM\(size_bytes\)/.test(s)) {
        return { rows: [{ total: String(sumTotal ?? 0) }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    release() {
      this.released = true;
    },
  };
  clients.push(client);
  return client;
}

class FakePool {
  async connect() {
    if (failConnect) throw new Error("pool unavailable");
    const client = nextClientFactory ? nextClientFactory() : makeClient();
    nextClientFactory = null;
    return client;
  }
  on() {}
  async end() {}
}
pgModule.Pool = FakePool;

Module._extensions[".ts"] = function (mod, filename) {
  const src = require("fs").readFileSync(filename, "utf8");
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    fileName: filename,
  });
  mod._compile(outputText, filename);
};

const {
  readRequestBodyWithCap,
  contentLengthExceeds,
  enforceUploadRateLimits,
  UPLOAD_BODY_OVERHEAD_BYTES,
} = require(join(repoRoot, "app", "lib", "serverUploadGuard.ts"));

function streamRequest(chunks, headers = {}) {
  const stream = new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(typeof c === "string" ? new TextEncoder().encode(c) : c);
      controller.close();
    },
  });
  return new Request("http://localhost/api/upload", {
    method: "POST",
    headers,
    body: stream,
    // @ts-ignore duplex required for stream bodies in undici
    duplex: "half",
  });
}

test("readRequestBodyWithCap: under-cap body returned intact", async () => {
  const req = streamRequest(["abc", "def"]);
  const buf = await readRequestBodyWithCap(req, 100);
  assert.equal(buf.toString(), "abcdef");
});

test("readRequestBodyWithCap: over-cap body rejected mid-stream (no Content-Length)", async () => {
  const chunk = new Uint8Array(60 * 1024).fill(65);
  const req = streamRequest([chunk, chunk, chunk]); // 180KB > 100KB cap
  const buf = await readRequestBodyWithCap(req, 100 * 1024);
  assert.equal(buf, null);
});

test("readRequestBodyWithCap: empty body yields empty buffer", async () => {
  const req = streamRequest([]);
  const buf = await readRequestBodyWithCap(req, 100);
  assert.equal(buf.length, 0);
});

test("contentLengthExceeds: absent header is not authoritative", () => {
  const req = new Request("http://x/", { method: "POST" });
  assert.equal(contentLengthExceeds(req, 1000), false);
});

test("contentLengthExceeds: spoofed/large header fast-path", () => {
  const req = new Request("http://x/", {
    method: "POST",
    headers: { "content-length": String(UPLOAD_BODY_OVERHEAD_BYTES + 6 * 1024 * 1024) },
  });
  assert.equal(contentLengthExceeds(req, 5 * 1024 * 1024 + UPLOAD_BODY_OVERHEAD_BYTES), true);
});

test("enforceUploadRateLimits: IP limit enforced via JSON store in dev mode", async () => {
  delete process.env.DATABASE_URL;
  const mk = () =>
    new Request("http://x/", { method: "POST", headers: { "x-forwarded-for": "203.0.113.7" } });
  const opts = {
    userId: "u1",
    ipRatePath: ".data/test-ip-rl-a.json",
    userScope: "test_scope",
    userLimit: 100,
    ipLimit: 2,
    windowMs: 3600_000,
  };
  assert.equal(await enforceUploadRateLimits({ req: mk(), ...opts }), null);
  assert.equal(await enforceUploadRateLimits({ req: mk(), ...opts }), null);
  const third = await enforceUploadRateLimits({ req: mk(), ...opts });
  assert.equal(third.status, 429);
});

test("enforceUploadRateLimits: user scope is a no-op without DATABASE_URL (dev)", async () => {
  delete process.env.DATABASE_URL;
  const req = new Request("http://x/", { method: "POST", headers: { "x-forwarded-for": "198.51.100.9" } });
  for (let i = 0; i < 5; i++) {
    const res = await enforceUploadRateLimits({
      req,
      userId: "dev-user",
      ipRatePath: ".data/test-ip-rl-b.json",
      userScope: "test_scope_dev",
      userLimit: 1, // would block if enforced — dev JSON fallback allows
      ipLimit: 100,
      windowMs: 3600_000,
    });
    assert.equal(res, null);
  }
});

test("enforceUploadRateLimits: rate-limit store failure propagates (fail closed)", async () => {
  process.env.DATABASE_URL = "postgres://u:p@127.0.0.1:1/db";
  failConnect = true;
  const req = new Request("http://x/", { method: "POST", headers: { "x-forwarded-for": "192.0.2.1" } });
  await assert.rejects(
    enforceUploadRateLimits({
      req,
      userId: "u-fail",
      ipRatePath: ".data/test-ip-rl-c.json",
      userScope: "test_scope_fail",
      userLimit: 10,
      ipLimit: 10,
      windowMs: 3600_000,
    }),
  );
  failConnect = false;
});

test("company conversation ids are not listing-conversation participants", async () => {
  const { buildCompanyConversationId, isCompanyConversationParticipant } = require(
    join(repoRoot, "app", "lib", "serverCompanyChatsStore.ts"),
  );
  const { isListingConversationParticipant } = require(
    join(repoRoot, "app", "lib", "serverListingChatsStore.ts"),
  );
  const cid = buildCompanyConversationId(5, "owner-1", "customer-1");
  assert.equal(cid, "company:5::owner-1::customer-1");
  assert.equal(isCompanyConversationParticipant("owner-1", cid), true);
  assert.equal(isCompanyConversationParticipant("customer-1", cid), true);
  assert.equal(isCompanyConversationParticipant("stranger", cid), false);
  // The listing parser coincidentally accepts 3-part "::" ids, so the old
  // /api/files/[id] check happened to work for company chats — but only by
  // accident of format. The route now dispatches explicitly on "company:".
  assert.equal(isListingConversationParticipant("owner-1", cid), true);
  assert.equal(isListingConversationParticipant("stranger", cid), false);
});

// ---- Quota tests (PostgreSQL path, FakePool) ----

const {
  savePrivateChatFileWithQuota,
  isUploadQuotaExceededError,
} = require(join(repoRoot, "app", "lib", "serverChatPrivateFiles.ts"));

const FILE_ID = "123e4567-e89b-42d3-a456-426614174000";
const OBJ_PATH = join(process.cwd(), "uploads_private", "chat", `${FILE_ID}.png`);

function quotaOpts(overrides = {}) {
  return {
    buffer: Buffer.from("fake-png-bytes"),
    chatId: "listing-1::owner::buyer",
    uploadedBy: "user-quota",
    ext: "png",
    mime: "image/png",
    fileId: FILE_ID,
    originalName: "photo.png",
    sizeBytes: 100,
    ...overrides,
  };
}

test("quota: under limit → lock + SUM + INSERT + COMMIT on one client", async () => {
  process.env.DATABASE_URL = "postgres://u:p@127.0.0.1:1/db";
  nextClientFactory = () => makeClient({ sumTotal: 0 });
  await savePrivateChatFileWithQuota(quotaOpts(), 1000);
  const c = clients[clients.length - 1];
  const sqls = c.calls.map((x) => x.sql);
  assert.match(sqls[0], /BEGIN/);
  assert.ok(sqls.some((s) => /pg_advisory_xact_lock/.test(s)));
  assert.ok(sqls.some((s) => /SUM\(size_bytes\)/.test(s)));
  assert.ok(sqls.some((s) => /INSERT INTO chat_private_files/.test(s)));
  assert.match(sqls[sqls.length - 1], /COMMIT/);
  assert.equal(c.released, true);
  assert.equal(existsSync(OBJ_PATH), true);
});

test("quota: over limit → UPLOAD_QUOTA_EXCEEDED, rollback, no file written", async () => {
  nextClientFactory = () => makeClient({ sumTotal: 950 });
  await assert.rejects(
    savePrivateChatFileWithQuota(quotaOpts({ sizeBytes: 100 }), 1000),
    (e) => isUploadQuotaExceededError(e),
  );
  const c = clients[clients.length - 1];
  const sqls = c.calls.map((x) => x.sql);
  assert.ok(sqls.some((s) => /ROLLBACK/.test(s)));
  assert.ok(!sqls.some((s) => /INSERT INTO chat_private_files/.test(s)));
  assert.equal(existsSync(OBJ_PATH), false);
});

test("quota: metadata insert failure → object unlinked, original error propagates", async () => {
  nextClientFactory = () => makeClient({ failOn: "INSERT INTO chat_private_files" });
  const dbErr = await savePrivateChatFileWithQuota(quotaOpts(), 1000).then(
    () => null,
    (e) => e,
  );
  assert.match(String(dbErr?.message ?? ""), /forced failure/);
  assert.equal(existsSync(OBJ_PATH), false, "orphan object must be removed");
  const c = clients[clients.length - 1];
  assert.ok(c.calls.some((x) => /ROLLBACK/.test(x.sql)));
});
