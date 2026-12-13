#!/usr/bin/env bash
# Haliwali daily backup — PostgreSQL dump + uploads archive.
#
# Install on the VPS (run as root; pg_dump executes as postgres):
#   install -m755 -o root -g root deploy/backups/daily-backup.sh \
#     /usr/local/bin/haliwali-backup.sh
#   # root crontab — replaces the two inline jobs:
#   0 3 * * * /usr/local/bin/haliwali-backup.sh >>/var/log/haliwali-backup.log 2>&1
#
# Safety properties:
#   - pg_dump custom format (-Fc) — compressed, restorable via pg_restore
#   - integrity check after every dump (pg_restore --list must parse TOC)
#   - retention NEVER deletes the newest valid dump or drops below
#     MIN_KEEP_DUMPS files, even if they are older than RETENTION_DAYS
#   - uploads archived daily (was weekly — closes the 7-day RPO gap)
#   - all failures logged via logger(1) + exit non-zero for alerting
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/var/backups/haliwali}"
DB_NAME="${DB_NAME:-haliwali}"
DB_USER="${DB_USER:-postgres}"
APP_DIR="${APP_DIR:-/var/www/haliwali}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
MIN_KEEP_DUMPS="${MIN_KEEP_DUMPS:-3}"
UPLOADS_RETENTION_DAYS="${UPLOADS_RETENTION_DAYS:-30}"
MIN_KEEP_UPLOADS="${MIN_KEEP_UPLOADS:-2}"
LOG_TAG="haliwali-backup"

log() { logger -t "$LOG_TAG" -- "$*"; echo "$(date -Is) $*"; }
die() { log "ERROR: $*"; exit 1; }

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

# ── 1. PostgreSQL dump ─────────────────────────────────────────────
STAMP="$(date +%F)"
DUMP="$BACKUP_DIR/backup_${STAMP}.dump"
TMP_DUMP="${DUMP}.partial"

log "dump start db=$DB_NAME"
sudo -u "$DB_USER" pg_dump -d "$DB_NAME" -F c -f "$TMP_DUMP" \
  || die "pg_dump failed"

# Integrity: custom-format TOC must be readable
TOC_LINES="$(sudo -u "$DB_USER" pg_restore --list "$TMP_DUMP" 2>/dev/null | wc -l)"
[ "${TOC_LINES:-0}" -gt 10 ] || die "dump integrity check failed (TOC=$TOC_LINES)"

mv "$TMP_DUMP" "$DUMP"
chmod 600 "$DUMP"
chown "$DB_USER:$DB_USER" "$DUMP" 2>/dev/null || true
log "dump ok $(basename "$DUMP") toc_entries=$TOC_LINES size=$(stat -c%s "$DUMP")"

# ── 2. Uploads archive ─────────────────────────────────────────────
UPLOADS_DIR="$APP_DIR/public/uploads"
if [ -d "$UPLOADS_DIR" ]; then
  UP_TMP="$BACKUP_DIR/uploads-${STAMP}.tar.gz.partial"
  tar -czf "$UP_TMP" -C "$APP_DIR/public" uploads \
    || die "uploads tar failed"
  # Verify archive is readable
  tar -tzf "$UP_TMP" >/dev/null 2>&1 || die "uploads tar integrity check failed"
  mv "$UP_TMP" "$BACKUP_DIR/uploads-${STAMP}.tar.gz"
  chmod 600 "$BACKUP_DIR/uploads-${STAMP}.tar.gz"
  log "uploads ok $(basename "$BACKUP_DIR/uploads-${STAMP}.tar.gz")"
fi

# ── 3. Retention — never delete the only valid backups ─────────────
# Dumps: delete files older than RETENTION_DAYS but always keep the
# newest MIN_KEEP_DUMPS valid dumps.
mapfile -t DUMPS < <(ls -1t "$BACKUP_DIR"/backup_*.dump 2>/dev/null || true)
TOTAL=${#DUMPS[@]}
for i in "${!DUMPS[@]}"; do
  f="${DUMPS[$i]}"
  if [ "$i" -lt "$MIN_KEEP_DUMPS" ]; then
    continue                       # always keep newest N
  fi
  if [ "$TOTAL" -le "$MIN_KEEP_DUMPS" ]; then
    break                          # never go below floor
  fi
  if [ -n "$(find "$f" -mtime +"$RETENTION_DAYS" 2>/dev/null)" ]; then
    rm -f "$f"
    log "retention: removed $(basename "$f")"
  fi
done

# Same floor for uploads archives
mapfile -t UPLOADS < <(ls -1t "$BACKUP_DIR"/uploads-*.tar.gz 2>/dev/null || true)
UTOTAL=${#UPLOADS[@]}
for i in "${!UPLOADS[@]}"; do
  f="${UPLOADS[$i]}"
  [ "$i" -lt "$MIN_KEEP_UPLOADS" ] && continue
  [ "$UTOTAL" -le "$MIN_KEEP_UPLOADS" ] && break
  if [ -n "$(find "$f" -mtime +"$UPLOADS_RETENTION_DAYS" 2>/dev/null)" ]; then
    rm -f "$f"
    log "retention: removed $(basename "$f")"
  fi
done

log "done dumps_kept=${#DUMPS[@]} uploads_kept=${#UPLOADS[@]}"
