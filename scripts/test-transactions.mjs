// Regression tests for withPgTransaction and same-client transaction composition.
// Usage: node scripts/test-transactions.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const require = createRequire(join(repoRoot, "package.json"));
process.chdir(mkdtempSync(join(tmpdir(), "haliwali-tx-")));

process.env.DATABASE_URL = "postgres://user:pass@localhost:5432/haliwali_test";
delete process.env.NODE_ENV;

// Fake pg.Pool — patched before pgPool.ts is required so getPool() builds it.
const pgModule = require("pg");
const clients = [];
let connectCalls = 0;
let nextClientFactory = null;

function makeClient({ failOn } = {}) {
  const calls = [];
  const client = {
    calls,
    released: false,
    async query(sql, params) {
      calls.push({ sql: String(sql), params });
      if (failOn && String(sql).includes(failOn)) {
        const e = new Error(`forced failure on: ${failOn}`);
        e.code = "XX000";
        throw e;
      }
      if (/SELECT id FROM listings WHERE owner_id/.test(String(sql))) {
        return { rows: [{ id: "listing-1" }], rowCount: 1 };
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
  constructor() {
    this.ended = false;
  }
  async connect() {
    connectCalls += 1;
    const client = nextClientFactory ? nextClientFactory() : makeClient();
    nextClientFactory = null;
    return client;
  }
  on() {}
  async end() {
    this.ended = true;
  }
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

const { withPgTransaction, usesPostgres } = require(join(repoRoot, "app", "lib", "pgPool.ts"));
const { deleteListingsByOwner } = require(join(repoRoot, "app", "lib", "serverListingsStore.ts"));
const { upsertSupportTicket } = require(join(repoRoot, "app", "lib", "serverSupportStore.ts"));

test("usesPostgres true with DATABASE_URL", () => {
  assert.equal(usesPostgres(), true);
});

test("withPgTransaction commits on success and releases client", async () => {
  const before = connectCalls;
  const result = await withPgTransaction(async (client) => {
    await client.query("SELECT 1");
    return 42;
  });
  assert.equal(result, 42);
  assert.equal(connectCalls, before + 1);
  const c = clients[clients.length - 1];
  assert.deepEqual(
    c.calls.map((x) => x.sql.trim().split(/\s+/)[0]),
    ["BEGIN", "SELECT", "COMMIT"],
  );
  assert.equal(c.released, true);
});

test("withPgTransaction rolls back and releases when fn throws", async () => {
  const before = connectCalls;
  const boom = new Error("boom");
  await assert.rejects(
    withPgTransaction(async (client) => {
      await client.query("INSERT INTO t VALUES (1)");
      throw boom;
    }),
    (e) => e === boom,
  );
  assert.equal(connectCalls, before + 1);
  const c = clients[clients.length - 1];
  assert.deepEqual(
    c.calls.map((x) => x.sql.trim().split(/\s+/)[0]),
    ["BEGIN", "INSERT", "ROLLBACK"],
  );
  assert.equal(c.released, true);
});

test("withPgTransaction releases when COMMIT fails", async () => {
  nextClientFactory = () => makeClient({ failOn: "COMMIT" });
  await assert.rejects(withPgTransaction(async () => "x"), /forced failure/);
  const c = clients[clients.length - 1];
  const ops = c.calls.map((x) => x.sql.trim());
  assert.ok(ops.includes("BEGIN"));
  assert.ok(ops.some((s) => s.startsWith("ROLLBACK")));
  assert.equal(c.released, true);
});

test("withPgTransaction releases when BEGIN fails", async () => {
  nextClientFactory = () => makeClient({ failOn: "BEGIN" });
  await assert.rejects(withPgTransaction(async () => "x"), /forced failure/);
  const c = clients[clients.length - 1];
  assert.equal(c.released, true);
});

test("withPgTransaction propagates original error even if ROLLBACK fails", async () => {
  const c = makeClient();
  const origQuery = c.query.bind(c);
  c.query = async (sql, params) => {
    if (String(sql).includes("ROLLBACK")) throw new Error("rollback failed");
    return origQuery(sql, params);
  };
  nextClientFactory = () => c;
  const boom = new Error("original");
  await assert.rejects(
    withPgTransaction(async () => {
      throw boom;
    }),
    (e) => e === boom,
  );
  assert.equal(c.released, true);
});

test("deleteListingsByOwner runs all statements on one transaction client", async () => {
  const before = connectCalls;
  await deleteListingsByOwner("user-1");
  assert.equal(connectCalls, before + 1);
  const c = clients[clients.length - 1];
  const sqls = c.calls.map((x) => x.sql);
  assert.match(sqls[0], /^BEGIN/);
  assert.ok(sqls.some((s) => /SELECT id FROM listings WHERE owner_id/.test(s)));
  assert.ok(sqls.some((s) => /^DELETE FROM listings WHERE owner_id/.test(s)));
  assert.ok(sqls.some((s) => /DELETE FROM reports/.test(s)));
  assert.match(sqls[sqls.length - 1], /^COMMIT/);
  assert.equal(c.released, true);
});

test("upsertSupportTicket wraps ticket + messages in one transaction", async () => {
  const before = connectCalls;
  await upsertSupportTicket({
    id: "t-1",
    userId: "user-1",
    category: "general",
    subject: "hi",
    status: "open",
    createdAt: 1,
    updatedAt: 2,
    messages: [
      { id: "m-1", role: "user", text: "hello", createdAt: 1 },
    ],
  });
  assert.equal(connectCalls, before + 1);
  const c = clients[clients.length - 1];
  const sqls = c.calls.map((x) => x.sql);
  assert.match(sqls[0], /^BEGIN/);
  assert.ok(sqls.some((s) => /INSERT INTO support_tickets/.test(s)));
  assert.ok(sqls.some((s) => /INSERT INTO support_messages/.test(s)));
  assert.match(sqls[sqls.length - 1], /^COMMIT/);
  assert.equal(c.released, true);
});
