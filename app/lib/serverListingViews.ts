import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { ListingViewStatsPayload } from "./listingViewStatsTypes";
import { getPool, usesPostgres } from "./pgPool";
import { normalizeListingId } from "./listingId";
import { sanitizePgText, sanitizePgTextArray, sanitizePgTextOrNull } from "./pgTextSanitize";

export type { ListingViewStatsPayload } from "./listingViewStatsTypes";

export const LISTING_VIEW_DEDUP_MS = 30 * 60 * 1000;
const STATS_TIMEZONE = "Europe/Moscow";
const LISTING_VIEW_DEDUP_SEP = "\u001E";
const LISTING_VIEW_EVENTS_MIGRATION = "db/migrations/20260519_listing_view_events_fix.sql";

export function isListingViewEventsMissingError(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const code = (e as { code?: string }).code;
  if (code === "42P01") return true;
  const msg = String((e as { message?: string }).message ?? "");
  return msg.includes("listing_view_events") && msg.includes("does not exist");
}

function isListingViewCountsMissingError(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const code = (e as { code?: string }).code;
  if (code === "42P01") return true;
  const msg = String((e as { message?: string }).message ?? "");
  return msg.includes("listing_view_counts") && msg.includes("does not exist");
}

function isListingViewLocationColumnsMissingError(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const code = (e as { code?: string }).code;
  if (code === "42703") return true;
  const msg = String((e as { message?: string }).message ?? "");
  return msg.includes("viewer_city") || msg.includes("viewer_region") || msg.includes("viewer_country");
}

export function warnListingViewsTableMissing(context: string): void {
  if (process.env.NODE_ENV !== "development") return;
  console.warn(
    `[listing-views] ${context}: relation "listing_view_events" is missing. Apply ${LISTING_VIEW_EVENTS_MIGRATION} — returning safe zeros.`,
  );
}

function zeroViewCountsForIds(ids: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of ids) {
    const clean = String(id ?? "").trim();
    if (clean) out[clean] = 0;
  }
  return out;
}

async function withListingViewEventsPg<T>(
  context: string,
  fallback: () => T,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (isListingViewEventsMissingError(e)) {
      warnListingViewsTableMissing(context);
      return fallback();
    }
    throw e;
  }
}

function logListingViewDebug(payload: { listingId: string; incremented: boolean; skipped: boolean; count: number }) {
  if (process.env.NODE_ENV === "development") {
    console.log("[LISTING_VIEW]", payload);
  }
}

export type ListingViewLocationHint = {
  city?: string | null;
  region?: string | null;
  country?: string | null;
};

export type RecordListingViewInput = {
  listingId: string;
  viewerUserId?: string | null;
  anonymousViewerId?: string | null;
  ownerUserId?: string | null;
  location?: ListingViewLocationHint;
  ipHash?: string | null;
  userAgentHash?: string | null;
  skipCount?: boolean;
};

function hashSensitiveValue(raw: string, field?: string): string {
  const v = sanitizePgText(raw, field).trim();
  if (!v) return "";
  const salt = process.env.ABUSE_LOG_SALT ?? "haliwali-abuse-log-salt";
  return createHash("sha256").update(`${salt}:${v}`).digest("hex").slice(0, 32);
}

export function hashListingViewIp(ip: string): string {
  return hashSensitiveValue(ip, "ip_hash");
}

export function hashListingViewUserAgent(userAgent: string): string {
  return hashSensitiveValue(userAgent, "user_agent_hash");
}

function moscowDayStartMs(nowMs: number): number {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: STATS_TIMEZONE }).format(new Date(nowMs));
  const [y, m, d] = day.split("-").map((x) => Number(x));
  if (!Number.isFinite(y + m + d)) return nowMs - 24 * 60 * 60 * 1000;
  const utcGuess = Date.UTC(y, m - 1, d);
  const moscowLabel = new Intl.DateTimeFormat("en-CA", {
    timeZone: STATS_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(utcGuess));
  const [datePart, timePart] = moscowLabel.split(", ");
  if (datePart !== day || !timePart) return utcGuess;
  const [hh, mm, ss] = timePart.split(":").map((x) => Number(x));
  return utcGuess - ((hh * 3600 + mm * 60 + ss) * 1000);
}

function bindListingViewSqlText(field: string, value: string | null | undefined): string {
  return sanitizePgText(value, field);
}

