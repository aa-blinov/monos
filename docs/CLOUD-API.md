# Monos Cloud API

The exact HTTP contract of the Cloud service (`cloud/api`): the identity foundation plus full portable
personal-vault parity (25 capabilities: notes CRUD/metadata/properties/color/rename/move/duplicate/delete,
folder tree with cursor paging, search, tags/categories/bulk-tag, links/backlinks/unlinked-mentions/
neighbors/broken-links/graph, attachments CRUD/raw/thumb/trash/restore, templates, saved searches,
preferences, opt-in locks with logout revocation, version history with restore, HTML-safe print,
vault health maintenance report, and versioned ZIP export/preview/import via `monos-transfer.json`).
Cloud is the sole architecture of Monos. It runs as stateless horizontally scalable API replicas
(`cloud/api/src/server.js`, readiness probe `GET /api/cloud/ready`) backed by PostgreSQL 16 with
Drizzle ORM and `pg_trgm` GIN indexes, S3-compatible object storage (`@aws-sdk/client-s3`), Redis
pub/sub (SSE + Yjs collab across replicas), distributed lock sessions, atomic Lua rate limiting, and
a dedicated BullMQ worker (`cloud/api/src/worker.js`) for OCR, WebP/PDF thumbnails, due-date Web Push
reminders, and orphan/trash GC. It also exposes its own stateless Streamable HTTP MCP server at `/mcp`
with per-account Bearer tokens (including named tokens and an activity audit log) managed in Cloud
Settings → MCP, HTTP Range streaming for attachments, async streaming ZIP exports, and an isolated
offline shell (`cloud-sw.js`) with a user-scoped IndexedDB mirror and offline write queue. For
production deployment see [CLOUD-DEPLOY.md](CLOUD-DEPLOY.md). Any `/api` route not listed here answers
`404 not_found`. For local startup, the loopback dev stand, adapter boundaries, and startup refusal
codes, see [cloud/api/README.md](../cloud/api/README.md).

Every error answer has the same JSON shape: `{ "detail": string, "code": string }` (the 409 `note_changed`
answer additionally carries `currentVersion`). Unexpected failures never expose stacks, secrets, or local
paths.

## Composition and configuration

- `createApp({ repo, mailer, rateLimitStore, vaultRepo, noteObjects, config, clock })` composes only
  explicit adapters and only a config produced by `loadConfig(env)`; omitted, forged, or tampered configs
  fail `invalid_config`.
- Every repo, mailer, and rate-limit adapter declares a boolean `isMemoryAdapter`. Unmarked or non-boolean
  adapters fail `invalid_adapter_contract` in every environment; production accepts only explicit `false`
  and refuses memory adapters with `development_adapters_forbidden` before any listener opens.
- `loadConfig` reads `NODE_ENV` (development, test, production), `CLOUD_ALLOWED_ORIGINS` (comma-separated
  exact origins, no wildcards), `CLOUD_BOOTSTRAP_TOKEN`, `CLOUD_HOST` (default `127.0.0.1`),
  `CLOUD_DATA_DIR`, `CLOUD_STATIC_DIR`, `CLOUD_TRUST_PROXY`, and mail config (`CLOUD_MAIL_WEBHOOK_*` or
  `CLOUD_SMTP_*`). Production refuses missing origins or bootstrap secret (`missing_production_config`)
  and non-HTTPS origins or webhook URLs (`invalid_allowed_origins`, `invalid_production_config`).
- `src/server.js` is the explicit entry point: `startServer` for programmatic composition (explicit
  adapters, `createApp` before `listen`, optional `host`, `staticDir`, `onStop`) and a CLI `main`. In
  non-production, `main` selects the development memory/outbox adapters only after exactly
  `CLOUD_ALLOW_DEV_ADAPTERS=1`. In `NODE_ENV=production`, `main` ignores `CLOUD_ALLOW_DEV_ADAPTERS`,
  requires PostgreSQL, Redis, S3 and mail configuration (else refuses before listen with
  `production_entry_point_unavailable`), composes the PostgreSQL repositories and the Redis, S3 and
  SMTP-or-webhook adapters, and serves `dist-cloud/cloud.html` with strict CSP and HSTS when present.

## Route summary

All routes are mounted under `/api/cloud`. Bodies are JSON; every listed POST requires an exact allowed
`Origin` header unless noted otherwise.

