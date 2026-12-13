# Admitad Integration — Setup & Operations

Stage 2 scope: connection core, campaign synchronization, admin curation.
No product-feed imports, no public shop, no statistics dashboard yet.

## Credential model (important)

Admitad has **two distinct credential types**:

1. **Publisher account API credentials** (`client_id` + `client_secret`) —
   shown in the publisher's personal account via "Show credentials" on the
   API application. Used with the OAuth2 `client_credentials` grant against
   `POST https://api.admitad.com/token/` (HTTP Basic auth). This is what
   Haliwali uses. These credentials belong to **one** Admitad account.
2. **Third-party OAuth applications** — for apps that act on behalf of
   *arbitrary* publishers via the authorization-code flow
   (`https://store.admitad.com/api/authorize/` → `code` → `/token/`).
   **Not used** by Haliwali Stage 2; would only be needed for a multi-tenant
   "connect your Admitad" feature.

The old connected application **"cupoint" is not touched** — do not reuse,
modify, or revoke its credentials. Use the publisher account's API
credentials (or a dedicated API app created in the same publisher account,
if the account UI allows it — the account owner decides).

## Server configuration (never commit secrets)

Add to the server's environment file (e.g. `/var/www/haliwali/.env.production`,
mode `640 root:haliwali`):

```bash
ADMITAD_CLIENT_ID=...            # from Admitad "Show credentials"
ADMITAD_CLIENT_SECRET=...        # from Admitad "Show credentials"
ADMITAD_TOKEN_ENCRYPTION_KEY=... # openssl rand -hex 32
# ADMITAD_API_BASE=https://api.admitad.com   # optional override
# ADMITAD_SCOPES=websites advcampaigns advcampaigns_for_website private_data
```

Generate the encryption key once and store it **only** in the env file —
losing it makes stored tokens unrecoverable (disconnect + reconnect fixes it):

```bash
openssl rand -hex 32   # → ADMITAD_TOKEN_ENCRYPTION_KEY (64 hex chars)
```

Tokens (`access_token`, `refresh_token`) are stored **AES-256-GCM encrypted**
in `admitad_connection` (`v1.<iv>.<tag>.<ct>` format). Plaintext tokens are
never written to the DB, logs, or API responses.

## Deploy order

1. `git pull` → `npm ci` → `npm run build`
2. Apply migration `20261020_admitad_connection.sql` via `db-migrate.mjs`
   (uses `MIGRATION_DATABASE_URL`, additive/idempotent).
3. Add env vars, `systemctl restart haliwali`.
4. Admin panel → **Admitad** tab → **Подключить Admitad**.
   - Exchanges credentials for a token (`client_credentials`).
   - Fetches `GET /websites/v2/` and caches the ad-space list.
5. Select the `haliwali.ru` ad space → stored as `website_id`.
6. **Синхронизировать программы** → `GET /advcampaigns/website/{id}/`
   (falls back to `/advcampaigns/?website={id}` on 403/404) → upserts
   `admitad_campaigns`.
7. Toggle campaigns — selection only *permits* future public display;
   nothing is public until Stage 3+ and the shop flag.

## API surface (all admin-gated, CSRF-checked)

| Route | Method | Purpose |
|---|---|---|
| `/api/admin/admitad/status` | GET | Sanitized status DTO (no tokens) |
| `/api/admin/admitad/connect` | POST | credentials → token → list websites |
| `/api/admin/admitad/website` | POST | `{websiteId}` select ad space |
| `/api/admin/admitad/sync` | POST | sync campaigns for selected site |
| `/api/admin/admitad/campaigns` | GET | synced campaigns + selection state |
| `/api/admin/admitad/selection` | POST | `{admitadCampaignId, enabled, notes?}` |
| `/api/admin/admitad/disconnect` | POST | wipe tokens + website selection |

## Token lifecycle

- `expires_in` ≈ 604800 s (7 days); `refresh_token` rotates on each refresh.
- `getAccessToken()` refreshes via `grant_type=refresh_token` when expiry is
  within 5 min; falls back to a fresh `client_credentials` grant.
- All admin mutations are written to `admin_audit_log`
  (`admitad_connected`, `admitad_disconnected`, `admitad_website_selected`,
  `admitad_campaigns_synced`, `admitad_campaign_selection_changed`).

## Scopes

