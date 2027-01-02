# Architecture

Monos is a Cloud-only multi-replica notes platform built from a Svelte 5 web frontend (`webui/frontend`), a horizontally scalable Express API (`cloud/api`), a dedicated BullMQ background worker (`cloud/api/src/worker.js`), PostgreSQL 16 with Drizzle ORM, S3-compatible object storage, and Redis for pub/sub, distributed lock sessions, and atomic rate limiting. An optional lean Electron desktop shell (`electron/main.cjs`) wraps the remote Cloud HTTPS origin.

## Cloud Architecture (current)

| Layer | Responsibility |
| --- | --- |
| `cloud/api/src/server.js` | Stateless API replicas (`replicas >= 2`): Express HTTP, `/api/cloud/*`, `/api/cloud/ready`, `/mcp`, SSE, Yjs WebSocket collab, static SPA (`dist-cloud`). |
| `cloud/api/src/worker.js` | Dedicated BullMQ worker (`monos-ocr`, `monos-thumb`, `monos-maintenance`): OCR (`pdftotext`/`tesseract`), WebP/PDF thumbnails, due-date reminders, orphan/trash GC, Redis heartbeat on `:8002/health`. |
| `cloud/api/src/db/` | Drizzle ORM schema, versioned migrations in `cloud/api/drizzle/`, advisory lock `742910421`, PostgreSQL repositories. |
| `cloud/api/src/adapters/s3-note-object-store.js` | Vendor-neutral S3-compatible object store (`@aws-sdk/client-s3`) for note versions, blobs, and thumbnails. |
| `cloud/api/src/adapters/redis-*.js` | Redis client, pub/sub (SSE + Yjs collab across replicas), lock session store, atomic Lua rate-limit store. |
| `webui/frontend/` | Svelte 5 + Vite (`dist-cloud`) Cloud-only SPA, `cloud-sw.js` offline shell, `@monos/ui` kit. |
| `android/` | Android app: a WebView that carries the built frontend inside the APK, with a widget, background sync and its own updater. |
| `clipper/` | Browser extension that sends a page to `/api/cloud/clip`. |
| `shared/` | Rules both sides obey: file names, attachment types, Markdown links, properties, the MCP catalogue, the note lock format. |
| `electron/` | Lean Cloud-only desktop wrapper (no bundled backend, no local filesystem/terminal IPC). |

## The data flow

A note is a Markdown body in object storage and a row in PostgreSQL that points at it.

```text
the editor
  |  PUT /api/cloud/notes/:id, with the text and the version it was based on
  v
an api replica
  |  session, origin and path are checked
  |  the body is written to S3 as a new object
  |  the row is compare-and-swapped to the new version
  v
PostgreSQL            a stale base answers 409 note_changed, and nothing is overwritten
  |
  |  the search index, links and tags follow; OCR and thumbnails go to the worker
  v
Redis pub/sub -> SSE /api/cloud/events -> every open window of the account
```

People who edit one note together do not go through this path for every letter: Yjs carries the changes over a
WebSocket, Redis carries them between replicas, and a checkpoint is saved as an ordinary version.

Without a connection the page reads from its IndexedDB mirror and puts writes into a queue
(`webui/frontend/src/lib/cloud/offline.js`). The queue belongs to one account, survives an expired session, and drops an
item only after the server has answered. Locked and encrypted notes are never mirrored as plain text.

## Cloud API boundaries

`cloud/api/` is an independent Node.js service with its own package, entry point and tests. It runs its own stateless
Streamable HTTP MCP endpoint (`/mcp`), see [MCP.md](MCP.md).

- **Explicit adapters and composition.** `createApp({ repo, mailer, rateLimitStore, config, clock })`
  composes only explicit adapters and only a config produced by `loadConfig`. Every repository, mailer, and
  rate-limit store declares a boolean `isMemoryAdapter`; the memory repository, outbox mailer, and memory
  rate-limit store under `cloud/api/support/` are development/test-only. `cloud/api/src/server.js` is the
  explicit entry point: development startup requires exactly `CLOUD_ALLOW_DEV_ADAPTERS=1`, binds
  `127.0.0.1` only with an ephemeral port by default, and importing the module opens no listener.
- **Production guards.** `loadConfig` refuses missing production origins or bootstrap secret and non-HTTPS production
  origins or webhook mail URLs; `createApp` refuses unmarked adapters in every environment and memory adapters in
  production, all before any listener opens. In `NODE_ENV=production`, `cloud/api/src/server.js` ignores
  `CLOUD_ALLOW_DEV_ADAPTERS` and requires PostgreSQL, Redis, S3 and mail configuration
  (`production_entry_point_unavailable` otherwise). Unlock sessions of locked notes live in Redis, never in PostgreSQL,
  and are cleared on logout and password recovery. When `dist-cloud/` is present, `createApp` serves `cloud.html` with
  strict CSP, security headers and HSTS.
