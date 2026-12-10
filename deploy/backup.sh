#!/usr/bin/env bash
# Daily PostgreSQL backup (SPEC 16): compressed dump, retention, optional copy off the server.
#   0 3 * * *  cd /opt/mercadito && ./deploy/backup.sh >> /var/log/mercadito-backup.log 2>&1
set -euo pipefail

COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yaml}"
ENV_FILE="${ENV_FILE:-.env.production}"
# Read single values from the env file without sourcing it (values may contain spaces or <>)
env_val() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | head -1 | cut -d= -f2- || true; }
BACKUP_DIR="${BACKUP_DIR:-$(env_val BACKUP_DIR)}"; BACKUP_DIR="${BACKUP_DIR:-/var/backups/mercadito}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-$(env_val BACKUP_RETENTION_DAYS)}"; RETENTION_DAYS="${RETENTION_DAYS:-14}"
BACKUP_REMOTE="${BACKUP_REMOTE:-$(env_val BACKUP_REMOTE)}"

mkdir -p "$BACKUP_DIR"
file="$BACKUP_DIR/mercadito-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
tmp="$file.partial"

docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" exec -T database \
  sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --clean --if-exists' | gzip > "$tmp"

# A dump that is empty or not valid gzip must never replace a good backup
gzip -t "$tmp"
[ "$(gzip -dc "$tmp" | wc -c)" -gt 0 ]
mv "$tmp" "$file"
echo "backup written: $file"

find "$BACKUP_DIR" -name 'mercadito-*.sql.gz' -mtime +"$RETENTION_DAYS" -delete

if [ -n "$BACKUP_REMOTE" ]; then
  rclone copy "$file" "$BACKUP_REMOTE"
  echo "copied off the server to $BACKUP_REMOTE"
else
  echo "WARNING: BACKUP_REMOTE is empty, this backup only exists on this server"
fi
