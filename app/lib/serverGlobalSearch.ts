import {
  globalSearchNormalizedPayload,
  normalizeGlobalSearchQuery,
  type GlobalSearchNormalizedQuery,
} from "./globalSearchNormalize";
import { listingPath } from "./seo";
import type { Listing, ListingType } from "./listingModel";
import { isListingPubliclyListed } from "./listingModel";
import { getPool, usesPostgres } from "./pgPool";
import { listBootstrap } from "./serverListingsStore";
import { listingFromPersistentRow } from "./serverListingsMap";
import type { GlobalSearchListingTypeFilter, GlobalSearchResultItem, GlobalSearchSuggestItem } from "./globalSearchTypes";
import { listingMatchesSearchScope, type SearchScopeLocation } from "./searchScopeLocation";
import { normalizeRussiaLocationLookupKey } from "./locationDisplay";
import { listingMatchesSearchQuery, scoreListingSearch, searchDebugLog } from "./searchMatch";
import { logSearchAnalytics } from "./serverSearchAnalytics";

const DESCRIPTION_SNIPPET_MAX = 160;
const PUBLIC_STATUS_SQL = `('auto','approved','published')`;

function listingResultType(type: ListingType): GlobalSearchResultItem["type"] {
  if (type === "task") return "task";
  if (type === "service") return "service";
  return "product";
}

function inferListingRegion(listing: Listing): string {
  const loc = listing.location;
  if (typeof loc?.region === "string" && loc.region.trim()) return loc.region.trim();
  return "";
}

function descriptionSnippet(text: string): string {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  if (t.length <= DESCRIPTION_SNIPPET_MAX) return t;
  return `${t.slice(0, DESCRIPTION_SNIPPET_MAX)}…`;
}

export function listingToGlobalSearchResult(listing: Listing, score: number): GlobalSearchResultItem {
  const photos = Array.isArray(listing.photos) ? listing.photos : [];
  const imageUrl = typeof photos[0] === "string" && photos[0].trim() ? photos[0].trim() : null;
  const spec =
    listing.type === "service" && "specialization" in listing ?
      String((listing as { specialization?: string }).specialization ?? "").trim()
    : "";
  return {
    id: listing.id,
    type: listingResultType(listing.type),
    title: (listing.title ?? "").trim() || "Объявление",
    descriptionSnippet: descriptionSnippet(listing.description ?? ""),
    category: (listing.categoryName ?? "").trim(),
    subcategory: spec || (listing.categorySlug ?? "").trim(),
    city: (listing.city ?? "").trim(),
    region: inferListingRegion(listing),
    imageUrl,
    href: listingPath(listing.id, listing.title ?? ""),
    score,
    price: listing.type === "product_sell" || listing.type === "product_buy" ? listing.price : null,
    createdAtMs: listing.createdAt,
    listingCreatedAtMs: listing.createdAt,
  };
}


const PG_SCORE_EXPR_BASIC = `
  (
    CASE WHEN lower(l.title) = ANY($1::text[]) THEN 100 ELSE 0 END
    + CASE WHEN EXISTS (
        SELECT 1 FROM unnest($1::text[]) v WHERE lower(l.title) LIKE v || '%'
      ) THEN 85 ELSE 0 END
    + CASE WHEN EXISTS (
        SELECT 1 FROM unnest($1::text[]) v WHERE lower(l.title) LIKE '%' || v || '%'
      ) THEN 70 ELSE 0 END
    + CASE WHEN EXISTS (
        SELECT 1 FROM unnest($1::text[]) v
        WHERE lower(COALESCE(l.category_name, '')) LIKE '%' || v || '%'
           OR lower(COALESCE(l.category_slug, '')) LIKE '%' || v || '%'
           OR lower(COALESCE(l.specialization, '')) LIKE '%' || v || '%'
      ) THEN 50 ELSE 0 END
    + CASE WHEN EXISTS (
        SELECT 1 FROM unnest($1::text[]) v
        WHERE lower(COALESCE(l.description, '')) LIKE '%' || v || '%'
      ) THEN 30 ELSE 0 END
    + CASE WHEN EXISTS (
        SELECT 1 FROM unnest($1::text[]) v
        WHERE lower(COALESCE(l.city, '')) LIKE '%' || v || '%'
      ) THEN 20 ELSE 0 END
  )::double precision AS search_score`;

