# Haliwali — VPS production deployment checklist

This guide prepares a **safe single-node VPS** deployment without changing application logic.

> **Platform mode:** public registration, public posting, public chat, and
> **public (non-admin) login are intentionally disabled** (`PUBLIC_REGISTRATION_ENABLED`,
> `PUBLIC_POSTING_ENABLED`, `PUBLIC_CHAT_ENABLED`, `PUBLIC_LOGIN_ENABLED` all default
> to `false` — see `app/lib/platformMode.ts`).
> Do **not** set these flags to `true` unless reopening the marketplace is intended.
>
> **Admin-only authentication:** while `PUBLIC_LOGIN_ENABLED` is unset/false, only
> administrator accounts can authenticate — password login (`/api/auth/login`),
> OTP login (`/api/send-code` + `/api/verify-code`), and registration completion all
> reject non-admin accounts with generic errors, and `getUserIdFromSessionCookie`
> resolves pre-existing non-admin sessions as logged-out. Admin identity =
> `users.is_admin`, `users.role = 'admin'`, or `HALIWALI_ADMIN_USER_IDS`
> (`app/lib/serverAdminIdentity.ts`). Anonymous browsing is unaffected.
> To restore normal user auth later, set `PUBLIC_LOGIN_ENABLED=true` — no code
> changes required. Admin access uses `admin_session` /
> privileged user sessions — see `app/lib/serverAdminSession.ts`.

---

## 1. Prerequisites

| Requirement | Notes |
|------------|--------|
| **OS** | Linux (typical VPS) with SSH |
| **Node.js** | **>= 20.9** (Next.js 16 requirement). Pin e.g. Node 22 LTS; there is no `engines` field yet — verify `node --version` on the server before deploy. |
| **npm** | This repo uses `package-lock.json` — **do not use pnpm/yarn** (no pnpm lockfile exists). |
| **PostgreSQL** | 14+ recommended; database and role created in advance |
| **Reverse proxy** | Nginx or Caddy in front of Node (TLS termination, `X-Forwarded-*`). The app trusts `x-forwarded-for` for rate limiting — the proxy **must** overwrite client-supplied XFF. |

---

## 2. Environment variables

Copy `.env.production.example` to `.env.production` on the server and fill secrets.

**Required for production**

- **`DATABASE_URL`** — PostgreSQL connection string. The app requires this when `NODE_ENV=production`; users, sessions, listings, chats, support, reports, calls and abuse limits all depend on it. App refuses file-backed stores in production.
- **`NEXT_PUBLIC_SITE_URL`** — Public site origin (no trailing slash), **`https://haliwali.ru`** (apex only, not `www`). Drives metadata, `robots.txt` Sitemap line, and canonical URLs (`app/lib/siteUrl.ts`). If set to `https://www.haliwali.ru`, the app still emits apex canonical URLs.

**Canonical host:** serve the site at **`https://haliwali.ru`**. At the reverse proxy, redirect **`https://www.haliwali.ru`** → **`https://haliwali.ru`** (301) for all paths so browsers and crawlers never treat `www` as canonical.

**Strongly recommended**

- **`NEXT_PUBLIC_YANDEX_MAPS_API_KEY`** — Location picker / map. Restrict key by HTTP Referer in Yandex developer settings.
- **`HALIWALI_ADMIN_USER_IDS`** — Space/comma-separated user IDs allowed to use privileged admin APIs (together with `users.is_admin` / `role='admin'`). Required for admin access in production; the legacy `admin_session` password cookie alone grants nothing in production.
- **`SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASSWORD` / `SMTP_FROM` / `SMTP_FROM_NAME`** — outbound email (OTP, password reset). Without these, mail-dependent flows cannot deliver.
- **`SMS_PROVIDER_URL` / `SMS_PROVIDER_API_KEY`** — only needed if phone OTP is ever enabled.

**Feature flags (keep unset/false while platform is admin-managed)**

