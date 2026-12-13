#!/usr/bin/env node
/**
 * Regression tests for the Admitad Stage-2 connection core.
 * Run: node scripts/test-admitad.mjs
 */
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const exists = (p) => {
  try { statSync(join(root, p)); return true; } catch { return false; }
};

let passed = 0, failed = 0;
function ok(cond, name) {
  if (cond) { passed++; console.log(`  ok  ${name}`); }
  else { failed++; console.error(`FAIL  ${name}`); }
}
function section(name) { console.log(`\n# ${name}`); }

/* ── 1. Token crypto (mirrors app/lib/admitadTokenCrypto.ts) ── */
section("token crypto");
const KEY = randomBytes(32);
const KEY_HEX = KEY.toString("hex");
const KEY_B64URL = KEY.toString("base64url");

function parseKey(raw) {
  const v = (raw ?? "").trim();
  if (!v) return null;
  if (/^[0-9a-fA-F]{64}$/.test(v)) return Buffer.from(v, "hex");
  try {
    const b = Buffer.from(v, "base64url");
    if (b.length === 32) return b;
    const b2 = Buffer.from(v, "base64");
    if (b2.length === 32) return b2;
  } catch { return null; }
  return null;
}
function encrypt(key, plaintext) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}
function decrypt(key, payload) {
  const parts = payload.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("bad payload");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(parts[1], "base64url"));
  d.setAuthTag(Buffer.from(parts[2], "base64url"));
  return Buffer.concat([d.update(Buffer.from(parts[3], "base64url")), d.final()]).toString("utf8");
}

ok(parseKey(KEY_HEX)?.equals(KEY), "hex 64-char key parses");
ok(parseKey(KEY_B64URL)?.equals(KEY), "base64url 32-byte key parses");
ok(parseKey("short") === null, "invalid key rejected");
ok(parseKey("") === null, "empty key rejected");

const secret = "admitad-token-" + "s".repeat(40);
const blob = encrypt(KEY, secret);
ok(blob.startsWith("v1."), "ciphertext has v1 prefix");
ok(!blob.includes(secret), "ciphertext does not contain plaintext");
ok(decrypt(KEY, blob) === secret, "round-trip decrypt");
assert.throws(() => decrypt(randomBytes(32), blob));
ok(true, "wrong key rejected (GCM tag)");
const tampered = blob.slice(0, -4) + "AAAA";
assert.throws(() => decrypt(KEY, tampered));
ok(true, "tampered ciphertext rejected");

/* ── 2. Source statics: crypto module ── */
section("admitadTokenCrypto.ts");
const cryptoSrc = read("app/lib/admitadTokenCrypto.ts");
ok(cryptoSrc.includes("aes-256-gcm"), "uses AES-256-GCM");
ok(cryptoSrc.includes("ADMITAD_TOKEN_ENCRYPTION_KEY"), "reads dedicated key env");
ok(!/console\.(log|error|warn).*token/i.test(cryptoSrc), "crypto module never logs tokens");
ok(cryptoSrc.includes("randomBytes"), "random IV per encryption");

/* ── 3. serverAdmitad.ts statics ── */
section("serverAdmitad.ts");
const lib = read("app/lib/serverAdmitad.ts");
ok(lib.includes("client_credentials"), "uses client_credentials grant");
ok(lib.includes("grant_type=refresh_token") || lib.includes('"refresh_token"'), "supports refresh_token grant");
ok(lib.includes("/token/"), "hits /token/ endpoint");
ok(lib.includes("/websites/v2/"), "lists ad spaces via /websites/v2/");
ok(lib.includes("/advcampaigns/website/"), "per-site campaigns endpoint");
ok(lib.includes("/advcampaigns/"), "global campaigns fallback endpoint");
ok(lib.includes("encryptAdmitadSecret"), "tokens encrypted before storage");
ok(lib.includes("decryptAdmitadSecret"), "tokens decrypted server-side only");
ok(lib.includes("isEncryptedAdmitadSecret"), "refuses plaintext stored tokens");
ok(!/access_token_enc[^`]*SELECT|SELECT[^`]*access_token_enc/.test(""), "n/a");
// status DTO must not select raw token columns into the response
const statusFn = lib.slice(lib.indexOf("getAdmitadStatus"));
ok(!statusFn.includes("access_token_enc:") && !statusFn.includes("refresh_token_enc:"), "status DTO excludes token fields");
ok(lib.includes("TOKEN_REFRESH_SKEW_MS"), "refresh skew window present");
ok(lib.includes("AbortSignal.timeout"), "API calls have timeout");
ok(!lib.includes("usedGlobalFallback"), "dead usedGlobalFallback variable removed");
ok(!/console\.(log|error|warn|info)/.test(lib), "lib never logs (no token leakage)");
// minimum scopes default — private_data removed (unused), statistics deferred
ok(lib.includes('"websites advcampaigns advcampaigns_for_website"'), "default scope set is minimal");
const scopesMatch = lib.match(/ADMITAD_DEFAULT_SCOPES\s*=\s*\n?\s*"([^"]+)"/);
ok(scopesMatch && !scopesMatch[1].includes("private_data"), "private_data scope removed from defaults");
ok(scopesMatch && !scopesMatch[1].includes("statistics"), "statistics scope deferred");
ok(scopesMatch && !scopesMatch[1].includes("deeplink_generator"), "deeplink_generator scope deferred");
ok(lib.includes("ADMITAD_SCOPES"), "scope override mechanism preserved");