| Method | Path | Body / auth | Success |
| --- | --- | --- | --- |
| GET | `/api/cloud/health` | none | `200 { "status": "ok" }` |
| POST | `/api/cloud/auth/bootstrap` | `{ bootstrapToken, email, password }` + Origin + rate limit | `201 { user }` + session cookie |
| POST | `/api/cloud/auth/invitations` | `{ email }` + owner session + Origin + rate limit | `204` empty |
| POST | `/api/cloud/auth/accept-invite` | `{ code, password }` + Origin + rate limit | `201 { user }` + session cookie |
| POST | `/api/cloud/auth/verify-email` | `{ code }` + Origin + rate limit | `200 { user }` + session cookie |
| POST | `/api/cloud/auth/verification/request` | `{ email }` + Origin + rate limit | `204` empty, always generic |
| POST | `/api/cloud/auth/login` | `{ email, password }` + Origin + rate limit | `200 { user }` + session cookie |
| POST | `/api/cloud/auth/logout` | session + Origin; no rate limit | `204` empty + cleared cookie |
| GET | `/api/cloud/auth/me` | session; no Origin, no rate limit | `200 { user }` |
| POST | `/api/cloud/auth/change-password` | `{ currentPassword, newPassword, revokeOtherSessions }` + session + verified + Origin + rate limit | `200 { changed, revokedSessions }` |
| GET | `/api/cloud/auth/sessions` | session + verified | `200 { sessions }` (never exposes `tokenHash`) |
| DELETE | `/api/cloud/auth/sessions/:id` | session + verified + Origin | `200 { revoked, current }` |
| POST | `/api/cloud/auth/sessions/revoke-others` | session + verified + Origin | `200 { revoked }` |
| GET | `/api/cloud/auth/admin/users` | owner session + verified | `200 { users, invitations }` |
| POST | `/api/cloud/auth/admin/users` | owner session + verified + Origin + rate limit | `201 { user }` (creates verified member directly) |
| DELETE | `/api/cloud/auth/invitations/:id` | owner session + verified + Origin | `200 { revoked }` |
| POST | `/api/cloud/auth/admin/users/:id/disable` | owner session + verified + Origin | `200 { user }` (revokes sessions & disables MCP) |
| POST | `/api/cloud/auth/admin/users/:id/enable` | owner session + verified + Origin | `200 { user }` |
| GET | `/api/cloud/events` | session + verified | `200 text/event-stream` (`vault_changed` SSE) |
| POST | `/api/cloud/auth/recovery/request` | `{ email }` + Origin + rate limit | `204` empty, always generic |
| POST | `/api/cloud/auth/recovery/confirm` | `{ code, password }` + Origin + rate limit | `204` empty (no session) |
| GET | `/api/cloud/vault` | session + verified | `200 { vault, capabilities }` (25 `CLOUD_PARITY_CAPABILITIES`) |
| GET | `/api/cloud/notes` | session + verified; query `limit` (1–100, default 36), `offset` (≥0, default 0), optional `sort`, `tag`, `favorite` | `200 { notes, total, limit, offset, hasMore }` |
| POST | `/api/cloud/notes` | `{ path, content }` or `{ title, category, tags, content, openIfExists }` + session + verified + Origin | `201 { note }` (or `200` with `openIfExists`) |
| GET | `/api/cloud/notes/:id` | session + verified; `:id` must be a UUID | `200 { note }` |
| PUT | `/api/cloud/notes/:id` | `{ content, baseVersion }` strict + session + verified + Origin; `:id` must be a UUID | `200 { note }` |
| DELETE | `/api/cloud/notes/:id` | session + verified + Origin; optional `permanent=1` | `200 { deleted, permanent, id }` |
| GET | `/api/cloud/notes/count` | session + verified; optional `tag`, `favorite` | `200 { total }` |
| GET | `/api/cloud/notes/suggest` | session + verified; query `q` (or `query`), `limit` | `200 [ ... ]` |
| GET | `/api/cloud/notes/resolve-link` | session + verified; query `name` | `200 { found, ... }` |
| GET | `/api/cloud/notes/broken-links` | session + verified | `200 [ ... ]` |
| GET | `/api/cloud/notes/table` | session + verified; query `query`, `sort`, `dir`, `limit` | `200 { keys, rows, total }` |
| POST | `/api/cloud/notes/bulk-tag` | `{ ids, paths, tag, remove }` + session + verified + Origin | `200 { updated, failed }` (`failed`: notes that could not be changed, with the reason) |
| PUT | `/api/cloud/notes/:id/metadata` | `{ title, category, tags, date, pinned, favorite, content, baseVersion }` + Origin | `200 { note, version, modified, ... }` |
| PUT | `/api/cloud/notes/:id/property` | `{ key, value, remove }` + Origin | `200 { note, properties, version }` |
| POST | `/api/cloud/notes/:id/color` | `{ color }` + Origin | `200 { ... }` |
| POST | `/api/cloud/notes/:id/touch` | session + verified + Origin | `200 { ... }` |
| POST | `/api/cloud/notes/:id/rename` | `{ newName }` + Origin (relinks wiki links across vault) | `200 { note, updatedLinks, failedPaths }` |
| POST | `/api/cloud/notes/:id/move` | `{ targetFolder }` or `{ target }` + Origin (relinks wiki links) | `200 { note, updatedLinks, failedPaths }` |
| POST | `/api/cloud/notes/:id/duplicate` | `{ suffix }` + Origin | `201 { note, id, path }` |
| GET | `/api/cloud/notes/:id/backlinks` | session + verified | `200 [ ... ]` |
| GET | `/api/cloud/notes/:id/unlinked-mentions` | session + verified | `200 [ ... ]` |
| POST | `/api/cloud/notes/:id/link-mention` | `{ targetId, target }` + Origin | `200 { ... }` |
| GET | `/api/cloud/notes/:id/neighbors` | session + verified | `200 { backlinks, outgoing, related }` |
| GET | `/api/cloud/graph` | session + verified; optional `orphans` | `200 { nodes, edges, noteCount, orphanCount }` |
| POST | `/api/cloud/notes/:id/lock` | `{ passphrase }` + Origin (AES-256-GCM + scrypt) | `200 { ... }` |
| POST | `/api/cloud/notes/:id/unlock` | `{ passphrase }` + Origin (session-scoped; cleared on logout) | `200 { ... }` |
| POST | `/api/cloud/notes/:id/relock` | session + verified + Origin | `200 { ... }` |
| POST | `/api/cloud/notes/:id/unprotect` | `{ passphrase }` + Origin | `200 { ... }` |
| GET | `/api/cloud/notes/:id/history` | session + verified | `200 { tracked, revisions }` |
| GET | `/api/cloud/notes/:id/history/:version` | session + verified | `200 { version, content }` |
| POST | `/api/cloud/notes/:id/history/:version/restore` | session + verified + Origin | `200 { note }` |
| GET | `/api/cloud/trash` | session + verified; optional `limit` | `200 [ ... ]` |
| POST | `/api/cloud/trash/:id/restore` | session + verified + Origin | `200 { id, path, name }` |
| DELETE | `/api/cloud/trash/:id` | session + verified + Origin | `200 { deleted, permanent, id }` |
| GET | `/api/cloud/tree` | session + verified | `200 { path, name, is_dir, children, total_notes }` |
| GET | `/api/cloud/tree/children` | session + verified; `path`, `limit`, `offset` or `cursor` | `200 { items, hasMore, nextCursor }` |
| GET | `/api/cloud/directories` | session + verified | `200 [ ... ]` |
| POST | `/api/cloud/folders` | `{ path }` + Origin | `201 { ... }` |
| POST | `/api/cloud/folders/rename` | `{ path, newName }` + Origin | `200 { ... }` |
| POST | `/api/cloud/folders/move` | `{ source, target }` + Origin | `200 { ... }` |
| DELETE | `/api/cloud/folders` | query `path` + Origin | `200 { ... }` |
| POST | `/api/cloud/folders/icon` | `{ path, icon, color }` + Origin | `200 { ... }` |
| GET | `/api/cloud/tags` | session + verified | `200 [ ... ]` |
| GET | `/api/cloud/tags/stats` | session + verified | `200 [ ... ]` |
| POST | `/api/cloud/tags/rename` | `{ from, to }` + Origin | `200 { ... }` |
| POST | `/api/cloud/tags/delete` | `{ tag }` + Origin | `200 { ... }` |
| GET | `/api/cloud/categories` | session + verified | `200 [ ... ]` |
| POST | `/api/cloud/search` | `{ query, limit, offset }` + Origin (locked bodies excluded) | `200 { results, total, limit, offset, hasMore }` |
| POST | `/api/cloud/attachments` | multipart or raw binary (`<= 50mb`) + Origin | `201 { ... }` |
| GET | `/api/cloud/attachments/all` | session + verified | `200 { items, lockedNotes }` |
| GET | `/api/cloud/attachments/orphans` | session + verified | `200 { items, lockedNotes }` |
| GET | `/api/cloud/attachments/raw` | session + verified; query `path` (`nosniff`, CSP on SVG, attachment disposition on non-renderable, `ETag`, `Accept-Ranges`, `Range`) | `200` / `206` / `304` stream |
| GET | `/api/cloud/attachments/thumb` | session + verified; query `path`, optional `w` (`64..1200`), `v` (WebP resize via `sharp`, PDF page-1 via `pdftoppm`) | `200 image/webp` or `304`/`404` |
| POST | `/api/cloud/attachments/rename` | `{ path, newName }` + Origin | `200 { ... }` |
| POST | `/api/cloud/attachments/delete` | `{ paths }` + Origin | `200 { ... }` |
| GET | `/api/cloud/attachments/trash` | session + verified | `200 { batches, days }` |
| POST | `/api/cloud/attachments/restore` | `{ batchId, paths }` + Origin | `200 { ... }` |
| GET / PUT | `/api/cloud/templates` | `{ customTemplates, hiddenLibraryTemplateIds }` + Origin on PUT | `200 { ... }` |
| GET / PUT | `/api/cloud/saved-searches` | array body + Origin on PUT | `200 [ ... ]` |
| GET / PUT | `/api/cloud/preferences` | object body + Origin on PUT | `200 { ... }` |
| GET / PUT | `/api/cloud/mcp` | session + verified; `{ enabled }` + Origin on PUT | `200 { enabled, hasToken, tokenPrefix, url, updatedAt }` (one-time `token` on first enable) |
| GET / POST | `/api/cloud/mcp/tokens` | session + verified; `{ name, scopes? }` + Origin on POST | `200 { tokens }` / `201 { token, record, url }` |
| DELETE | `/api/cloud/mcp/tokens/:id` | session + verified + Origin | `200 { revoked }` |
| GET | `/api/cloud/mcp/oauth/grants` | session + verified | `200 { grants, issuer, resourceUrl, metadataUrl }` |
| DELETE | `/api/cloud/mcp/oauth/grants/:grantId` | session + verified + Origin | `200 { revoked }` |
| GET | `/api/cloud/health` | public | `200 { status: "ok" }` (echoes/generates `X-Request-Id`) |
| GET | `/api/cloud/ready` | public | `200 { status: "ready", instanceId }` or `503` |
| GET | `/api/cloud/metrics` | session + verified + owner | `200` JSON snapshot or Prometheus 0.0.4 (`?format=prometheus` / `Accept: text/plain`) |
| GET | `/api/cloud/openapi.json` | public + CORS | `200` OpenAPI 3.1.0 specification |
| GET | `/api/cloud/mcp/audit` | session + verified; optional `limit` (1–100) | `200 { items }` |
| POST | `/api/cloud/mcp/token` | session + verified + Origin | `200 { enabled, hasToken, tokenPrefix, url, updatedAt, token }` |
| GET | `/.well-known/oauth-protected-resource` | public + CORS (also `/mcp` suffix) | `200` RFC 9728 metadata |
| GET | `/.well-known/oauth-authorization-server` | public + CORS (also `/.well-known/openid-configuration`) | `200` RFC 8414 metadata |
| POST | `/oauth/register` | public + CORS + rate limit (RFC 7591 DCR) | `201` client credentials |
| GET / POST | `/oauth/authorize` | PKCE S256 + CSRF + session login/consent HTML | `302` code redirect or HTML |
| POST | `/oauth/token` | public + CORS (`authorization_code` / `refresh_token`) | `200 { access_token, token_type, expires_in, refresh_token, scope }` |
| POST | `/oauth/revoke` | public + CORS (RFC 7009) | `200 {}` |
| POST | `/mcp` | `Authorization: Bearer mco_at_…` (OAuth 2.1) or `mcp_…` (PAT); rejects `Origin` (`403 origin`); no cookie | Streamable HTTP JSON / SSE (`200` / `202`) with `WWW-Authenticate` `resource_metadata` on `401` |
| GET | `/api/cloud/print/note` | query `id` or `path`, optional `autoprint` and `appearance` (HTML-escaped) | `200 text/html` |
| GET | `/api/cloud/print/tree` | query `path`, optional `appearance` (HTML-escaped) | `200 text/html` |
| POST | `/api/cloud/print/bundle` | `{ ids, path }` + Origin (HTML-escaped) | `200 text/html` |
| GET | `/api/cloud/backup/export` | session + verified; optional `folder` | `200 application/zip` (includes `monos-transfer.json`) |
| POST | `/api/cloud/backup/import/preview` | ZIP (`monos-transfer.json` or Markdown ZIP), Joplin `.jex`, or Evernote `.enex` + Origin | `200 { format, formatVersion, direction, notesCount, attachmentsCount, relinkedCount, unresolved, collisions, skipped, totalBytes }` |
| POST | `/api/cloud/backup/import` | ZIP, Joplin `.jex`, or Evernote `.enex` + Origin | `200 { format, imported, attachmentsImported, relinkedCount, unresolved, ... }` |
| PUT | `/api/cloud/notes/:id/e2ee-content` | `{ content, baseVersion }` + session + verified + Origin | `200 { note }` (client-side E2EE decrypt replacement) |
| GET | `/api/cloud/clip/folders` | Bearer/Clip token OR session + verified | `200 { folders, tags }` |
| POST | `/api/cloud/clip` | Bearer/Clip token OR session + verified + Origin | `201 { id, path, title, attachmentsSaved }` |
| GET | `/api/cloud/tasks` | session + verified | `200 { items, counts }` |
| POST | `/api/cloud/notes/:id/toggle-task` | `{ lineIndex, checked }` or `{ todoCompleted }` + Origin | `200 { id, version }` |
| GET | `/api/cloud/push/vapid-public-key` | session + verified | `200 { publicKey }` |
| POST | `/api/cloud/push/subscribe` | `{ endpoint, keys: { p256dh, auth } }` + Origin | `201 { id, endpoint }` |
| DELETE | `/api/cloud/push/subscribe` | `{ endpoint }` + Origin | `200 { removed }` |
| POST | `/api/cloud/push/test` | session + verified + Origin | `200 { sent, failed }` |
| GET | `/api/cloud/notes/:id/share` | session + verified | `200 { shared, token?, url?, hasPassword?, expiresAt? }` |
| POST | `/api/cloud/notes/:id/share` | `{ expiresInDays?, password? }` + Origin | `201 { shared, token, url, hasPassword, expiresAt }` |
| DELETE | `/api/cloud/notes/:id/share` | session + verified + Origin | `200 { shared: false }` |
| GET / POST | `/s/:token` | public (optional password cookie) | `200 text/html` / `401` / `404` |
| GET | `/s/:token/asset/:name` | public (only referenced attachments in shared note) | `200` binary / `404` |
| GET | `/api/cloud/shares/folders` | session + verified | `200 { outgoing, incoming }` |
| POST | `/api/cloud/shares/folders` | `{ folderPath, email, permission }` + Origin | `201 { ... }` |
| DELETE | `/api/cloud/shares/folders/:id` | owner or recipient + Origin | `200 { deleted }` |
| GET | `/api/cloud/shared/:shareId/notes` | owner or recipient | `200 { share, notes }` |
| GET / PUT | `/api/cloud/shared/:shareId/notes/:noteId` | owner or recipient (`write` + `baseVersion` on PUT) | `200 { note }` |
| GET / PUT | `/api/cloud/inbound-email` | session + verified (+ Origin on PUT) | `200 { configured, enabled, folder, tokenPrefix, webhookBase, ... }` |
| POST | `/api/cloud/inbound-email/rotate` | session + verified + Origin | `200 { token, webhookUrl, ... }` |
| POST | `/api/cloud/inbound-email/receive/:token` | secret webhook token (no cookie) | `201 { id, path, title, attachmentsSaved }` |
| GET | `/api/cloud/ocr/status` | session + verified | `200 { available: { pdf, image }, indexedCount, pendingCount }` |
| POST | `/api/cloud/ocr/reindex` | session + verified + Origin | `200 { queued, pendingCount }` |