- `PUBLIC_REGISTRATION_ENABLED`, `PUBLIC_POSTING_ENABLED`, `PUBLIC_CHAT_ENABLED`, `PUBLIC_LOGIN_ENABLED` — default `false`. `PUBLIC_LOGIN_ENABLED=false` = admin-only authentication (see header note).
- `ENABLE_EXTERNAL_SEARCH`, `ENABLE_SEARCH_ANALYTICS` — default `false`.
- `CAPTCHA_ENABLED` — **do not enable**: the CAPTCHA check is a stub that fails closed in production (`app/lib/serverAbuse.ts`).

**Do not enable in production**

- `DEBUG_AUTH`, `NEXT_PUBLIC_DEBUG_AUTH`, `DEV_SHOW_OTP_CODES`

**Optional integrations (only if used):** `AI_PROVIDER` + `YANDEX_GPT_*` / `GIGACHAT_*` / `OPENAI_*` (chat AI features), `SEARCH_*` + `DATAFORSEO_LOGIN` (external supplier search), `EBAY_*` (marketplace aggregation), `YANDEX_XML_USER` (Yandex Turbo feed).

---

## 3. PostgreSQL setup

1. Create role and database (example):

   ```bash
   sudo -u postgres psql -v ON_ERROR_STOP=1 <<'SQL'
   CREATE ROLE haliwali LOGIN PASSWORD 'REPLACE_WITH_STRONG_PASSWORD';
   CREATE DATABASE haliwali OWNER haliwali;
   SQL
   ```

2. Use a **dedicated role** for the app. The app only needs DDL during migrations; a least-privilege runtime role is fine **only if** you accept that two code paths run DDL at request time (`ensureCompanyChatTables`, `pgEnsureCategoriesSeeded`) — prefer granting the migration role ownership and a runtime role with DML-only rights only after those paths are removed, or simply use one role as today.

3. Set `DATABASE_URL`, e.g.:

   `postgresql://haliwali:REPLACE_WITH_STRONG_PASSWORD@127.0.0.1:5432/haliwali`

4. **Connection security:** Prefer local socket or private network; if the database is not on localhost, require `?sslmode=require` in `DATABASE_URL` (the pool does not add SSL itself — see `app/lib/pgPool.ts`).

---

## 4. Database schema & migrations

### 4.1 What exists

| Path | Role |
|------|------|
| `db/schema.sql` | **Partial** baseline: users, auth_sessions, registration_pending, listings, phone_owners only. Not sufficient alone. |
| `db/init.sql` | Older baseline covering chats/support/reports/calls + `users.is_admin`/`role`. Still lacks later columns (listing `attributes`, `contact_*`, user `deleted_*`, all catalog/AI tables). |
| `db/migrations/*.sql` | **48 files**, applied in filename order. `00000000_schema_baseline.sql` ports the objects that previously existed only in `init.sql` (support tickets, reports, listing chats, audio calls, chat bookkeeping, `users.is_admin`/`role`) so migration-only databases converge. |

Historical migrations are **not** all perfectly idempotent (a few contain `UPDATE`/`DELETE` normalization). Do not edit them; the tooling below is designed around that.

### 4.2 Tracking applied migrations

`scripts/db-migrate.mjs` applies pending files in order, each in its own transaction, and records `name` + `sha256` + `applied_at` in a `schema_migrations` table it creates. Re-running is safe — applied files are skipped.

Runner safeguards (all built in):

- **Checksum verification** — on every apply run, the stored sha256 of each applied file is compared to the file on disk; a mismatch aborts before anything runs. Never edit applied migration files.
- **Read-only inspection** — `--status` and `--dry-run` never create or modify any table (they tolerate a missing `schema_migrations`).
- **Target confirmation** — the sanitized target (`host:port/database`, never credentials) is printed before any write. Non-localhost targets require interactive `y` confirmation or the explicit `--yes` flag for non-interactive deploys. Locality is determined by host only — a database *named* "test"/"dev" on a remote host still requires confirmation.
- **Concurrency lock** — a PostgreSQL advisory lock (`pg_advisory_lock`) is held for the whole apply run; a second concurrent runner waits/fails instead of corrupting tracking.
- **`--mark-applied` safety** — always requires confirmation, verifies the file exists, and records the current file checksum. It executes nothing: only use it after `db-schema-check.mjs --db` proves the schema already contains the objects (marking applied does NOT verify schema content — that is your responsibility).

