# VPS Hardening Runbook — Haliwali production

Exact remediation steps for audit findings. **Nothing here has been
executed** — each step lists its downtime/rollback. Work top-down;
items marked [WINDOW] should run in one maintenance window.

Host: `root@92.51.22.244` (`msk-1-vm-p02m`), Ubuntu 24.04, 1.9 GB RAM.
App: `/var/www/haliwali`, PM2 `haliwali` (currently runs as **root**).

---

## S1. `.env.production` permissions — audit DEP-2 [MEDIUM]

Current: `-rw-r--r-- root root` — world-readable secrets.

```sh
chmod 600 /var/www/haliwali/.env.production
chown root:root /var/www/haliwali/.env.production
```

**Downtime:** none (PM2 already loaded env into the running process;
next restart re-reads as root anyway — see S2 first if app moves to a
non-root user, the file must be readable by that user).
**Rollback:** `chmod 644`.

## S2. Run app as dedicated non-root user — audit DEP-2 [MEDIUM]

PM2 currently runs `npm start` as **root** — the Node process has full
host privileges. Move to a system user.

### Step 1 — create user and fix ownership

```sh
useradd --system --user-group --home-dir /var/www/haliwali \
  --shell /usr/sbin/nologin haliwali

# Runtime-writable paths (verified: JSON fallback .data/, uploaded
# files, Next.js image/cache dir):
chown -R haliwali:haliwali /var/www/haliwali/.data \
  /var/www/haliwali/public/uploads /var/www/haliwali/.next/cache
chmod 750 /var/www/haliwali/.env.production
chown root:haliwali /var/www/haliwali/.env.production   # group-readable only
```

