# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

Monos is a self-hosted Cloud notes application built as a Svelte 5 web app and installable PWA, served from a horizontally scalable Node.js/Express API (`cloud/api`), backed by PostgreSQL 16 (`pg_trgm`), Redis 7, SeaweedFS S3-compatible object storage, and a dedicated BullMQ worker. An optional thin Electron 44 shell (`electron/main.cjs`) opens your Monos Cloud server with native menus, printing, and an offline fallback screen, without running any local backend.

## Users

Monos serves individuals and small collaborating pairs or teams who want a fast, calm, self-hosted alternative to proprietary cloud note apps — with real-time co-editing, public sharing, OCR search, mobile PWA access, and full data ownership on infrastructure they control.

Three consequences follow:

- Onboarding, clear defaults, and low-friction daily writing come before power-user complexity.
- Core workflows (notes, folders, properties, wiki links, sharing, search, reminders) work cleanly without requiring technical knowledge of Markdown or self-hosting internals.
- Visual consistency, keyboard navigation, and complete English/Russian localization apply uniformly across desktop web, mobile PWA, and the Electron shell.

There are no fabricated user counts, testimonials, pricing tiers, or commercial billing flows. Access is invite-only on a self-hosted server owned by its operator.

## Product Purpose

Monos Cloud gives writers a calm, reliable workspace to capture, link, co-edit, search, lock, and publish notes across every device — while keeping every byte inside their own PostgreSQL and S3 storage.

Success for the user is a note that opens immediately, stays synchronized across tabs and collaborators without flicker or lost edits, can be found even inside uploaded PDFs and screenshots, and can always be exported cleanly as portable Markdown inside a ZIP archive.

## Positioning

Unlike closed SaaS note tools, Monos is MIT-licensed and runs completely on your own Docker stack — yet delivers modern multi-replica cloud capabilities instead of forcing single-device file management.

Three defining qualities:

- **Full ownership with cloud ergonomics.** PostgreSQL 16 + S3 + Redis + BullMQ power real-time collaboration (Yjs), OCR, thumbnails, reminders, and multi-device sync, with versioned Markdown ZIP export/import so your knowledge is never trapped.
- **Privacy-respecting by default.** Invite-only accounts with Argon2id password hashing, optional AES-256-GCM note locking (ephemeral in-memory unlock never cached in plaintext), zero telemetry, and self-hosted fonts with no external CDN requests.
- **Built for collaboration and publishing.** Share folders with granular permissions, co-edit notes live across API replicas, discuss with comments, and publish single notes or whole sections to clean public links.

The product is cloud-first: one account opens the same notes in a browser, on Android and on the desktop, and there is no separate Local version. The landing page states it plainly: "Your notes, on every device, on your terms."

## Operating Context

- **Production stack:** multi-stage `Dockerfile` producing lean `api` replicas (port `8001`) and a heavy `worker` image with `poppler-utils` and `tesseract-ocr` (health port `8002`), orchestrated via `docker-compose.dokploy.yml`, `docker-compose.yml`, or `cloud/deploy/docker-compose.yml` (with Caddy TLS).
- **Primary live instance:** `https://monos.blinov.monster` running behind Traefik on Dokploy with 2 `api` replicas, 1 `worker`, PostgreSQL 16, Redis 7, SeaweedFS S3, and daily Backblaze B2 backups.
- **Version and updates:** the version is the day and the commit of the build (`2027.1.2 (af2cf2f)`), shown in Settings and in the footer of the landing page; semver is not used. Every push to `master` deploys, and an open page moves to the new build on its own while nobody is using it, never over unsaved text, an open dialog, a field in use, a recording or an unlocked encrypted session.
- **Desktop distribution:** `electron-builder` builds Windows NSIS (`.exe`), macOS DMG (Apple silicon and Intel), and Linux (`.AppImage` and `.deb`) attached to GitHub Releases. The desktop shell connects to the configured Cloud URL via an isolated preload (`electron/cloud-preload.cjs`) with no shell, terminal, or local filesystem access.
- **Mobile & offline PWA:** the Cloud build outputs an isolated service worker (`cloud-sw.js`) and manifest (`cloud.webmanifest`) with a user-scoped IndexedDB mirror and offline write queue. Locked notes are never stored unencrypted. An explicit logout clears all offline state; an expired session or another account clears the readable copies and keeps writes that have not reached the server, until the same person signs in again.
- **Integrations:** stateless Streamable HTTP MCP server (`/mcp`) with per-account hashed bearer tokens, Manifest V3 browser Web Clipper (`clipper/`), and Email-to-Note inbound webhooks (`/api/cloud/inbound-email/receive/:token`).
- **Backups:** daily logical `pg_dump` backups for PostgreSQL and volume backups for SeaweedFS S3 stored off-site in Backblaze B2.
- **Languages:** complete English and Russian interfaces shipped side by side with zero fallback.

## Capabilities and Constraints

**Data model & storage**