`{ user }` is always exactly the public DTO `{ id, email, role, verifiedAt }`. Password hashes, raw
invite/verification/recovery codes, session tokens, and token hashes never appear in any response body.

## Observability, rate limiting, idempotency, and GC

- **`X-Request-Id`.** Every response echoes a validated incoming `X-Request-Id` (`^[A-Za-z0-9._-]{1,64}$`) or generates a fresh UUID, propagated through `AsyncLocalStorage` and structured JSON logs. Request logs redact query strings, collapse UUID segments to `:id`, mask share/webhook tokens, and suppress healthy `/api/cloud/health` noise; 5xx errors log only safe metadata (`requestId`, `path`, `status`, `code`, `errorName`) without error messages or stack traces.
- **Metrics (`GET /api/cloud/metrics`).** Owner-only endpoint returning an in-process JSON snapshot or Prometheus `0.0.4` text (`?format=prometheus` or `Accept: text/plain`) with cardinality caps (`http_requests_total`, `http_request_duration_ms` histogram, `http_in_flight_requests`, `http_errors_5xx_total`, `mcp_calls_total`, uptime, RSS, heap).
- **OpenAPI 3.1 (`GET /api/cloud/openapi.json`).** Public CORS-enabled OpenAPI `3.1.0` contract documenting System, Auth, Vault, MCP, and OAuth 2.1 routes, security schemes, and standard headers.
- **Rate-limit headers.** Shared Redis-backed rate limiters (with memory/SQLite adapters for dev/test) emit `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` headers (plus `Retry-After` on `429`). Applied across Auth, `/oauth/register`, `/oauth/authorize` login, `/oauth/token`, `/oauth/revoke`, `/mcp` (300/min burst + 30/5m auth-failure throttle), and `/api/cloud/clip` (60/min + PAT scope check).
- **Idempotency (`Idempotency-Key`).** `POST /api/cloud/notes` and `POST /api/cloud/clip` honor an optional `Idempotency-Key` (`8–128` URL-safe characters), backed by Redis across API replicas: matching retries return the cached response with `Idempotency-Replayed: true`, payload mismatches return `409 idempotency_key_reused`, concurrent duplicates return `409 idempotency_in_progress`, and 5xx/aborted requests release the lock for safe retry.
- **Auth & OAuth garbage collection.** Periodic worker GC calls `pruneExpiredAuthRecords` to remove expired sessions, old used/expired auth & OAuth authorization codes, expired/revoked/rotated OAuth tokens past retention, and stale unreferenced DCR clients (`oauth_clients`).

