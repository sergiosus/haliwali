// Haliwali schema inventory + consistency checker.
//
// Modes:
//   node scripts/db-schema-check.mjs                 # static inventory from db/*.sql
//   DATABASE_URL=postgres://... node scripts/db-schema-check.mjs --db
//                                                     # diff expected schema vs live DB
//
// The parser is intentionally simple: it understands CREATE TABLE (...) blocks,
// ALTER TABLE ... ADD COLUMN IF NOT EXISTS, and CREATE [UNIQUE] INDEX statements.
// It is a verification aid, not a DDL generator — it never modifies anything.

import { readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dbDir = join(root, "db");
const migDir = join(dbDir, "migrations");

const SQL_FILES = [
  join(dbDir, "schema.sql"),
  join(dbDir, "init.sql"),
  ...readdirSync(migDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => join(migDir, f)),
];

// table -> { columns: Map<name, {type, sources:Set}>, indexes: Set, sources:Set }
const schema = new Map();

function tableEntry(name) {
  if (!schema.has(name)) schema.set(name, { columns: new Map(), indexes: new Set(), sources: new Set() });
  return schema.get(name);
}

function addColumn(table, col, type, source) {
  const t = tableEntry(table);
  if (!t.columns.has(col)) t.columns.set(col, { type, sources: new Set() });
  t.columns.get(col).sources.add(source);
  t.sources.add(source);
}

function addIndex(table, indexName, source) {
  tableEntry(table).indexes.add(indexName);
  tableEntry(table).sources.add(source);
}

const CREATE_TABLE_RE = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_][a-z0-9_]*)\s*\(([\s\S]*?)\)\s*;/gi;
const ALTER_ADD_COL_RE = /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?([a-z_][a-z0-9_]*)\s+ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_][a-z0-9_]*)\s+([^,;)]+)/gi;
const CREATE_INDEX_RE = /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_][a-z0-9_]*)\s+ON\s+([a-z_][a-z0-9_]*)/gi;

const CONSTRAINT_LINE_RE = /^\s*(PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK|CONSTRAINT|EXCLUDE)\b/i;

for (const file of SQL_FILES) {
  const src = file.replace(/\\/g, "/");
  const rel = src.slice(src.indexOf("/db/") + 4);
  const sql = readFileSync(file, "utf8");

  for (const m of sql.matchAll(CREATE_TABLE_RE)) {
    const [, table, body] = m;
    tableEntry(table).sources.add(rel);
    for (const rawLine of body.split("\n")) {
      const line = rawLine.trim().replace(/,$/, "").trim();
      if (!line || CONSTRAINT_LINE_RE.test(line)) continue;
      const colMatch = line.match(/^([a-z_][a-z0-9_]*)\s+(.+)$/i);
      if (!colMatch) continue;
      const [, col, type] = colMatch;
      addColumn(table, col, type.trim(), rel);
    }
  }

  for (const m of sql.matchAll(ALTER_ADD_COL_RE)) {
    const [, table, col, type] = m;
    addColumn(table, col, type.trim(), rel);
  }

  for (const m of sql.matchAll(CREATE_INDEX_RE)) {
    const [, indexName, table] = m;
    addIndex(table, indexName, rel);
  }
}

// ---- report ----

const args = new Set(process.argv.slice(2));

if (!args.has("--db")) {
  const tables = [...schema.keys()].sort();
  let colCount = 0;
  let idxCount = 0;
  for (const t of schema.values()) {
    colCount += t.columns.size;
    idxCount += t.indexes.size;
  }
  console.log(`Haliwali schema inventory (static, from db/*.sql)`);
  console.log(`SQL files parsed : ${SQL_FILES.length}`);
  console.log(`Tables           : ${tables.length}`);
  console.log(`Columns          : ${colCount}`);
  console.log(`Indexes          : ${idxCount}`);
  console.log("");
  for (const name of tables) {
    const t = schema.get(name);
    console.log(`${name}  (${t.columns.size} cols, ${t.indexes.size} idx)`);
  }
  process.exit(0);
}

// ---- live diff mode ----

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  console.error("DATABASE_URL is required for --db mode. Use an isolated/test database only.");
  process.exit(2);
}

const { default: pg } = await import("pg");
const pool = new pg.Pool({ connectionString: databaseUrl });

try {
  const { rows: tableRows } = await pool.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'`,
  );
  const liveTables = new Set(tableRows.map((r) => r.table_name));

  const { rows: colRows } = await pool.query(
    `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema='public'`,
  );
  const liveCols = new Map();
  for (const r of colRows) {
    if (!liveCols.has(r.table_name)) liveCols.set(r.table_name, new Set());
    liveCols.get(r.table_name).add(r.column_name);
  }

  const { rows: idxRows } = await pool.query(
    `SELECT tablename, indexname FROM pg_indexes WHERE schemaname='public'`,
  );
  const liveIdx = new Map();
  for (const r of idxRows) {
    if (!liveIdx.has(r.tablename)) liveIdx.set(r.tablename, new Set());
    liveIdx.get(r.tablename).add(r.indexname);
  }

  let missingTables = 0;
  let missingCols = 0;
  let missingIdx = 0;

  for (const [table, t] of [...schema.entries()].sort()) {
    if (!liveTables.has(table)) {
      console.log(`MISSING TABLE : ${table}`);
      missingTables++;
      continue; // columns/indexes reported via the table itself
    }
    const liveColSet = liveCols.get(table) ?? new Set();
    for (const col of t.columns.keys()) {
      if (!liveColSet.has(col)) {
        console.log(`MISSING COLUMN: ${table}.${col}`);
        missingCols++;
      }
    }
    const liveIdxSet = liveIdx.get(table) ?? new Set();
    for (const idx of t.indexes) {
      if (!liveIdxSet.has(idx)) {
        console.log(`MISSING INDEX : ${table} (${idx})`);
        missingIdx++;
      }
    }
  }

  // Objects present in DB but unknown to repo SQL (informational only).
  const known = new Set(schema.keys());
  const extra = [...liveTables].filter((t) => !known.has(t)).sort();
  if (extra.length) {
    console.log("\nINFO: tables present in DB but not defined in repo SQL:");
    for (const t of extra) console.log(`  + ${t}`);
  }

  console.log(
    `\nResult: ${missingTables} missing tables, ${missingCols} missing columns, ${missingIdx} missing indexes`,
  );
  process.exit(missingTables + missingCols + missingIdx === 0 ? 0 : 1);
} finally {
  await pool.end();
}