```bash
export DATABASE_URL="postgresql://..."

# See what is applied / pending (read-only; safe on any target)
node scripts/db-migrate.mjs --status

# Preview without executing (read-only)
node scripts/db-migrate.mjs --dry-run

# Apply pending migrations in order (prompts on remote targets; add --yes for CI)
node scripts/db-migrate.mjs
```

If the production database was migrated **manually via psql** before this runner existed, its history is unknown. Reconcile instead of guessing:

```bash
# 1. Check which expected objects are missing (read-only)
node scripts/db-schema-check.mjs --db

# 2. If the schema is already complete, mark files as applied WITHOUT running them:
node scripts/db-migrate.mjs --mark-applied 20260506_admin_sessions_and_rate_limits.sql ...
#    (requires confirmation; verify schema first — see step 1)

# 3. If objects are missing, apply only the missing pieces:
#    - run `node scripts/db-migrate.mjs` for files never applied, or
#    - apply `db/migrations/00000000_schema_baseline.sql` manually (idempotent)
#      then re-run the schema check until it reports zero missing objects.
```

### 4.3 Verifying schema compatibility

```bash
# Static inventory from repo SQL (no DB needed)
node scripts/db-schema-check.mjs

# Diff expected schema vs a live database (use an isolated copy or staging DB
# for verification; it is read-only but requires a connection string)
DATABASE_URL="postgres://..." node scripts/db-schema-check.mjs --db
```

Exit code `0` = no missing tables/columns/indexes. Run this **before** deploying new code and **after** any migration work.

### 4.4 Safe procedure for an existing production database

1. **Backup first** (see §5). Verify the backup restores on a scratch database.
2. `node scripts/db-schema-check.mjs --db` → note missing objects.
3. If missing objects exist, apply `db/migrations/00000000_schema_baseline.sql` (fully idempotent, additive only) and any genuinely pending migrations via `db-migrate.mjs`.
4. Re-run the schema check → must report `0 missing`.
5. Only then deploy the application build.

**Never** run `db/schema.sql` or `db/init.sql` blindly on a populated database — they are baselines, not migrations. They are mostly idempotent but are superseded by the migration chain.

