import { Pool, type PoolClient } from "pg";

let pool: Pool | null = null;

/** True when DATABASE_URL is set — enables PostgreSQL for users, sessions, and registration pending. */
export function usesPostgres(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim());
}

/** Production requires DATABASE_URL before any auth DB access. */
export function assertProductionDatabaseUrl(): void {
  if (process.env.NODE_ENV === "production" && !process.env.DATABASE_URL?.trim()) {
    throw new Error(
      "DATABASE_URL is required in production for PostgreSQL-backed authentication and sessions.",
    );
  }
}

const LOCAL_DB_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);

function databaseUrlParts(connectionString: string): URL | null {
  try {
    return new URL(connectionString);
  } catch {
    return null;
  }
}

function isLocalDatabaseHost(connectionString: string): boolean {
  const u = databaseUrlParts(connectionString);
  if (!u) return false;
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return LOCAL_DB_HOSTS.has(host) || host.endsWith(".local");
}

function sslModeParam(connectionString: string): string | null {
  const u = databaseUrlParts(connectionString);
  if (!u) return null;
  const mode = u.searchParams.get("sslmode");
  return mode ? mode.trim().toLowerCase() : null;
}

/**
 * SSL policy:
 * - localhost/loopback → plaintext (local dev and the VPS's local postgres).
 * - explicit sslmode in DATABASE_URL → honored (node-postgres ssl config wins).
 * - non-local host in production without sslmode → refuse to start silently
 *   over an unencrypted connection.
 * - non-local host in development without sslmode → allow (self-signed common).
 */
function resolvePoolSsl(connectionString: string): boolean | { rejectUnauthorized: boolean } | undefined {
  const mode = sslModeParam(connectionString);
  if (mode === "disable") return false;
  if (isLocalDatabaseHost(connectionString)) return undefined;
  if (mode) {
    // sslmode present (require/verify-ca/verify-full/prefer/allow) — let pg parse it.
    return undefined;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "DATABASE_URL points to a non-local host without sslmode. " +
        "Add ?sslmode=require (or verify-full) to DATABASE_URL, or set sslmode=disable explicitly.",
    );
  }
  return { rejectUnauthorized: false };
}

export function getPool(): Pool {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error(
      "DATABASE_URL is not set. For local JSON auth, unset DATABASE_URL and run in development.",
    );
  }
  if (!pool) {
    pool = new Pool({
      connectionString,
      max: 15,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 30_000,
      query_timeout: 45_000,
      ssl: resolvePoolSsl(connectionString),
    });
    // Idle-client errors must not crash the process; surface them for ops.
    pool.on("error", (err) => {
      console.error("[pgPool] idle client error:", err);
    });
  }
  return pool;
}

/**
 * Run `fn` inside a single PostgreSQL transaction on a dedicated client.
 * Rolls back on any thrown error; the client is always released.
 */
export async function withPgTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
