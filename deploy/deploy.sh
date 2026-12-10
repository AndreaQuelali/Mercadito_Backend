#!/usr/bin/env bash
# Deploy (or roll back) a version on the server (SPEC 16). Run from the project folder.
#   ./deploy/deploy.sh <backend-tag> <frontend-tag>
# Rolling back is the same command with the previous tags. Migrations run first; the backend
# only starts if they succeed, and /health must answer before the script reports success.
set -euo pipefail

BACKEND_TAG="${1:?usage: deploy.sh <backend-tag> <frontend-tag>}"
FRONTEND_TAG="${2:?usage: deploy.sh <backend-tag> <frontend-tag>}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yaml}"
ENV_FILE="${ENV_FILE:-.env.production}"

export BACKEND_TAG FRONTEND_TAG
compose() { docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"; }

compose pull backend frontend migrate
compose up -d --remove-orphans

echo "waiting for the backend to be healthy..."
for _ in $(seq 1 30); do
  status="$(docker inspect --format '{{.State.Health.Status}}' "$(compose ps -q backend)" 2>/dev/null || true)"
  if [ "$status" = "healthy" ]; then
    echo "deployed backend=$BACKEND_TAG frontend=$FRONTEND_TAG"
    exit 0
  fi
  sleep 5
done
echo "backend did not become healthy; roll back with the previous tags" >&2
compose logs --tail 50 backend >&2
exit 1
