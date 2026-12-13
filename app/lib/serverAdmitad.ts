import { headers } from "next/headers";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { getPool, usesPostgres } from "./pgPool";
import { assertFileStoreNotUsedInProduction } from "./productionGuards";
import {
  admitadTokenKeyConfigured,
  decryptAdmitadSecret,
  encryptAdmitadSecret,
  isEncryptedAdmitadSecret,
} from "./admitadTokenCrypto";

/**
 * Admitad publisher API integration — Stage 2 (connection core).
 *
 * Auth model: publisher account API credentials via the OAuth2
 * `client_credentials` grant against https://api.admitad.com/token/.
 * Tokens are stored AES-256-GCM encrypted in `admitad_connection` and are
 * never returned to the browser or written to logs.
 *
 * Minimum scopes requested: websites, advcampaigns, advcampaigns_for_website.
 * `deeplink_generator`, `private_data` and `statistics` are deferred to later
 * stages (override via ADMITAD_SCOPES if ever needed).
 */

export const ADMITAD_DEFAULT_API_BASE = "https://api.admitad.com";
export const ADMITAD_DEFAULT_SCOPES =
  "websites advcampaigns advcampaigns_for_website";

const TOKEN_REFRESH_SKEW_MS = 5 * 60 * 1000;
const API_TIMEOUT_MS = 20_000;
const PAGE_LIMIT = 200;
const MAX_PAGES = 25;

/* ── Dedicated Admitad rate limit ────────────────────────────────────────
 * Separate bucket from admin login: namespaced key `admitad:<ip>` inside the
 * existing admin_login_rate_limits table (already deployed; no schema change).
 * 10 operations / 10 min / IP. Never touches bare-IP login keys.
 */
const ADMITAD_RATE_WINDOW_MS = 10 * 60 * 1000;
const ADMITAD_RATE_MAX = 10;
const ADMITAD_RATE_PATH = path.join(process.cwd(), ".data", "admitad-rate-limit.json");

function admitadRateKey(ip: string): string {
  return `admitad:${ip}`;
}

function admitadExtractIp(h: { get(name: string): string | null }): string {
  const xf = (h.get("x-forwarded-for") ?? "").split(",")[0]?.trim();
  if (xf) return xf;
  const xr = h.get("x-real-ip")?.trim();
  if (xr) return xr;
  return "unknown";
}

