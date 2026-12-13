# Backup & Recovery — Haliwali

## Scripts (in `deploy/backups/`)

| Script | Purpose | Status |
|---|---|---|
| `daily-backup.sh` | pg_dump `-Fc` + integrity check (`pg_restore --list`) + uploads tar + safe retention (never below `MIN_KEEP_*` newest valid files) + syslog logging | **ready to install** |
| `offsite-backup.sh.example` | gpg-AES256 encrypt → rclone upload → remote size verification → retention with copy floor | **template — provider + credentials required** |

## Install — local backups (no external deps)

```sh
install -m755 -o root -g root deploy/backups/daily-backup.sh \
  /usr/local/bin/haliwali-backup.sh
# root crontab — replaces the current inline jobs:
0 3 * * * /usr/local/bin/haliwali-backup.sh >>/var/log/haliwali-backup.log 2>&1
```

Retention (env-overridable): dumps 14 days / min 3 kept; uploads 30 days
/ min 2 kept. Dumps and uploads are now both **daily** (was weekly —
closes the 7-day upload RPO gap).

Verify manually once after install:

```sh
/usr/local/bin/haliwali-backup.sh
ls -la /var/backups/haliwali/
pg_restore --list /var/backups/haliwali/backup_$(date +%F).dump | wc -l
```

## Off-site backups — REQUIRED DECISIONS BEFORE USE

`offsite-backup.sh.example` is complete but **cannot run until**:

1. **Provider chosen** (approval required): Backblaze B2, Wasabi,
   Cloudflare R2 (S3-compatible), or a second VPS via `sftp`/`rsync.net`.
2. `rclone config` creates a remote named e.g. `haliwali-offsite:`
   (a `crypt` remote adds a second encryption layer — optional since the
   script gpg-encrypts already).
3. Root-only passphrase file:
   `install -m600 -o root -g root /dev/null /etc/haliwali-backup.pass`
   then write a generated passphrase (`openssl rand -base64 32`) into it.
   **Losing this file = losing all off-site backups.** Store a copy in
   the password manager.
4. Env for cron:
   `HALIWALI_BACKUP_REMOTE=haliwali-offsite:`
   `HALIWALI_BACKUP_REMOTE_SUBDIR=backups`

Nothing is uploaded unencrypted; the script refuses to run without the
passphrase file, verifies remote object sizes after upload, and keeps a
minimum of `MIN_REMOTE_COPIES=2` encrypted objects per artifact type.

## RPO / RTO

| Asset | RPO | RTO (est.) |
|---|---|---|
| PostgreSQL | 24 h (daily 03:00 dump; off-site same night once enabled) | <10 min — dump is ~4 MB |
| `public/uploads/` | 24 h (was 7 days) | minutes |
| `.env.production`, Jitsi config | manual — **not in backups** | n/a — password manager |

## Integrity verification

- Every run: `pg_restore --list` TOC check (>10 entries) before the dump
  is kept; off-site script re-verifies before upload and compares remote
  size after.
- Monthly manual: `pg_restore --list` on newest dump.
- Quarterly: restore drill below.

## Restore drill — isolated scratch DB only

```sh
createdb haliwali_restore_test
pg_restore -d haliwali_restore_test --no-owner --no-privileges \
  /var/backups/haliwali/backup_YYYY-MM-DD.dump
psql -d haliwali_restore_test -c \
  "SELECT count(*) FROM users; SELECT count(*) FROM listings;"
# compare with production read-only counts, then:
dropdb haliwali_restore_test
```

Off-site restore: `rclone copy haliwali-offsite:backups/<date>/backup_*.dump.gpg .`
then `gpg --decrypt --passphrase-file /etc/haliwali-backup.pass backup_*.dump.gpg > restore.dump`
and `pg_restore` as above.

## Failure notifications — REQUIRED

Current cron has **no alerting**. Add dead-man monitoring (pick one,
needs approval for external service):

```sh
# Option A — healthchecks.io-style ping on success:
0 3 * * * /usr/local/bin/haliwali-backup.sh && \
  curl -fsS -m 10 "https://hc-ping.com/<uuid>" >/dev/null

# Option B — mail on failure (local MTA or ssmtp→SMTP):
0 3 * * * /usr/local/bin/haliwali-backup.sh || \
  mail -s "Haliwali backup FAILED $(date +%F)" admin@example.com </dev/null
```

The scripts log via `logger -t haliwali-backup` → visible in
`journalctl -t haliwali-backup` and `/var/log/haliwali-backup.log`.

## Not covered by backups (manual responsibility)

- `/var/www/haliwali/.env.production` — DB password, session secret,
  SMTP creds → password manager.
- `/opt/docker-jitsi-meet/.env`, `/root/.jitsi-meet-cfg/` → password manager.
- PM2 process list: `pm2 save` persists it; `pm2 startup` for boot
  resurrection (verify during S2 non-root migration).