## Guards

- **Origin.** Cookie-authenticated mutations require an `Origin` header that exactly matches one entry of
  `CLOUD_ALLOWED_ORIGINS` (plain string membership; no wildcards, normalization, or forwarded-header
  trust). A missing, non-string, or foreign Origin fails `403 origin`. `GET /api/cloud/auth/me` and
  `GET /api/cloud/health` do not require an Origin.
- **Session.** `requireSession` parses only the `monos_cloud_session` cookie from the raw `Cookie` header
  (no cookie-parser), hashes the token with SHA-256 before any repository lookup, and attaches
  `req.auth = { session, user }` only after both records exist. Missing, malformed, duplicate, empty,
  unknown, expired, or revoked tokens all fail the same `401 unauthorized`.
- **Verified.** `requireVerified` fails closed with `401 unauthorized` when auth is absent, then rejects a
  non-integer `verifiedAt` with `403 email_not_verified`. An invited but unverified account can use only
  the authentication, verification, and recovery routes.
- **Owner.** `requireOwner` fails closed with `401 unauthorized` when auth is absent, then rejects any role
  other than exact `owner` with `403 owner_required`.
- **Invitations chain.** `POST /api/cloud/auth/invitations` composes requireSession → requireVerified →
  requireOwner → Origin → rate limit, and passes `req.auth.user` as the actor.

## Request body validation (strict structural zod)

Every body-bearing route validates a strict structural zod object schema: wrong types, missing fields, and
unknown keys fail closed. The schemas deliberately add no email-format, password-length, or code-format
refinements; the domain service remains the authority for those rules and their error codes.

