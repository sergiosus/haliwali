// P2 remediation regression tests:
//  - listing status normalization ('published' -> 'approved')
//  - moderation block reason/actor persistence (JSON + PG SQL shape)
//  - report resolution file-mode fix
//  - batch public user profiles (N+1 replacement)
//  - search result carries real price/createdAt (no fabrication)
//  - owner-removed filtering in public listing SQL
//  - migration file sanity + deprecated route removal + docs wiring
// Usage: node scripts/test-p2-remediation.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const require = createRequire(join(repoRoot, "package.json"));
const TMP = mkdtempSync(join(tmpdir(), "haliwali-p2-"));
process.chdir(TMP);

// File/JSON store mode (no DATABASE_URL), non-production.
delete process.env.DATABASE_URL;
delete process.env.SESSION_SECRET;
process.env.NODE_ENV = "test";

// Resolve the "@/*" tsconfig alias for the CJS transpile hook.
const origResolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
  if (typeof request === "string" && request.startsWith("@/")) {
    request = join(repoRoot, request.slice(2));
  }
  return origResolveFilename.call(this, request, ...args);
};

Module._extensions[".ts"] = function (mod, filename) {
  const src = require("fs").readFileSync(filename, "utf8");
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    fileName: filename,
  });
  mod._compile(outputText, filename);
};

const L = (name) => join(repoRoot, "app", "lib", name);
const { listingFromPersistentRow } = require(L("serverListingsMap.ts"));
const blockStore = require(L("serverModerationBlockedStore.ts"));
const trust = require(L("serverTrustStore.ts"));
const { listingToGlobalSearchResult } = require(L("serverGlobalSearch.ts"));
const { getPublicUserProfilesBatch } = require(L("serverPublicUserProfile.ts"));
const { normalizeCatalogReportStatus } = require(L("catalogTypes.ts"));

function listingRow(over = {}) {
  return {
    id: "lst-1",
    editToken: "tok",
    ownerId: "u1",
    type: "product_sell",
    status: "approved",
    dealStatus: "active",
    title: "T",
    description: "D",
    categoryName: "C",
    categorySlug: "c",
    city: "Moscow",
    price: 100,
    createdAt: 1700000000000,
    ...over,
  };
}

// ---------- Moderation: status normalization ----------

test("listingFromPersistentRow normalizes legacy 'published' status to 'approved'", () => {
  const l = listingFromPersistentRow(listingRow({ status: "published" }));
  assert.equal(l.status, "approved");
});

test("listingFromPersistentRow preserves canonical statuses and defaults unknown to pending", () => {
  assert.equal(listingFromPersistentRow(listingRow({ status: "auto" })).status, "auto");
  assert.equal(listingFromPersistentRow(listingRow({ status: "rejected" })).status, "rejected");
  assert.equal(listingFromPersistentRow(listingRow({ status: "bogus" })).status, "pending");
  assert.equal(listingFromPersistentRow(listingRow({ status: "" })).status, "pending");
});

// ---------- Moderation: block reason/actor persistence ----------

test("setUserModerationBlocked persists reason and blockedBy; details round-trip", async () => {
  await blockStore.setUserModerationBlocked("u-blocked", true, {
    reason: "spam",
    blockedBy: "admin-1",
  });
  assert.equal(await blockStore.isUserModerationBlocked("u-blocked"), true);
  const d = await blockStore.moderationBlockDetails("u-blocked");
  assert.equal(d.reason, "spam");
  assert.equal(d.blockedBy, "admin-1");
  assert.ok(d.blockedAt > 0);
});

test("setUserModerationBlocked(false) removes the block entry", async () => {
  await blockStore.setUserModerationBlocked("u-blocked", true, { reason: "x" });
  await blockStore.setUserModerationBlocked("u-blocked", false);
  assert.equal(await blockStore.isUserModerationBlocked("u-blocked"), false);
  assert.equal(await blockStore.moderationBlockDetails("u-blocked"), null);
});

