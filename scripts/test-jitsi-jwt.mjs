#!/usr/bin/env node
/**
 * Regression tests for Jitsi private-room JWT support.
 * Run: node scripts/test-jitsi-jwt.mjs
 */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(path.join(root, p), "utf8");

let passed = 0;
let failed = 0;
function ok(cond, name) {
  if (cond) { passed++; console.log(`  ok  ${name}`); }
  else { failed++; console.error(`FAIL  ${name}`); }
}

/* ── JWT crypto round-trip (mirrors serverJitsiJwt.ts logic) ── */
function b64url(input) {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64url");
}
function sign(secret, claims) {
  const h = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const p = b64url(JSON.stringify(claims));
  const s = createHmac("sha256", secret).update(`${h}.${p}`).digest("base64url");
  return `${h}.${p}.${s}`;
}
function decode(token) {
  const [h, p, s] = token.split(".");
  return { header: JSON.parse(Buffer.from(h, "base64url").toString()), payload: JSON.parse(Buffer.from(p, "base64url").toString()), signature: s };
}
function verifySig(token, secret) {
  const [h, p, s] = token.split(".");
  const expect = createHmac("sha256", secret).update(`${h}.${p}`).digest("base64url");
  return s === expect;
}

const secret = "test-secret-" + "x".repeat(32);
const nowSec = Math.floor(Date.now() / 1000);
const claims = {
  iss: "haliwali",
  aud: "meet.jitsi",
  sub: "meet.jitsi",
  room: "Haliwali-abc_123",
  iat: nowSec,
  nbf: nowSec - 30,
  exp: nowSec + 7200,
  context: { user: { id: "user-1", name: "Test User" } },
};
const token = sign(secret, claims);
const decoded = decode(token);

console.log("Jitsi JWT crypto:");
ok(decoded.header.alg === "HS256" && decoded.header.typ === "JWT", "header alg/typ");
ok(verifySig(token, secret), "signature verifies with correct secret");
ok(!verifySig(token, "wrong-secret"), "signature rejected with wrong secret");
ok(decoded.payload.iss === "haliwali", "iss claim");
ok(decoded.payload.aud === "meet.jitsi", "aud claim");
ok(decoded.payload.room === "Haliwali-abc_123", "room binding claim");
ok(decoded.payload.exp - decoded.payload.iat === 7200, "exp-iat = ttl");
ok(decoded.payload.nbf <= decoded.payload.iat, "nbf not after iat");
ok(decoded.payload.context?.user?.id === "user-1", "user id in context");
// tamper detection
const parts = token.split(".");
parts[1] = b64url(JSON.stringify({ ...claims, room: "OtherRoom" }));
ok(!verifySig(parts.join("."), secret), "tampered payload rejected");

console.log("Jitsi JWT server lib (static):");
const lib = read("app/lib/serverJitsiJwt.ts");
ok(lib.includes("JITSI_JWT_APP_SECRET"), "secret read from env only");
ok(!lib.includes("NEXT_PUBLIC"), "no NEXT_PUBLIC secret exposure");
ok(lib.includes('createHmac("sha256"'), "HS256 via node:crypto (no dep)");
ok(lib.includes("jitsiRoomNameForCall"), "room derived from call chatId");
ok(lib.includes("context"), "user context claim present");

console.log("Jitsi token route (static):");
const route = read("app/api/calls/jitsi-token/route.ts");
ok(route.includes("getUserIdFromSessionCookie"), "session auth required");
ok(route.includes("moderationBlockedForbidden"), "moderation-block check present");
ok(route.includes("participantIds.includes(userId)"), "participant check");
ok(route.includes('call.status === "ended"'), "ended calls rejected");
ok(route.includes("call.status === \"pending\"") && route.includes("expiresAt <= Date.now()"), "pending TTL enforced");
ok(route.includes("chatUserBlockedForbidden"), "peer-block check present");
ok(route.includes("jitsiRoomNameForCall(call.chatId)"), "room from server-side call record");
ok(route.includes("signJitsiJwt"), "token signed server-side");
ok(!route.includes("process.env.JITSI_JWT_APP_SECRET") || route.includes("getJitsiJwtConfig"), "secret via config helper");
ok(route.includes('enabled: false'), "staged-rollout disabled mode");
ok(route.includes("denyIfMutationOriginForbidden"), "CSRF check present");

console.log("WebRtcCallModal integration (static):");
const modal = read("app/components/WebRtcCallModal.tsx");
ok(modal.includes("/api/calls/jitsi-token"), "modal fetches token endpoint");
ok(modal.includes("credentials: \"include\""), "token fetch uses session cookie");
ok(modal.includes("jwt"), "jwt passed to Jitsi API options");
ok(modal.includes("enabled === true"), "handles enabled flag");
ok(modal.includes("effectiveRoomName"), "uses server-returned room");
ok(!modal.includes("JITSI_JWT_APP_SECRET"), "secret never referenced client-side");

console.log("Env docs:");
const envProd = read(".env.production.example");
ok(envProd.includes("JITSI_JWT_APP_SECRET"), ".env.production.example documents JITSI_JWT_*");
ok(envProd.includes("JITSI_JWT_APP_ID"), "app id documented");
const envEx = read(".env.example");
ok(envEx.includes("JITSI_JWT_APP_SECRET"), ".env.example documents JITSI_JWT_*");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