function bindListingViewSqlTextOrNull(field: string, value: string | null | undefined): string | null {
  return sanitizePgTextOrNull(value, field);
}

async function readAggregateCount(listingId: string, client?: PoolClient): Promise<number> {
  const runner = client ?? getPool();
  const boundListingId = bindListingViewSqlText("listing_id", listingId);
  return withListingViewEventsPg("readAggregateCount", () => 0, async () => {
    try {
      const { rows } = await runner.query<{ views_count: string }>(
        `SELECT views_count::text AS views_count
         FROM listing_view_counts
         WHERE listing_id = $1`,
        [boundListingId],
      );
      const n = Number(rows[0]?.views_count);
      if (Number.isFinite(n)) return n;
      return 0;
    } catch (e) {
      if (!isListingViewCountsMissingError(e)) throw e;
      // Counter table not migrated yet — fall back to the events scan.
      const { rows } = await runner.query<{ views_count: string }>(
        `SELECT COUNT(*)::text AS views_count
         FROM listing_view_events
         WHERE listing_id = $1`,
        [boundListingId],
      );
      const n = Number(rows[0]?.views_count);
      return Number.isFinite(n) ? n : 0;
    }
  });
}

export async function countListingViewsByIds(ids: string[]): Promise<Record<string, number>> {
  const clean = ids.map((x) => String(x ?? "").trim()).filter(Boolean);
  if (clean.length === 0) return {};
  if (!usesPostgres()) {
    const { readListingViews } = await import("./serverTrustStore");
    const db = await readListingViews();
    const out: Record<string, number> = {};
    for (const id of clean) out[id] = db[id] ?? 0;
    return out;
  }
  const boundIds = sanitizePgTextArray(clean, "listing_id");
  return withListingViewEventsPg("countListingViewsByIds", () => zeroViewCountsForIds(clean), async () => {
    try {
      const { rows } = await getPool().query<{ listing_id: string; views_count: string }>(
        `SELECT listing_id, views_count::text AS views_count
         FROM listing_view_counts
         WHERE listing_id = ANY($1::text[])`,
        [boundIds],
      );
      const out: Record<string, number> = {};
      for (const id of clean) out[id] = 0;
      for (const row of rows) {
        const id = String(row.listing_id ?? "").trim();
        if (!id) continue;
        out[id] = Number(row.views_count) || 0;
      }
      return out;
    } catch (e) {
      if (!isListingViewCountsMissingError(e)) throw e;
      const { rows } = await getPool().query<{ listing_id: string; views_count: string }>(
        `SELECT listing_id, COUNT(*)::text AS views_count
         FROM listing_view_events
         WHERE listing_id = ANY($1::text[])
         GROUP BY listing_id`,
        [boundIds],
      );
      const out: Record<string, number> = {};
      for (const id of clean) out[id] = 0;
      for (const row of rows) {
        const id = String(row.listing_id ?? "").trim();
        if (!id) continue;
        out[id] = Number(row.views_count) || 0;
      }
      return out;
    }
  });
}

function buildListingViewDedupKey(viewerKey: string, listingId: string): string {
  const viewer = sanitizePgText(viewerKey, "viewer_key");
  const listing = sanitizePgText(listingId, "listing_id");
  return `${viewer}${LISTING_VIEW_DEDUP_SEP}${listing}`;
}