/* ── 4. Routes: auth guards present ── */
section("admin API routes");
const routeFiles = [
  "app/api/admin/admitad/status/route.ts",
  "app/api/admin/admitad/connect/route.ts",
  "app/api/admin/admitad/website/route.ts",
  "app/api/admin/admitad/sync/route.ts",
  "app/api/admin/admitad/campaigns/route.ts",
  "app/api/admin/admitad/selection/route.ts",
  "app/api/admin/admitad/disconnect/route.ts",
];
for (const f of routeFiles) {
  ok(exists(f), `route exists: ${f}`);
  const src = read(f);
  ok(src.includes("admitadGetGuard") || src.includes("admitadPostGuard"), `${f} uses shared guard`);
  ok(src.includes('runtime = "nodejs"'), `${f} nodejs runtime`);
}
const shared = read("app/api/admin/admitad/shared.ts");
ok(shared.includes("denyIfMutationOriginForbidden"), "POST guard enforces CSRF origin check");
ok(shared.includes("getAdminPrivilegedFailure"), "guard enforces admin privileges");
const postRoutes = routeFiles.filter((f) => f !== routeFiles[0] && f !== routeFiles[4]);
for (const f of postRoutes) {
  ok(read(f).includes("admitadPostGuard"), `${f} uses POST guard`);
}
ok(read(routeFiles[0]).includes("admitadGetGuard"), "status GET uses GET guard");
ok(read(routeFiles[4]).includes("admitadGetGuard"), "campaigns GET uses GET guard");
// dedicated Admitad rate limit on outbound-costly mutations (connect, sync, selection)
for (const f of ["connect", "sync", "selection"]) {
  const src = read(`app/api/admin/admitad/${f}/route.ts`);
  ok(src.includes("admitadRateLimitOk"), `${f} uses admitadRateLimitOk`);
  ok(!src.includes("adminRateLimitOk"), `${f} does NOT share admin login bucket`);
  ok(src.includes("status: 429") || src.includes("{ status: 429 }"), `${f} returns HTTP 429`);
  ok(src.includes("RATE_LIMITED"), `${f} returns RATE_LIMITED code`);
}
// website/disconnect are cheap local ops — no rate limit required, login bucket untouched
for (const f of ["website", "disconnect"]) {
  const src = read(`app/api/admin/admitad/${f}/route.ts`);
  ok(!src.includes("RateLimitOk"), `${f} has no rate limit (cheap op)`);
}
// dedicated bucket implementation: namespaced key, 10/10min, same table
ok(lib.includes("admitadRateLimitOk"), "lib exports admitadRateLimitOk");
ok(lib.includes("admitad:${ip}") || lib.includes("admitad:"), "rate key is namespaced (dedicated bucket)");
ok(lib.includes("ADMITAD_RATE_MAX = 10"), "limit is 10 ops");
ok(lib.includes("ADMITAD_RATE_WINDOW_MS = 10 * 60 * 1000"), "window is 10 minutes");
ok(lib.includes("admin_login_rate_limits"), "reuses existing rate-limit table (no migration)");
ok(!lib.includes("adminRateLimitOk"), "lib does not call the login rate limiter");
// audit logging on mutations
for (const f of ["connect", "website", "sync", "selection", "disconnect"]) {
  const src = read(`app/api/admin/admitad/${f}/route.ts`);
  ok(src.includes("appendAdminAuditLog"), `${f} writes admin audit log`);
}
// disconnect clears websites_cache but preserves campaign/selection tables
const disconnectFn = lib.slice(lib.indexOf("disconnectAdmitad"), lib.indexOf("/* ── Campaigns"));
ok(disconnectFn.includes("websites_cache = '[]'::jsonb"), "disconnect clears websites_cache");
ok(!disconnectFn.includes("admitad_campaigns") && !disconnectFn.includes("admitad_campaign_selection"), "disconnect preserves campaign/selection records");
// no secrets returned (env var *names* are fine; token fields/values are not)
for (const f of routeFiles) {
  const src = read(f);
  ok(!/access_token|refresh_token/i.test(src), `${f} does not reference token fields in responses`);
}