const PG_SCORE_EXPR = `
  (
    CASE WHEN lower(l.title) = ANY($1::text[]) THEN 100 ELSE 0 END
    + CASE WHEN EXISTS (
        SELECT 1 FROM unnest($1::text[]) v WHERE lower(l.title) LIKE v || '%'
      ) THEN 85 ELSE 0 END
    + CASE WHEN EXISTS (
        SELECT 1 FROM unnest($1::text[]) v WHERE lower(l.title) LIKE '%' || v || '%'
      ) THEN 70 ELSE 0 END
    + CASE WHEN EXISTS (
        SELECT 1 FROM unnest($1::text[]) v
        WHERE lower(COALESCE(l.category_name, '')) LIKE '%' || v || '%'
           OR lower(COALESCE(l.category_slug, '')) LIKE '%' || v || '%'
           OR lower(COALESCE(l.specialization, '')) LIKE '%' || v || '%'
      ) THEN 50 ELSE 0 END
    + CASE WHEN EXISTS (
        SELECT 1 FROM unnest($1::text[]) v
        WHERE lower(COALESCE(l.description, '')) LIKE '%' || v || '%'
      ) THEN 30 ELSE 0 END
    + CASE WHEN EXISTS (
        SELECT 1 FROM unnest($1::text[]) v
        WHERE lower(COALESCE(l.city, '')) LIKE '%' || v || '%'
      ) THEN 20 ELSE 0 END
    + GREATEST(
        COALESCE((SELECT MAX(similarity(lower(l.title), v)) FROM unnest($1::text[]) v), 0),
        COALESCE((SELECT MAX(similarity(lower(COALESCE(l.description, '')), v)) FROM unnest($1::text[]) v), 0)
      ) * 5
  )::double precision AS search_score`;

function isPgTrgmSearchError(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const code = (e as { code?: string }).code;
  if (code === "42883" || code === "42704") return true;
  const msg = String((e as { message?: string }).message ?? "").toLowerCase();
  return msg.includes("similarity") || msg.includes("pg_trgm") || (msg.includes("operator") && msg.includes("%"));
}

const PG_MATCH_WHERE = `
  EXISTS (
    SELECT 1 FROM unnest($1::text[]) v
    WHERE lower(l.title) LIKE '%' || v || '%'
       OR lower(COALESCE(l.description, '')) LIKE '%' || v || '%'
       OR lower(COALESCE(l.category_name, '')) LIKE '%' || v || '%'
       OR lower(COALESCE(l.category_slug, '')) LIKE '%' || v || '%'
       OR lower(COALESCE(l.specialization, '')) LIKE '%' || v || '%'
       OR lower(COALESCE(l.city, '')) LIKE '%' || v || '%'
       OR l.title % v
       OR COALESCE(l.description, '') % v
       OR COALESCE(l.category_name, '') % v
  )`;

const PG_PUBLIC_WHERE = `
  l.status IN ${PUBLIC_STATUS_SQL}
  AND COALESCE(NULLIF(TRIM(l.deal_status), ''), 'active') = 'active'
  AND COALESCE(NULLIF(TRIM(l.listing_lifecycle), ''), 'live') = 'live'
  AND NOT EXISTS (
    SELECT 1 FROM users u
    WHERE u.user_id = l.owner_id
      AND (u.deleted_at IS NOT NULL
           OR u.purged_at IS NOT NULL
           OR COALESCE(u.deletion_status, '') = 'deleted')
  )`;

/**
 * P0-2: push provably-safe geographic scope predicates into SQL so out-of-scope
 * rows never consume LIMIT slots. Every emitted predicate is a *superset* of
 * what `listingMatchesSearchScope` accepts — the JS matcher remains the final
 * authority and still runs on every returned row. Scope types whose JS logic
 * cannot be safely approximated in SQL (region, federal_district, district)
 * emit no predicate; correctness for them is guaranteed by batched fetching
 * in `searchListingsPg` (scope filter applied before the result cap).
 */

const SEARCH_BATCH_SIZE = 200;
const SEARCH_MAX_SCAN_ROWS = 2000;
const KM_PER_DEG_LAT = 111.32;