### 4.5 Fresh installation

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/schema.sql          # partial base
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/00000000_schema_baseline.sql
node scripts/db-migrate.mjs                                    # applies the rest in order
node scripts/db-schema-check.mjs --db                           # must be clean
```

`db/init.sql` may be used **instead of** `schema.sql` + baseline on a truly empty database, but the migration chain above is the supported path.

### 4.6 Migration risk notes

- All files run in a transaction via `db-migrate.mjs`; `psql -f` does **not** wrap files in transactions automatically — apply manually only with `-1` (single transaction) or verify each file.
- `20260529_chat_ai_summaries_json.sql` contains a bounded `DELETE` (dedup of `chat_ai_summaries`) — the only row-deleting migration; it is historical and already applied on existing DBs.
- Index creations are non-concurrent; on large tables they briefly block writes. Current tables are small; if `location_settlements`/`catalog_source_offers` grow large, schedule index work in a maintenance window.
- `listing_conversations` lacked a `participant_ids` index — `00000000_schema_baseline.sql` adds it (GIN). Non-concurrent; small table, safe.

### 4.7 Failed migration recovery

- With `db-migrate.mjs`: the failing file is rolled back automatically; fix the cause and re-run — it resumes at the failed file.
- With manual `psql`: if a file fails mid-way without `-1`, inspect `schema_migrations`/objects, repair manually, then continue. Restore from backup only if data was corrupted — migrations here are additive and do not delete user data (except the noted dedup DELETE).

---

## 5. `.data` directory — persistence and backup

The repository `.gitignores` `.data/`. On the VPS, **create the app user-owned directory** and **back it up regularly**.

With `DATABASE_URL` set, primary stores (users, sessions, listings, chats, support, reports, calls, rate limits, OTP codes) live in **PostgreSQL**. `.data` still holds dev fallbacks and a few runtime files — back it up anyway; it is cheap insurance.

### Must back up

| Path | Purpose |
|------|---------|
| `.data/` (whole dir) | Sessions/rate-limit/OTP fallbacks, admin override file, abuse logs |
| `uploads_private/` | Private chat files — **local disk only, not in Postgres**; single-node only |
| `public/uploads/` | Public listing images served from disk |

### Backups

- **PostgreSQL:** `pg_dump -Fc "$DATABASE_URL" > haliwali-$(date +%F).dump` on a schedule; verify restores quarterly.
- **Files:** `tar czf haliwali-data-$(date +%F).tgz .data uploads_private public/uploads`.

---

## 6. Build and run

From the cloned repository on the server:

```bash
npm install
rm -rf .next
npm run build
NODE_ENV=production npm run start
```

Bind to `127.0.0.1` behind a reverse proxy, or set `HOSTNAME` / `PORT` as supported by your Next.js version. Example:

```bash
PORT=3000 HOSTNAME=127.0.0.1 NODE_ENV=production npm run start
```

Use **systemd**, **PM2**, or similar to restart on failure and on reboot. There is no `output: "standalone"` build — `npm start` (i.e. `next start`) is required; a bare `node server.js` will not work.

### PM2 restart safety

- Always run **`npm run build`** successfully before restarting the process.
- If `npm run build` fails, **do not run `pm2 restart`** (you will end up with `next start` failing with “Could not find a production build in the .next directory”).

Recommended deploy sequence:

```bash
git pull
npm install
rm -rf .next
npm run build
pm2 restart haliwali --update-env
```

---

## 7. Smoke tests (post-deploy)

Replace `BASE` with your public URL (or `http://127.0.0.1:3000` for localhost checks behind SSH).

**Build-time / CI**

```bash
npx tsc --noEmit
npm run build
npm run test:security
npm run test:migrations
```

**Runtime HTTP** (expect **200**; `api/listings` returns JSON):

```bash
curl -sS -o /dev/null -w "HTTP %{http_code}\n" "BASE/api/listings"
curl -sS -o /dev/null -w "HTTP %{http_code}\n" "BASE/robots.txt"
curl -sS -o /dev/null -w "HTTP %{http_code}\n" "BASE/sitemap.xml"
curl -sS -o /dev/null -w "HTTP %{http_code}\n" "BASE/travel"
curl -sS -o /dev/null -w "HTTP %{http_code}\n" "BASE/market"
```

**Platform-mode checks** (public features must stay closed):

```bash
# Registration must be refused:
curl -sS -X POST "BASE/api/auth/request-registration-code" \
  -H 'content-type: application/json' -d '{"confirmMethod":"email","email":"x@y.z","password":"12345678"}'
# expect: error REGISTRATION_DISABLED

# Non-admin login must fail generically (admin-only mode):
curl -sS -X POST "BASE/api/auth/login" \
  -H 'content-type: application/json' -d '{"value":"nobody@example.com","password":"wrong"}'
# expect: 401 {"error":"INVALID_CREDENTIALS"} — identical for unknown and non-admin accounts

# Public posting must be refused for non-admins (no session cookie -> 401):
curl -sS -X POST "BASE/api/listings" -H 'content-type: application/json' -d '{}'
# expect: 401 or POSTING_DISABLED
```

Quick content checks:

```bash
curl -sS "BASE/robots.txt" | head
curl -sS "BASE/sitemap.xml" | head
curl -sS "BASE/api/listings" | head -c 200
echo
```

---

## 8. Security checklist (operational)