Structural failure mappings are fixed and leak-free (zod issue details are never forwarded):

- `bootstrap`, `invitations`, `accept-invite`, `verify-email`, `recovery/confirm`: `400` with
  `{ "detail": "Invalid request body", "code": "invalid_request" }`.
- `login`: the same generic `401` as a credential failure —
  `{ "detail": "Invalid email or password", "code": "invalid_credentials" }`.
- `verification/request` and `recovery/request`: every structural failure (wrong types, missing fields,
  unknown keys, malformed email values) collapses to the same empty `204` as an unknown account, so
  structural probes cannot become an account-enumeration oracle.

Body-parser errors are separate from zod mappings: malformed JSON and strict primitive (non-object) bodies
answer `400 { "detail": "Request body must be valid JSON", "code": "invalid_json" }`; bodies over the 10 kb
identity limit answer `413 { "detail": "Request body is too large", "code": "payload_too_large" }`.

**Parser precedence (final-fix M-6).** The global `express.json()` body parser runs before the route-level
Origin and zod middleware, so a malformed JSON body can answer `400 invalid_json` before an Origin failure
(`403 origin`) would otherwise apply. The Origin requirement describes which requests reach the route
handler, not a guarantee that Origin is always evaluated first; the parsers are not reordered.

## Generic 204 behavior

- `verification/request` and `recovery/request` always answer an empty `204` for known, unknown, malformed,
  and structurally invalid email input; mail is sent only when an account actually needs it. Recovery
  includes unverified users (recovery is how they regain access); verification request does not mail
  already-verified users.
- **Uniform failure semantics (final-fix I-2).** The entire lookup/create/delivery operation is generic:
  known, unknown, malformed, already-verified, and operational adapter/mailer-failure paths all produce the
  same empty `204` at the HTTP boundary, so a provider or persistence failure cannot become an account
  oracle. Operational failures emit only a fixed, server-side diagnostic code (never the error object,
  message, stack, submitted email, raw code, or local path). If a code was persisted but delivery failed,
  the code is consumed as best-effort compensation so no usable-but-undelivered code is left behind; if the
  repository itself is failing, compensation may also fail — that limit is documented and a durable
  transactional outbox remains later infrastructure. Server misconfiguration is **not** swallowed into a
  silent success: the service clock is validated before the operational catch boundary, so a malformed clock
  fails closed with `500 invalid_clock` rather than answering `204`.
- `invitations`, `recovery/confirm`, and `logout` answer an empty `204` on success. Their
  non-generic error behavior (for example `409 email_already_exists` on accept-invite) is unchanged and is
  not swallowed by the generic request handling.
- `accept-invite` consumes the invite code, creates a verified member (mailbox ownership is proven by the
  invite delivery), creates a session cookie, and answers `201 { user }`. `recovery/confirm` issues no
  session — the user must log in again.

**Timing residual (final-fix I-3, accepted).** Argon2id work-factor equalization on login and the generic
`204` bodies do **not** eliminate timing side channels. A known unverified user's verification request and a
known user's recovery request await code creation and mail delivery, while unknown users return early, so a
delayed mailer or repository produces a measurable latency difference. This verification/recovery mail-timing
residual is formally accepted for this foundation (equivalent to the long-accepted recovery-mail timing
residual) because a durable queued issuer/provider is outside the approved slice; it is conditional on the
I-1 canonical limiter and the I-2 uniform status/error behavior, and is mitigated by rate limiting and
operational monitoring. It is not claimed that timing cannot reveal account existence.

## Route semantics

- **bootstrap.** One-time first-owner initialization protected by `CLOUD_BOOTSTRAP_TOKEN` (compared as
  fixed-length SHA-256 digests with a timing-safe equality). The atomic repository operation
  `createFirstOwner` enforces the single-owner invariant; once an owner exists, every later attempt fails
  `403 bootstrap_closed` (an invalid token fails `403 invalid_bootstrap_token` while bootstrap is open).
  **Final-fix M-2:** an empty or whitespace configured token and an empty or whitespace supplied token are
  refused with `403 invalid_bootstrap_token` in every environment, so two empty strings can never create an
  owner (their SHA-256 digests would otherwise match). `loadConfig({})` still yields an empty token for
  non-production health/test composition; this use boundary is what disables bootstrap until a real token is
  configured. Success creates a session and answers `201 { user }` + cookie.
- **invitations.** Owner-only. Creates a 7-day invite code record and sends it through the mailer; returns
  no code.
- **accept-invite.** Consumes a valid invite code atomically, creates the verified member, issues a session
  cookie, and returns `201 { user }`. Inputs
  are validated before consumption so a weak password never burns a valid invite; if user creation fails
  afterwards (for example a duplicate email, `409 email_already_exists`), the invite is consumed and a new
  one is required. Replayed, expired, or wrong-purpose codes fail `400 invalid_code`.
- **verify-email.** Uses the single atomic repository transition
  `verifyUserAndRevokeCodes({ codeHash, now })` (final-fix I-6): it validates the presented 15-minute
  verification code and expiry, requires the addressed user to exist and still have exactly
  `verifiedAt === null`, sets integer `verifiedAt = now`, consumes the presented code, and revokes every
  other outstanding verification code for that same user — all in one indivisible step. There is no
  non-atomic consume+mark fallback. Missing, wrong-purpose, expired, replayed, missing-user, and
  already-verified/malformed-user codes all fail the generic `400 invalid_code` and never issue a session,
  so a sibling code cannot mint a fresh session after logout. Success creates a session: `200 { user }` +
  cookie.
- **login.** One generic `401 invalid_credentials` for unknown email, malformed input, wrong password, and
  malformed stored hash. The unknown-email path performs an awaited Argon2id verify against a fixed valid
  dummy hash with identical cost parameters; this equalizes the Argon2id work factor but does not eliminate
  other timing residuals (see the timing residual note above). Credentials are verified before the
  verification check. **Final-fix I-4:** after credential verification, `verifiedAt` must be an integer —
  `null`, `undefined`, strings, fractions, and `NaN` all fail closed with `403 email_not_verified` and create
  no session (integer `0`/negative/future values remain accepted per the prior ruling). The full public user
  shape is validated before any session is issued; a malformed adapter record fails closed with
  `500 invalid_user_record`. Success returns the user plus a fresh session: `200 { user }` + cookie.