/** Bounding box that always contains the radius circle (superset — JS re-checks exact distance). */
function scopeBoundingBox(scope: SearchScopeLocation): {
  latMin: number; latMax: number; lngMin: number; lngMax: number;
} | null {
  const r = typeof scope.radiusKm === "number" && Number.isFinite(scope.radiusKm) && scope.radiusKm > 0
    ? scope.radiusKm
    : 0;
  const lat = scope.lat;
  const lng = scope.lng;
  if (r <= 0 || typeof lat !== "number" || !Number.isFinite(lat) ||
      typeof lng !== "number" || !Number.isFinite(lng)) return null;
  const dLat = r / KM_PER_DEG_LAT;
  const cos = Math.cos((lat * Math.PI) / 180);
  const dLng = Math.abs(cos) < 0.01 ? 180 : Math.min(180, r / (KM_PER_DEG_LAT * Math.abs(cos)));
  return {
    latMin: Math.max(-90, lat - dLat),
    latMax: Math.min(90, lat + dLat),
    lngMin: lng - dLng,
    lngMax: lng + dLng,
  };
}

/** SQL mirror of normalizeRussiaLocationLookupKey() for the listings.city column. */
function pgCityLookupKeySql(column: string): string {
  return `btrim(regexp_replace(regexp_replace(lower(btrim(${column})), '^г\\.?\\s+', ''), '\\s+г\\.?$', ''))`;
}

type PgScopeClause = { text: string; values: (string | number)[] };

function buildPgScopeClause(scope: SearchScopeLocation | undefined): PgScopeClause {
  const s = scope;
  if (!s || s.type === "country") return { text: "", values: [] };

  const values: (string | number)[] = [];
  // Placeholders start at $3: $1 = variants, $2 = batch limit, offset is appended last.
  const ph = () => `$${3 + values.length}`;

  if (s.type === "point") {
    const bb = scopeBoundingBox(s);
    // JS returns true for every listing when the point scope is unusable.
    if (!bb) return { text: "", values: [] };
    const a = ph(); values.push(bb.latMin);
    const b = ph(); values.push(bb.latMax);
    const c = ph(); values.push(bb.lngMin);
    const d = ph(); values.push(bb.lngMax);
    return {
      text: `AND l.latitude BETWEEN ${a} AND ${b} AND l.longitude BETWEEN ${c} AND ${d}`,
      values,
    };
  }

  if (s.type === "city" || s.type === "settlement") {
    const parts: string[] = [];
    // Radius branch applies only when the scope carries usable coords+radius
    // (mirrors the JS early-return path).
    const bb = typeof s.radiusKm === "number" && s.radiusKm > 0 ? scopeBoundingBox(s) : null;
    if (bb) {
      const a = ph(); values.push(bb.latMin);
      const b = ph(); values.push(bb.latMax);
      const c = ph(); values.push(bb.lngMin);
      const d = ph(); values.push(bb.lngMax);
      parts.push(`(l.latitude BETWEEN ${a} AND ${b} AND l.longitude BETWEEN ${c} AND ${d})`);
    }
    const target = normalizeRussiaLocationLookupKey((s.label ?? "").trim());
    if (target) {
      const p = ph(); values.push(target);
      // Necessary condition for the JS city-name branch (region compatibility
      // and the dead-in-PG displayName branch are still enforced in JS).
      parts.push(`(${pgCityLookupKeySql("l.city")} = ${p})`);
    }
    if (parts.length === 0) {
      // JS returns false for every listing in this state.
      return { text: "AND FALSE", values: [] };
    }
    return { text: `AND (${parts.join(" OR ")})`, values };
  }

  // region / federal_district / district: no safe SQL approximation —
  // batched scoped fetching below preserves correctness.
  return { text: "", values };
}