test("block without opts stores no reason/blockedBy (backward compatible)", async () => {
  await blockStore.setUserModerationBlocked("u-plain", true);
  const d = await blockStore.moderationBlockDetails("u-plain");
  assert.equal(d.reason, undefined);
  assert.equal(d.blockedBy, undefined);
});

// ---------- Moderation: report resolution file mode ----------

test("setReportResolution writes resolution into jsonl and returns false for unknown id", async () => {
  const reportsPath = join(TMP, ".data", "reports.jsonl");
  mkdirSync(dirname(reportsPath), { recursive: true });
  writeFileSync(
    reportsPath,
    `${JSON.stringify({ id: "r1", reporterId: "u1", targetType: "listing", targetId: "l1", reason: "spam", createdAt: 1 })}\n`,
  );
  assert.equal(await trust.setReportResolution("r1", "resolved"), true);
  const line = JSON.parse(readFileSync(reportsPath, "utf8").trim());
  assert.equal(line.resolution, "resolved");
  assert.equal(await trust.setReportResolution("missing", "resolved"), false);
});

// ---------- Catalog reports ----------

test("normalizeCatalogReportStatus accepts known statuses, rejects others", () => {
  assert.equal(normalizeCatalogReportStatus("open"), "open");
  assert.equal(normalizeCatalogReportStatus("resolved"), "resolved");
  assert.equal(normalizeCatalogReportStatus("bogus"), null);
  assert.equal(normalizeCatalogReportStatus(undefined), null);
});

// ---------- Performance: batch public profiles ----------

test("getPublicUserProfilesBatch returns purged users with the erased label", async () => {
  const usersPath = join(TMP, ".data", "verified-users.json");
  mkdirSync(dirname(usersPath), { recursive: true });
  writeFileSync(
    usersPath,
    JSON.stringify({
      usersById: {
        "u-live": {
          userId: "u-live",
          email: "a@b.c",
          phone: "",
          name: "Live User",
          passwordHash: "x",
          createdAt: 1700000000000,
        },
        "u-gone": {
          userId: "u-gone",
          email: "",
          phone: "",
          name: "Gone User",
          passwordHash: "x",
          createdAt: 1700000000000,
          purgedAt: 1700000001000,
        },
      },
      emailIndex: {},
      phoneIndex: {},
    }),
  );
  const profiles = await getPublicUserProfilesBatch(["u-live", "u-gone", "u-missing"], usersPath);
  assert.ok(profiles["u-live"]);
  assert.equal(profiles["u-live"].displayName, "Live User");
  assert.ok(profiles["u-gone"]);
  assert.equal(profiles["u-gone"].displayName, "Пользователь удалён");
  assert.equal(profiles["u-gone"].name, undefined);
  assert.equal(profiles["u-missing"], undefined);
});

// ---------- Performance: search result real fields ----------

test("listingToGlobalSearchResult carries real price and createdAtMs", () => {
  const listing = {
    id: "l1",
    type: "product_sell",
    title: "Phone",
    description: "desc",
    categoryName: "Electronics",
    categorySlug: "electronics",
    city: "Moscow",
    price: 12345,
    createdAt: 1699999999000,
    photos: [],
    dealStatus: "active",
    status: "approved",
  };
  const r = listingToGlobalSearchResult(listing, 10);
  assert.equal(r.price, 12345);
  assert.equal(r.createdAtMs, 1699999999000);
  const svc = listingToGlobalSearchResult({ ...listing, type: "service", specialization: "plumbing", price: undefined }, 5);
  assert.equal(svc.price, null);
});

// ---------- PG: owner-removed filtering in public queries ----------

