# Deploying Monos Cloud

Monos Cloud (`cloud/api/`) runs as a standalone Node.js 22+ service with zero external database or queue
dependencies:

- **Metadata, accounts, sessions, codes, and rate limits:** SQLite (`node:sqlite`, WAL mode) stored at
  `${CLOUD_DATA_DIR}/monos-cloud.sqlite`.
- **Canonical Markdown note versions and attachment binaries:** filesystem object store under
  `${CLOUD_DATA_DIR}/objects/` (atomic temp-file + rename writes).
- **Email delivery:** SMTP (`node:net` / `node:tls` with implicit TLS or STARTTLS and optional `AUTH PLAIN`)
  or HTTPS webhook.
- **Unlocked note keys:** strictly ephemeral in-memory state (never written to disk; automatically cleared on
  logout, password recovery, or process restart).
- **Web client:** `cloud/api` serves the built Cloud SPA (`webui/frontend/dist-cloud/`) with a restrictive
  Content-Security-Policy, immutable asset caching, `HSTS`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`,
  and `X-Content-Type-Options: nosniff`.

## Option 1: Docker Compose from repo root (recommended)

The root [compose.yaml](../compose.yaml) supports both reverse-proxy deployments (Portainer, Coolify, Dokploy,
Nginx, Traefik, Cloudflare Tunnel, or host Caddy) and standalone VPS deployments with automatic TLS.

1. Copy the environment template at the repository root and fill in your real domain, secret, and mailer settings:

   ```bash
   cp .env.example .env
   openssl rand -base64 32  # paste into CLOUD_BOOTSTRAP_TOKEN
   ```

2. Choose one launch mode:

   - **Behind your own reverse proxy** (binds `127.0.0.1:8001` by default, configurable via `CLOUD_BIND_HOST` and
     `CLOUD_HTTP_PORT`):

     ```bash
     docker compose up -d --build
     ```

   - **Standalone VPS with automatic Let's Encrypt TLS via Caddy** (point DNS for `CLOUD_DOMAIN` to your server and
     open ports `80` and `443`):

     ```bash
     docker compose --profile caddy up -d --build
     ```

Caddy provisions and renews TLS certificates automatically, enforces a 55 MB request body limit (matching the
50 MB attachment/archive upload limit), waits until `monos-cloud` reports healthy, and proxies traffic to
`monos-cloud:8001`.

The alternative self-contained stack in `cloud/deploy/docker-compose.yml` always starts both `monos-cloud` and Caddy
together (`cd cloud/deploy && cp .env.example .env && docker compose up -d --build`).

## Option 2: Direct Node.js 22+ behind a reverse proxy

```bash
npm --prefix webui/frontend ci
npm run build:cloud
npm --prefix cloud/api ci --omit=dev

NODE_ENV=production \
CLOUD_HOST=127.0.0.1 \
CLOUD_PORT=8001 \
CLOUD_TRUST_PROXY=1 \
CLOUD_ALLOWED_ORIGINS=https://cloud.example.com \
CLOUD_BOOTSTRAP_TOKEN="<random-32-byte-secret>" \
CLOUD_DATA_DIR=/var/lib/monos-cloud \
CLOUD_STATIC_DIR=/srv/monos/webui/frontend/dist-cloud \
CLOUD_MAIL_FROM="Monos Cloud <noreply@cloud.example.com>" \
CLOUD_SMTP_HOST=smtp.example.com \
CLOUD_SMTP_PORT=587 \
CLOUD_SMTP_USER=smtp-user \
CLOUD_SMTP_PASS=smtp-password \
node cloud/api/src/server.js
```

Terminate HTTPS in nginx/Caddy/Traefik and forward `X-Forwarded-For` and `X-Forwarded-Proto`.

## Environment variables

| Variable | Required in prod | Description |
| --- | --- | --- |
| `NODE_ENV` | Yes | Must be `production`. |
| `CLOUD_ALLOWED_ORIGINS` | Yes | Comma-separated exact `https://` origins (no wildcards or trailing slashes). |
| `CLOUD_BOOTSTRAP_TOKEN` | Yes | Secret for one-time first-owner setup; closes permanently after the first owner is created. |
| `CLOUD_DATA_DIR` | Yes | Persistent directory holding `monos-cloud.sqlite` and `objects/`. |
| `CLOUD_MAIL_FROM` | Recommended | Sender address (`Monos Cloud <noreply@domain>`). |
| `CLOUD_SMTP_HOST` | Option A | SMTP hostname (with `CLOUD_SMTP_PORT`, `CLOUD_SMTP_SECURE`, `CLOUD_SMTP_USER`, `CLOUD_SMTP_PASS`). |
| `CLOUD_MAIL_WEBHOOK_URL` | Option B | HTTPS endpoint receiving `{ purpose, email, code, from }` JSON (optional `CLOUD_MAIL_WEBHOOK_TOKEN`). |
| `CLOUD_HOST` | No | Bind host (default `127.0.0.1`; Dockerfile sets `0.0.0.0`). |
| `CLOUD_PORT` | No | Bind port (default `0` ephemeral; Dockerfile sets `8001`). |
| `CLOUD_STATIC_DIR` | No | Built `dist-cloud/` directory (auto-detected from `webui/frontend/dist-cloud` when present). |
| `CLOUD_TRUST_PROXY` | No | `1`, `loopback`, or hop count `0..10` when running behind a reverse proxy. |

Note: `CLOUD_ALLOW_DEV_ADAPTERS=1` is ignored and refused in `NODE_ENV=production`. Missing
`CLOUD_DATA_DIR` or mail configuration refuses startup before any listener opens (`production_entry_point_unavailable`).

## First-owner bootstrap

Once the server is live over HTTPS:

```bash
curl -X POST https://cloud.example.com/api/cloud/auth/bootstrap \
  -H "Origin: https://cloud.example.com" \
  -H "Content-Type: application/json" \
  -d '{"bootstrapToken":"<token>","email":"owner@example.com","password":"<12-128-char-password>"}'
```

After the owner account is created, bootstrap closes permanently (`403 bootstrap_closed`). You can invite
additional members from **Cloud Settings → Account** inside the web app.

## Backups and restore

Back up the entire `/data` directory (`monos-cloud.sqlite`, `monos-cloud.sqlite-wal` if present, and
`objects/`). For a consistent hot SQLite backup:

```bash
sqlite3 /data/monos-cloud.sqlite ".backup '/backup/monos-cloud.sqlite'"
tar -czf /backup/objects.tar.gz -C /data objects
```

To restore, stop `monos-cloud`, replace `monos-cloud.sqlite` and `objects/` inside `/data`, remove stale
`-wal`/`-shm` files if present, and start the service again.

## Security checklist

- Run strictly behind HTTPS; session cookies automatically set `Secure`, `HttpOnly`, and `SameSite=Lax`.
- Keep `CLOUD_ALLOWED_ORIGINS` strictly scoped to your exact production origin(s).
- Rotate `CLOUD_SMTP_PASS` / `CLOUD_MAIL_WEBHOOK_TOKEN` if exposed; never commit `.env`.
- Monitor `/api/cloud/health` (`200 { "status": "ok" }`).