- **Boundary hardening.** The identity boundary fails closed on malformed input and
  misconfiguration: the rate limiter canonicalizes the request-target so origin-form and absolute-form
  spellings share one bucket and malformed targets are refused; every epoch comparison and write validates a
  finite nonnegative safe-integer clock/expiry; a non-integer `verifiedAt` or malformed user record never
  authenticates or serializes; email verification is one atomic transition that revokes sibling codes, and a
  successful recovery also revokes same-user verification codes; the generic verification/recovery request
  routes answer a uniform `204` even on adapter/mailer failure (with best-effort code compensation); startup
  errors and CLI output never echo environment secrets; bootstrap refuses empty tokens; and the server
  lifecycle handles stop-retry and post-listen errors deliberately. Configuration and startup error details
  are fixed strings that never echo environment values.
- **The page.** `cloud.html` → `src/cloud-main.js` → `CloudRoot.svelte`, which boots the session and mounts `App` only
  after a verified session and the vault capabilities have answered. Every request is same-origin, the HttpOnly session
  cookie never touches JavaScript, no token is persisted, and logout, a 401 or an account change reloads the whole
  document, so no previous account's state survives. A note is addressed by its UUID, `path` is for display.
- **Writes are object first.** The new content object is written, then the metadata pointer is inserted or
  compare-and-swapped, so a failed write never damages the old version. On `409 note_changed` the person chooses reload,
  save as a copy or a manual merge.
- **Loopback dev stand.** `npm run dev:cloud` (`scripts/cloud-dev.mjs`) composes in-memory adapters and the dev outbox,
  starts Vite, and prints one `MONOS_CLOUD_DEV_READY` line after the web (`http://localhost:5174`), the API
  (`http://127.0.0.1:8001`) and the outbox (`http://127.0.0.1:8002`) all answer. An occupied port fails the stand without
  killing the process that holds it. Browser acceptance (`webui/frontend/playwright.cloud.config.js`) starts a fresh stand
  for every spec file.
- **Desktop Cloud client.** The Electron desktop app (`electron/main.cjs`, `electron/desktop-mode.cjs`)
  is a thin Cloud shell targeting Monos Cloud (`https://monos.blinov.monster`). Cloud windows load a
  strictly isolated preload (`electron/cloud-preload.cjs` — only `monosWindow` and `monosDesktop`, zero
  shell/terminal/filesystem IPC), fall back to `electron/cloud-offline.html` on load failure, and keep
  native title bar, menus, and Cloud note printing.
- **Status.** Monos runs exclusively on the Cloud architecture: PostgreSQL 16 (Drizzle ORM + `pg_trgm`),
  Redis 7 (pub/sub, lock sessions, Lua rate limits, BullMQ queues), SeaweedFS S3 object storage, two
  stateless `api` replicas (Express, Yjs collab hub, `/mcp`, SSE `/api/cloud/events`, static `dist-cloud/`),
  a dedicated BullMQ `worker` (OCR, thumbnails, reminders, GC), `Dockerfile`, `docker-compose.yml`,
  `docker-compose.dokploy.yml`, `cloud/deploy/` Compose + Caddy TLS kit, Cloud PWA (`cloud-sw.js`,
  `cloud.webmanifest`, IndexedDB offline mirror), and the thin Electron desktop shell. See
  [CLOUD-API.md](CLOUD-API.md), [CLOUD-DEPLOY.md](CLOUD-DEPLOY.md), and [MCP.md](MCP.md).

## Data model

- **PostgreSQL 16** holds accounts, sessions, note metadata, links, shares, comments, reminders, the audit log and the
  `pg_trgm` search index, which matches inside a word.
- **S3-compatible storage** (SeaweedFS in Compose) holds note bodies, version snapshots, attachments and thumbnails.
- **Redis 7** holds only what may be lost or repeated: events, unlock sessions, rate limits and job queues.

The note is the truth and the index is a cache: nothing may exist only in the index. The index never holds the text of a
locked note. Trash, versions and export are described in [CLOUD-API.md](CLOUD-API.md), backups in
[CLOUD-DEPLOY.md](CLOUD-DEPLOY.md).

## Frontend module layout

The frontend code lives in `webui/frontend/src` and is split into three top-level concerns:

```text
src/
  App.svelte          composition root, top-level routing, cross-feature state
  stores.js           global Svelte stores (theme, view mode, board config…)
  components/         UI building blocks (one .svelte per concern)
  lib/                pure JS helpers (no Svelte runtime needed for most)
    api/              HTTP client + endpoint wrappers
    cloud/            session, offline queue, collaboration, end-to-end encryption
    vault/            the vault runtime the components talk to
    stores/           store utilities (persisted, etc.)
```