async function insertViewEventPg(
  client: PoolClient,
  args: {
    listingId: string;
    viewerUserId: string | null;
    anonymousViewerId: string | null;
    ipHash: string | null;
    userAgentHash: string | null;
    location?: ListingViewLocationHint;
  },
): Promise<void> {
  const params = [
    bindListingViewSqlText("listing_id", args.listingId),
    bindListingViewSqlTextOrNull("viewer_user_id", args.viewerUserId),
    bindListingViewSqlTextOrNull("viewer_fingerprint", args.anonymousViewerId),
    bindListingViewSqlTextOrNull("ip_hash", args.ipHash),
    bindListingViewSqlTextOrNull("user_agent_hash", args.userAgentHash),
    bindListingViewSqlTextOrNull("viewer_city", args.location?.city),
    bindListingViewSqlTextOrNull("viewer_region", args.location?.region),
    bindListingViewSqlTextOrNull("viewer_country", args.location?.country),
  ];
  try {
    await client.query(
      `INSERT INTO listing_view_events
         (listing_id, viewer_user_id, viewer_fingerprint, ip_hash, user_agent_hash,
          viewer_city, viewer_region, viewer_country)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      params,
    );
  } catch (e) {
    // Location columns arrive with the P2 migration; retry without them so
    // view recording keeps working on a pre-migration database.
    if (!isListingViewLocationColumnsMissingError(e)) throw e;
    await client.query(
      `INSERT INTO listing_view_events
         (listing_id, viewer_user_id, viewer_fingerprint, ip_hash, user_agent_hash)
       VALUES ($1, $2, $3, $4, $5)`,
      params.slice(0, 5),
    );
  }
  // Keep the aggregate counter in the same transaction as the event insert.
  // Missing table (pre-migration) is tolerated: reads fall back to COUNT(*).
  try {
    await client.query(
      `INSERT INTO listing_view_counts (listing_id, views_count)
       VALUES ($1, 1)
       ON CONFLICT (listing_id) DO UPDATE SET views_count = listing_view_counts.views_count + 1`,
      [bindListingViewSqlText("listing_id", args.listingId)],
    );
  } catch (e) {
    if (!isListingViewCountsMissingError(e)) throw e;
  }
}

export async function recordListingView(input: RecordListingViewInput): Promise<{
  count: number;
  incremented: boolean;
  skipped: boolean;
}> {
  const listingId = sanitizePgText(normalizeListingId(input.listingId), "listing_id");
  if (!listingId) return { count: 0, incremented: false, skipped: true };

  if (input.skipCount) {
    if (!usesPostgres()) {
      const { readListingViews } = await import("./serverTrustStore");
      const counts = await readListingViews();
      return { count: counts[listingId] ?? 0, incremented: false, skipped: true };
    }
    const count = await readAggregateCount(listingId);
    return { count, incremented: false, skipped: true };
  }

  const viewerUserId = sanitizePgTextOrNull(input.viewerUserId, "viewer_user_id");
  const anonymousViewerId = sanitizePgTextOrNull(input.anonymousViewerId, "viewer_fingerprint");
  const viewerKey = viewerUserId ?? anonymousViewerId;
  if (!viewerKey) return { count: 0, incremented: false, skipped: true };

  const ipHash = sanitizePgTextOrNull(input.ipHash, "ip_hash");
  const userAgentHash = sanitizePgTextOrNull(input.userAgentHash, "user_agent_hash");

  if (!usesPostgres()) {
    const { maybeIncrementListingViewDev } = await import("./serverTrustStore");
    const { count, incremented } = await maybeIncrementListingViewDev(listingId, viewerKey);
    logListingViewDebug({ listingId, incremented, skipped: false, count });
    return { count, incremented, skipped: false };
  }

  const now = Date.now();
  const dedupKey = buildListingViewDedupKey(viewerKey, listingId);
  try {
    return await withListingViewEventsPg<{
      count: number;
      incremented: boolean;
      skipped: boolean;
    }>(
      "recordListingView",
      () => ({ count: 0, incremented: false, skipped: true }),
      async () => {
        const pool = getPool();
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await client.query(
            `DELETE FROM listing_view_dedup WHERE expires_at IS NOT NULL AND expires_at < now()`,
          );
          const expiresAt = now + LISTING_VIEW_DEDUP_MS;
          const dedupParams = [
            bindListingViewSqlText("dedup_key", dedupKey),
            bindListingViewSqlText("listing_id", listingId),
            bindListingViewSqlText("viewer_key", viewerKey),
            now,
            expiresAt,
          ];
          const ins = await client.query<{ dedup_key: string }>(
            `INSERT INTO listing_view_dedup (dedup_key, listing_id, viewer_key, created_at, expires_at)
             VALUES ($1, $2, $3, to_timestamp($4 / 1000.0), to_timestamp($5 / 1000.0))
             ON CONFLICT (dedup_key) DO NOTHING
             RETURNING dedup_key`,
            dedupParams,
          );
          const incremented = ins.rows.length > 0;
          if (incremented) {
            await insertViewEventPg(client, {
              listingId,
              viewerUserId,
              anonymousViewerId,
              ipHash,
              userAgentHash,
              location: input.location,
            });
          }
          const count = await readAggregateCount(listingId, client);
          await client.query("COMMIT");
          logListingViewDebug({ listingId, incremented, skipped: false, count });
          return { count, incremented, skipped: false };
        } catch (e) {
          await client.query("ROLLBACK");
          throw e;
        } finally {
          client.release();
        }
      },
    );
  } catch (e) {
    if (isListingViewEventsMissingError(e)) {
      warnListingViewsTableMissing("recordListingView");
      return { count: 0, incremented: false, skipped: true };
    }
    throw e;
  }
}

export async function getListingViewStatsForOwner(listingId: string): Promise<ListingViewStatsPayload | null> {
  const id = bindListingViewSqlText("listing_id", normalizeListingId(listingId));
  if (!id) return null;
  if (!usesPostgres()) return null;

  return withListingViewEventsPg("getListingViewStatsForOwner", () => null, async () => {
  const now = Date.now();
  const todayStart = moscowDayStartMs(now);
  const last7Start = now - 7 * 24 * 60 * 60 * 1000;
  const last30Start = now - 30 * 24 * 60 * 60 * 1000;
  const dailyStart = now - 29 * 24 * 60 * 60 * 1000;

  const pool = getPool();
  const total = await readAggregateCount(id);
  const statsTimezone = bindListingViewSqlText("stats.timezone", STATS_TIMEZONE);

  const { rows: windowRows } = await pool.query<{
    today: string;
    last7: string;
    last30: string;
    unique_viewers: string;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE created_at >= to_timestamp($2 / 1000.0))::text AS today,
       COUNT(*) FILTER (WHERE created_at >= to_timestamp($3 / 1000.0))::text AS last7,
       COUNT(*) FILTER (WHERE created_at >= to_timestamp($4 / 1000.0))::text AS last30,
       COUNT(DISTINCT COALESCE(viewer_user_id, 'anon:' || viewer_fingerprint))::text AS unique_viewers
     FROM listing_view_events
     WHERE listing_id = $1`,
    [bindListingViewSqlText("listing_id", id), todayStart, last7Start, last30Start],
  );
  const w = windowRows[0];
  const today = Number(w?.today) || 0;
  const last7Days = Number(w?.last7) || 0;
  const last30Days = Number(w?.last30) || 0;
  const uniqueViewers = Number(w?.unique_viewers) || 0;

  let cities: ListingViewStatsPayload["cities"] = [];
  try {
    const { rows: cityRows } = await pool.query<{ city: string; views: string }>(
      `SELECT btrim(viewer_city) AS city, COUNT(*)::text AS views
       FROM listing_view_events
       WHERE listing_id = $1
         AND created_at >= to_timestamp($2 / 1000.0)
         AND viewer_city IS NOT NULL
         AND btrim(viewer_city) <> ''
       GROUP BY 1
       ORDER BY COUNT(*) DESC, 1 ASC
       LIMIT 10`,
      [bindListingViewSqlText("listing_id", id), last30Start],
    );
    cities = cityRows.map((row) => {
      const views = Number(row.views) || 0;
      return {
        city: row.city,
        views,
        share: last30Days > 0 ? Math.round((views / last30Days) * 1000) / 10 : 0,
      };
    });
  } catch (e) {
    // viewer_city column arrives with the P2 migration; degrade to empty list.
    if (process.env.NODE_ENV === "development") {
      console.warn("[listing-views] cities aggregation unavailable:", e);
    }
  }

  const { rows: dailyRows } = await pool.query<{ day: string; views: string }>(
    `SELECT to_char((created_at AT TIME ZONE $2)::date, 'YYYY-MM-DD') AS day, COUNT(*)::text AS views
     FROM listing_view_events
     WHERE listing_id = $1 AND created_at >= to_timestamp($3 / 1000.0)
     GROUP BY 1
     ORDER BY 1 ASC`,
    [bindListingViewSqlText("listing_id", id), statsTimezone, dailyStart],
  );
  const dailyMap = new Map<string, number>();
  for (const row of dailyRows) {
    dailyMap.set(row.day, Number(row.views) || 0);
  }
  const daily: Array<{ date: string; views: number }> = [];
  for (let i = 29; i >= 0; i -= 1) {
    const dayMs = todayStart - i * 24 * 60 * 60 * 1000;
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: STATS_TIMEZONE }).format(new Date(dayMs));
    daily.push({ date: day, views: dailyMap.get(day) ?? 0 });
  }

  return {
    total,
    today,
    last7Days,
    last30Days,
    uniqueViewers,
    cities,
    daily,
  };
  });
}
