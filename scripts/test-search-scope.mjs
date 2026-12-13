// P0-2 regression tests: geographic scope must be applied BEFORE the result
// cap — batched fetching must find in-scope rows beyond the first SQL LIMIT,
// and safe scope predicates must appear in the generated SQL.
// Usage: node scripts/test-search-scope.mjs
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
process.chdir(mkdtempSync(join(tmpdir(), "haliwali-search-")));
process.env.DATABASE_URL = "postgres://u:p@127.0.0.1:1/db";

const pgModule = require("pg");
let queryHandler = null;
const queries = [];

class FakeClient {
  async query(sql, params) {
    queries.push({ sql: String(sql), params });
    if (queryHandler) return queryHandler(String(sql), params);
    return { rows: [], rowCount: 0 };
  }
  release() {}
}
class FakePool {
  async connect() {
    return new FakeClient();
  }
  async query(sql, params) {
    queries.push({ sql: String(sql), params });
    if (queryHandler) return queryHandler(String(sql), params);
    return { rows: [], rowCount: 0 };
  }
  on() {}
  async end() {}
}
pgModule.Pool = FakePool;

// Resolve the "@/*" tsconfig alias ("@/*" -> "./*") for the CJS transpile hook.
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

const { globalSearchListings } = require(join(repoRoot, "app", "lib", "serverGlobalSearch.ts"));

function makeRow(i, overrides = {}) {
  return {
    id: `listing-${i}`,
    edit_token: "tok",
    owner_id: "owner",
    type: "product_sell",
    status: "auto",
    deal_status: "active",
    listing_lifecycle: "live",
    title: "Объявление",
    description: "тест",
    category_name: "",
    category_slug: "",
    specialization: "",
    city: "",
    address: null,
    latitude: null,
    longitude: null,
    photos: [],
    created_at: 1000 + i,
    updated_at: 1000 + i,
    search_score: 50 - i * 0.001,
    ...overrides,
  };
}

function batchOf(n, overrides) {
  return Array.from({ length: n }, (_, i) => makeRow(i, typeof overrides === "function" ? overrides(i) : overrides));
}

test("city scope: in-scope results found beyond first SQL batch (OFFSET paging)", async () => {
  queries.length = 0;
  let call = 0;
  queryHandler = () => {
    call += 1;
    // Batch 1: 200 rows all in Sochi — out of scope for Moscow.
    // Batch 2: a few Moscow rows — in scope.
    return { rows: call === 1 ? batchOf(200, { city: "Сочи" }) : batchOf(5, { city: "Москва" }) };
  };
  const { results } = await globalSearchListings({
    query: "диван",
    limit: 10,
    scope: { label: "Москва", type: "city", region: "Москва" },
    logAnalytics: false,
  });
  assert.ok(results.length > 0, "expected in-scope results from second batch");
  assert.ok(results.every((r) => r.city === "Москва"));
  assert.equal(queries.length, 2, "must fetch a second OFFSET batch");
  assert.match(queries[0].sql, /latitude BETWEEN|г\\\.\?/, "city scope emits SQL predicate");
  // Second call carries OFFSET = 200.
  assert.equal(queries[1].params[queries[1].params.length - 1], 200);
});

test("point scope: bbox predicate pushed into SQL", async () => {
  queries.length = 0;
  queryHandler = () => ({
    rows: batchOf(3, { city: "Москва", latitude: 55.76, longitude: 37.62 }),
  });
  const { results } = await globalSearchListings({
    query: "диван",
    limit: 10,
    scope: { label: "Точка", type: "point", lat: 55.75, lng: 37.61, radiusKm: 10 },
    logAnalytics: false,
  });
  assert.ok(results.length > 0);
  assert.match(queries[0].sql, /l\.latitude BETWEEN \$3 AND \$4 AND l\.longitude BETWEEN \$5 AND \$6/);
  // Bbox params present: latMin < 55.75 < latMax, lngMin < 37.61 < lngMax.
  const p = queries[0].params;
  assert.ok(p[2] < 55.75 && p[3] > 55.75 && p[4] < 37.61 && p[5] > 37.61);
});

test("country scope: no scope predicate, single batch suffices", async () => {
  queries.length = 0;
  queryHandler = () => ({ rows: batchOf(15, { city: "Казань" }) });
  const { results } = await globalSearchListings({
    query: "диван",
    limit: 10,
    scope: { label: "Вся Россия", type: "country" },
    logAnalytics: false,
  });
  assert.equal(results.length, 10);
  assert.equal(queries.length, 1);
  assert.ok(!/latitude BETWEEN/.test(queries[0].sql));
});

test("region scope: no unsafe SQL predicate; batching still yields scoped rows", async () => {
  queries.length = 0;
  let call = 0;
  queryHandler = () => {
    call += 1;
    return {
      rows:
        call === 1
          ? batchOf(200, { city: "Казань" })
          : batchOf(4, { city: "Москва" }),
    };
  };
  const { results } = await globalSearchListings({
    query: "диван",
    limit: 10,
    scope: { label: "Москва", type: "region", region: "Москва" },
    logAnalytics: false,
  });
  assert.equal(queries.length, 2);
  assert.ok(!/latitude BETWEEN/.test(queries[0].sql), "region scope must not emit unsafe predicate");
  assert.ok(results.length > 0);
});
