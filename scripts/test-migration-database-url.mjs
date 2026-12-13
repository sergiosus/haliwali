#!/usr/bin/env node
/**
 * Tests for MIGRATION_DATABASE_URL resolution in scripts/db-migrate.mjs
 * and the guarantee that runtime code never uses migration credentials.
 * Run: node scripts/test-migration-database-url.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { resolveMigrationDatabaseUrl, parseDatabaseTarget } = await import(
  "./db-migrate.mjs"
);

test("MIGRATION_DATABASE_URL wins over DATABASE_URL", () => {
  const r = resolveMigrationDatabaseUrl({
    MIGRATION_DATABASE_URL: "postgres://mig:s3cret@db:5432/haliwali",
    DATABASE_URL: "postgres://app:s3cret@db:5432/haliwali",
  });
  assert.equal(r.url, "postgres://mig:s3cret@db:5432/haliwali");
  assert.equal(r.source, "MIGRATION_DATABASE_URL");
  assert.equal(r.fallback, false);
});

test("falls back to DATABASE_URL when migration URL unset", () => {
  const r = resolveMigrationDatabaseUrl({
    DATABASE_URL: "postgres://app:x@localhost/haliwali",
  });
  assert.equal(r.url, "postgres://app:x@localhost/haliwali");
  assert.equal(r.source, "DATABASE_URL");
  assert.equal(r.fallback, true);
});

test("MIGRATION_DATABASE_URL alone is sufficient", () => {
  const r = resolveMigrationDatabaseUrl({
    MIGRATION_DATABASE_URL: "postgres://mig:x@localhost/haliwali",
  });
  assert.equal(r.url, "postgres://mig:x@localhost/haliwali");
  assert.equal(r.fallback, false);
});

test("empty/whitespace values treated as unset", () => {
  const r = resolveMigrationDatabaseUrl({
    MIGRATION_DATABASE_URL: "   ",
    DATABASE_URL: "postgres://app:x@localhost/db",
  });
  assert.equal(r.fallback, true);
  assert.equal(r.url, "postgres://app:x@localhost/db");
});

test("returns empty when neither is set", () => {
  const r = resolveMigrationDatabaseUrl({});
  assert.equal(r.url, "");
  assert.equal(r.source, "none");
});

test("migration target display never leaks credentials", () => {
  const t = parseDatabaseTarget("postgres://user:SUPERSECRET@db.example.com:5432/haliwali");
  assert.equal(t.display, "db.example.com:5432/haliwali");
  assert.ok(!t.display.includes("SUPERSECRET"));
  assert.ok(!t.display.includes("user"));
});

test("runtime app code never references MIGRATION_DATABASE_URL", () => {
  // Walk app/ and collect all source files; none may read the migration URL.
  const offenders = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) {
        if (name === "node_modules" || name === ".next") continue;
        walk(p);
      } else if (/\.(ts|tsx|js|mjs)$/.test(name)) {
        const src = readFileSync(p, "utf8");
        if (src.includes("MIGRATION_DATABASE_URL")) offenders.push(p);
      }
    }
  };
  walk(join(root, "app"));
  assert.deepEqual(offenders, [], `runtime files referencing MIGRATION_DATABASE_URL: ${offenders.join(", ")}`);
});

test("pgPool uses DATABASE_URL only", () => {
  const src = readFileSync(join(root, "app/lib/pgPool.ts"), "utf8");
  assert.ok(src.includes("DATABASE_URL"));
  assert.ok(!src.includes("MIGRATION_DATABASE_URL"));
});