- **logout.** After requireSession, the handler revokes exactly `req.auth.session.tokenHash` directly
  through the repository (no second validation). It answers `204` and clears the session cookie on success
  and on `401`/`403` failures alike, while the JSON error body stays unchanged. No rate limit applies.
- **me.** Returns the public DTO of `req.auth.user`: `200 { user }`. No Origin check and no rate limit.
- **recovery/request.** Always generic `204` (see above); sends a 15-minute recovery code only for an
  existing user.
- **recovery/confirm.** Validates inputs, hashes the new password, then calls the single atomic repository
  operation `resetPasswordAndRevokeAccess({ codeHash, passwordHash, now })`: it consumes the presented
  recovery code, updates the password, revokes every session of the user, revokes every other outstanding
  recovery code for that user, and — per the final-fix I-6 amendment — revokes every outstanding
  verification code for that same user in one indivisible step. Missing, wrong-purpose, expired, replayed,
  and missing-user codes return the generic `400 invalid_code` with no partial writes; other users' records
  are never touched. An unverified user must request a fresh verification code after a successful recovery.
  Hashing before code validation means invalid attempts incur Argon2 cost; the route rate limit is the
  mandatory mitigation.

## Personal vault notes (vertical slice)

Five routes mount at `/api/cloud` (see the route summary). Every one chains `requireSession` →
`requireVerified`; the mutations (`POST`/`PUT`) then chain `requireOrigin`. The five-attempt auth limiter
is deliberately NOT applied here: note autosaves are high-frequency and this slice is loopback-only.
Tenancy is per session user: every route reads and writes only `req.auth.user`'s own vault, and a
malformed or foreign `:id` is the same `404 not_found` as an unknown one, so the boundary never becomes
an oracle for which ids exist.

**DTOs.** `NoteSummary = { id, path, name, excerpt, category, tags, pinned, version, createdAt, updatedAt }`;
`NoteDetail = NoteSummary & { content }`. `id` and `version` are UUIDs; `path` is the portable relative
Markdown path — display-only, never authorizing a request (identity is the UUID alone). `name` is the
frontmatter title or the filename without the canonical lowercase `.md` suffix; `excerpt`, `category`,
`tags`, and `pinned` are derived from the content with the same pure presentation helpers the Local
frontend uses (`parseFrontmatter`, `cardExcerpt` — the only approved frontend imports). List answers never
include `content`. The content itself passes through byte-for-byte: wiki links and relative attachment
references are never rewritten, and no UUID is ever injected into it.

- **GET /vault** answers `{ vault: { id }, capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'] }`,
  creating the caller's vault atomically on first use (one vault per user).
- **GET /notes** pages the caller's notes newest-first (`updatedAt` DESC, `id` ASC). The query is strict:
  only `limit` and `offset`, each a plain decimal integer; `limit` defaults to 36 and is bounded to 1–100,
  `offset` defaults to 0. Unknown keys, repeats, signs, fractions, or out-of-range values fail
  `400 invalid_request`. The answer is `{ notes, total, limit, offset, hasMore }`.
- **POST /notes** creates a note from `{ path, content }` (strict body; unknown keys fail
  `400 invalid_request`). The path is validated as a portable relative Markdown path (`400 invalid_path`,
  fixed detail that never echoes the input). A duplicate path fails `409 note_exists`; the object-first
  write protocol below leaves the existing note untouched.
- **GET /notes/:id** answers `{ note: NoteDetail }`. A malformed `:id` (not a UUID) is the same
  `404 not_found` as an unknown id.
- **PUT /notes/:id** compare-and-swaps `{ content, baseVersion }` (strict body). `baseVersion` must be the
  caller's current version UUID; a stale base fails `409 note_changed` with
  `{ detail: 'The note changed on the server', code: 'note_changed', currentVersion }` — there is no
  automatic retry and no last-write-wins; the client chooses explicitly (reload, save-as-copy, or manual
  merge in the web client).

**Object-first write protocol.** Create and update alike generate a fresh note/version UUID for every
revision, write the new content object FIRST, then insert or compare-and-swap the metadata pointer. On a
duplicate path, stale base, missing note, or pointer error, only that new object is best-effort deleted
and the original conflict/error is preserved — a failed write never damages the old version, which stays
readable. Older version objects are retained for the later history/retention plan. Every read DTO is
derived from the current canonical object, so a missing object is the fixed `500 note_object_missing`,
never an empty note. Task 1 repository collisions (`409 vault_id_conflict`, `409 note_id_conflict`)
propagate unchanged: the service never retries ID generation or rebinds an id.

## Session cookie

- Name: `monos_cloud_session`. Host-only: no `Domain` attribute is ever emitted.
- Set on bootstrap, verify-email, and login success: `Path=/`, `HttpOnly`, `SameSite=Lax`,
  `Expires=<UTC date>` (sessions live 30 days), and `Secure` exactly when the config is production. The
  token value is URI-encoded; session tokens never appear in URLs or persistent browser storage.
- Cleared on logout (success and `401`/`403`): empty value with `Path=/`, `HttpOnly`, `SameSite=Lax`,
  `Expires=Thu, 01 Jan 1970 00:00:00 GMT`, `Max-Age=0`, and `Secure` exactly when production.
- Both cookie helpers require an explicit boolean `isProduction`; production refuses a non-Secure cookie
  with the server error `insecure_production_cookie`.

## Rate limiting

Eight routes are limited — bootstrap, invitations, accept-invite, verify-email, verification/request,
login, recovery/request, recovery/confirm. Logout, `GET /me`, and the personal-vault note routes are
unlimited (note autosaves are high-frequency and this slice is loopback-only). Each limited route
constructs exactly one limiter with a fixed 15-minute window and max 5 hits; hit 6 and later answer
`429 { "detail": "Too many requests", "code": "too_many_requests" }` with a `Retry-After` header derived
from the window reset (whole seconds, minimum 1).

The bucket key is `JSON.stringify([ip, method, pathname])`: the IP from `req.ip` (socket address fallback,
then `unknown`), the method, and the canonical request pathname. Case, query-string, fragment, and
trailing-slash variants of the same route therefore share one bucket, while distinct canonical paths and
methods stay separate. Canonicalization applies only to the key: Express routing is unchanged,
percent-encoding is never decoded, and forwarded headers are never read directly.

