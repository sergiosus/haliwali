// P1 security regression tests: OTP hashing/purpose isolation, sender identity,
// fileUrl ownership, X-Forwarded-For trust, OTP delivery eligibility & SMS HTTP errors.
// Usage: node scripts/test-p1-security.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const require = createRequire(join(repoRoot, "package.json"));
const TMP = mkdtempSync(join(tmpdir(), "haliwali-p1-"));
process.chdir(TMP);

// File/JSON store mode (no DATABASE_URL), non-production.
delete process.env.DATABASE_URL;
delete process.env.OTP_HASH_SECRET;
delete process.env.SESSION_SECRET;
delete process.env.TRUST_FORWARDED_HEADERS;
process.env.NODE_ENV = "test";

const Module = require("node:module");
Module._extensions[".ts"] = function (mod, filename) {
  const src = require("fs").readFileSync(filename, "utf8");
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    fileName: filename,
  });
  mod._compile(outputText, filename);
};

const sms = require(join(repoRoot, "app", "lib", "serverSms.ts"));
const { mergeClientSnapshot, buildListingConversationId } = require(join(repoRoot, "app", "lib", "serverListingChatsStore.ts"));
const { extractIp } = require(join(repoRoot, "app", "lib", "serverAbuse.ts"));
const { otpLoginEmailRegistered } = require(join(repoRoot, "app", "lib", "serverOtpEligibility.ts"));
const { isPrivateChatFileUrlAllowedInMessage, privateChatFileApiUrl } = require(join(repoRoot, "app", "lib", "serverChatPrivateFiles.ts"));

const CODES = join(TMP, "codes.json");
const RATE = join(TMP, "rate.json");
const VERIFIED = join(TMP, "verified.json");
const PHONE = "+79990001122";
const OTHER_PHONE = "+79990001133";

function reqWithHeaders(headers) {
  return new Request("http://localhost/api/x", { method: "POST", headers });
}

// ---------- P1-1: OTP hashing & purpose isolation ----------

test("otpHashForPurpose emits v2$ HMAC and otpHashMatches validates purpose+target+code", () => {
  const h = sms.otpHashForPurpose("login:phone", PHONE, "123456");
  assert.ok(h.startsWith("v2$"));
  assert.equal(h.length, 3 + 64);
  assert.equal(sms.otpHashMatches(h, "login:phone", PHONE, "123456"), true);
  assert.equal(sms.otpHashMatches(h, "profile-phone:phone", PHONE, "123456"), false, "cross-purpose must fail");
  assert.equal(sms.otpHashMatches(h, "login:phone", OTHER_PHONE, "123456"), false, "cross-target must fail");
  assert.equal(sms.otpHashMatches(h, "login:phone", PHONE, "654321"), false, "wrong code must fail");
  assert.equal(sms.otpHashMatches("", "login:phone", PHONE, "123456"), false);
});

test("otpHashMatches accepts legacy unsalted sha256 for outstanding codes", () => {
  const legacy = sms.otpHash("123456"); // pre-change format
  assert.equal(sms.otpHashMatches(legacy, "login:phone", PHONE, "123456"), true);
  assert.equal(sms.otpHashMatches(legacy, "login:phone", PHONE, "000000"), false);
});

test("verify: code issued for login cannot verify profile-phone purpose; correct purpose succeeds once", async () => {
  writeFileSync(CODES, JSON.stringify([{
    value: PHONE, type: "phone", purpose: "login:phone",
    codeHash: sms.otpHashForPurpose("login:phone", PHONE, "123456"),
    expiresAt: Date.now() + 60_000, attempts: 0, consumed: false, createdAt: Date.now(),
  }]));
  const wrong = await sms.verifyVerificationCode({ valueRaw: PHONE, type: "phone", purpose: "profile-phone", codeRaw: "123456", codesPath: CODES, verifiedPath: VERIFIED });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.status, 400);

  const ok = await sms.verifyVerificationCode({ valueRaw: PHONE, type: "phone", purpose: "login", codeRaw: "123456", codesPath: CODES, verifiedPath: VERIFIED });
  assert.equal(ok.ok, true);

  // One-time use: consumed record must not verify again.
  const again = await sms.verifyVerificationCode({ valueRaw: PHONE, type: "phone", purpose: "login", codeRaw: "123456", codesPath: CODES, verifiedPath: VERIFIED });
  assert.equal(again.ok, false);
});

