// Static checks for db/migrations/*.sql — ordering, naming, destructive ops.
// Usage: node scripts/test-migrations.mjs  (or via npm run test:migrations)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const migDir = join(root, "db", "migrations");

const files = readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort();
function stripSqlComments(sql) {
  return sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
}
const contents = new Map(files.map((f) => [f, stripSqlComments(readFileSync(join(migDir, f), "utf8"))]));

test("migration filenames are unique and sortable", () => {
  assert.equal(new Set(files).size, files.length);
  const sorted = [...files].sort();
  assert.deepEqual(files, sorted, "readdir order must equal lexical sort order");
});

test("schema baseline sorts first", () => {
  assert.equal(files[0], "00000000_schema_baseline.sql");
});

test("no DROP TABLE or TRUNCATE in migrations", () => {
  for (const [f, sql] of contents) {
    assert.ok(!/DROP\s+TABLE/i.test(sql), `${f} contains DROP TABLE`);
    assert.ok(!/TRUNCATE/i.test(sql), `${f} contains TRUNCATE`);
  }
});

test("all CREATE TABLE statements are idempotent (IF NOT EXISTS)", () => {
  for (const [f, sql] of contents) {
    for (const m of sql.matchAll(/CREATE\s+TABLE\s+(?!IF\s+NOT\s+EXISTS)/gi)) {
      assert.fail(`${f}: non-idempotent CREATE TABLE near offset ${m.index}`);
    }
  }
});

test("DELETE FROM is limited to known-safe migrations", () => {
  // Row deletion inside migrations is only allowed where historically required
  // (AI-summary dedup). UPDATE-based status normalization is permitted.
  const allowedDelete = new Set(["20260529_chat_ai_summaries_json.sql"]);
  const updateFiles = [];
  for (const [f, sql] of contents) {
    if (/\bDELETE\s+FROM\b/i.test(sql)) {
      assert.ok(allowedDelete.has(f), `${f} contains DELETE FROM — add to allowlist only after review`);
    }
    if (/\bUPDATE\s+[a-z_]+\s+SET\b/i.test(sql)) updateFiles.push(f);
  }
  if (updateFiles.length) console.log(`note: UPDATEs present in: ${updateFiles.join(", ")}`);
});

test("db-schema-check static inventory runs and finds tables", () => {
  const out = execFileSync("node", [join(root, "scripts", "db-schema-check.mjs")], {
    encoding: "utf8",
  });
  const m = out.match(/Tables\s+:\s+(\d+)/);
  assert.ok(m, "inventory output missing table count");
  assert.ok(Number(m[1]) >= 40, `expected >=40 tables, got ${m[1]}`);
});