async function searchListingsPg(
  normalized: GlobalSearchNormalizedQuery,
  type: GlobalSearchListingTypeFilter,
  limit: number,
  scope: SearchScopeLocation,
): Promise<{ rows: Listing[]; scores: Map<string, number> }> {
  const variants =
    normalized.normalizedUniqueVariants.length > 0 ?
      normalized.normalizedUniqueVariants
    : [normalized.primary].filter(Boolean);
  if (variants.length === 0) return { rows: [], scores: new Map() };

  const pool = getPool();
  const scopeClause = buildPgScopeClause(scope);
  const params: unknown[] = [variants, SEARCH_BATCH_SIZE, ...scopeClause.values];
  const offsetParamIndex = 3 + scopeClause.values.length;
  let typeSql = "";
  if (type === "task") typeSql = `AND l.type = 'task'`;
  else if (type === "service") typeSql = `AND l.type = 'service'`;
  else if (type === "product") typeSql = `AND l.type IN ('product_sell','product_buy')`;

  const sql = `
    SELECT l.*, ${PG_SCORE_EXPR}
    FROM listings l
    WHERE ${PG_PUBLIC_WHERE}
      ${typeSql}
      AND ${PG_MATCH_WHERE}
      ${scopeClause.text}
    ORDER BY search_score DESC, l.created_at DESC, l.id ASC
    LIMIT $2 OFFSET $${offsetParamIndex}
  `;

  const likeSql = `
    SELECT l.*, ${PG_SCORE_EXPR_BASIC}
    FROM listings l
    WHERE ${PG_PUBLIC_WHERE}
      ${typeSql}
      AND EXISTS (
        SELECT 1 FROM unnest($1::text[]) v
        WHERE lower(l.title) LIKE '%' || v || '%'
           OR lower(COALESCE(l.description, '')) LIKE '%' || v || '%'
           OR lower(COALESCE(l.category_name, '')) LIKE '%' || v || '%'
           OR lower(COALESCE(l.specialization, '')) LIKE '%' || v || '%'
           OR lower(COALESCE(l.city, '')) LIKE '%' || v || '%'
      )
      ${scopeClause.text}
    ORDER BY search_score DESC, l.created_at DESC, l.id ASC
    LIMIT $2 OFFSET $${offsetParamIndex}
  `;

  const listings: Listing[] = [];
  const scores = new Map<string, number>();
  let offset = 0;
  let scanned = 0;
  let useTrgm = true;

  // Fetch scored candidates in batches; apply the exact JS scope matcher
  // BEFORE counting toward `limit`, so scoped-out rows cannot starve results.
  while (listings.length < limit && scanned < SEARCH_MAX_SCAN_ROWS) {
    let rows: Record<string, unknown>[];
    try {
      const { rows: fetched } = await pool.query(useTrgm ? sql : likeSql, [...params, offset]);
      rows = fetched as Record<string, unknown>[];
    } catch (e) {
      if (useTrgm && isPgTrgmSearchError(e)) {
        useTrgm = false;
        continue;
      }
      if (isPgTrgmSearchError(e)) return { rows: [], scores: new Map() };
      throw e;
    }
    if (rows.length === 0) break;
    scanned += rows.length;
    offset += rows.length;
    for (const row of rows) {
      if (listings.length >= limit) break;
      const listing = listingFromPersistentRow(row);
      if (!listing) continue;
      if (!listingMatchesSearchScope(listing, scope)) continue;
      const scoreRaw = (row as { search_score?: unknown }).search_score;
      const score = typeof scoreRaw === "number" && Number.isFinite(scoreRaw) ? scoreRaw : 0;
      listings.push(listing);
      scores.set(listing.id, score);
    }
    if (rows.length < SEARCH_BATCH_SIZE) break;
  }

  return { rows: listings, scores };
}

function warnSearchSuggestError(context: string, e: unknown): void {
  if (process.env.NODE_ENV !== "development") return;
  const detail = e instanceof Error ? e.stack ?? e.message : String(e);
  console.warn(`[search-suggest] ${context}:`, detail);
}

async function searchListingsFile(
  normalized: GlobalSearchNormalizedQuery,
  type: GlobalSearchListingTypeFilter,
  limit: number,
  scope: SearchScopeLocation,
): Promise<{ rows: Listing[]; scores: Map<string, number> }> {
  const all = await listBootstrap(null, false);
  const variants = normalized.normalizedUniqueVariants;

  let pool = all.filter(isListingPubliclyListed);
  if (type === "task") pool = pool.filter((l) => l.type === "task");
  else if (type === "service") pool = pool.filter((l) => l.type === "service");
  else if (type === "product") pool = pool.filter((l) => l.type === "product_sell" || l.type === "product_buy");

  const queryForMatch = normalized.original || normalized.primary;
  const matched = pool.filter((l) => listingMatchesSearchQuery(l, queryForMatch));
  const scored = matched.map((l) => ({ l, score: scoreListingSearch(l, queryForMatch) }));
  scored.sort((a, b) => b.score - a.score || (b.l.createdAt ?? 0) - (a.l.createdAt ?? 0));
  // P0-2: apply the geographic scope filter BEFORE the result cap so
  // out-of-scope rows cannot starve in-scope matches (same fix as PG path).
  const scopedScored = scored.filter(({ l }) => listingMatchesSearchScope(l, scope));
  const top = scopedScored.slice(0, limit);
  const scores = new Map<string, number>();
  for (const { l, score } of top) scores.set(l.id, score);
  return { rows: top.map((x) => x.l), scores };
}

