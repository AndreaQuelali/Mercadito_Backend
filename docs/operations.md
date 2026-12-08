# Operations (deploy, rollback, backups)

How the production stack runs on one server. Files: `Dockerfile`, `docker-compose.prod.yaml`,
`deploy/` (Caddyfile and scripts), `.github/workflows/`. The frontend has its own `Dockerfile`
and `nginx.conf` in `Mercadito_Frontend`.

## Stack

`proxy` (Caddy, HTTPS and security headers) → `frontend` (Nginx, static files) and `backend`
(API + Socket.IO). `database` (PostgreSQL + pgvector) and `redis` stay on the internal network.
`migrate` is a one-shot job: the backend only starts after it applied the migrations.

Two domains point to the server: `APP_DOMAIN` (web) and `API_DOMAIN` (API). The frontend image
has the API address baked in at build time (`--build-arg API_URL=https://<API_DOMAIN>`).

## Configuration

Create `.env.production` on the server (never commit it) with these variables:

```
APP_DOMAIN=mercadito.example
API_DOMAIN=api.mercadito.example
BACKEND_IMAGE=ghcr.io/your-org/mercadito-backend
BACKEND_TAG=latest
FRONTEND_IMAGE=ghcr.io/your-org/mercadito-frontend
FRONTEND_TAG=latest
POSTGRES_USER=mercadito
POSTGRES_PASSWORD=<long random>
POSTGRES_DB=mercadito
JWT_SECRET=<openssl rand -hex 32>
PWD_SECRET=<openssl rand -hex 32>
CORS_ORIGIN=https://mercadito.example      # never *
APP_URL=https://mercadito.example          # https, goes into the emails
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_USER=
SMTP_PASS=
SMTP_FROM="Mercadito <no-reply@mercadito.example>"
CONTACT_EMAIL=soporte@mercadito.example
STORAGE_DRIVER=s3                          # the container disk is lost on each deploy
S3_ENDPOINT=
S3_REGION=auto
S3_BUCKET=
S3_ACCESS_KEY=
S3_SECRET_KEY=
PUBLIC_UPLOADS_URL=https://cdn.mercadito.example
BACKUP_DIR=/var/backups/mercadito
BACKUP_REMOTE=                             # rclone path OUTSIDE this server
BACKUP_RETENTION_DAYS=14
ASSISTANT_ENABLED=true                     # false = assistant off (restart the backend)
ASSISTANT_DAILY_TOKENS_PER_USER=50000      # 0 = no limit
ASSISTANT_DAILY_TOKENS_TOTAL=1000000
LOGIN_MAX_ATTEMPTS=10
LOGIN_LOCK_SECONDS=900
GLOBAL_RATE_LIMIT_PER_MIN=300
AUTH_RATE_LIMIT_PER_MIN=30
```

The backend refuses to start (and lists every problem) if a secret is missing, shorter than 32
characters or an example value, if `CORS_ORIGIN` is empty or `*`, if `APP_URL` is not https or is
localhost, or if mail or S3 storage are not configured.

Email: verify the sending domain with the provider (SPF and DKIM) before launch, then send a real
message to Gmail and check it is not in spam. Failed sends are retried 5 times with exponential backoff.

## Deploy

GitHub Actions → **Deploy** → *Run workflow* builds and pushes the backend image, copies the
deploy files and runs `./deploy/deploy.sh <backend-tag> <frontend-tag>` on the server. Secrets
needed: `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`, `DEPLOY_PATH`. The frontend image is
published with the **Publish image** workflow in its repository.

By hand on the server: `./deploy/deploy.sh <backend-tag> <frontend-tag>`. It pulls, migrates,
starts and waits until `/health` (database + Redis) reports healthy.

## Rollback

Run the same deploy with the previous tags (workflow input `backend_tag`, `frontend_tag`, with
*build* off). Migrations are not reverted automatically: a migration that cannot be undone needs a
backup restore (below), so back up before deploying one.

## Backups

`deploy/backup.sh` writes a gzip `pg_dump`, checks it is valid and non-empty, keeps
`BACKUP_RETENTION_DAYS` days and, if `BACKUP_REMOTE` is set, copies it off the server with rclone.
Schedule it daily: `0 3 * * * cd /opt/mercadito && ./deploy/backup.sh >> /var/log/mercadito-backup.log 2>&1`.

Restore: stop the backend, `./deploy/restore.sh <file.sql.gz>`, start it again. Test a restore on a
spare database before relying on it.

## Branch protection (manual, in GitHub)

Settings → Branches → rule for `develop` and `main`: require a pull request, require the `test`
and `docker` checks of the CI workflow, and block direct pushes.

## Not verifiable from the repository

Real SMTP provider and DNS records, error tracking (Sentry or similar), the server itself, the
registry login, and the branch-protection rule exist outside the code and must be set up by hand.