/** Returns true when the caller is within the Admitad ops budget. */
export async function admitadRateLimitOk(): Promise<boolean> {
  const h = await headers();
  const ip = admitadExtractIp(h);
  const key = admitadRateKey(ip);
  const now = Date.now();

  if (usesPostgres()) {
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<{
        attempts: number;
        first_attempt_at_ms: number;
        blocked_until_ms: number | null;
      }>(
        `SELECT
           attempts,
           (extract(epoch from first_attempt_at) * 1000)::bigint AS first_attempt_at_ms,
           CASE WHEN blocked_until IS NULL THEN NULL ELSE (extract(epoch from blocked_until) * 1000)::bigint END AS blocked_until_ms
         FROM admin_login_rate_limits
         WHERE key = $1
         FOR UPDATE`,
        [key],
      );
      let attempts = 0;
      let firstAttemptAt = now;
      let blockedUntil: number | null = null;
      if (rows[0]) {
        attempts = Number(rows[0].attempts) || 0;
        const fa = Number(rows[0].first_attempt_at_ms);
        firstAttemptAt = Number.isFinite(fa) && fa > 0 ? fa : now;
        const bu = rows[0].blocked_until_ms;
        blockedUntil = bu == null ? null : Number(bu);
      }
      if (now - firstAttemptAt >= ADMITAD_RATE_WINDOW_MS) {
        attempts = 0;
        firstAttemptAt = now;
        blockedUntil = null;
      }
      attempts += 1;
      const lastAttemptAt = now;
      const windowEnd = firstAttemptAt + ADMITAD_RATE_WINDOW_MS;
      const nextBlockedUntil = attempts > ADMITAD_RATE_MAX ? windowEnd : blockedUntil;
      await client.query(
        `INSERT INTO admin_login_rate_limits (key, attempts, first_attempt_at, last_attempt_at, blocked_until)
         VALUES ($1, $2, to_timestamp($3 / 1000.0), to_timestamp($4 / 1000.0), $5)
         ON CONFLICT (key) DO UPDATE SET
           attempts = EXCLUDED.attempts,
           first_attempt_at = EXCLUDED.first_attempt_at,
           last_attempt_at = EXCLUDED.last_attempt_at,
           blocked_until = EXCLUDED.blocked_until`,
        [
          key,
          attempts,
          firstAttemptAt,
          lastAttemptAt,
          nextBlockedUntil != null ? new Date(nextBlockedUntil) : null,
        ],
      );
      await client.query("COMMIT");
      return attempts <= ADMITAD_RATE_MAX;
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  }

  assertFileStoreNotUsedInProduction("serverAdmitad.admitadRateLimitOk", { path: ADMITAD_RATE_PATH });
  let rate: Record<string, number[]> = {};
  try {
    rate = JSON.parse(await readFile(ADMITAD_RATE_PATH, "utf8")) as Record<string, number[]>;
  } catch {
    rate = {};
  }
  const recent = (rate[key] ?? []).filter((ts) => now - ts < ADMITAD_RATE_WINDOW_MS);
  recent.push(now);
  rate[key] = recent;
  await mkdir(path.dirname(ADMITAD_RATE_PATH), { recursive: true });
  await writeFile(ADMITAD_RATE_PATH, JSON.stringify(rate, null, 2), "utf8");
  return recent.length <= ADMITAD_RATE_MAX;
}

export class AdmitadApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface AdmitadEnvConfig {
  clientId: string;
  clientSecret: string;
  apiBase: string;
  scopes: string;
}

export function admitadEnvConfig(): AdmitadEnvConfig | null {
  const clientId = (process.env.ADMITAD_CLIENT_ID ?? "").trim();
  const clientSecret = (process.env.ADMITAD_CLIENT_SECRET ?? "").trim();
  if (!clientId || !clientSecret) return null;
  const apiBase = (process.env.ADMITAD_API_BASE ?? "").trim() || ADMITAD_DEFAULT_API_BASE;
  const scopes = (process.env.ADMITAD_SCOPES ?? "").trim() || ADMITAD_DEFAULT_SCOPES;
  return { clientId, clientSecret, apiBase: apiBase.replace(/\/+$/, ""), scopes };
}

/** Full preconditions for the integration to function. */
export function admitadIntegrationConfigured(): boolean {
  return Boolean(admitadEnvConfig() && admitadTokenKeyConfigured() && usesPostgres());
}

/* ── DB row types ─────────────────────────────────────────────────────── */

export interface AdmitadConnectionRow {
  id: number;
  status: "disconnected" | "connected" | "error";
  client_id: string;
  website_id: number | null;
  website_name: string;
  website_site_url: string;
  access_token_enc: string | null;
  refresh_token_enc: string | null;
  token_expires_at: string | null;
  token_scope: string;
  websites_cache: unknown;
  connected_by_user_id: string;
  connected_at: string | null;
  last_sync_at: string | null;
  last_error: string;
  created_at: string;
  updated_at: string;
}

const CONNECTION_SELECT = `
  SELECT id, status, client_id, website_id, website_name, website_site_url,
         access_token_enc, refresh_token_enc, token_expires_at, token_scope,
         websites_cache, connected_by_user_id, connected_at, last_sync_at,
         last_error, created_at, updated_at
  FROM admitad_connection WHERE id = 1`;

async function getConnectionRow(): Promise<AdmitadConnectionRow | null> {
  const res = await getPool().query<AdmitadConnectionRow>(CONNECTION_SELECT);
  return res.rows[0] ?? null;
}