Code tree stays `root:root 755` — the app only reads it. If git
operations run as root later, re-check `.next` perms after builds
(`chown -R haliwali:haliwali .next` if the app can't write cache).

### Step 2 — migrate PM2 (downtime ~30–60 s)

```sh
# dump current process list for rollback
pm2 save                                    # as root, preserves list
pm2 delete haliwali

# start under the new user — pm2 must run AS haliwali:
sudo -u haliwali pm2 start npm --name haliwali -- start
# cwd must be /var/www/haliwali — if pm2 picks wrong cwd:
sudo -u haliwali pm2 start npm --name haliwali -- start -- --prefix /var/www/haliwali
# verify:
sudo -u haliwali pm2 ls
curl -s http://127.0.0.1:3000/api/health
```

### Step 3 — boot persistence

PM2's systemd startup is per-user. For a system user the cleanest
option is a dedicated unit (preferred over `pm2 startup` hacks):

```ini
# /etc/systemd/system/haliwali.service
[Unit]
Description=Haliwali Next.js
After=network.target postgresql.service

[Service]
Type=simple
User=haliwali
Group=haliwali
WorkingDirectory=/var/www/haliwali
# Next.js loads .env.production itself at runtime; the file is
# root:haliwali 640 so the service user can read it. Do NOT add
# EnvironmentFile= — it would double-inject vars.
ExecStart=/usr/bin/npm start
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```sh
systemctl daemon-reload && systemctl enable --now haliwali
# then: pm2 delete haliwali (remove the old root PM2 entry entirely)
```

PM2 can still be used for log viewing (`pm2 logs` won't see the
systemd unit — use `journalctl -u haliwali`). Choose ONE process
manager; do not run both.

**Downtime:** ~30–60 s restart. **Rollback:** `systemctl disable --now
haliwali`, `sudo -u root pm2 resurrect` (dump saved in step 2) or
`pm2 start npm --name haliwali -- start` as root.

## S3. PostgreSQL role separation — audit PG-4 [MEDIUM]

Current: `haliwali_user` owns DB `haliwali` → retains full DDL on own
objects. Goal: runtime role `haliwali_app` (DML only, non-owner);
separate `haliwali_migrator` (owns schema, runs migrations via
`MIGRATION_DATABASE_URL` — supported by `scripts/db-migrate.mjs`).

### Step 1 — create roles (as `postgres` superuser)

```sql
CREATE ROLE haliwali_app LOGIN PASSWORD '<generated-strong>';
CREATE ROLE haliwali_migrator LOGIN PASSWORD '<generated-strong>';
GRANT haliwali_app TO haliwali_migrator;   -- lets migrator SET ROLE for grants
```

### Step 2 — transfer ownership of existing objects

```sql
-- connect to db `haliwali` as postgres:
REASSIGN OWNED BY haliwali_user TO haliwali_migrator;
ALTER DATABASE haliwali OWNER TO haliwali_migrator;
ALTER SCHEMA public OWNER TO haliwali_migrator;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
```

### Step 3 — grant runtime privileges to haliwali_app

```sql
GRANT USAGE ON SCHEMA public TO haliwali_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO haliwali_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO haliwali_app;
-- future tables created by migrator auto-grant to app:
ALTER DEFAULT PRIVILEGES FOR ROLE haliwali_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO haliwali_app;
ALTER DEFAULT PRIVILEGES FOR ROLE haliwali_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO haliwali_app;
```

`haliwali_app` gets **no** CREATE/DDL — runtime SQL-injection or RCE
cannot alter schema.

### Step 4 — configure connections

- App `.env.production`: `DATABASE_URL` → `postgres://haliwali_app:...@localhost:5432/haliwali`
- New `.env.migrations` (root-only, `chmod 600`):
  `MIGRATION_DATABASE_URL=postgres://haliwali_migrator:...@localhost:5432/haliwali`
- Migrations: `set -a; . /root/.env.migrations; set +a; node scripts/db-migrate.mjs`
  (script uses MIGRATION_DATABASE_URL exclusively when set; runtime
  `pgPool.ts` reads only DATABASE_URL — enforced by test).

### Step 5 — verify before cutover

```sh
# as haliwali_app — must FAIL:
psql "postgres://haliwali_app:PASS@localhost/haliwali" -c "CREATE TABLE should_fail(x int);"
# as haliwali_app — must SUCCEED:
psql "postgres://haliwali_app:PASS@localhost/haliwali" -c "SELECT count(*) FROM users;"
# migrations as migrator — must SUCCEED:
psql "postgres://haliwali_migrator:PASS@localhost/haliwali" -c "SELECT 1;"
node scripts/db-migrate.mjs --status   # with MIGRATION_DATABASE_URL set
```

### Cutover & rollback

- Cutover = update `DATABASE_URL` in `.env.production` + `pm2 restart`
  (~10 s). Do it in a low-traffic window; keep `haliwali_user` role
  intact (do NOT drop) for instant rollback: repoint `DATABASE_URL`
  back and restart.
- `REASSIGN OWNED BY` requires the objects' current owner to be a role
  the executing superuser can act for — run as `postgres`. If any
  objects are owned by other roles, repeat per owner.
- **Test on a scratch database first** (`createdb s3_test`, repeat
  steps, restore a recent dump into it).

## S4. Jitsi — DEFERRED (out of current scope)

All Jitsi work (JWT, Prosody, compose, ports) is postponed per project
decision. Local artifacts preserved under `deploy/jitsi/` for later.
Do NOT include in the deployment checklist.

## S6. Nginx changes — audit NGX-1/NGX-3 [HIGH/MED]

Apply `deploy/nginx/haliwali.ru.conf` + `nginx-hardening.conf`
(`server_tokens off` + websocket `map`). Install steps and rollback:
`deploy/nginx/README.md`.

```sh
nginx -t && systemctl reload nginx   # graceful, NO downtime
```

Notes:
- XFF handling is unchanged (`$proxy_add_x_forwarded_for`) — the app
  reads the rightmost entry, so client-supplied values cannot spoof the
  client IP **provided `TRUST_FORWARDED_HEADERS=true`** in
  `.env.production`. Verify that env var during deploy; if unset the
  app ignores forwarding headers entirely (safe but coarse rate limits).
- `client_max_body_size 13m` — fixes chat uploads >1 MB currently
  rejected by the nginx default. Verify a >1 MB chat upload after reload.
- `meet.haliwali.ru.conf` is optional this round (Jitsi deferred) — it
  only adds headers/websocket map; applying it is harmless but not
  required for the app fixes.

**Downtime:** none (reload). **Rollback:** restore previous site files + reload.

## S7. SSH / firewall / fail2ban — audit "not inspected" items

### Verify first (read-only)

```sh
sshd -T | grep -E "passwordauthentication|permitrootlogin|pubkeyauthentication"
ufw status verbose
lastb | head -20          # recent failed logins (if any)
```

### UFW — Haliwali only (current state already correct, verify don't change)

Required inbound: `22/tcp` (SSH), `80/tcp`, `443/tcp` (nginx).
Everything else stays denied — including 3000 (Next.js binds `*:3000`
but must stay unreachable externally) and 5432 (loopback-only anyway).

```sh
ufw status numbered
# Expected: ALLOW 22,80,443 (+v6); policy DROP inbound.
# Do NOT add rules for app/db ports — they must never be public.
```

Note: docker-published ports bypass UFW — that's why Jitsi web :8000/:8443
are reachable today (deferred scope). For THIS scope, no new docker port
changes are made.

### fail2ban

```sh
apt install -y fail2ban
cat > /etc/fail2ban/jail.local <<'EOF'
[DEFAULT]
bantime = 1h
findtime = 10m
maxretry = 5
backend = systemd

[sshd]
enabled = true
port = ssh
maxretry = 4
bantime = 2h
EOF
systemctl enable --now fail2ban
fail2ban-client status sshd     # verify jail active
```

### sshd hardening (AFTER verifying key auth in a second session)

```sh
# /etc/ssh/sshd_config (or a file in /etc/ssh/sshd_config.d/):
PasswordAuthentication no
PermitRootLogin prohibit-password     # key-only root; or 'no' + sudo user
# Keep: PubkeyAuthentication yes
sshd -t && systemctl reload ssh       # graceful; existing sessions survive
```

**Downtime:** none. **Lockout risk:** confirm `ssh -i <key>` works in a
NEW session before reloading. **Rollback:** revert + `systemctl reload ssh`.

## S8. Certbot renewal verification

```sh
systemctl list-timers | grep certbot
certbot renew --dry-run    # read-only simulation, no changes applied
```

Certs valid until 2027-02/03; Let's Encrypt auto-renewal is standard but
was never verified. **Downtime:** none.

## S9. Log rotation & monitoring

```sh
# Verify existing rotation covers our logs:
ls /etc/logrotate.d/ | grep -E "nginx|postgres"
# nginx/postgres ship with distro logrotate — confirm daily+compress:
grep -E "daily|weekly|rotate|compress" /etc/logrotate.d/nginx

# journal disk usage — cap if needed:
journalctl --disk-usage
# /etc/systemd/journald.conf: SystemMaxUse=500M (then restart systemd-journald)

# App logs: if staying on PM2, install pm2-logrotate:
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 50M
pm2 set pm2-logrotate:retain 7
# If migrated to systemd (S2), journald rotation applies automatically.

# Backup log: add a logrotate entry for /var/log/haliwali-backup.log
# (daily, rotate 14, compress, missingok, notifempty).
```

### Basic monitoring (no agent required)

- **Uptime**: external monitor (UptimeRobot/Healthchecks) hitting
  `https://haliwali.ru/api/health` every 5 min — endpoint exists since
  P2 and reports `db: up|down`.
- **Cert expiry**: same monitor can check TLS, or rely on Certbot timer
  (S8).
- **Disk**: `df -h /` alert at >80% — one-line cron:
  `*/15 * * * * [ $(df / --output=pcent | tail -1 | tr -dc 0-9) -gt 80 ] && logger -t haliwali-disk "disk >80%"`
  (pair with the same dead-man/mail alerting as backups).
- **Backup failures**: see `docs/backup-and-recovery.md` — scripts exit
  non-zero and log via `logger`; wire cron `|| mail ...` or a
  healthchecks dead-man ping.

## S10. Backup alerting + off-site — audit BKP-1/BKP-3

See `docs/backup-and-recovery.md` + `deploy/backups/offsite-backup.sh.example`.
**Blocked on provider approval.** Interim: manual `scp` of latest dump to
a second host weekly until automated off-site is approved.