**Request-target canonicalization (final-fix I-1).** The pathname is derived from the raw request-target
(`req.originalUrl`, falling back to `req.url`) by a parser that mirrors how Express/parseurl routes the same
target, so different request-target forms of one Express resource always share a bucket:

- **Origin-form** (`/api/cloud/auth/login?x=1#f`) and **absolute-form**
  (`http://host:port/api/cloud/auth/login?x=1#f`) both yield the literal path `/api/cloud/auth/login`.
  For absolute-form only the path is kept: the scheme and authority never add cardinality, the `Host`
  header is never read, and the authority is never resolved.
- The query (`?`) and fragment (`#`) are stripped, matching Express routing. Percent-encoding is preserved
  (never decoded) and dot-segments are not normalized, because Express routes both literally.
- The result is lowercased and trailing slashes are removed (root `/` preserved), as before.
- **Malformed or unsupported request-target forms** — an empty target, authority-form (`host:port`,
  CONNECT), asterisk-form (`*`), a non-http(s) scheme, or an empty authority — fail closed with a fixed,
  leak-free `400 invalid_request_target` rather than receiving an arbitrary fresh bucket. (Node's own HTTP
  parser rejects some malformed targets, such as authority-form, before Express; the limiter's fail-closed
  path covers the rest, e.g. a non-http(s) absolute-form that Express still routes.)

The limiter clock and store are injectable; the store contract is
`hit(key, now, windowMs) -> { count, resetAt }`, and malformed clock or store results fail closed rather
than allowing by default. Clock values must be nonnegative safe-integer epoch milliseconds (see the epoch
contract below).

## Error codes

This table is **non-exhaustive** (final-fix M-5): it lists the stable per-request and guard codes, but
unrecognized body-parser errors and any future codes are answered fail-closed and leak-free through the same
`{ detail, code }` shape. A later plan may add an optional `415` mapping for unsupported media types.

| Status | Code | Detail |
| --- | --- | --- |
| 400 | `invalid_request` | `Invalid request body` |
| 400 | `invalid_json` | `Request body must be valid JSON` |
| 400 | `invalid_request_target` | `Request target is malformed or unsupported` |
| 400 | `invalid_email` | `Email must be a valid email address` |
| 400 | `weak_password` | `Password must be 12-128 characters long` |
| 400 | `invalid_code` | `Code is invalid, expired, or already used` |
| 400 | `invalid_path` | `Invalid note path` |
| 400 | `invalid_pagination` | `Invalid pagination` |
| 401 | `invalid_credentials` | `Invalid email or password` |
| 401 | `unauthorized` | `Authentication required` |
| 401 | `mcp_token_required` | `MCP bearer token is required` |
| 401 | `invalid_mcp_token` | `MCP bearer token is invalid or disabled` |
| 409 | `mcp_token_conflict` | `MCP token is already assigned` |
| 403 | `origin` | `Origin is not allowed` |
| 403 | `bootstrap_closed` | `Bootstrap is closed` |
| 403 | `invalid_bootstrap_token` | `Invalid bootstrap token` |
| 403 | `email_not_verified` | `Email address is not verified` |
| 403 | `owner_required` | `Owner role required` |
| 404 | `not_found` | `Not found` |
| 409 | `email_already_exists` | `Email already exists` |
| 409 | `note_exists` | `A note with this path already exists` |
| 409 | `note_changed` | `The note changed on the server` (the body also carries `currentVersion`) |
| 409 | `vault_id_conflict` | `Vault id already belongs to another user` |
| 409 | `note_id_conflict` | `Note id already exists in this vault` |
| 413 | `payload_too_large` | `Request body is too large` |
| 429 | `too_many_requests` | `Too many requests` |
| 500 | `internal_error` | `Internal server error` |
| 500 | `invalid_user_record` | `User record is malformed` |
| 500 | `invalid_epoch` | `Epoch milliseconds must be a nonnegative safe integer` |
| 500 | `invalid_clock` | `Clock must return a nonnegative safe-integer epoch` |
| 500 | `invalid_session_clock` | `Session clock must return a nonnegative safe-integer epoch` |
| 500 | `invalid_rate_limit_clock` | `Rate-limit clock must return a nonnegative safe-integer epoch` |
| 500 | `invalid_rate_limit_result` | `Rate-limit store returned a malformed result` |
| 500 | `invalid_rate_limit_config` | rate-limit composition is invalid |
| 500 | `invalid_session_cookie` | session-cookie input is invalid |
| 500 | `insecure_production_cookie` | `Production session cookies must set Secure` |
| 500 | `invalid_code_purpose` | `Invalid code purpose` |
| 500 | `note_object_missing` | `Note content object is missing` |

Server-composition codes (`invalid_config`, `invalid_adapter_contract`, `development_adapters_forbidden`,
`missing_production_config`, `invalid_allowed_origins`, and the entry-point refusal codes) are startup
failures documented in [cloud/api/README.md](../cloud/api/README.md), not per-request responses.

**Epoch contract (final-fix I-5).** Every `now` and `expiresAt` value crossing the service, repository, and
primitive boundaries must be a finite, nonnegative safe-integer number of milliseconds since the Unix epoch.
Boundaries validate injected clocks and stored expiry values before any comparison or write; an invalid
input throws a fixed `invalid_epoch`/`invalid_clock`/`invalid_session_clock`/`invalid_rate_limit_clock`
error and a malformed stored record returns no match, so an expired session or code can never appear valid
and no partial password/session/code write occurs. Cookie expiry is validated as a safe, valid date.

**Public user shape (final-fix I-4).** `{ user }` is validated at the DTO boundary and before any session is
issued: `id`/`email`/`role` must be strings and `verifiedAt` must be `null` or an integer. A malformed
adapter record fails closed with `500 invalid_user_record` — never a partial DTO (JSON would otherwise drop
an `undefined` `verifiedAt` or serialize `NaN` as `null`).

## Expiry summary

- Passwords: 12–128 characters, hashed with Argon2id.
- Invite codes: 7 days. Verification and recovery codes: 15 minutes. Sessions: 30 days.
- Codes are random one-time secrets submitted in JSON bodies (never links or URL query parameters); only
  SHA-256 code hashes are stored, and codes are single-use.

## Collaboration, Comments & Public Sections

