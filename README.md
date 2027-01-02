# Monos

Monos is a calm, cloud-first workspace for notes. Write in a browser, on a phone or in the desktop app: it is the same account, the same notes, and they keep working when the connection does not. The server is open source, so the cloud can be yours too.

![The Monos Cloud board with recent notes as cards](site/media/monos-dashboard.png)

[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Desktop builds](https://github.com/aa-blinov/monos/actions/workflows/desktop-build.yml/badge.svg)](https://github.com/aa-blinov/monos/actions/workflows/desktop-build.yml)

---

## Quick start

| Where | How |
| --- | --- |
| Browser | Open [monos.blinov.monster](https://monos.blinov.monster) and, if you like, install it as an app (PWA). Accounts are by invitation. |
| Android | Install the APK from an [Android release](https://github.com/aa-blinov/monos/releases?q=android). Later versions are offered inside the app. |
| macOS, Windows, Linux | Install the desktop client from the [latest release](https://github.com/aa-blinov/monos/releases/latest). |
| Your own server | Start the whole stack with Docker Compose, as below. |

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

The desktop client is a window onto your server: notes, attachments and history live in the cloud, not in a local folder. It adds native menus, printing and a global quick capture shortcut.

### Android app

The interface ships inside the APK, so it does not load over the network on every start. The app adds a home screen widget, the system Share menu, and an optional fingerprint or face lock, and it checks for its own updates.

## What it does

- **One workspace on every device.** Changes appear live in other tabs and devices. When two edits collide, Monos shows both instead of overwriting one.
- **Works offline.** The web app and the Android app keep a copy of your notes and a queue of edits, and send them when the connection returns. Password-locked notes are never stored in plain text, and signing out clears the device.
- **Rich editor over plain Markdown.** Tables, task lists, callouts, code, `[[wiki links]]`, backlinks, unlinked mentions and `![[embeds]]`, find and replace. Under the hood every note is Markdown with YAML frontmatter.
- **Work together and publish.** Co-edit in real time, comment, share a note or a folder to read, comment or write, and publish a note or a whole section at a clean public address.
- **Search that reads your files.** Finds parts of words in titles, tags and text, including text inside PDFs and screenshots, and adds notes related by meaning.
- **Calendar, tasks and reminders.** Daily notes, due dates, repeating tasks and push reminders.
- **Private by choice.** Two-factor sign-in and passkeys, a password on a single note, and optional end-to-end encryption whose key never reaches the server. End-to-end encrypted notes cannot be searched or read by the server, so server search, OCR and MCP do not see their text.
- **Templates, properties and views.** Your own and built-in templates, a properties table, a board, a note map, saved searches, version history and a trash you can restore from.
- **Open to your tools.** An [MCP server](docs/MCP.md) for AI apps with OAuth, scopes and an activity log, a [browser clipper](clipper/), and an email address that turns letters into notes.
- **Never locked in.** Export and import everything as a ZIP of Markdown files and attachments, at any time.
- **Quiet by design.** Six palettes in light and dark, English and Russian, one motion system that respects "reduce motion", no telemetry and no remote fonts.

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
Browser / PWA / Android (android/) / Electron thin shell (electron/main.cjs)
  HTTPS → reverse proxy / Traefik / Caddy
API replicas ×2 (cloud/api/src/server.js, port 8001)
  Express, Drizzle ORM, Yjs collab hub, /mcp, SSE /api/cloud/events, serves dist-cloud/
BullMQ Worker (cloud/api/src/worker.js, health port 8002)
  OCR (tesseract-ocr / poppler-utils), WebP/PDF thumbnails, due reminders, GC
PostgreSQL 16 (pg_trgm), Redis 7 (pub/sub, locks, rate limits), SeaweedFS S3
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
| `android/` | Android app: the web client with the interface bundled in the APK, widget, Share menu, biometric lock and updater. |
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