async function ensureConnectionRow(): Promise<void> {
  await getPool().query(`INSERT INTO admitad_connection (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
}

function sanitizeError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  // Never persist tokens/secrets that could appear inside upstream error text.
  return msg
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/access_token["'=:\s]+\S+/gi, "access_token=[redacted]")
    .replace(/refresh_token["'=:\s]+\S+/gi, "refresh_token=[redacted]")
    .slice(0, 500);
}

async function recordConnectionError(err: unknown): Promise<void> {
  try {
    await ensureConnectionRow();
    await getPool().query(
      `UPDATE admitad_connection
       SET status = 'error', last_error = $1, updated_at = NOW() WHERE id = 1`,
      [sanitizeError(err)],
    );
  } catch {
    // Best-effort; the route will still surface the error.
  }
}

/* ── Token endpoint ───────────────────────────────────────────────────── */

interface AdmitadTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
  scope?: string;
  username?: string;
}

async function postTokenForm(
  apiBase: string,
  params: Record<string, string>,
  basicAuth?: { clientId: string; clientSecret: string },
): Promise<AdmitadTokenResponse> {
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
  };
  if (basicAuth) {
    headers.Authorization = `Basic ${Buffer.from(
      `${basicAuth.clientId}:${basicAuth.clientSecret}`,
      "utf8",
    ).toString("base64")}`;
  }
  const res = await fetch(`${apiBase}/token/`, {
    method: "POST",
    headers,
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    throw new AdmitadApiError(res.status, `Admitad token request failed (HTTP ${res.status})`);
  }
  const data = json as AdmitadTokenResponse | null;
  if (!data?.access_token) {
    throw new AdmitadApiError(res.status, "Admitad token response missing access_token");
  }
  return data;
}

async function storeTokens(
  token: AdmitadTokenResponse,
  opts: { clientId: string; scope: string; adminUserId: string },
): Promise<void> {
  const accessToken = token.access_token;
  if (!accessToken) throw new Error("Admitad token response missing access_token.");
  const expiresInSec =
    typeof token.expires_in === "number" && token.expires_in > 0 ? token.expires_in : 604800;
  const expiresAt = new Date(Date.now() + expiresInSec * 1000).toISOString();
  const refreshEnc = token.refresh_token
    ? encryptAdmitadSecret(token.refresh_token)
    : null;
  await ensureConnectionRow();
  await getPool().query(
    `UPDATE admitad_connection SET
       status = 'connected',
       client_id = $1,
       access_token_enc = $2,
       refresh_token_enc = COALESCE($3, refresh_token_enc),
       token_expires_at = $4,
       token_scope = $5,
       connected_by_user_id = COALESCE(NULLIF(connected_by_user_id, ''), $6),
       connected_at = COALESCE(connected_at, NOW()),
       last_error = '',
       updated_at = NOW()
     WHERE id = 1`,
    [
      opts.clientId,
      encryptAdmitadSecret(accessToken),
      refreshEnc,
      expiresAt,
      opts.scope || token.scope || "",
      opts.adminUserId,
    ],
  );
}

async function obtainClientCredentialsToken(adminUserId: string): Promise<AdmitadTokenResponse> {
  const cfg = admitadEnvConfig();
  if (!cfg) throw new Error("ADMITAD_CLIENT_ID/ADMITAD_CLIENT_SECRET are not configured.");
  const token = await postTokenForm(
    cfg.apiBase,
    {
      grant_type: "client_credentials",
      client_id: cfg.clientId,
      scope: cfg.scopes,
    },
    { clientId: cfg.clientId, clientSecret: cfg.clientSecret },
  );
  await storeTokens(token, { clientId: cfg.clientId, scope: cfg.scopes, adminUserId });
  return token;
}

/** Returns a valid decrypted access token, refreshing when near expiry. */
async function getAccessToken(): Promise<{ token: string; row: AdmitadConnectionRow }> {
  if (!usesPostgres()) throw new Error("PostgreSQL is required for Admitad integration.");
  if (!admitadTokenKeyConfigured()) {
    throw new Error("ADMITAD_TOKEN_ENCRYPTION_KEY is not configured.");
  }
  const row = await getConnectionRow();
  if (!row || row.status === "disconnected" || !row.access_token_enc) {
    throw new Error("Admitad is not connected. Run the connect flow first.");
  }
  if (!isEncryptedAdmitadSecret(row.access_token_enc)) {
    throw new Error("Stored Admitad access token is not in encrypted form.");
  }
  const expiresAt = row.token_expires_at ? Date.parse(row.token_expires_at) : 0;
  const needsRefresh = !expiresAt || expiresAt - Date.now() < TOKEN_REFRESH_SKEW_MS;
  if (!needsRefresh) {
    return { token: decryptAdmitadSecret(row.access_token_enc), row };
  }

  const cfg = admitadEnvConfig();
  if (!cfg) throw new Error("ADMITAD_CLIENT_ID/ADMITAD_CLIENT_SECRET are not configured.");

  // Prefer refresh_token grant; fall back to a fresh client_credentials grant.
  let token: AdmitadTokenResponse | null = null;
  if (row.refresh_token_enc && isEncryptedAdmitadSecret(row.refresh_token_enc)) {
    try {
      token = await postTokenForm(cfg.apiBase, {
        grant_type: "refresh_token",
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        refresh_token: decryptAdmitadSecret(row.refresh_token_enc),
      });
    } catch {
      token = null;
    }
  }
  if (!token) {
    token = await postTokenForm(
      cfg.apiBase,
      {
        grant_type: "client_credentials",
        client_id: cfg.clientId,
        scope: cfg.scopes,
      },
      { clientId: cfg.clientId, clientSecret: cfg.clientSecret },
    );
  }
  await storeTokens(token, {
    clientId: cfg.clientId,
    scope: cfg.scopes,
    adminUserId: row.connected_by_user_id || "system",
  });
  const fresh = await getConnectionRow();
  if (!fresh?.access_token_enc) throw new Error("Failed to persist refreshed Admitad token.");
  return { token: decryptAdmitadSecret(fresh.access_token_enc), row: fresh };
}

/* ── API GET helper ───────────────────────────────────────────────────── */

export async function admitadApiGet<T = unknown>(
  path: string,
  params: Record<string, string | number> = {},
): Promise<T> {
  const { token } = await getAccessToken();
  const cfg = admitadEnvConfig();
  if (!cfg) throw new Error("Admitad env config missing.");
  const url = new URL(`${cfg.apiBase}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  const res = await fetch(url.toString(), {
    method: "GET",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) {
    // Do not echo response bodies — they may echo request data.
    throw new AdmitadApiError(res.status, `Admitad API ${path} failed (HTTP ${res.status})`);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new AdmitadApiError(res.status, `Admitad API ${path} returned invalid JSON`);
  }
}

/* ── Domain operations ────────────────────────────────────────────────── */

export interface AdmitadWebsite {
  id: number;
  name: string;
  status: string;
  site_url: string;
  kind?: string;
  verification_code?: string;
  validation_passed?: boolean;
}

function normalizeWebsites(payload: unknown): AdmitadWebsite[] {
  const items = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object" && Array.isArray((payload as { results?: unknown }).results)
      ? ((payload as { results: unknown[] }).results)
      : [];
  return items
    .map((w): AdmitadWebsite | null => {
      const o = w as Record<string, unknown>;
      const id = Number(o.id);
      if (!Number.isFinite(id)) return null;
      return {
        id,
        name: typeof o.name === "string" ? o.name : `Website ${id}`,
        status: typeof o.status === "string" ? o.status : "",
        site_url: typeof o.site_url === "string" ? o.site_url : "",
        kind: typeof o.kind === "string" ? o.kind : undefined,
        verification_code: typeof o.verification_code === "string" ? o.verification_code : undefined,
        validation_passed: typeof o.validation_passed === "boolean" ? o.validation_passed : undefined,
      };
    })
    .filter((w): w is AdmitadWebsite => w !== null);
}

/** Full connect flow: credentials → token → list ad spaces → persist. */
export async function connectAdmitad(adminUserId: string): Promise<{ websites: AdmitadWebsite[] }> {
  try {
    await obtainClientCredentialsToken(adminUserId);
    const payload = await admitadApiGet<unknown>("/websites/v2/", { limit: 100 });
    const websites = normalizeWebsites(payload);
    await getPool().query(
      `UPDATE admitad_connection
       SET websites_cache = $1::jsonb, last_error = '', updated_at = NOW() WHERE id = 1`,
      [JSON.stringify(websites)],
    );
    return { websites };
  } catch (err) {
    await recordConnectionError(err);
    throw err;
  }
}

export async function selectAdmitadWebsite(
  websiteId: number,
  adminUserId: string,
): Promise<{ website: AdmitadWebsite }> {
  const row = await getConnectionRow();
  if (!row || row.status === "disconnected") {
    throw new Error("Admitad is not connected.");
  }
  const cache = Array.isArray(row.websites_cache) ? (row.websites_cache as AdmitadWebsite[]) : [];
  let website = cache.find((w) => w.id === websiteId) ?? null;
  if (!website) {
    // Cache may be stale/empty — refresh the list once.
    const payload = await admitadApiGet<unknown>("/websites/v2/", { limit: 100 });
    const fresh = normalizeWebsites(payload);
    website = fresh.find((w) => w.id === websiteId) ?? null;
    await getPool().query(
      `UPDATE admitad_connection SET websites_cache = $1::jsonb, updated_at = NOW() WHERE id = 1`,
      [JSON.stringify(fresh)],
    );
  }
  if (!website) throw new Error(`Admitad website ${websiteId} not found for this account.`);
  await getPool().query(
    `UPDATE admitad_connection
     SET website_id = $1, website_name = $2, website_site_url = $3,
         connected_by_user_id = $4, updated_at = NOW()
     WHERE id = 1`,
    [website.id, website.name, website.site_url, adminUserId],
  );
  return { website };
}

export async function disconnectAdmitad(): Promise<void> {
  await ensureConnectionRow();
  await getPool().query(
    `UPDATE admitad_connection SET
       status = 'disconnected',
       website_id = NULL, website_name = '', website_site_url = '',
       access_token_enc = NULL, refresh_token_enc = NULL,
       token_expires_at = NULL, token_scope = '',
       websites_cache = '[]'::jsonb,
       last_error = '', updated_at = NOW()
     WHERE id = 1`,
  );
}

/* ── Campaigns ────────────────────────────────────────────────────────── */

export interface AdmitadCampaignRow {
  id: number;
  admitad_campaign_id: number;
  name: string;
  description: string;
  status: string;
  connection_status: string;
  goods_type: string;
  feed_csv_url: string | null;
  feed_xml_url: string | null;
  feeds_info: unknown;
  tools: unknown;
  rates: unknown;
  raw: unknown;
  first_seen_at: string;
  last_seen_at: string;
  synced_at: string;
  selected: boolean;
  selected_at: string | null;
  selection_notes: string;
}

function extractString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function normalizeCampaigns(payload: unknown): Array<Record<string, unknown>> {
  const items = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object" && Array.isArray((payload as { results?: unknown }).results)
      ? ((payload as { results: unknown[] }).results)
      : [];
  return items.filter((c): c is Record<string, unknown> => Boolean(c) && typeof c === "object");
}

/**
 * Sync campaigns for the selected ad space via
 * GET /advcampaigns/website/{w_id}/ (per-site rates + connection status).
 * Falls back to the global catalog when the per-site endpoint errors.
 */
export async function syncAdmitadCampaigns(): Promise<{ synced: number; websiteId: number }> {
  const row = await getConnectionRow();
  if (!row || row.status === "disconnected" || !row.website_id) {
    throw new Error("Select an Admitad website before syncing campaigns.");
  }
  const websiteId = row.website_id;
  let campaigns: Array<Record<string, unknown>> = [];
  try {
    campaigns = await fetchAllPages(`/advcampaigns/website/${websiteId}/`);
  } catch (err) {
    if (err instanceof AdmitadApiError && (err.status === 403 || err.status === 404)) {
      campaigns = await fetchAllPages(`/advcampaigns/`, { website: websiteId });
    } else {
      throw err;
    }
  }

  let synced = 0;
  for (const c of campaigns) {
    const cid = Number(c.id);
    if (!Number.isFinite(cid)) continue;
    const name = extractString(c.name) || extractString(c.title) || `Campaign ${cid}`;
    const description = extractString(c.description);
    const status = extractString(c.status);
    const connectionStatus = extractString(c.connection_status);
    const goodsType = extractString(c.goods_type) || extractString(c.type);
    const feedCsv = extractString(c.products_csv_link) || null;
    const feedXml = extractString(c.products_xml_link) || null;
    const feedsInfo = Array.isArray(c.feeds_info) ? c.feeds_info : [];
    const tools =
      c.tools && typeof c.tools === "object" && !Array.isArray(c.tools)
        ? c.tools
        : Array.isArray(c.tools)
          ? { list: c.tools }
          : {};
    const rates =
      c.rates && typeof c.rates === "object" && !Array.isArray(c.rates) ? c.rates : {};
    await getPool().query(
      `INSERT INTO admitad_campaigns (
         admitad_campaign_id, name, description, status, connection_status,
         goods_type, feed_csv_url, feed_xml_url, feeds_info, tools, rates, raw,
         first_seen_at, last_seen_at, synced_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb,$12::jsonb,
                 NOW(), NOW(), NOW(), NOW())
       ON CONFLICT (admitad_campaign_id) DO UPDATE SET
         name = EXCLUDED.name,
         description = EXCLUDED.description,
         status = EXCLUDED.status,
         connection_status = EXCLUDED.connection_status,
         goods_type = EXCLUDED.goods_type,
         feed_csv_url = EXCLUDED.feed_csv_url,
         feed_xml_url = EXCLUDED.feed_xml_url,
         feeds_info = EXCLUDED.feeds_info,
         tools = EXCLUDED.tools,
         rates = EXCLUDED.rates,
         raw = EXCLUDED.raw,
         last_seen_at = NOW(),
         synced_at = NOW(),
         updated_at = NOW()`,
      [
        cid,
        name,
        description,
        status,
        connectionStatus,
        goodsType,
        feedCsv,
        feedXml,
        JSON.stringify(feedsInfo),
        JSON.stringify(tools),
        JSON.stringify(rates),
        JSON.stringify(c),
      ],
    );
    synced++;
  }

  await getPool().query(
    `UPDATE admitad_connection
     SET last_sync_at = NOW(), last_error = '', updated_at = NOW() WHERE id = 1`,
  );
  return { synced, websiteId };
}

async function fetchAllPages(
  path: string,
  extraParams: Record<string, string | number> = {},
): Promise<Array<Record<string, unknown>>> {
  const all: Array<Record<string, unknown>> = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const offset = page * PAGE_LIMIT;
    const payload = await admitadApiGet<unknown>(path, {
      limit: PAGE_LIMIT,
      offset,
      language: "ru",
      ...extraParams,
    });
    const items = normalizeCampaigns(payload);
    all.push(...items);
    if (items.length < PAGE_LIMIT) break;
  }
  return all;
}

export async function listAdmitadCampaigns(): Promise<AdmitadCampaignRow[]> {
  const res = await getPool().query<AdmitadCampaignRow>(
    `SELECT c.id, c.admitad_campaign_id, c.name, c.description, c.status,
            c.connection_status, c.goods_type, c.feed_csv_url, c.feed_xml_url,
            c.feeds_info, c.tools, c.rates, c.raw,
            c.first_seen_at, c.last_seen_at, c.synced_at,
            COALESCE(s.enabled, FALSE) AS selected,
            s.selected_at,
            COALESCE(s.notes, '') AS selection_notes
     FROM admitad_campaigns c
     LEFT JOIN admitad_campaign_selection s ON s.campaign_row_id = c.id
     ORDER BY c.name ASC`,
  );
  return res.rows;
}

export async function setAdmitadCampaignSelection(
  admitadCampaignId: number,
  enabled: boolean,
  adminUserId: string,
  notes = "",
): Promise<void> {
  const res = await getPool().query<{ id: number }>(
    `SELECT id FROM admitad_campaigns WHERE admitad_campaign_id = $1`,
    [admitadCampaignId],
  );
  const row = res.rows[0];
  if (!row) throw new Error(`Unknown Admitad campaign ${admitadCampaignId}.`);
  await getPool().query(
    `INSERT INTO admitad_campaign_selection
       (campaign_row_id, enabled, selected_by_user_id, selected_at, notes, updated_at)
     VALUES ($1, $2, $3, CASE WHEN $2 THEN NOW() ELSE NULL END, $4, NOW())
     ON CONFLICT (campaign_row_id) DO UPDATE SET
       enabled = EXCLUDED.enabled,
       selected_by_user_id = EXCLUDED.selected_by_user_id,
       selected_at = CASE WHEN EXCLUDED.enabled THEN NOW() ELSE admitad_campaign_selection.selected_at END,
       notes = EXCLUDED.notes,
       updated_at = NOW()`,
    [row.id, enabled, adminUserId, notes.slice(0, 500)],
  );
}

/* ── Status DTO (safe for the browser — never includes tokens) ────────── */

export interface AdmitadStatusDto {
  configured: boolean;
  encryptionKeyConfigured: boolean;
  postgresEnabled: boolean;
  connected: boolean;
  status: string;
  clientId: string;
  websiteId: number | null;
  websiteName: string;
  websiteSiteUrl: string;
  tokenExpiresAt: string | null;
  tokenScope: string;
  websites: AdmitadWebsite[];
  connectedByUserId: string;
  connectedAt: string | null;
  lastSyncAt: string | null;
  lastError: string;
  campaignCount: number;
  selectedCampaignCount: number;
}

export async function getAdmitadStatus(): Promise<AdmitadStatusDto> {
  const env = admitadEnvConfig();
  const base: AdmitadStatusDto = {
    configured: Boolean(env),
    encryptionKeyConfigured: admitadTokenKeyConfigured(),
    postgresEnabled: usesPostgres(),
    connected: false,
    status: "disconnected",
    clientId: "",
    websiteId: null,
    websiteName: "",
    websiteSiteUrl: "",
    tokenExpiresAt: null,
    tokenScope: "",
    websites: [],
    connectedByUserId: "",
    connectedAt: null,
    lastSyncAt: null,
    lastError: "",
    campaignCount: 0,
    selectedCampaignCount: 0,
  };
  if (!usesPostgres()) return base;
  const row = await getConnectionRow();
  if (!row) return base;
  const websites = Array.isArray(row.websites_cache)
    ? (row.websites_cache as AdmitadWebsite[])
    : [];
  const counts = await getPool().query<{ total: string; selected: string }>(
    `SELECT COUNT(*)::text AS total,
            COUNT(*) FILTER (WHERE s.enabled)::text AS selected
     FROM admitad_campaigns c
     LEFT JOIN admitad_campaign_selection s ON s.campaign_row_id = c.id`,
  );
  return {
    ...base,
    connected: row.status === "connected",
    status: row.status,
    clientId: row.client_id,
    websiteId: row.website_id,
    websiteName: row.website_name,
    websiteSiteUrl: row.website_site_url,
    tokenExpiresAt: row.token_expires_at,
    tokenScope: row.token_scope,
    websites,
    connectedByUserId: row.connected_by_user_id,
    connectedAt: row.connected_at,
    lastSyncAt: row.last_sync_at,
    lastError: row.last_error,
    campaignCount: Number(counts.rows[0]?.total ?? 0),
    selectedCampaignCount: Number(counts.rows[0]?.selected ?? 0),
  };
}