Requested by default: `websites advcampaigns advcampaigns_for_website`.
Deferred: `deeplink_generator` (Stage 4), `private_data`, `statistics`
(dashboard, later). Override with `ADMITAD_SCOPES` only if a later stage
needs them — reconnect after changing.

## Credential rotation

`ADMITAD_CLIENT_ID`/`ADMITAD_CLIENT_SECRET` live only in the server env file
(never in git, DB, logs, or API responses). Rotate them if the env file or
server is ever exposed:

1. In the Admitad publisher account, regenerate the API application
   credentials ("Show credentials" → regenerate, if offered) or create a new
   API application and revoke the old one.
2. Update `ADMITAD_CLIENT_ID`/`ADMITAD_CLIENT_SECRET` in the env file.
3. `systemctl restart haliwali`, then in the admin Admitad tab run
   **Отключить** → **Подключить Admitad** (a fresh `client_credentials`
   grant replaces stored tokens; campaign/selection rows are preserved).

## Encryption-key backup & recovery

`ADMITAD_TOKEN_ENCRYPTION_KEY` encrypts the stored tokens. It is **not**
recoverable from the database — treat it like the DB backup:

- Back it up in the same secret store / password manager as the env file
  (e.g. alongside your server credentials backup). Never commit it.
- If the key is lost: stored tokens are unrecoverable. Recovery =
  **Отключить** (or manually NULL `access_token_enc`/`refresh_token_enc` in
  `admitad_connection`), set a new `ADMITAD_TOKEN_ENCRYPTION_KEY`, restart,
  reconnect. Campaign and selection data is unaffected.
- If the key is rotated deliberately: same procedure — old ciphertext cannot
  be decrypted, so clear token columns and reconnect.

## Deployment runbook (Stage 2 → production)

Legend: **[Devin]** = agent-executable step · **[You]** = requires your approval/input.

1. **[You]** Provide `ADMITAD_CLIENT_ID` + `ADMITAD_CLIENT_SECRET` from the
   Admitad publisher account ("Show credentials"). Never paste them in chat —
   they go directly into the server env file (step 3).
2. **[Devin]** Generate `ADMITAD_TOKEN_ENCRYPTION_KEY` on the server:
   `openssl rand -hex 32` → 64 hex chars. Store it in the secret backup.
3. **[You/Devin]** Install env vars without exposing values:
   append to `/var/www/haliwali/.env.production` via a root-only editor
   session (`nano`/`vim` over SSH), `chmod 640 root:haliwali`. Do **not** echo
   values into logs, chat, or git. `.env.production` is gitignored.
4. **[Devin]** Pre-deploy backup: run `haliwali-backup.sh` (daily script) and
   verify `pg_restore --list` on the fresh dump.
5. **[Devin]** Deploy code: `git pull` on `/var/www/haliwali` → `npm ci` →
   `npm run build` → `systemctl restart haliwali` → verify
   `curl -s https://haliwali.ru/api/health` returns `{"ok":true}`.
6. **[Devin]** Apply migration `20261020_admitad_connection.sql` via
   `node scripts/db-migrate.mjs` with `MIGRATION_DATABASE_URL` from
   `/root/.env.migrations`. Verify `schema_migrations` checksum row and that
   `admitad_connection`/`admitad_campaigns`/`admitad_campaign_selection`
   exist. (Additive — zero downtime, safe before or after restart.)
7. **[Devin]** Smoke: `/admin` loads, `/api/admin/admitad/status` returns
   `{configured:true,...}` for an admin session.
8. **[You]** First connection: admin panel → **Admitad** tab →
   **Подключить Admitad** → confirm ad spaces are listed.
9. **[You]** Select the `haliwali.ru` ad space in the dropdown →
   **Выбрать площадку**.
10. **[You/Devin]** **Синхронизировать программы** → verify campaign count
    and connection statuses in the table.
11. **Rollback**: `git checkout <prev-sha> && npm run build && systemctl
    restart haliwali`; migration is additive (old code ignores new tables);
    `Отключить` in the panel wipes tokens; drop the 3 tables only if fully
    reverting (`admitad_campaign_selection` → `admitad_campaigns` →
    `admitad_connection`).

## Rollback

- App: checkout previous SHA + rebuild + restart (migration is additive;
  old code ignores the new tables).
- Integration: `/api/admin/admitad/disconnect` or drop the three tables.
- Env: remove `ADMITAD_*` vars — panel shows "not configured".
