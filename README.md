# Haliwali

Closed, admin-managed classifieds marketplace (Next.js 16, React 19, PostgreSQL).

The platform runs in **admin-only mode** by default: public registration, public
listing creation and public chat are disabled via platform flags. Administrators
manage users, listings, moderation reports and catalog data through `/admin`.

## Requirements

- Node.js **>= 20.9** (Node 22 LTS recommended)
- npm (this repo uses `package-lock.json`)
- PostgreSQL 14+ for production (`DATABASE_URL`)

## Getting started

```bash
npm install
npm run dev
```

Without `DATABASE_URL` the app runs in development mode with JSON file storage
under `.data/`. In production `DATABASE_URL` is **required** — auth, sessions,
users and listings are PostgreSQL-backed.

Copy `.env.example` (development) or `.env.production.example` (production) and
fill in the required values. See `DEPLOY_VPS.md` for the full VPS deployment
guide, nginx configuration and operational checklist.

## Common commands

| Command | Purpose |
|---------|---------|
| `npm run dev` | Development server |
| `npm run build` | Production build |
| `npm run start` | Start production server |
| `npm run lint` | ESLint |
| `npm run test:security` | JSON-LD + auth security regression tests |
| `npm run test:migrations` | Migration + migrate-runner tests |
| `node scripts/db-migrate.mjs --status` | Show applied/pending migrations |
| `node scripts/db-migrate.mjs --dry-run` | Preview pending migrations |
| `node scripts/db-migrate.mjs` | Apply pending migrations |
| `node scripts/db-schema-check.mjs --db` | Verify schema against migrations |

Additional regression scripts live in `scripts/test-*.mjs` (P0/P1/P2 hardening
coverage: transactions, upload guards, search scope, runtime-DDL removal, pg pool,
security, partner flags).

## Database migrations

Migrations are plain SQL files in `db/migrations/`, applied in filename order by
`scripts/db-migrate.mjs`. They are tracked in a `schema_migrations` table.
Never edit an already-applied migration; add a new file instead.

## Key environment variables

See `.env.production.example` for the full annotated list. Highlights:

- `DATABASE_URL` — required in production
- `NEXT_PUBLIC_SITE_URL` — canonical origin for SEO/sitemap/robots
- `ADMIN_PASSWORD`, `HALIWALI_ADMIN_USER_IDS` — admin panel access
- `PUBLIC_REGISTRATION_ENABLED`, `PUBLIC_POSTING_ENABLED`,
  `PUBLIC_CHAT_ENABLED`, `PUBLIC_LOGIN_ENABLED` — platform mode flags
  (all default `false`; keep them that way unless intentionally opening the
  marketplace)
- `OTP_HASH_SECRET`, `SESSION_SECRET`, `TRUST_FORWARDED_HEADERS` — security
  controls; see `DEPLOY_VPS.md` before enabling forwarded-header trust
- `SMTP_*` / `SMS_PROVIDER_*` / `EMAIL_PROVIDER_*` — OTP delivery channels

## Health check

`GET /api/health` returns service status (no auth required) for uptime monitors.

## Documentation

- `DEPLOY_VPS.md` — VPS deployment, nginx, env checklist, rollback notes
- `AGENTS.md` / `CLAUDE.md` — repo-specific agent rules
