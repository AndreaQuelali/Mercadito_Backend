#!/usr/bin/env bash
# Restore a backup made by backup.sh (SPEC 16). Replaces the content of the target database.
#   ./deploy/restore.sh /var/backups/mercadito/mercadito-20261201T030000Z.sql.gz
# Stop the backend first (docker compose ... stop backend) so nothing writes meanwhile.
set -euo pipefail

backup="${1:?usage: restore.sh <backup.sql.gz>}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yaml}"
ENV_FILE="${ENV_FILE:-.env.production}"

[ -f "$backup" ] || { echo "no such file: $backup" >&2; exit 1; }
gzip -t "$backup"
gzip -dc "$backup" | docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" exec -T database \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 --single-transaction -q'
echo "restored $backup"