test("verify: expired code -> 410; exhausted attempts -> 429; bad code increments attempts", async () => {
  writeFileSync(CODES, JSON.stringify([
    {
      value: OTHER_PHONE, type: "phone", purpose: "login:phone",
      codeHash: sms.otpHashForPurpose("login:phone", OTHER_PHONE, "111111"),
      expiresAt: Date.now() - 1000, attempts: 0, consumed: false, createdAt: Date.now() - 700_000,
    },
    {
      value: "+79990001144", type: "phone", purpose: "login:phone",
      codeHash: sms.otpHashForPurpose("login:phone", "+79990001144", "222222"),
      expiresAt: Date.now() + 60_000, attempts: 5, consumed: false, createdAt: Date.now(),
    },
    {
      value: "+79990001155", type: "phone", purpose: "login:phone",
      codeHash: sms.otpHashForPurpose("login:phone", "+79990001155", "333333"),
      expiresAt: Date.now() + 60_000, attempts: 0, consumed: false, createdAt: Date.now(),
    },
  ]));
  const expired = await sms.verifyVerificationCode({ valueRaw: OTHER_PHONE, type: "phone", purpose: "login", codeRaw: "111111", codesPath: CODES, verifiedPath: VERIFIED });
  assert.equal(expired.ok, false);
  assert.equal(expired.status, 410);

  const maxed = await sms.verifyVerificationCode({ valueRaw: "+79990001144", type: "phone", purpose: "login", codeRaw: "222222", codesPath: CODES, verifiedPath: VERIFIED });
  assert.equal(maxed.ok, false);
  assert.equal(maxed.status, 429);

  const bad = await sms.verifyVerificationCode({ valueRaw: "+79990001155", type: "phone", purpose: "login", codeRaw: "999999", codesPath: CODES, verifiedPath: VERIFIED });
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 400);
  const recs = JSON.parse(readFileSync(CODES, "utf8"));
  const r55 = recs.find((r) => r.value === "+79990001155");
  assert.equal(r55.attempts, 1, "failed attempt must increment");
});

// ---------- P1-5: SMS provider HTTP errors ----------

