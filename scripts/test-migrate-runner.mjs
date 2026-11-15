// Tests for scripts/db-migrate.mjs hardening (Task 5):
//  - checksum verification of applied migrations
//  - read-only inspection (no CREATE/DDL in --status/--dry-run paths)
//  - sanitized target parsing (no credentials)
//  - advisory-lock concurrency protection
//  - per-file transaction rollback on failure
//  - --mark-applied confirmation requirement
//
// All DB interaction is exercised through a fake pg.Pool — no real database.
// Usage: node scripts/test-migrate-runner.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");

const {
  parseDatabaseTarget,
  findChecksumMismatches,
  fetchAppliedReadOnly,
  markFilesApplied,
  runApply,
  askConfirmation,
  sha256File,
} = await import(pathToFileURL(join(repoRoot, "scripts", "db-migrate.mjs")).href);

// ---------- fake pg.Pool ----------

function makePool({ appliedRows, missingTracking = false, failSql = null } = {}) {
  const poolQueries = [];
  const clients = [];
  const pool = {
    async query(sql, params) {
      poolQueries.push({ sql, params });
      if (/SELECT name, sha256 FROM schema_migrations/.test(sql)) {
        if (missingTracking) {
          const e = new Error('relation "schema_migrations" does not exist');
          e.code = "42P01";
          throw e;
        }
        return { rows: (appliedRows ?? []).map(([name, sha256]) => ({ name, sha256 })) };
      }
      return { rows: [] };
    },
    async connect() {
      const client = {
        released: false,
        queries: [],
        async query(sql, params) {
          client.queries.push(sql);
          poolQueries.push({ sql, params, client: true });
          if (failSql && typeof sql === "string" && sql.includes(failSql)) {
            const e = new Error(`injected failure near: ${failSql}`);
            e.code = "XX000";
            throw e;
          }
          return { rows: [] };
        },
        release() {
          client.released = true;
        },
      };
      clients.push(client);
      return client;
    },
  };
  return { pool, poolQueries, clients };
}

function makeFiles() {
  const dir = mkdtempSync(join(tmpdir(), "haliwali-mig-"));
  const defs = [
    ["001_a.sql", "CREATE TABLE IF NOT EXISTS a (id TEXT);"],
    ["002_b.sql", "CREATE TABLE IF NOT EXISTS b (id TEXT);"],
  ];
  return defs.map(([name, sql]) => {
    const path = join(dir, name);
    writeFileSync(path, sql, "utf8");
    return { name, path };
  });
}

const silent = { log: () => {} };

// ---------- target parsing ----------

test("parseDatabaseTarget: never exposes credentials, classifies local vs remote", () => {
  const local = parseDatabaseTarget("postgresql://user:secret@127.0.0.1:5432/haliwali");
  assert.equal(local.isLocal, true);
  assert.equal(local.database, "haliwali");
  assert.ok(!local.display.includes("secret"), "display must not contain password");
  assert.ok(!local.display.includes("user:"), "display must not contain userinfo");
  assert.match(local.display, /127\.0\.0\.1:5432\/haliwali/);

  const remote = parseDatabaseTarget("postgresql://u:p@db.timeweb.cloud:5432/prod_db?sslmode=require");
  assert.equal(remote.isLocal, false);
  assert.equal(remote.host, "db.timeweb.cloud");
  assert.equal(remote.database, "prod_db");
  assert.ok(!remote.display.includes("u:p"));
  assert.ok(!remote.display.includes("secret"));

  const sock = parseDatabaseTarget("postgres:///haliwali");
  assert.equal(sock.isLocal, true, "unix-socket style URL is local");
});

// ---------- checksum verification ----------

test("findChecksumMismatches: matching checksums pass, changed files fail loudly", () => {
  const files = makeFiles();
  const good = new Map(files.map((f) => [f.name, sha256File(f.path)]));
  assert.deepEqual(findChecksumMismatches(files, good), []);

  const bad = new Map(good);
  bad.set("001_a.sql", "0".repeat(64));
  const mismatches = findChecksumMismatches(files, bad);
  assert.equal(mismatches.length, 1);
  assert.match(mismatches[0], /001_a\.sql/);
  assert.match(mismatches[0], /changed since it was applied/);
});

// ---------- read-only inspection ----------