function makeFakePoolModule() {
  const queries = [];
  const pgModule = require("pg");
  const origPool = pgModule.Pool;
  pgModule.Pool = class {
    constructor() {
      this.queries = queries;
    }
    async query(sql, params) {
      queries.push({ sql: String(sql), params });
      return { rows: [], rowCount: 0 };
    }
    async connect() {
      return {
        query: async (sql, params) => {
          queries.push({ sql: String(sql), params });
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    }
    on() {}
  };
  return { queries, restore: () => { pgModule.Pool = origPool; } };
}

test("PG public listing queries exclude removed owners (deleted_at/purged_at/deletion_status)", async () => {
  process.env.DATABASE_URL = "postgres://u:p@127.0.0.1:1/db";
  const fake = makeFakePoolModule();
  try {
    // pgPool caches its Pool instance per process; bust the module cache.
    for (const k of Object.keys(require.cache)) {
      if (k.includes("pgPool") || k.includes("serverListingsPg") || k.includes("serverListingsStore")) {
        delete require.cache[k];
      }
    }
    const pgListings = require(L("serverListingsPg.ts"));
    await pgListings.pgListBootstrap(null, false);
    await pgListings.pgCategoryCounts();
    await pgListings.pgCountSellerActiveListingsBatch(["u1", "u2"]);
    const sqls = fake.queries.map((q) => q.sql).join("\n---\n");
    assert.ok(sqls.includes("u.deleted_at IS NOT NULL"), "bootstrap/counts must check users.deleted_at");
    assert.ok(sqls.includes("u.purged_at IS NOT NULL"), "must check users.purged_at");
    assert.ok(sqls.includes("u.deletion_status"), "must check users.deletion_status");
    assert.ok(sqls.includes("listing_lifecycle"), "must keep lifecycle filter");
  } finally {
    fake.restore();
    delete process.env.DATABASE_URL;
    for (const k of Object.keys(require.cache)) {
      if (k.includes("pgPool") || k.includes("serverListingsPg") || k.includes("serverListingsStore")) {
        delete require.cache[k];
      }
    }
  }
});

// ---------- Static/source assertions ----------

const src = (p) => readFileSync(join(repoRoot, p), "utf8");

test("deprecated POST /api/listings/view route is removed and unreferenced", () => {
  assert.equal(existsSync(join(repoRoot, "app", "api", "listings", "view", "route.ts")), false);
  const canonical = join(repoRoot, "app", "api", "listings", "[id]", "view", "route.ts");
  assert.equal(existsSync(canonical), true, "canonical per-listing view route must remain");
});

test("health endpoint exists", () => {
  const p = join(repoRoot, "app", "api", "health", "route.ts");
  assert.equal(existsSync(p), true);
  assert.ok(src("app/api/health/route.ts").includes("/api/health") || src("app/api/health/route.ts").includes("SELECT 1"));
});

test("admin block/unblock/anonymize routes append audit log entries", () => {
  for (const r of ["block", "unblock", "anonymize"]) {
    const code = src(`app/api/admin/users/[id]/${r}/route.ts`);
    assert.ok(code.includes("appendAdminAuditLog"), `${r} must audit`);
    assert.ok(code.includes("restDenyPrivilegedAdminResponse"), `${r} must require admin`);
    assert.ok(code.includes("denyIfMutationOriginForbidden"), `${r} must check CSRF`);
  }
});

test("anonymize route guards self-target and last-admin", () => {
  const code = src("app/api/admin/users/[id]/anonymize/route.ts");
  assert.ok(code.includes("SELF_ANONYMIZE"));
  assert.ok(code.includes("LAST_ADMIN"));
  assert.ok(code.includes("isLastActivePrivilegedAdmin"));
});

test("admin purge-due route exists and is privileged+CSRF protected", () => {
  const code = src("app/api/admin/users/purge-due/route.ts");
  assert.ok(code.includes("listSoftDeletedUsersDueForPurge"));
  assert.ok(code.includes("restDenyPrivilegedAdminResponse"));
  assert.ok(code.includes("denyIfMutationOriginForbidden"));
});

test("GET /api/admin/reports no longer mutates report state", () => {
  const code = src("app/api/admin/reports/route.ts");
  assert.ok(!code.includes("purgeListingReportsNotInValidIdSet"), "GET must not purge");
  assert.ok(code.includes("readAllReports"));
});

test("catalog reports admin mutations exist with admin+CSRF guards", () => {
  const code = src("app/api/admin/catalog/reports/[id]/route.ts");
  assert.ok(code.includes("updateCatalogReportStatusAdmin"));
  assert.ok(code.includes("deleteCatalogReportAdmin"));
  assert.ok(code.includes("restDenyPrivilegedAdminResponse"));
  assert.ok(code.includes("denyIfMutationOriginForbidden"));
});

test("DELETE /api/ads appends an audit log entry", () => {
  const code = src("app/api/ads/route.ts");
  assert.ok(code.includes("appendAdminAuditLog"));
  assert.ok(code.includes("listings_all_deleted"));
});

test("search page maps real price/createdAt instead of fabricated values", () => {
  const code = src("app/search/SearchPageClient.tsx");
  assert.ok(code.includes("r.createdAtMs"), "must use createdAtMs from search result");
  assert.ok(code.includes("r.price"), "must use price from search result");
  assert.ok(!code.includes("createdAt: Date.now()"), "must not fabricate createdAt");
});

test("service post form passes real specialization (was hardcoded empty)", () => {
  const code = src("app/post/service/page.tsx");
  assert.ok(code.includes("specialization: form.categoryName"), "must pass a real specialization value");
  assert.ok(!code.includes('specialization: ""'), "must not hardcode empty specialization");
});

test("category page uses isListingPubliclyListed for public filtering", () => {
  const code = src("app/category/[slug]/page.tsx");
  assert.ok(code.includes("isListingPubliclyListed"));
});

test("P2 migration file exists with justified objects", () => {
  const p = join(repoRoot, "db", "migrations", "20261019_p2_indexes_view_stats.sql");
  assert.equal(existsSync(p), true);
  const sql = readFileSync(p, "utf8");
  for (const needle of [
    "status = 'approved' WHERE status = 'published'",
    "listings_public_feed_created_idx",
    "listings_deleted_cleanup_idx",
    "catalog_reports_status_created_idx",
    "viewer_city",
    "listing_view_counts",
  ]) {
    assert.ok(sql.includes(needle), `migration must contain: ${needle}`);
  }
});

test("moderation-block enforcement covers chat send and upload", () => {
  for (const p of ["app/api/chats/send/route.ts", "app/api/chat/upload/route.ts"]) {
    assert.ok(src(p).includes("moderationBlockedForbidden"), `${p} must check moderation block`);
  }
});

test("public profile batch endpoint exists and caps ids", () => {
  const code = src("app/api/users/public/route.ts");
  assert.ok(code.includes("getPublicUserProfilesBatch"));
  assert.ok(code.includes("MAX_IDS"));
});

// ---------- Moderation-block enforcement coverage ----------

test("moderationBlockedForbidden returns 403 for blocked users, null otherwise", async () => {
  const { moderationBlockedForbidden } = require(L("serverUserModerationBlock.ts"));
  assert.equal(await moderationBlockedForbidden("u-free"), null);
  await blockStore.setUserModerationBlocked("u-banned", true, { reason: "test" });
  const res = await moderationBlockedForbidden("u-banned");
  assert.ok(res instanceof Response, "must return a Response");
  assert.equal(res.status, 403);
  const body = await res.json();
  assert.equal(body.error, "MODERATION_BLOCKED");
  await blockStore.setUserModerationBlocked("u-banned", false);
  assert.equal(await moderationBlockedForbidden("u-banned"), null);
});

const MOD_ENFORCED_ROUTES = [
  "app/api/chats/send/route.ts",
  "app/api/chat/upload/route.ts",
  "app/api/chats/[chatId]/sync/route.ts",
  "app/api/chat/register-message/route.ts",
  "app/api/chat/message-delete/route.ts",
  "app/api/chats/[chatId]/typing/route.ts",
  "app/api/chats/[chatId]/read/route.ts",
  "app/api/chats/[chatId]/deal-status/route.ts",
  "app/api/chats/[chatId]/crm/route.ts",
  "app/api/chats/[chatId]/ai-summary/route.ts",
  "app/api/chats/[chatId]/ai-tasks/route.ts",
  "app/api/chats/[chatId]/transcriptions/route.ts",
  "app/api/calls/start/route.ts",
  "app/api/calls/accept/route.ts",
  "app/api/calls/signal/route.ts",
  "app/api/upload/route.ts",
  "app/api/ai/quick-replies/route.ts",
  "app/api/trust/reply/route.ts",
  "app/api/listings/import-url/route.ts",
  "app/api/catalogs/companies/[slug]/claim/route.ts",
  "app/api/catalogs/companies/route.ts",
  "app/api/listings/route.ts",
  "app/api/listings/[id]/route.ts",
];

const MOD_EXEMPT_ROUTES = [
  // User recourse must stay available.
  "app/api/reports/route.ts",
  "app/api/support/route.ts",
  "app/api/support/[id]/message/route.ts",
  // Auth / account / security endpoints must keep working.
  "app/api/auth/login/route.ts",
  "app/api/auth/logout/route.ts",
  "app/api/auth/me/route.ts",
  "app/api/account/profile/route.ts",
  "app/api/account/change-password/route.ts",
  "app/api/account/delete-request/route.ts",
  // Privacy preference, not an abuse vector.
  "app/api/chats/users/block/route.ts",
];

// Call lifecycle-termination routes: moderation-blocked users must still be
// able to cancel/end/decline calls they participate in. Enforcement stays on
// start/accept/signal (initiating or advancing a call).
const CALL_TERMINATION_EXEMPT = [
  "app/api/calls/cancel/route.ts",
  "app/api/calls/end/route.ts",
  "app/api/calls/decline/route.ts",
];

test("all user-initiated mutation routes enforce moderationBlockedForbidden", () => {
  for (const p of MOD_ENFORCED_ROUTES) {
    const code = src(p);
    assert.ok(code.includes("moderationBlockedForbidden"), `${p} missing moderation block check`);
    assert.ok(code.includes("serverUserModerationBlock"), `${p} missing import`);
  }
});

test("recourse/auth/account routes are NOT moderation-blocked", () => {
  for (const p of MOD_EXEMPT_ROUTES) {
    const code = src(p);
    assert.ok(!code.includes("moderationBlockedForbidden"), `${p} must remain available`);
  }
});

test("call termination routes stay available to blocked users but keep authz", () => {
  for (const p of CALL_TERMINATION_EXEMPT) {
    const code = src(p);
    assert.ok(!code.includes("moderationBlockedForbidden"), `${p} must not be moderation-blocked`);
    // Session auth must remain.
    assert.ok(code.includes("getUserIdFromSessionCookie"), `${p} must require session`);
    assert.ok(code.includes('"UNAUTHORIZED"'), `${p} must reject unauthenticated callers`);
  }
  // Ownership/participant checks must remain intact.
  assert.ok(src("app/api/calls/cancel/route.ts").includes("cancelPendingCall(callId, userId)"));
  assert.ok(src("app/api/calls/end/route.ts").includes("participantIds.includes(userId)"));
  assert.ok(src("app/api/calls/decline/route.ts").includes("participantIds.includes(userId)"));
});

test("call initiation/advance routes remain moderation-enforced", () => {
  for (const p of [
    "app/api/calls/start/route.ts",
    "app/api/calls/accept/route.ts",
    "app/api/calls/signal/route.ts",
  ]) {
    const code = src(p);
    assert.ok(code.includes("moderationBlockedForbidden"), `${p} must enforce moderation block`);
    assert.ok(code.includes("participantIds.includes(userId)") || code.includes("isListingConversationParticipant") || code.includes("isCompanyConversationParticipant"), `${p} must keep participant authorization`);
  }
});

test("moderation checks use session-derived identity, never client-supplied ids", () => {
  for (const p of MOD_ENFORCED_ROUTES) {
    const code = src(p);
    // The check must reference the session-resolved variable, not a body field.
    assert.ok(
      /moderationBlockedForbidden\((uid|userId|ownerUserId|sessionUserId|auth\.userId)[^)]*\)/.test(code),
      `${p} must pass session-derived id to moderationBlockedForbidden`,
    );
  }
});