The split rule:

- **components/**: anything that renders pixels and dispatches events. Test with `vitest`.
- **UI kit**: `@monos/ui` owns the palette, the semantic `--ui-*` tokens and the Tailwind bridge; `applyTheme()` sets `data-theme`/`data-mode`, `app.css` aliases Monos's older variables to the kit roles, and product components move to the kit one primitive at a time.
- **lib/**: pure functions, parsers, formatters, API wrappers, class-string builders. Test with `node:test`.
- **stores.js**: global state shared across components. Each store is either `writable()` or a `persisted()` wrapper.
- **App.svelte**: only cross-cutting state lives here; per-feature state stays in the component that owns it (e.g. `Sidebar.svelte` keeps the tree, the editor keeps draft content).

See `docs/STATE.md` for the full state model and `docs/LIB.md` for the lib/* map.

## Theme system

Six custom Monos palettes are supported (washi, canvas, fjord, grove, indigo, clay — localized as Бумага, Холст, Фьорд, Лес, Индиго, Глина in Russian, with legacy ID migration from older saves). The palette is selected through two orthogonal stores:

- `activeTheme`: the palette name, persisted in `localStorage`
- `themeMode`: `light` | `dark` | `system`, also persisted

The CSS layer is split:

- `lib/themes.js` is the **source of truth** for token values. Every palette is exported as a structured object with `light` / `dark` blocks.
- Tailwind classes in components read those CSS variables (`bg-[var(--bg-primary)]`), and components never hardcode colors.
- `App.svelte` calls `applyTheme` (`lib/app-shell.js`) whenever `activeTheme` or `themeMode` changes, so a switch changes variables and does not re-render the page.

Per-theme note color palettes (used to tag notes) live in `lib/note-colors.js` and are derived from the same base tokens. Tests in `lib/themes.test.js` lock the official palette values to prevent drift.

## Typography scale

The interface has exactly one size knob: `--font-size-base`, set on `html` by
`applyTypographyVars()` from the `fontSize` store (14 / 16 / 18 / 20px). Tailwind's
`rem`-based steps scale with it automatically.

The metadata whisper is **derived**, not hard-coded:

| Variable | Ratio | At 16px base |
|---|---|---|
| `--text-whisper` | 0.6875 × base | 11px |
| `--text-whisper-lg` | 0.75 × base | 12px |

Use `text-[length:var(--text-whisper)]`. Two rules, both learned the hard way:

1. **Never a literal `px` size.** 74 occurrences of `text-[9px]` / `text-[10px]` /
   `text-[11px]` used to ignore the size setting entirely, so raising the
   interface size grew the headings while the whisper stayed at 9-10px,
   inverting the hierarchy. There are now no literal px font sizes in `components/`.
2. **The `length:` hint is required.** Tailwind cannot infer that a bare `var()`
   is a font-size and emits it as a *colour* instead, so `text-[var(--text-whisper)]`
   silently produced no font-size at all and the element inherited the root size.
   `text-[length:var(--text-whisper)]` is the only form that works.

## Text contrast

The two quiet text steps, `--text-secondary` and `--text-tertiary`, are governed by WCAG AA (4.5:1) rather than by taste.
`lib/themes.test.js` checks every palette in both modes, on the page background, the secondary background and a tinted
note card, and fails when a value drops below. Change a palette value together with that test run, and do not put opacity
on top of a text colour: that is how the whisper once fell to about 2.2:1.

## Self-hosted fonts

`Manrope` (UI chrome and headings), `Golos Text` (default note body), `JetBrains Mono`
(code), `IBM Plex Sans`, and `Source Serif 4` ship inside the repository.
The interface makes no network request of its own and enforces `font-src 'self'`, so no
font is fetched from a CDN at runtime.

- `webui/frontend/public/fonts/*.woff2`: one variable file per subset
  (`latin`, `latin-ext`, `cyrillic`, `cyrillic-ext`), with italic files for
  `JetBrains Mono`, `IBM Plex Sans`, and `Source Serif 4`.
- `webui/frontend/src/fonts.css`: `@font-face` rules, imported first in
  `app.css` so the faces are registered before Tailwind's base layer.
- One file per subset covers the 400-700 weight range, so 400/500/600/700
  are real strokes rather than synthetic bold.
- Cyrillic subsets are required: `en` and `ru` are both first-class.
- Licensed under SIL OFL 1.1; the licenses travel with the files as
  `LICENSE-Manrope.txt`, `LICENSE-GolosText.txt`, `LICENSE-JetBrainsMono.txt`,
  `LICENSE-IBMPlexSans.txt`, and `LICENSE-SourceSerif4.txt`.

UI chrome (`--ui-font`) and default headings (`--font-heading`) stay in `Manrope`,
while note prose (`--font-family`) follows the person's choice (`Golos Text` by
default); selecting a serif or mono note font also switches `--font-note-heading`
inside the note, and `.font-mono` stays in `JetBrains Mono`. Replacing a family
means updating the files in `public/fonts/`, the `@font-face` rules in
`fonts.css`, and `fontOptions` in `lib/fonts.js` together.

## Print and export

`cloud/api/src/vault/print.js` renders Markdown to a self-contained HTML document and escapes any raw HTML in the note.
Public pages (`/s/*`, `/p/*`) use the same renderer.

| Endpoint | Returns |
|---|---|
| `GET /api/cloud/print/note?id=…` | one note as HTML |
| `GET /api/cloud/print/tree?path=<folder>` | every note under it as one book |
| `POST /api/cloud/print/bundle` | one note with its attachments as a ZIP, or the chosen notes as one printable HTML page |

The browser's print dialog turns the page into a PDF. The desktop app loads the same page in a hidden window and opens the
system dialog. The app sends `appearance` with the request: the light
colours of the palette, the note's font, the line height and the language. `printAppearanceOptions` (`vault/print.js`)
takes only six-digit hex colours, known fonts and a number within bounds, since the value arrives in an address. Paper
stays white in every mode. Without `appearance` the sheet has its own look, as in an HTML export.

## Web clipper

The extension lives in `clipper/` (Manifest V3) and posts to `POST /api/cloud/clip` with a personal token (writing needs
`mcp:write`), or with the session. The server never fetches an address from the page: the extension sends images as
validated `data:` blobs, so there is nothing to aim at the inner network. Requests are limited to 60 a minute.

## Internationalization

Strings live in `lib/strings.js` as a single structured tree (`app.*`, `sidebar.*`, `editor.*`, `templates.*`, `modal.*`, `settings.*`) with parallel `en` and `ru` blocks. The active locale is a `writable` store; `lib/strings.js` also exposes the `localizedText` derived store that components subscribe to with `$localizedText`.

Conventions:

- **Add a new key to both blocks** at the same time, because there is no fallback to English.
- For dynamic values, expose a function: `quickNoteWillRenameTo: (target) => ...`.
- Tests in `lib/strings.test.js` and `lib/strings-coverage.test.js` check that both locales expose the same key set and cover every UI lookup.

## Packaging

- **Server:** the multi-stage `Dockerfile` builds a lean `api` image and a `worker` image with `poppler-utils` and
  `tesseract-ocr`. See [CLOUD-DEPLOY.md](CLOUD-DEPLOY.md).
- **Desktop:** `electron-builder` makes NSIS, DMG, AppImage and deb from `electron/` alone. No frontend or backend is
  bundled. A `v*` tag builds and publishes them.
- **Android:** Gradle puts `dist-cloud` inside the APK and refuses to build without it. `scripts/release-android.sh`
  checks the signing key, and `--publish` creates an `android-v*` release, which installed apps find on their own.

## Testing strategy

The project uses a strict two-track split:

- **Pure JS helpers (`lib/*.js`)**: tested with Node's built-in `node:test` runner. No Svelte runtime needed, fast feedback.
- **Svelte components and `App.svelte`**: tested with `vitest` + `@testing-library/svelte`. Renders into JSDOM, simulates events with `fireEvent`.

The TDD cycle for every bug fix and most work:

1. Write a failing test that captures the desired behavior.
2. Implement the smallest change that turns it green.
3. Refactor while keeping tests green.

Tests live next to the module they cover: `lib/foo.js` + `lib/foo.test.js`, `components/Foo.svelte` + `components/Foo.test.js`.

`.github/workflows/ci.yml` runs on every push and pull request: shared, Electron, docs and release tests; the API and
worker against real PostgreSQL, Redis and S3; frontend unit and component tests, `svelte-check` and the production build;
and the Playwright specs `webui/frontend/e2e/cloud-*.spec.js` against the dev stand. House style is a separate workflow.

## Boundaries

- **The page talks to its own origin and nothing else.** It never holds a token.
- **The server decides, the page asks.** Paths, scopes, locks and versions are checked in the API, whatever the page did.
- **An `api` replica keeps no state of its own.** Whatever two replicas must agree on lives in PostgreSQL, S3 or Redis.
- **The desktop shell has no access to files, git or a terminal**, and the preload exposes only the window, the menu and
  the server address.
- **Locked notes stay sealed** for MCP, the offline mirror and the search index.
- **The strings live in one file.** A new label goes into `lib/strings.js` in both blocks.