test("fetchAppliedReadOnly: missing schema_migrations handled gracefully, no DDL issued", async () => {
  const { pool, poolQueries } = makePool({ missingTracking: true });
  const res = await fetchAppliedReadOnly(pool);
  assert.equal(res.available, false);
  assert.equal(res.map.size, 0);
  for (const q of poolQueries) {
    assert.ok(!/CREATE\s+TABLE/i.test(q.sql), "inspection must not create tables");
    assert.ok(!/INSERT|UPDATE|DELETE/i.test(q.sql), "inspection must not write");
  }
});

// ---------- apply pipeline ----------

test("runApply: advisory lock wraps the run, per-file transactions, checksums recorded", async () => {
  const files = makeFiles();
  const { pool, poolQueries, clients } = makePool({ appliedRows: [] });
  const res = await runApply({ pool, files, ...silent });
  assert.equal(res.failed, null);
  assert.deepEqual(res.applied, ["001_a.sql", "002_b.sql"]);

  const sqls = poolQueries.map((q) => q.sql);
  const lockIdx = sqls.findIndex((s) => /pg_advisory_lock/.test(s));
  const unlockIdx = sqls.findIndex((s) => /pg_advisory_unlock/.test(s));
  const firstBegin = sqls.findIndex((s) => s === "BEGIN");
  assert.ok(lockIdx !== -1 && lockIdx < firstBegin, "advisory lock before first migration");
  assert.ok(unlockIdx !== -1 && unlockIdx > sqls.lastIndexOf("COMMIT"), "unlock after all commits");

  // each file: BEGIN -> sql -> INSERT tracking -> COMMIT on the same client
  const migClients = clients.filter((c) => c.queries.includes("BEGIN"));
  assert.equal(migClients.length, 2);
  for (const c of migClients) {
    const i = c.queries.indexOf("BEGIN");
    assert.match(c.queries[i + 1], /CREATE TABLE/);
    assert.match(c.queries[i + 2], /INSERT INTO schema_migrations/);
    assert.equal(c.queries[i + 3], "COMMIT");
    assert.equal(c.released, true);
  }
});

test("runApply: checksum mismatch aborts before any migration runs", async () => {
  const files = makeFiles();
  const { pool, poolQueries } = makePool({
    appliedRows: [["001_a.sql", "f".repeat(64)]],
  });
  await assert.rejects(() => runApply({ pool, files, ...silent }), /changed on disk/);
  assert.ok(!poolQueries.some((q) => q.sql === "BEGIN"), "no migration may start after mismatch");
});

test("runApply: failed migration rolls back and later files are not attempted", async () => {
  const files = makeFiles();
  const { pool, clients } = makePool({ appliedRows: [], failSql: "NOT EXISTS b" });
  const res = await runApply({ pool, files, ...silent });
  assert.equal(res.failed, "002_b.sql");
  assert.deepEqual(res.applied, ["001_a.sql"]);

  const failedClient = clients.find((c) => c.queries.some((s) => /NOT EXISTS b/.test(s)));
  assert.ok(failedClient, "expected a client that ran 002_b");
  assert.ok(failedClient.queries.includes("ROLLBACK"), "failed file must roll back");
  assert.ok(!failedClient.queries.includes("COMMIT"), "failed file must not commit");
});

// ---------- mark-applied ----------

test("markFilesApplied: records checksum without executing SQL", async () => {
  const files = makeFiles();
  const { pool, poolQueries } = makePool({});
  const marked = await markFilesApplied({ pool, files, names: ["001_a.sql"] });
  assert.deepEqual(marked, ["001_a.sql"]);
  const insert = poolQueries.find((q) => /INSERT INTO schema_migrations/.test(q.sql));
  assert.ok(insert);
  assert.equal(insert.params[0], "001_a.sql");
  assert.equal(insert.params[1], sha256File(files[0].path));
  assert.ok(!poolQueries.some((q) => q.sql === "BEGIN"), "mark-applied must not run migrations");
});

test("markFilesApplied: unknown file rejected", async () => {
  const files = makeFiles();
  const { pool } = makePool({});
  await assert.rejects(() => markFilesApplied({ pool, files, names: ["nope.sql"] }), /Unknown migration/);
});

test("askConfirmation: refuses without TTY or --yes", async () => {
  const noTty = { isTTY: false };
  assert.equal(await askConfirmation("sure?", { input: noTty, output: process.stdout }), false);
  assert.equal(await askConfirmation("sure?", { assumeYes: true, input: noTty, output: process.stdout }), true);
});