- **Real-time Yjs WebSocket (`WS /api/cloud/collab?noteId=...&shareId=...&noteShareId=...`):** authenticates using the
  `monos_cloud_session` cookie and exact `Origin` allow-list. Refuses locked/E2EE notes (`423`), supports folder shares
  (`shareId`) and individual-note shares (`noteShareId`), enforces read-only collaborators (`read` and `comment`) on sync
  updates, title updates, and checkpoint messages, coordinates single-client initial seeding, broadcasts live
  `title_changed` updates, and persists body/title while preserving YAML frontmatter.
- **Permission roles (`read` | `comment` | `write`):**
  - `read` — view notes and existing comments only.
  - `comment` — view notes, add/reply/resolve comments, live presence (no document edits).
  - `write` — full collaborative editing, note creation/attachments (in shared folders), and comments.
- **Shared folders & individual notes:**
  - `GET / POST /api/cloud/shares/folders`, `PATCH /api/cloud/shares/folders/:id`, `DELETE /api/cloud/shares/folders/:id`
  - `POST /api/cloud/shared/:shareId/notes` — create a note inside a writable shared folder.
  - `GET /api/cloud/shared/:shareId/attachments/raw?path=...` — read an attachment scoped to the shared folder.
  - `POST /api/cloud/shared/:shareId/attachments` — upload an attachment inside a writable shared folder.
  - `GET / POST /api/cloud/notes/:id/collaborators`, `PATCH / DELETE /api/cloud/notes/:id/collaborators/:shareId` — manage individual-note collaborators.
  - `GET /api/cloud/shares/notes`, `DELETE /api/cloud/shares/notes/:shareId` — list and leave/revoke individual-note shares.
  - `GET / PUT /api/cloud/shared-notes/:shareId`, `GET / POST /api/cloud/shared-notes/:shareId/attachments` (`GET .../attachments/raw?path=...`) — open, edit, and manage note-scoped attachments on an individual shared note.
- **Persistent Inbox notifications:**
  - `GET /api/cloud/notifications?unread=1&limit=50`, `POST /api/cloud/notifications/:id/read`, `POST /api/cloud/notifications/read-all`
  - Records `mention`, `comment_reply`, `folder_shared`, and `note_shared` items and emits SSE `notifications_changed`.
- **Threaded comments & `@mentions`:**
  - `GET / POST /api/cloud/notes/:id/comments`, `PATCH / DELETE /api/cloud/notes/:id/comments/:commentId`
  - `GET / POST /api/cloud/shared/:shareId/notes/:noteId/comments`, `PATCH / DELETE /api/cloud/shared/:shareId/notes/:noteId/comments/:commentId`
  - `GET / POST /api/cloud/shared-notes/:shareId/comments`, `PATCH / DELETE /api/cloud/shared-notes/:shareId/comments/:commentId`
  - Supports root comments with optional quoted text (highlighted inline in the editor), threaded replies (`parentId`), resolve/reopen, persistent Inbox entries, `@email` collaborator mentions over SSE, and best-effort Web Push.
- **Public notes, folder mini-sites, custom domains & duplication:**
  - `GET / POST /api/cloud/shares/public-folders`, `DELETE /api/cloud/shares/public-folders?path=...` (supports `lang: 'ru' | 'en'` and validated `customDomain`).
  - `POST /api/cloud/notes/:id/share` also accepts `lang: 'ru' | 'en'`.
  - Public zero-JS site routes: `GET / POST /s/f/:token` (supports `?q=...` search), `GET /s/f/:token/p/:noteId`, `GET /s/f/:token/asset/:noteId/:name` (excludes locked/E2EE notes, localized UI, OpenGraph meta omitted on password-gated pages, zero-JS dark/light theme toggle, rewrites `[[wiki-links]]`, relative `.md` links, and referenced `_attachments/...` URLs).
  - Custom domains bound via `customDomain` serve the matching published section at `/` (`/?q=...`), `/p/:noteId`, and `/asset/:noteId/:name`.
  - `POST /api/cloud/shares/duplicate` (`{ kind: 'note' | 'folder', token, password?, targetFolder? }`) copies an unlocked shared note or section (plus referenced attachments) into the caller's vault.

## Security, E2EE Keyring, Bulk Actions & Search Modes

- **Two-factor auth (TOTP):**
  - `GET /api/cloud/auth/mfa/status` — returns whether TOTP is enabled and remaining recovery code count.
  - `POST /api/cloud/auth/mfa/totp/setup` (`{ password }`), `POST /api/cloud/auth/mfa/totp/enable` (`{ setupToken, code }`), `POST /api/cloud/auth/mfa/totp/disable` and `POST /api/cloud/auth/mfa/recovery-codes/regenerate` (`{ password, code }`).
  - `POST /api/cloud/auth/mfa/verify` — completes login after `mfa_required` challenge using a TOTP code or one-time recovery code. A challenge takes five tries, then `401 invalid_mfa_challenge`; a wrong code is `401 invalid_mfa_code`, a code that already worked once is `401 mfa_code_used`.
  - `/oauth/authorize` asks for the same code after the password when the account has two factors on.
- **Passkeys (WebAuthn):**
  - `GET /api/cloud/auth/passkeys`, `DELETE /api/cloud/auth/passkeys/:id` (`{ password, code? }`).
  - `POST /api/cloud/auth/passkeys/register/options` (`{ password, code? }`; `code` is required with TOTP on, otherwise `401 mfa_code_required`), `POST /api/cloud/auth/passkeys/register/verify`.
  - `POST /api/cloud/auth/passkeys/login/options`, `POST /api/cloud/auth/passkeys/login/verify`. Keys are discoverable: the options never list credentials, so they do not tell whether an address has an account.
  - The authenticator must verify the person (finger, face or PIN); otherwise `400 passkey_not_verified`.
- **E2EE keyring:**
  - `GET /api/cloud/e2ee/keyring`, `PUT /api/cloud/e2ee/keyring` — stores wrapped master secret envelopes for passphrase rotation and recovery key restoration (server never sees plaintext keys).
- **Bulk note actions & search modes:**
  - `POST /api/cloud/notes/bulk-action` (`{ ids, action: 'move' | 'tag' | 'color' | 'delete', ... }`) — applies batch operations on selected notes.
  - `POST /api/cloud/search` accepts optional `mode: 'exact' | 'hybrid' | 'semantic'` (omitted defaults to `hybrid`). `limit`/`offset` page through exact and related matches as one list, `total` counts both.