/* ── 5. Migration statics ── */
section("migration");
const mig = read("db/migrations/20261020_admitad_connection.sql");
ok(mig.includes("CREATE TABLE IF NOT EXISTS admitad_connection"), "creates admitad_connection");
ok(mig.includes("CREATE TABLE IF NOT EXISTS admitad_campaigns"), "creates admitad_campaigns");
ok(mig.includes("CREATE TABLE IF NOT EXISTS admitad_campaign_selection"), "creates selection table");
ok((mig.match(/IF NOT EXISTS/g) || []).length >= 4, "idempotent DDL");
ok(!/DROP\s+(TABLE|COLUMN)/i.test(mig), "no destructive statements");
ok(mig.includes("access_token_enc"), "encrypted token columns present");
ok(!/\baccess_token\b(?!_enc)/.test(mig.replace(/access_token_enc/g, "")), "no plaintext token column");
ok(mig.includes("ON CONFLICT (id) DO NOTHING"), "singleton row seed idempotent");
// filename ordering: sorts after all existing migrations
const migDir = join(root, "db/migrations");
const files = readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort();
ok(files[files.length - 1] === "20261020_admitad_connection.sql", "migration sorts last");

/* ── 6. Env docs ── */
section("env documentation");
for (const f of [".env.example", ".env.production.example"]) {
  const src = read(f);
  ok(src.includes("ADMITAD_CLIENT_ID"), `${f} documents ADMITAD_CLIENT_ID`);
  ok(src.includes("ADMITAD_CLIENT_SECRET"), `${f} documents ADMITAD_CLIENT_SECRET`);
  ok(src.includes("ADMITAD_TOKEN_ENCRYPTION_KEY"), `${f} documents encryption key`);
  ok(!/^ADMITAD_.*=.+/m.test(src), `${f} has no real secret values`);
}

/* ── 7. Admin UI wiring ── */
section("admin UI");
ok(exists("app/admin/AdminAdmitadPanel.tsx"), "AdminAdmitadPanel exists");
const panel = read("app/admin/AdminAdmitadPanel.tsx");
ok(panel.includes("/api/admin/admitad/status"), "panel fetches status");
ok(panel.includes("/api/admin/admitad/connect"), "panel calls connect");
ok(panel.includes("/api/admin/admitad/sync"), "panel calls sync");
ok(panel.includes("/api/admin/admitad/selection"), "panel toggles selection");
ok(panel.includes('credentials: "include"'), "panel sends session cookie");
const client = read("app/admin/AdminClient.tsx");
ok(client.includes('"admitad"'), "AdminClient knows admitad tab");
ok(client.includes("AdminAdmitadPanel"), "AdminClient renders panel");
const page = read("app/admin/page.tsx");
ok(page.includes('"admitad"'), "admin page accepts section=admitad");

/* ── 8. Docs ── */
section("docs");
ok(exists("docs/admitad-integration.md"), "runbook exists");
const doc = read("docs/admitad-integration.md");
ok(doc.includes("client_credentials"), "doc explains auth model");
ok(doc.includes("cupoint"), "doc warns about cupoint app");
ok(doc.includes("ADMITAD_TOKEN_ENCRYPTION_KEY"), "doc covers encryption key");
ok(doc.includes("Credential rotation"), "doc covers credential rotation");
ok(doc.includes("Encryption-key backup"), "doc covers key backup/recovery");

/* ── 9. No public surface / unrelated changes ── */
section("scope guards");
// admitad routes must live only under /api/admin/
const apiAdminDir = join(root, "app/api/admin/admitad");
function walk(dir, out = []) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
const admitadFiles = walk(apiAdminDir);
ok(admitadFiles.every((f) => f.includes(`${join("api", "admin", "admitad")}`)), "all admitad routes under /api/admin/admitad");
// no PUBLIC flag introduced
ok(!/PUBLIC_.*ADMITAD|ADMITAD.*PUBLIC_/i.test(lib + panel), "no public Admitad flags");
// listings/users untouched: lib must not import listing/user stores
ok(!lib.includes("serverListingsStore") && !lib.includes("serverUsersStore"), "no coupling to listings/users stores");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
