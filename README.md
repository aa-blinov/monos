# Monos

Monos is a self-hosted Cloud notes workspace built with Svelte 5, a horizontally scalable Node.js/Express API (`cloud/api`), PostgreSQL 16 with Drizzle ORM and `pg_trgm` trigram search, S3-compatible object storage (SeaweedFS), Redis 7 pub/sub and rate limiting, and a dedicated BullMQ worker for OCR, thumbnails, reminders, and garbage collection. The optional Electron desktop app (`electron/main.cjs`) connects directly to your Monos Cloud server with no local backend.

![The Monos Cloud board with recent notes as cards](site/media/monos-dashboard.png)

[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Desktop builds](https://github.com/aa-blinov/monos/actions/workflows/desktop-build.yml/badge.svg)](https://github.com/aa-blinov/monos/actions/workflows/desktop-build.yml)

---

## Quick start

Use the web app and installable PWA at [monos.blinov.monster](https://monos.blinov.monster), deploy your own instance with Docker Compose, or install the thin desktop client from the [latest release](https://github.com/aa-blinov/monos/releases/latest).

### Self-host with Docker Compose

```bash
cp .env.example .env
# Set strong secrets for POSTGRES_PASSWORD, CLOUD_BOOTSTRAP_TOKEN, and S3 credentials
docker compose up -d --build
```

The root [docker-compose.yml](docker-compose.yml) runs PostgreSQL 16, Redis 7, SeaweedFS S3, two stateless `api` replicas (port `8001`), and one BullMQ `worker` (health port `8002`) with resource limits and log rotation. For automatic Let's Encrypt TLS with Caddy, use `cloud/deploy/docker-compose.yml`. Full instructions and backup procedures are in [docs/CLOUD-DEPLOY.md](docs/CLOUD-DEPLOY.md).

### Desktop client

| Platform | Artefact | First launch |
| --- | --- | --- |
| macOS | `.dmg`, Apple silicon and Intel | Not notarized yet; macOS asks once via Privacy & Security → Open Anyway. |
| Windows | NSIS installer, `.exe` | SmartScreen asks once. |
| Linux | `.AppImage` and `.deb` | Ready to launch. |

On macOS, you can clear the quarantine attribute from a terminal:

```bash
xattr -dr com.apple.quarantine /Applications/Monos.app
```

The desktop shell stores only your target server URL and window geometry locally; all notes, attachments, history, and collaboration state live on your Monos Cloud server.

## What it does

- **Cloud-first workspace with portable Markdown.** Notes, attachments, versions, and shares live in PostgreSQL 16 and S3-compatible object storage (SeaweedFS), while every note remains clean Markdown with YAML frontmatter and versioned ZIP export/import.
- **Rich editor, wiki links, and backlinks.** TipTap editor with Markdown syntax, tables, task lists, callouts, code blocks, `[[Note title]]` links, automatic backlinks, unlinked mentions, and `![[Note]]` embeds.
- **Real-time collaboration and public publishing.** Co-edit notes in real time across sessions and API replicas via Yjs and Redis pub/sub, leave comments on notes, share folders with role-based permissions, and publish individual notes or entire sections to clean public URLs.
- **Instant search with OCR.** PostgreSQL `pg_trgm` trigram search matches inside words across titles, tags, bodies, and extracted text from uploaded PDFs and images processed by the BullMQ worker (`tesseract-ocr` and `pdftoppm`).
- **Lockable notes and account security.** Invite-only email/password accounts with Argon2id hashing, email verification, server-side sessions, rate limiting, and opt-in AES-256-GCM note locking (ephemeral in-memory unlock cleared on logout, recovery, or restart).
- **Templates, properties, and views.** Built-in and custom templates with placeholders (`{{title}}`, `{{date}}`, `{{time}}`), structured property tables, due-date reminders with Web Push, board/table views, favourites, pins, note colours, saved searches, and recoverable trash.
- **Installable PWA with offline mirror.** Dedicated Cloud service worker (`cloud-sw.js`) and user-scoped IndexedDB offline cache/write queue; locked notes are never cached in plaintext and logout wipes offline data.
- **Cloud MCP server (`/mcp`).** Stateless Streamable HTTP MCP endpoint for AI assistants with per-account hashed bearer tokens, full audit logging, and strict exclusion of locked notes and destructive operations. See [docs/MCP.md](docs/MCP.md).
- **Web Clipper and Email-to-Note.** Manifest V3 browser extension (`clipper/`) saves articles, selections, bookmarks, and screenshots directly into S3-backed notes via `/api/cloud/clip`. Inbound email webhooks (`/api/cloud/inbound-email/receive/:token`) turn forwarded messages and attachments into notes.
- **Six editorial palettes and two languages.** Washi, Canvas, Fjord, Grove, Indigo, and Clay in light and dark modes, paired with complete English and Russian interfaces and bundled Cyrillic/Latin typography (`Golos Text`, `JetBrains Mono`, `IBM Plex Sans`, `Manrope`, `Source Serif 4`).

## Screenshots

| The editor | Search results | The quick switcher |
| :---: | :---: | :---: |
| ![The editor with its formatting bar](site/media/monos-editor.png) | ![Search results with matched words highlighted](site/media/monos-search.png) | ![The quick switcher listing matching notes](site/media/monos-quick-switcher.png) |

| Sharing and public links | The template manager | Settings |
| :---: | :---: | :---: |
| ![Sharing dialog with collaborators and public link](site/media/monos-sharing.png) | ![The template manager](site/media/monos-templates.png) | ![The settings screen](site/media/monos-settings.png) |

The same board in a narrow window:

![The board on a phone-sized window](site/media/monos-mobile.png)

## Architecture

```
Browser / PWA / Electron thin shell (electron/main.cjs)
  HTTPS → reverse proxy / Traefik / Caddy
API replicas ×2 (cloud/api/src/server.js, port 8001)
  Express, Drizzle ORM, Yjs collab hub, /mcp, SSE /api/cloud/events, serves dist-cloud/
BullMQ Worker (cloud/api/src/worker.js, health port 8002)
  OCR (tesseract-ocr / poppler-utils), WebP/PDF thumbnails, due reminders, GC
PostgreSQL 16 (pg_trgm)  ·  Redis 7 (pub/sub, locks, rate limits)  ·  SeaweedFS S3
```

The UI is built with Svelte 5 and [`@monos/ui`](https://github.com/aa-blinov/monos-ui), which supplies the semantic token layer and primitives (`Button`, `IconButton`, `FilterChip`, `FieldControl`, `Checkbox`, `Menu`, `Card`, `Sidebar`, `TagInput`, `Modal`, `Tabs`). No analytics, telemetry, or remote CDN fonts are used.

## Development

Requires Node.js 22+ (and Docker for PostgreSQL 16, Redis 7, and SeaweedFS S3 integration tests).

```bash
npm install
npm --prefix webui/frontend install
npm --prefix cloud/api install

# Loopback Cloud dev stand (web 5174, API 8001, dev email outbox 8002)
npm run dev:cloud
```

Checks, tests, and builds:

```bash
npm run check:shared && npm run test:shared
npm run test:electron
npm run test:docs && npm run test:release
npm run check:cloud
npm run test:cloud        # with TEST_DATABASE_URL, TEST_REDIS_URL, TEST_S3_ENDPOINT
npm run check:frontend
npm run test:frontend
npm run build:cloud
npm run test:e2e:cloud
npm run electron:dev
npm run dist:mac          # or dist:win / dist:linux
```

| Path | What it holds |
| --- | --- |
| `cloud/api/` | Express API, Drizzle ORM schema/migrations, PostgreSQL/Redis/S3 adapters, Yjs collab, MCP, and BullMQ worker. |
| `webui/frontend/` | Svelte 5 + Vite + Tailwind + TipTap SPA (`cloud.html` → `dist-cloud/`) and Playwright Cloud E2E suite. |
| `electron/` | Thin Cloud desktop shell (`main.cjs`, `cloud-preload.cjs`, `cloud-offline.html`, native menus, window state). |
| `shared/` | Shared filename, markdown, and note-rendering utilities. |
| `clipper/` | Manifest V3 Web Clipper targeting Monos Cloud. |
| `cloud/deploy/` | Self-contained Docker Compose + Caddy TLS deployment template. |
| `site/` | Landing page (`index.html`, `style.css`, `site.js`) and captured Cloud screenshots in `site/media/`. |
| `scripts/` | Cloud dev stand, icon generator, screenshot capture script, and release utilities. |
| `docs/` | Architecture, state model, API contracts, deployment, and contributor guides. |

Documentation:

- [architecture.md](docs/architecture.md) — system boundaries, runtime layers, and theme architecture.
- [STATE.md](docs/STATE.md) — state ownership and persisted Svelte stores.
- [LIB.md](docs/LIB.md) — map of frontend helper modules in `webui/frontend/src/lib/`.
- [FRONTMATTER.md](docs/FRONTMATTER.md) — note metadata and YAML frontmatter format.
- [CONTRIBUTING.md](docs/CONTRIBUTING.md) — workflow, testing, and coding conventions.
- [PUBLISHING.md](docs/PUBLISHING.md) — release pipeline and desktop builds.
- [MCP.md](docs/MCP.md) — MCP integration reference.
- [API.md](docs/API.md) — generated route table for `cloud/api/src/`.
- [CLOUD-API.md](docs/CLOUD-API.md) — Cloud identity, vault, sharing, and collaboration API contract.
- [CLOUD-DEPLOY.md](docs/CLOUD-DEPLOY.md) — Docker Compose, backups, and production operations.
- [RELEASE-QA.md](docs/RELEASE-QA.md) — pre-release verification checklist.

## License

MIT, © 2026 aa-blinov. See [LICENSE](LICENSE).