test("sendSmsViaProvider: non-2xx HTTP response is a delivery failure, not success", async () => {
  const server = http.createServer((_req, res) => { res.writeHead(500); res.end("provider error"); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  process.env.SMS_PROVIDER_URL = `http://127.0.0.1:${port}/sms`;
  process.env.SMS_PROVIDER_API_KEY = "test-key";
  try {
    const res = await sms.sendVerificationCode({ valueRaw: "+79990001166", type: "phone", purpose: "login", codesPath: CODES, ratePath: RATE });
    assert.equal(res.ok, false);
    assert.equal(res.status, 502);
  } finally {
    delete process.env.SMS_PROVIDER_URL;
    delete process.env.SMS_PROVIDER_API_KEY;
    server.close();
  }
});

test("sendSmsViaProvider: 2xx response delivers ok", async () => {
  const server = http.createServer((_req, res) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end("{}"); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  process.env.SMS_PROVIDER_URL = `http://127.0.0.1:${port}/sms`;
  process.env.SMS_PROVIDER_API_KEY = "test-key";
  try {
    const res = await sms.sendVerificationCode({ valueRaw: "+79990001177", type: "phone", purpose: "login", codesPath: CODES, ratePath: RATE });
    assert.equal(res.ok, true);
  } finally {
    delete process.env.SMS_PROVIDER_URL;
    delete process.env.SMS_PROVIDER_API_KEY;
    server.close();
  }
});

test("otpLoginEmailRegistered: only registered emails are eligible for OTP delivery", () => {
  const db = {
    usersById: { "user-1": { userId: "user-1", email: "a@b.c" } },
    emailIndex: { "a@b.c": "user-1" },
    phoneIndex: {},
  };
  assert.equal(otpLoginEmailRegistered(db, "a@b.c"), true);
  assert.equal(otpLoginEmailRegistered(db, "x@y.z"), false, "unregistered email must not trigger delivery");
  assert.equal(otpLoginEmailRegistered(db, ""), false);
});

// ---------- P1-2: sender identity in sync merge ----------

test("mergeClientSnapshot ignores client-supplied senderId that is not the session user", async () => {
  const owner = "owner-1";
  const buyer = "buyer-1";
  const cid = buildListingConversationId("task-123", owner, buyer);
  await mergeClientSnapshot({
    conversationId: cid,
    viewerUserId: buyer,
    listingId: "task-123",
    listingTitle: "T",
    listingOwnerId: owner,
    buyerId: buyer,
    messages: [
      { id: "m-own", senderId: buyer, createdAt: 1, text: "mine" },
      { id: "m-peer-forged", senderId: owner, createdAt: 2, text: "forged as owner" },
      { id: "m-foreign", senderId: "mallory", createdAt: 3, text: "foreign" },
    ],
  });
  const db = JSON.parse(readFileSync(join(TMP, ".data", "listing-conversations.json"), "utf8"));
  const conv = db.conversations[cid];
  assert.ok(conv, "conversation must exist");
  const ids = conv.messages.map((m) => m.id).sort();
  assert.deepEqual(ids, ["m-own"], "only the session user's own message may be persisted");
  assert.equal(conv.messages[0].senderId, buyer);
});

// ---------- P1-3: fileUrl ownership ----------

test("non-private fileUrl shapes are rejected for chat messages", async () => {
  const cid = "task-123::owner-1::buyer-1";
  assert.equal(await isPrivateChatFileUrlAllowedInMessage("https://evil.example/x.pdf", cid, "buyer-1"), false);
  assert.equal(await isPrivateChatFileUrlAllowedInMessage("/uploads/abc.pdf", cid, "buyer-1"), false);
  assert.equal(await isPrivateChatFileUrlAllowedInMessage("/api/files/not-a-uuid", cid, "buyer-1"), false);
});

test("private fileUrl allowed only for uploader+conversation; merge drops unauthorized fileUrls", async () => {
  const owner = "owner-1";
  const buyer = "buyer-1";
  const cid = buildListingConversationId("task-456", owner, buyer);
  const fidOwned = "11111111-2222-4333-8444-555555555555";
  const fidForeign = "99999999-8888-4777-8666-555555555555";
  const fidNoMeta = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

  // Meta for fidOwned: uploaded by buyer into THIS conversation.
  const metaDir = join(TMP, "uploads_private", "meta");
  mkdirSync(metaDir, { recursive: true });
  writeFileSync(join(metaDir, `${fidOwned}.json`), JSON.stringify({
    chatId: cid, uploadedBy: buyer, ext: "pdf", mime: "application/pdf", createdAt: Date.now(),
  }));
  // Meta for fidForeign: uploaded by buyer into a DIFFERENT conversation.
  writeFileSync(join(metaDir, `${fidForeign}.json`), JSON.stringify({
    chatId: "task-999::owner-1::buyer-1", uploadedBy: buyer, ext: "pdf", mime: "application/pdf", createdAt: Date.now(),
  }));

  assert.equal(await isPrivateChatFileUrlAllowedInMessage(privateChatFileApiUrl(fidOwned), cid, buyer), true);
  assert.equal(await isPrivateChatFileUrlAllowedInMessage(privateChatFileApiUrl(fidOwned), cid, owner), false, "uploader mismatch");
  assert.equal(await isPrivateChatFileUrlAllowedInMessage(privateChatFileApiUrl(fidForeign), cid, buyer), false, "conversation mismatch");
  assert.equal(await isPrivateChatFileUrlAllowedInMessage(privateChatFileApiUrl(fidNoMeta), cid, buyer), false, "missing meta");

  await mergeClientSnapshot({
    conversationId: cid,
    viewerUserId: buyer,
    listingId: "task-456",
    listingTitle: "T",
    listingOwnerId: owner,
    buyerId: buyer,
    messages: [
      { id: "f-ok", senderId: buyer, createdAt: 1, type: "file", text: "ok", fileUrl: privateChatFileApiUrl(fidOwned), fileName: "a.pdf" },
      { id: "f-ext", senderId: buyer, createdAt: 2, type: "file", text: "ext", fileUrl: "https://evil.example/x.pdf" },
      { id: "f-nometa", senderId: buyer, createdAt: 3, type: "file", text: "nometa", fileUrl: privateChatFileApiUrl(fidNoMeta) },
      { id: "f-foreign", senderId: buyer, createdAt: 4, type: "file", text: "foreign", fileUrl: privateChatFileApiUrl(fidForeign) },
    ],
  });
  const db = JSON.parse(readFileSync(join(TMP, ".data", "listing-conversations.json"), "utf8"));
  const conv = db.conversations[cid];
  const byId = Object.fromEntries(conv.messages.map((m) => [m.id, m]));
  assert.equal(byId["f-ok"].fileUrl, privateChatFileApiUrl(fidOwned), "legit own attachment preserved");
  assert.equal(byId["f-ext"].fileUrl, undefined, "external URL dropped");
  assert.equal(byId["f-nometa"].fileUrl, undefined, "unknown file id dropped");
  assert.equal(byId["f-foreign"].fileUrl, undefined, "other-conversation file dropped");
});

// ---------- P1-4: X-Forwarded-For trust ----------

test("extractIp ignores forwarding headers in production unless TRUST_FORWARDED_HEADERS=true", () => {
  const prevEnv = process.env.NODE_ENV;
  const prevTrust = process.env.TRUST_FORWARDED_HEADERS;
  try {
    process.env.NODE_ENV = "production";
    delete process.env.TRUST_FORWARDED_HEADERS;
    const spoofed = reqWithHeaders({ "x-forwarded-for": "6.6.6.6", "x-real-ip": "7.7.7.7" });
    assert.equal(extractIp(spoofed), "unknown", "prod default must distrust client headers");

    process.env.TRUST_FORWARDED_HEADERS = "false";
    assert.equal(extractIp(spoofed), "unknown");

    process.env.TRUST_FORWARDED_HEADERS = "true";
    assert.equal(extractIp(spoofed), "6.6.6.6", "XFF wins over X-Real-IP when trusted");
    const realOnly = reqWithHeaders({ "x-real-ip": "7.7.7.7" });
    assert.equal(extractIp(realOnly), "7.7.7.7", "X-Real-IP is the fallback");

    const chained = reqWithHeaders({ "x-forwarded-for": "1.1.1.1, 6.6.6.6, 8.8.8.8" });
    assert.equal(extractIp(chained), "8.8.8.8", "rightmost (proxy-appended) entry wins over spoofed leftmost");
  } finally {
    process.env.NODE_ENV = prevEnv;
    if (prevTrust === undefined) delete process.env.TRUST_FORWARDED_HEADERS; else process.env.TRUST_FORWARDED_HEADERS = prevTrust;
  }
});

test("extractIp in dev trusts headers by default", () => {
  const prevEnv = process.env.NODE_ENV;
  const prevTrust = process.env.TRUST_FORWARDED_HEADERS;
  try {
    process.env.NODE_ENV = "test";
    delete process.env.TRUST_FORWARDED_HEADERS;
    const r = reqWithHeaders({ "x-forwarded-for": "9.9.9.9" });
    assert.equal(extractIp(r), "9.9.9.9");
  } finally {
    process.env.NODE_ENV = prevEnv;
    if (prevTrust === undefined) delete process.env.TRUST_FORWARDED_HEADERS; else process.env.TRUST_FORWARDED_HEADERS = prevTrust;
  }
});
