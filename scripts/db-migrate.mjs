// Haliwali migration runner — applies db/migrations/*.sql in filename order and
// records each applied file in a `schema_migrations` tracking table.
//
// Usage:
//   DATABASE_URL=postgres://... node scripts/db-migrate.mjs --status    # list applied/pending (read-only)
//   DATABASE_URL=postgres://... node scripts/db-migrate.mjs --dry-run   # show what would run (read-only)
//   DATABASE_URL=postgres://... node scripts/db-migrate.mjs             # apply pending migrations
//   DATABASE_URL=postgres://... node scripts/db-migrate.mjs --mark-applied <file> [...]
//   add --yes to skip the interactive confirmation prompt (non-interactive deploys)
//
// Connection string resolution (role separation, see docs/vps-hardening-runbook.md S3):
//   - MIGRATION_DATABASE_URL set   → used EXCLUSIVELY for migrations
//     (should point at the DDL-capable migration role).
//   - MIGRATION_DATABASE_URL unset → falls back to DATABASE_URL for
//     backward compatibility during the transition period.
//   The application runtime (app/lib/pgPool.ts) reads ONLY DATABASE_URL
//   and never sees migration credentials.
//
// Safety properties:
//   - NEVER touches db/schema.sql or db/init.sql (those are baselines, not
//     versioned migrations — apply them manually, see DEPLOY_VPS.md).
//   - --status and --dry-run are strictly read-only: they never create or
//     modify any table, including schema_migrations.
//   - Each migration file runs inside a single transaction; a failure rolls
//     back that file and stops the run (later files are not attempted).
//   - sha256 checksums of applied files are verified on every run; a changed
//     historical migration aborts the run instead of being silently skipped.
//   - A PostgreSQL advisory lock prevents concurrent runners.
//   - Non-local database targets require explicit confirmation (--yes or an
//     interactive prompt). The target is displayed WITHOUT credentials.
//   - --mark-applied records files as applied WITHOUT executing them; it always
//     requires confirmation and must only be used after independent schema
//     verification (see DEPLOY_VPS.md §4.2).
//
// Reconciling a database with unknown manual migration history:
//   1. Run `node scripts/db-schema-check.mjs --db` to list missing objects.
//   2. If the schema is already complete, mark files as applied WITHOUT
//      executing them:  node scripts/db-migrate.mjs --mark-applied <file> [...]
//   3. For files that are partially applied, inspect manually with psql and
//      either fix the drift or mark-applied once the schema check is clean.

import { readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import readline from "node:readline";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const migDir = join(root, "db", "migrations");

/** Arbitrary constant key for pg_advisory_lock — scoped per database anyway. */
export const MIGRATION_ADVISORY_LOCK_KEY = 727272001;

export const TRACKING_DDL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  name TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`;

export function migrationFiles(dir = migDir) {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => ({ name: f, path: join(dir, f) }));
}

export function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/**
 * Parse DATABASE_URL into a sanitized display target. NEVER includes
 * credentials — only host, port and database name.
 */
export function parseDatabaseTarget(url) {
  const raw = (url ?? "").trim();
  let host = "";
  let port = "";
  let database = "";
  try {
    // postgres://user:pass@host:port/db?sslmode=... — URL parses this fine.
    const u = new URL(raw);
    host = u.hostname || "";
    port = u.port || "";
    database = (u.pathname ?? "").replace(/^\/+/, "").split("?")[0] ?? "";
    if (!database) {
      // postgres:///dbname or key=value DSN fallbacks
      const m = raw.match(/\/\/[^@/]*@?([^/:?]+)(?::(\d+))?\/([^?]+)/);
      if (m) {
        host = host || m[1] || "";
        port = port || m[2] || "";
        database = database || m[3] || "";
      }
    }
  } catch {
    const m = raw.match(/@?([^/:?\s]+)(?::(\d+))?\/([^?\s]+)/);
    if (m) {
      host = m[1] || "";
      port = m[2] || "";
      database = m[3] || "";
    }
  }
  const isLocal =
    host === "" ||
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]" ||
    host.endsWith(".localhost");
  const display = `${host || "(local socket)"}${port ? `:${port}` : ""}/${database || "?"}`;
  return { host, port, database, isLocal, display, raw };
}

/** True when the PG error means schema_migrations does not exist yet. */
function isUndefinedTableError(e) {
  return e && (e.code === "42P01" || /schema_migrations.*does not exist/i.test(String(e.message ?? "")));
}

/**
 * Read applied migrations WITHOUT creating anything. Returns
 * { available: false } when schema_migrations does not exist yet.
 */
export async function fetchAppliedReadOnly(pool) {
  try {
    const { rows } = await pool.query(`SELECT name, sha256 FROM schema_migrations`);
    return { available: true, map: new Map(rows.map((r) => [r.name, r.sha256])) };
  } catch (e) {
    if (isUndefinedTableError(e)) return { available: false, map: new Map() };
    throw e;
  }
}

export async function ensureTracking(pool) {
  await pool.query(TRACKING_DDL);
}

/**
 * Compare stored checksums of applied files against current file contents.
 * Returns a list of human-readable mismatch descriptions (empty = clean).
 * Never modifies stored checksums.
 */
export function findChecksumMismatches(files, appliedMap) {
  const mismatches = [];
  for (const [name, storedSha] of appliedMap) {
    const f = files.find((x) => x.name === name);
    if (!f) {
      mismatches.push(`${name}: recorded as applied but file is missing from db/migrations/`);
      continue;
    }
    const current = sha256File(f.path);
    if (current !== storedSha) {
      mismatches.push(
        `${name}: file content changed since it was applied ` +
          `(stored sha256 ${String(storedSha).slice(0, 12)}…, current ${current.slice(0, 12)}…). ` +
          `Historical migrations must not be edited — reconcile manually.`,
      );
    }
  }
  return mismatches;
}

/**
 * Run `fn` while holding a session-level PostgreSQL advisory lock so two
 * migration runners cannot apply migrations simultaneously. The lock is
 * released in `finally` (and automatically if the session ends).
 */
export async function withMigrationLock(pool, fn) {
  const client = await pool.connect();
  let locked = false;
  try {
    await client.query(`SELECT pg_advisory_lock($1)`, [MIGRATION_ADVISORY_LOCK_KEY]);
    locked = true;
    return await fn();
  } finally {
    if (locked) {
      await client.query(`SELECT pg_advisory_unlock($1)`, [MIGRATION_ADVISORY_LOCK_KEY]).catch(() => undefined);
    }
    client.release();
  }
}

/** Apply all pending migrations. Caller must hold the advisory lock. */
export async function applyPendingMigrations({ pool, files, appliedMap, log = console.log }) {
  const pending = files.filter((f) => !appliedMap.has(f.name));
  if (pending.length === 0) {
    log("No pending migrations.");
    return { applied: [], failed: null };
  }

  const applied = [];
  for (const f of pending) {
    const sql = readFileSync(f.path, "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      // Plain INSERT (no ON CONFLICT): the advisory lock makes double-apply
      // impossible; if it ever happened, this fails loudly and rolls back.
      await client.query(
        `INSERT INTO schema_migrations (name, sha256) VALUES ($1, $2)`,
        [f.name, sha256File(f.path)],
      );
      await client.query("COMMIT");
      applied.push(f.name);
      log(`applied: ${f.name}`);
    } catch (e) {
      await client.query("ROLLBACK").catch(() => undefined);
      log(`FAILED: ${f.name}`);
      log(e instanceof Error ? e.message : String(e));
      log("Transaction rolled back. Fix the issue, then re-run.");
      return { applied, failed: f.name };
    } finally {
      client.release();
    }
  }
  return { applied, failed: null };
}

/** Record files as applied WITHOUT executing them. Requires prior confirmation. */
export async function markFilesApplied({ pool, files, names, log = console.log }) {
  const found = [];
  for (const name of names) {
    const f = files.find((x) => x.name === name);
    if (!f) throw new Error(`Unknown migration file: ${name}`);
    found.push(f);
  }
  for (const f of found) {
    await pool.query(
      `INSERT INTO schema_migrations (name, sha256) VALUES ($1, $2)
       ON CONFLICT (name) DO UPDATE SET sha256 = EXCLUDED.sha256, applied_at = now()`,
      [f.name, sha256File(f.path)],
    );
    log(`marked applied (NOT executed — verify schema independently first): ${f.name}`);
  }
  return found.map((f) => f.name);
}

/**
 * Interactive y/N confirmation. Returns false when there is no TTY and no
 * explicit --yes flag — callers must treat that as refusal.
 */
export async function askConfirmation(message, { assumeYes = false, input = process.stdin, output = process.stdout } = {}) {
  if (assumeYes) return true;
  if (!input.isTTY) return false;
  const rl = readline.createInterface({ input, output });
  try {
    const answer = await new Promise((resolve) => {
      rl.question(`${message} [y/N] `, (a) => resolve(String(a ?? "").trim().toLowerCase()));
    });
    return answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
}

/**
 * Full apply pipeline: tracking table + advisory lock + checksum verification
 * + per-file transactions. Used by main() and directly testable with a fake pool.
 */
export async function runApply({ pool, files, assumeYes = false, log = console.log, confirm = askConfirmation }) {
  await ensureTracking(pool);

  return await withMigrationLock(pool, async () => {
    const { map: appliedMap } = await fetchAppliedReadOnly(pool);

    const mismatches = findChecksumMismatches(files, appliedMap);
    if (mismatches.length) {
      for (const m of mismatches) log(`CHECKSUM MISMATCH: ${m}`);
      throw new Error(
        `${mismatches.length} applied migration file(s) changed on disk. ` +
          `Refusing to continue — investigate before re-running.`,
      );
    }

    const orphans = [...appliedMap.keys()].filter((n) => !files.some((f) => f.name === n));
    for (const n of orphans) log(`note: ${n} recorded as applied but missing from db/migrations/`);

    return await applyPendingMigrations({ pool, files, appliedMap, log });
  });
}

/**
 * Resolve the connection string migrations must use.
 * MIGRATION_DATABASE_URL wins when set; DATABASE_URL is the transition
 * fallback. Returns null when neither is configured.
 * The runtime app pool never calls this — it only reads DATABASE_URL.
 */
export function resolveMigrationDatabaseUrl(env = process.env) {
  const mig = (env.MIGRATION_DATABASE_URL ?? "").trim();
  if (mig) return { url: mig, source: "MIGRATION_DATABASE_URL", fallback: false };
  const db = (env.DATABASE_URL ?? "").trim();
  if (db) return { url: db, source: "DATABASE_URL", fallback: true };
  return { url: "", source: "none", fallback: false };
}

async function main() {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const positional = args.filter((a) => !a.startsWith("--"));
  const assumeYes = flags.has("--yes");

  const resolved = resolveMigrationDatabaseUrl();
  const databaseUrl = resolved.url;
  if (!databaseUrl) {
    console.error(
      "No migration connection string. Set MIGRATION_DATABASE_URL " +
        "(preferred — DDL-capable migration role) or DATABASE_URL.",
    );
    process.exit(2);
  }
  if (resolved.fallback) {
    console.log(
      "note: MIGRATION_DATABASE_URL unset — using DATABASE_URL for migrations " +
        "(transition mode; see docs/vps-hardening-runbook.md S3)",
    );
  } else {
    console.log("note: using MIGRATION_DATABASE_URL for migrations");
  }

  const target = parseDatabaseTarget(databaseUrl);
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: databaseUrl });

  const files = migrationFiles();

  try {
    // ---- read-only inspection modes: never create/modify anything ----
    if (flags.has("--status") || flags.has("--dry-run")) {
      const { available, map } = await fetchAppliedReadOnly(pool);
      const appliedNames = new Set(map.keys());
      const pending = files.filter((f) => !appliedNames.has(f.name));
      console.log(`Target: ${target.display} (${target.isLocal ? "local" : "REMOTE"})`);
      console.log(`${available ? "Applied" : "Applied (schema_migrations not present yet — everything pending)"}:`);
      for (const f of files.filter((f) => appliedNames.has(f.name))) console.log(`  [x] ${f.name}`);
      console.log(`Pending (${pending.length}):`);
      for (const f of pending) console.log(`  [ ] ${f.name}`);
      process.exit(0);
    }

    // ---- modes that write: show sanitized target, confirm if remote ----
    console.log(`Target: ${target.display} (${target.isLocal ? "local" : "REMOTE — non-localhost database"})`);

    if (flags.has("--mark-applied")) {
      if (positional.length === 0) {
        console.error("Usage: --mark-applied <file.sql> [more.sql ...]");
        process.exit(2);
      }
      const ok = await askConfirmation(
        "Mark migrations as applied WITHOUT executing them? " +
          "Only do this after verifying the schema independently (db-schema-check --db).",
        { assumeYes },
      );
      if (!ok) {
        console.error("Aborted: confirmation required for --mark-applied.");
        process.exit(2);
      }
      await ensureTracking(pool);
      await markFilesApplied({ pool, files, names: positional });
      process.exit(0);
    }

    // apply mode
    if (!target.isLocal) {
      const ok = await askConfirmation(
        `Apply pending migrations to REMOTE database ${target.display}?`,
        { assumeYes },
      );
      if (!ok) {
        console.error("Aborted: remote target requires confirmation (use --yes for non-interactive runs).");
        process.exit(2);
      }
    }

    const result = await runApply({ pool, files, assumeYes });
    process.exitCode = result.failed ? 1 : 0;
  } finally {
    await pool.end();
  }
}

const invokedAsScript =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedAsScript) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
