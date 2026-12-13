// P0-5 regression tests: pgPool hardening — timeouts, SSL policy, error handler.
// Usage: node scripts/test-pg-pool.mjs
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
process.chdir(mkdtempSync(join(tmpdir(), "haliwali-pgpool-")));

const pgModule = require("pg");
const poolConfigs = [];
const poolHandlers = [];

class FakePool {
  constructor(config) {
    this.config = config;
    poolConfigs.push(config);
  }
  on(event, handler) {
    poolHandlers.push({ event, handler });
  }
  async connect() {
    return { query: async () => ({ rows: [], rowCount: 0 }), release() {} };
  }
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

const pgPoolPath = join(repoRoot, "app", "lib", "pgPool.ts");

function freshPgPool() {
  delete require.cache[require.resolve(pgPoolPath)];
  return require(pgPoolPath);
}

function setDb(url) {
  process.env.DATABASE_URL = url;
}

test("localhost DATABASE_URL: plaintext ssl, all timeouts configured, error handler attached", () => {
  delete process.env.NODE_ENV;
  setDb("postgres://u:p@localhost:5432/haliwali");
  const { getPool } = freshPgPool();
  const p = getPool();
  const cfg = poolConfigs[poolConfigs.length - 1];
  assert.equal(cfg.max, 15);
  assert.equal(cfg.idleTimeoutMillis, 30_000);
  assert.equal(cfg.connectionTimeoutMillis, 10_000);
  assert.equal(cfg.statement_timeout, 30_000);
  assert.equal(cfg.query_timeout, 45_000);
  assert.equal(cfg.ssl, undefined, "localhost must stay plaintext");
  assert.ok(poolHandlers.some((h) => h.event === "error"), "pool.on('error') must be registered");
  assert.ok(p);
});

test("non-local host + production + no sslmode → getPool throws", () => {
  process.env.NODE_ENV = "production";
  setDb("postgres://u:p@db.example.com:5432/haliwali");
  const { getPool } = freshPgPool();
  assert.throws(() => getPool(), /sslmode/);
});

test("non-local host + production + sslmode=disable → allowed, ssl false", () => {
  process.env.NODE_ENV = "production";
  setDb("postgres://u:p@db.example.com:5432/haliwali?sslmode=disable");
  const { getPool } = freshPgPool();
  getPool();
  const cfg = poolConfigs[poolConfigs.length - 1];
  assert.equal(cfg.ssl, false);
});

test("non-local host + production + sslmode=require → ssl left to pg parser", () => {
  process.env.NODE_ENV = "production";
  setDb("postgres://u:p@db.example.com:5432/haliwali?sslmode=require");
  const { getPool } = freshPgPool();
  getPool();
  const cfg = poolConfigs[poolConfigs.length - 1];
  assert.equal(cfg.ssl, undefined);
});

test("non-local host + development + no sslmode → ssl with rejectUnauthorized=false", () => {
  process.env.NODE_ENV = "development";
  setDb("postgres://u:p@db.example.com:5432/haliwali");
  const { getPool } = freshPgPool();
  getPool();
  const cfg = poolConfigs[poolConfigs.length - 1];
  assert.deepEqual(cfg.ssl, { rejectUnauthorized: false });
});

test("127.0.0.1 and ::1 treated as local", () => {
  delete process.env.NODE_ENV;
  for (const host of ["127.0.0.1", "[::1]"]) {
    setDb(`postgres://u:p@${host}:5432/db`);
    const { getPool } = freshPgPool();
    getPool();
    const cfg = poolConfigs[poolConfigs.length - 1];
    assert.equal(cfg.ssl, undefined, `${host} must be plaintext`);
  }
});

test("pool error handler logs idle-client errors without throwing", () => {
  delete process.env.NODE_ENV;
  setDb("postgres://u:p@localhost:5432/db");
  const { getPool } = freshPgPool();
  getPool();
  const handler = poolHandlers.filter((h) => h.event === "error").pop();
  assert.ok(handler);
  const origError = console.error;
  let logged = null;
  console.error = (...args) => {
    logged = args;
  };
  try {
    handler.handler(new Error("idle boom"));
  } finally {
    console.error = origError;
  }
  assert.ok(logged, "error handler must log");
});