export async function globalSearchListings(opts: {
  query: string;
  type?: GlobalSearchListingTypeFilter;
  limit?: number;
  scope: SearchScopeLocation;
  logAnalytics?: boolean;
}): Promise<{
  normalized: GlobalSearchNormalizedQuery;
  results: GlobalSearchResultItem[];
}> {
  const normalized = normalizeGlobalSearchQuery(opts.query);
  const type = opts.type ?? "all";
  const limit = Math.min(Math.max(opts.limit ?? 40, 1), 100);

  if (!normalized.primary && normalized.normalizedUniqueVariants.length === 0) {
    return { normalized, results: [] };
  }

  const { rows, scores } =
    usesPostgres() ?
      await searchListingsPg(normalized, type, limit, opts.scope)
    : await searchListingsFile(normalized, type, limit, opts.scope);

  const scoped = rows.filter((l) => listingMatchesSearchScope(l, opts.scope));
  const results: GlobalSearchResultItem[] = [];
  const seen = new Set<string>();
  for (const l of scoped) {
    if (seen.has(l.id)) continue;
    seen.add(l.id);
    results.push(
      listingToGlobalSearchResult(
        l,
        scores.get(l.id) ?? scoreListingSearch(l, normalized.original || normalized.primary),
      ),
    );
    if (results.length >= limit) break;
  }

  results.sort((a, b) => b.score - a.score || 0);

  searchDebugLog("api-search", {
    raw: normalized.original,
    variants: normalized.normalizedUniqueVariants,
    resultCount: results.length,
  });

  if (opts.logAnalytics !== false) {
    void logSearchAnalytics({
      query: normalized.original,
      normalizedQuery: normalized.primary,
      resultCount: results.length,
      timestamp: Date.now(),
    });
  }

  return { normalized, results };
}

export { globalSearchNormalizedPayload };

const HEADER_SUGGEST_MIN_CHARS = 3;
const HEADER_SUGGEST_LISTING_CAP = 6;

export async function globalSearchSuggest(opts: {
  query: string;
  scope: SearchScopeLocation;
}): Promise<{ normalized: GlobalSearchNormalizedQuery; suggestions: GlobalSearchSuggestItem[] }> {
  const normalized = normalizeGlobalSearchQuery(opts.query);
  const q = normalized.original.trim();
  if (q.length < HEADER_SUGGEST_MIN_CHARS) {
    return { normalized, suggestions: [] };
  }

  const suggestions: GlobalSearchSuggestItem[] = [];
  const seen = new Set<string>();

  function push(item: GlobalSearchSuggestItem) {
    const key =
      item.listingId ? `id:${item.listingId}`
      : `${item.kind}:${item.label.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    suggestions.push(item);
  }

  try {
    const { results } = await globalSearchListings({
      query: q,
      type: "all",
      /** Pull a wider pool; ranking + cap happen below. */
      limit: 48,
      scope: opts.scope,
      logAnalytics: false,
    });

    const ranked = results.slice().sort((a, b) => {
      const d = b.score - a.score;
      if (d !== 0) return d;
      return (b.listingCreatedAtMs ?? 0) - (a.listingCreatedAtMs ?? 0);
    });

    for (const r of ranked) {
      if (suggestions.length >= HEADER_SUGGEST_LISTING_CAP) break;
      const cat = (r.category ?? "").trim();
      const sub = (r.subcategory ?? "").trim();
      const categoryLabel = cat && sub && sub !== cat ? `${cat} · ${sub}` : cat || sub || "";
      push({
        kind: "listing",
        label: r.title,
        query: r.title,
        listingType: r.type,
        listingId: r.id,
        href: r.href,
        city: r.city.trim() || "",
        categoryLabel,
      });
    }
  } catch (e) {
    warnSearchSuggestError("suggestListings", e);
  }

  return { normalized, suggestions: suggestions.slice(0, HEADER_SUGGEST_LISTING_CAP) };
}