- PostgreSQL 16 (Drizzle ORM) stores accounts, sessions, vaults, metadata, comments, shares, reminders, tasks, audit logs, and `pg_trgm` trigram search indexes.
- S3-compatible object storage (SeaweedFS in Compose) holds canonical Markdown note bodies, version snapshots, attachment binaries, and generated thumbnails.
- Redis 7 handles cross-replica SSE pub/sub, Yjs collaboration broadcast, ephemeral lock session state, Lua rate limiting, and BullMQ job queues.
- Note embeds (`![[Note]]`), wiki links (`[[Note]]`), backlinks, and unlinked mentions resolve across the user's vault with cycle and depth limits.
- Trash is recoverable and separates deleted notes from exports; permanent deletion is explicit and excluded from MCP.

**Internationalization & theming**

- Six editorial palettes owned by Monos (`washi`, `canvas`, `fjord`, `grove`, `indigo`, `clay`), each in light and dark mode, backed by `@monos/ui` semantic tokens and checked automatically for WCAG AA 4.5:1 contrast.
- Bundled Latin and Cyrillic font families (`Golos Text`, `JetBrains Mono`, `IBM Plex Sans`, `Manrope`, `Source Serif 4`) with zero CDN fetches.
- English (`en`) and Russian (`ru`) locale trees are maintained key for key and verified by tests.

**Security & privacy**

- Argon2id password hashing, HttpOnly/Secure/SameSite=Lax session cookies, strict `Origin` checks, CSP/HSTS headers, and rate-limited auth routes.
- Opt-in AES-256-GCM note locking seals notes immediately on logout, password recovery, or server restart; MCP and offline caches never receive plaintext locked notes.
- Zero analytics, tracking pixels, or third-party scripts.
- The Android app carries the built frontend inside the APK: scripts, styles and fonts do not come over the network. The page itself, notes and files that appeared in a newer site build still do.
- The Android app updates itself from GitHub releases tagged `android-v*`, apart from desktop releases and without waiting for the page (`scripts/release-android.sh --publish`). Android still asks the person to confirm every install, and the first install is by hand.

**Not true today**

- macOS and Windows desktop installers are not notarized or code-signed yet, so first launch shows one OS confirmation prompt.
- There is no auto-updater built into the Electron shell.
- Physical iPhone/Android hardware PWA testing remains open beyond Chromium mobile emulation.
- Outbound transactional email from a raw VPS IP requires an SMTP relay (e.g., Resend/Brevo) for reliable Gmail inbox placement.

## Brand Commitments

- **Name:** Monos. Identifiers are `app.monos.notes` (`appId`) and `app.monos.notes.desktop` (`desktopName`).
- **Voice:** calm, direct, and restrained. No exclamation marks, hype, or fabricated social proof.
- **Owned assets:** application icons in `build/` (generated by `scripts/generate-app-icons.mjs`) and the landing page plus screenshots in `site/`.
- **No monetization scaffolding:** no billing, subscriptions, or marketing trackers exist in the codebase.

## Evidence on Hand

- Eight fresh Cloud screenshots in `site/media/` captured from the live Cloud UI (`monos-dashboard`, `monos-editor`, `monos-search`, `monos-quick-switcher`, `monos-sharing`, `monos-templates`, `monos-settings`, `monos-mobile`).
- Public landing page in `site/index.html` deployed automatically via `.github/workflows/pages.yml`.
- Automated CI (`ci.yml`) running shared, electron, docs-freshness, release, frontend unit/vitest/svelte-check/build, Cloud API/worker integration tests against PostgreSQL 16 + Redis 7 + SeaweedFS S3, and Playwright Cloud E2E tests.
- Automated house style enforcement (`house-style.yml`) via `aa-blinov/golden-repo`.
- Production Dokploy deployment (`monos-cloud-stack`) with automated off-site Backblaze B2 backups.
- **Absent, and not to be invented:** customer logos, testimonials, download counts, pricing, or unmeasured performance claims.

## Product Principles

1. **Portable knowledge inside a cloud stack.** Even with PostgreSQL and S3 powering live collaboration and OCR, notes remain clean Markdown with full ZIP export/import.
2. **Smooth, flicker-free experience.** Cached views, optimistic updates, and cross-replica pub/sub keep the interface calm and immediate.
3. **Two languages, one product.** English and Russian are maintained key for key without fallback.
4. **Plain and calm beat clever.** One focused action per view, right-aligned controls, consistent `@monos/ui` tokens, and zero visual clutter.
5. **Real security over promises.** Server-side sessions, Argon2id, strict origin validation, ephemeral unlock state, and isolated preloads are enforced by tests.

## Accessibility & Inclusion

- Complete English and Russian copy across every screen, dialog, and error state.
- Responsive layouts verified across narrow mobile (`390×844`), desktop, and ultrawide viewports.
- WCAG AA 4.5:1 contrast enforced across all 12 palette/mode pairs by automated tests.
- Keyboard shortcuts, command palette (`Cmd/Ctrl+K`), quick switcher (`Cmd/Ctrl+O`), and reduced-motion support are first-class.
- One motion system for the app and the landing page: what opens also closes visibly, a menu grows from what opened it, a page and a folder arrive the same way, lists glide to their new order, and a drawer on a phone slides from the edge it belongs to. Under "reduce motion" everything still opens, and nothing moves.
- Open: there is no formal accessibility statement, and physical iOS/Android hardware validation remains outstanding.
