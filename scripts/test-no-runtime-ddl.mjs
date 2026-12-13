// P0-4 regression tests: no runtime DDL may execute on request paths.
// Schema is owned by versioned migrations under db/migrations/.
// Usage: node scripts/test-no-runtime-ddl.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

const DDL_RE = /\b(CREATE\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?["'`\w]|ALTER\s+TABLE\s+["'`\w]|CREATE\s+(UNIQUE\s+)?INDEX\s+(IF\s+NOT\s+EXISTS\s+)?["'`\w]|DROP\s+CONSTRAINT\s+IF\s+EXISTS|ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS|DROP\s+TABLE\s+(IF\s+EXISTS\s+)?["'`\w]|TRUNCATE\s+(TABLE|ONLY))\b/i;

test("no runtime DDL statements in app request-path source", () => {
  const offenders = [];
  for (const f of walk(join(root, "app"))) {
    const src = readFileSync(f, "utf8");
    // Allow mentions inside comments only — strip line comments and block comments crudely.
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
    if (DDL_RE.test(code)) offenders.push(f);
  }
  assert.deepEqual(offenders, [], `runtime DDL found in: ${offenders.join(", ")}`);
});

test("company chat schema is covered by migrations", () => {
  const chats = readFileSync(join(root, "db/migrations/20260526_company_chats.sql"), "utf8");
  const providers = readFileSync(join(root, "db/migrations/20260528_chat_message_providers.sql"), "utf8");
  for (const needle of ["company_conversations", "company_messages", "participant_ids", "company_messages_recipient_read_at_idx"]) {
    assert.ok(chats.includes(needle), `missing ${needle} in company_chats migration`);
  }
  for (const needle of ["provider", "external_message_id", "provider_metadata", "company_messages_external_mirror_uidx"]) {
    assert.ok(providers.includes(needle), `missing ${needle} in providers migration`);
  }
});

test("catalog schema is covered by migrations", () => {
  const catalogs = readFileSync(join(root, "db/migrations/20260521_catalogs.sql"), "utf8");
  const origin = readFileSync(join(root, "db/migrations/20260526_catalog_company_origin.sql"), "utf8");
  const claims = readFileSync(join(root, "db/migrations/20260526_catalog_company_claims.sql"), "utf8");
  assert.ok(catalogs.includes("INSERT INTO catalog_categories"), "category seed missing");
  for (const slug of ["auto", "stroitelstvo", "remont", "perevozki", "tekhnika", "magaziny", "drugie"]) {
    assert.ok(catalogs.includes(`'${slug}'`), `category ${slug} missing from seed`);
  }
  for (const needle of ["origin", "catalog_companies_origin_check", "idx_catalog_companies_origin"]) {
    assert.ok(origin.includes(needle), `missing ${needle} in origin migration`);
  }
  for (const needle of ["catalog_company_claim_requests", "profile_status", "claimed_by_user_id", "verified_at"]) {
    assert.ok(claims.includes(needle), `missing ${needle} in claims migration`);
  }
});

test("ensureCatalogReady no longer executes runtime DDL", () => {
  const src = readFileSync(join(root, "app/lib/serverCatalogStore.ts"), "utf8");
  const fn = src.slice(src.indexOf("export async function ensureCatalogReady"));
  const body = fn.slice(0, fn.indexOf("\n}"));
  assert.ok(!/pg\.|pool\.query|CREATE |ALTER /i.test(body), "ensureCatalogReady must not run DDL");
});

test("removed helpers are gone from request paths", () => {
  const chats = readFileSync(join(root, "app/lib/serverCompanyChatsStore.ts"), "utf8");
  const catalogPg = readFileSync(join(root, "app/lib/serverCatalogPg.ts"), "utf8");
  const draftPg = readFileSync(join(root, "app/lib/serverCatalogImportDraftPg.ts"), "utf8");
  assert.ok(!chats.includes("ensureCompanyChatTables"), "ensureCompanyChatTables still referenced");
  assert.ok(!catalogPg.includes("pgEnsureCategoriesSeeded"), "pgEnsureCategoriesSeeded still defined/called");
  assert.ok(!draftPg.includes("pgEnsureCategoriesSeeded"), "draft pg still calls pgEnsureCategoriesSeeded");
});