- [ ] TLS certificate valid (Let's Encrypt or provider); HSTS at the reverse proxy (app does not set it)
- [ ] Firewall: only 80/443 public; PostgreSQL not exposed publicly unless required
- [ ] `HALIWALI_ADMIN_USER_IDS` set for production admin privilege model
- [ ] Reverse proxy overwrites `X-Forwarded-For` (rate limits trust it)
- [ ] Yandex Maps API key restricted by referrer
- [ ] `PUBLIC_*` flags remain unset/false while platform is admin-managed
- [ ] Off-site or automated backups for **PostgreSQL** + **`.data`** + **`uploads_private`** + **`public/uploads`**
- [ ] `npm audit` reviewed before releases

---

## 9. Files added for deployment

| File | Purpose |
|------|--------|
| `.env.production.example` | Variable checklist and safe defaults template |
| `DEPLOY_VPS.md` | This document |
| `db/migrations/00000000_schema_baseline.sql` | Idempotent baseline for objects previously only in `init.sql` |
| `scripts/db-migrate.mjs` | Ordered migration runner: checksum verification, advisory lock, target confirmation, `schema_migrations` tracking |
| `scripts/db-schema-check.mjs` | Static + live schema inventory/consistency checker |
| `scripts/test-migrations.mjs` | Migration lint tests (`npm run test:migrations`) |
| `scripts/test-migrate-runner.mjs` | Runner unit tests with a mocked pool (no DB required) |

No application business logic was changed for this deployment guide.

---

## 10. Yandex partner integrations

| Integration | Route | Tracking | Notes |
|---|---|---|---|
| Yandex Market | `/market` | outbound link `https://market.yandex.ru/?clid=15576455` | CLID identifies the Distribution tool type; ERID `MvGzQC9JbZnS6fV7C3JpBXNW` shown in the on-page ad disclosure. The equipment-specific ERID `MvGzQC9JbZnS6fV7C3JpABXB` is reserved for equipment creatives — do not reuse it on the general page. |
| Yandex Travel | `/travel` | widget `hotelsSearchForm`, CLID `15575604`, `utm_source=distribution`, `utm_medium=cpa` | Values are hardcoded in `app/components/travel/YandexTravelHotelsWidget.tsx`; no env vars. |

- The `yandex_market` provider in `app/lib/externalMarketplaceProviders.ts` intentionally builds **plain** search URLs without CLID — those links are navigational marketplace search results, not the labelled partner placement.
- If the partner program issues a different canonical link format, update `MARKET_URL` in `app/market/page.tsx` only; do not guess URL templates.
- Verify CLID/ERID scope in the Yandex Distribution cabinet before changing disclosures.

## 11. Reconciling an existing populated database

For the current Timeweb PostgreSQL database that already contains data and possibly has no `schema_migrations` history:

1. **Backup first.** `pg_dump` the database (custom format) and verify the dump restores into a scratch database before touching production.
2. **Inspect history (read-only).** `node scripts/db-migrate.mjs --status` — it never creates `schema_migrations` and never writes. Note whether the table exists.
3. **Schema comparison.** `node scripts/db-schema-check.mjs --db` against a **restored snapshot**, not production. Record missing objects.
4. **Reconcile on the snapshot.** Apply `00000000_schema_baseline.sql` (idempotent) via the migration runner on the snapshot only.
5. **Verify administrators exist** before enabling admin-only login: at least one `users` row with `is_admin`/`role='admin'` or an id in `HALIWALI_ADMIN_USER_IDS`. Confirm by querying the snapshot, never production.
6. **Only then** repeat on production with explicit confirmation (`--yes` for non-interactive deploys), one migration at a time, with the advisory lock held by the runner.
7. **Never** use `--mark-applied` to conceal drift: it requires confirmation and a warning; use it only after independently verifying the object already exists.
8. **Rollback:** restore the `pg_dump` backup; application rollback is `pm2 restart`/redeploy of the previous build. Keep the previous build directory until smoke tests pass.

Required manual approvals before step 6: backup verified, snapshot reconciliation clean, admin account confirmed, `PUBLIC_*` flags unset.
