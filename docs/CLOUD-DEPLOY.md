# Deploying Monos Cloud

Monos Cloud (`cloud/api/`) runs as a horizontally scalable Node.js 22+ stack with zero local-filesystem
single-node lock-in:

- **API replicas (`api`, port `8001`):** Express + Drizzle ORM + Yjs collaboration hub + stateless Streamable
  HTTP MCP (`/mcp`) + SSE event stream (`/api/cloud/events`) + built Cloud SPA (`webui/frontend/dist-cloud/`).
- **Background worker (`worker`, health port `8002`):** BullMQ consumer processing PDF/image OCR
  (`poppler-utils` + `tesseract-ocr`), WebP/PDF thumbnails (`sharp` + `pdftoppm`), due-date Web Push reminders,
  and periodic garbage collection.
- **PostgreSQL 16 (`pg_trgm`):** accounts, sessions, vaults, metadata, shares, comments, tasks, reminders,
  audit logs, and trigram search index.
- **Redis 7:** cross-replica SSE/collaboration pub/sub, ephemeral note-lock session state, Lua rate limits,
  and BullMQ queues.
- **S3-compatible object storage (SeaweedFS):** canonical Markdown note bodies, version snapshots, uploaded
  attachments, and thumbnails.
- **Mail delivery:** SMTP (`node:net` / `node:tls`, implicit TLS or STARTTLS) or HTTPS webhook.

## Option 1: Production Compose (`docker-compose.dokploy.yml`)

Used on Dokploy with Traefik attached to the external `dokploy-network`. It deploys 2 `api` replicas, 1
`worker`, `postgres`, `redis`, and `seaweedfs` with explicit CPU/RAM limits and JSON log rotation (`10m × 3`).

Required environment variables are listed in [.env.example](../.env.example). Attach the domain
(`https://monos.example.com`) to service `api` on internal port `8001`.

## Option 2: Root Docker Compose (`docker-compose.yml`)

```bash
cp .env.example .env
# Edit .env with strong POSTGRES_PASSWORD, CLOUD_BOOTSTRAP_TOKEN, S3 keys, and mail settings
docker compose up -d --build
```

Exposes the load-balanced `api` on port `8001`. Place a TLS-terminating reverse proxy (Caddy, Nginx, Traefik,
or Cloudflare Tunnel) in front of it and forward `X-Forwarded-For` and `X-Forwarded-Proto`.

## Option 3: Self-contained Compose with Caddy TLS (`cloud/deploy/`)

```bash
cd cloud/deploy
cp .env.example .env
# Set CLOUD_DOMAIN, CLOUD_ALLOWED_ORIGINS, passwords, and S3 credentials
docker compose up -d --build
```

Caddy automatically provisions Let's Encrypt TLS certificates, enforces a 55 MB request body limit, waits for
`api` health, and proxies traffic to `api:8001`.

## Environment variables

| Variable | Required in prod | Description |
| --- | --- | --- |
| `NODE_ENV` | Yes | Must be `production`. |
| `CLOUD_ALLOWED_ORIGINS` | Yes | Comma-separated exact `https://` origins (no wildcards or trailing slashes). |
| `CLOUD_BOOTSTRAP_TOKEN` | Yes | One-time secret for creating the first owner account (closes permanently after use). |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | Yes | PostgreSQL 16 container credentials. |
| `CLOUD_DATABASE_URL` | Yes | PostgreSQL connection URL (`postgres://user:pass@postgres:5432/db`). |
| `CLOUD_REDIS_URL` | Yes | Redis 7 URL (`redis://redis:6379`). |
| `CLOUD_S3_ENDPOINT` | Yes | S3 endpoint (`http://seaweedfs:8333` or external S3/R2/B2). |
| `CLOUD_S3_REGION` | Yes | S3 region (e.g. `us-east-1`). |
| `CLOUD_S3_BUCKET` | Yes | Bucket name (created automatically on startup if permitted). |
| `CLOUD_S3_ACCESS_KEY_ID` / `CLOUD_S3_SECRET_ACCESS_KEY` | Yes | S3 credentials. |
| `CLOUD_S3_FORCE_PATH_STYLE` | Yes for SeaweedFS | Set to `true` for path-style S3 endpoints. |
| `CLOUD_MAIL_FROM` | Recommended | Sender address (`Monos Cloud <noreply@domain>`). |
| `CLOUD_SMTP_HOST` | Option A | SMTP hostname (plus `CLOUD_SMTP_PORT`, `CLOUD_SMTP_SECURE`, `CLOUD_SMTP_USER`, `CLOUD_SMTP_PASS`). |
| `CLOUD_MAIL_WEBHOOK_URL` | Option B | HTTPS mailer webhook (optional `CLOUD_MAIL_WEBHOOK_TOKEN`). |
| `CLOUD_TRUST_PROXY` | No | `1`, `loopback`, or hop count `0..10` behind a reverse proxy. |

Note: `CLOUD_ALLOW_DEV_ADAPTERS=1` is refused in `NODE_ENV=production`. Missing database, Redis, S3, or mail
configuration stops startup before opening any listener.

## First-owner bootstrap

```bash
curl -X POST https://cloud.example.com/api/cloud/auth/bootstrap \
  -H "Origin: https://cloud.example.com" \
  -H "Content-Type: application/json" \
  -d '{"bootstrapToken":"<token>","email":"owner@example.com","password":"<12-128-char-password>"}'
```

After bootstrap succeeds, the endpoint closes permanently (`403 bootstrap_closed`). Additional members are
invited from **Settings → Account**.

## Backups and restore

Back up both stateful stores regularly to off-site storage (for example Backblaze B2):

1. **PostgreSQL 16 (logical dump):**
   ```bash
   pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" | gzip > monos-pg.sql.gz
   ```
2. **SeaweedFS S3 volume (`monos_s3_data`):** schedule daily volume backups via Dokploy (or `rclone`/`aws s3 sync`
   against the bucket).

On Dokploy production (`monos-cloud-stack`), both schedules are active daily in Backblaze B2 (`dokploy-001`):
- `monos/postgres/` — logical `pg_dump` (`03:00 UTC`, 14 kept).
- `monos/s3/` — `monos_s3_data` volume tar (`03:15 UTC`, 14 kept).

To restore, stop `api` and `worker`, restore the PostgreSQL dump into an empty database, restore `monos_s3_data`,
and start `api` and `worker` again.

## Security checklist

- Serve strictly over HTTPS (`Secure`, `HttpOnly`, `SameSite=Lax` cookies).
- Scope `CLOUD_ALLOWED_ORIGINS` to your exact origin(s).
- Keep PostgreSQL, Redis, SeaweedFS, and `worker` on the internal Docker network only (no host ports).
- Rotate SMTP/S3/API secrets if exposed; never commit `.env`.
- Monitor `/api/cloud/health` (liveness), `/api/cloud/ready` (DB/Redis/S3 readiness), and worker port `8002/health`.
