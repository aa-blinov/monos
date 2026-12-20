# Cloud Web Vertical Slice Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver a tested Cloud web vertical slice in which a verified user signs in to the existing Monos UI, lists, creates, opens, and edits Markdown notes in an isolated personal Cloud vault, with explicit stale-write handling and no fallback to Local.

**Architecture:** Add a same-origin Cloud HTML entry and session gate around the existing Svelte application. A runtime vault contract with Local and Cloud adapters carries `NoteRef { id, path, portablePath, version }`; Local keeps path identity, Cloud uses UUID identity, and display paths never authorize Cloud requests. The new `cloud/api` vault service stores canonical versioned Markdown objects before publishing rebuildable metadata pointers.

**Tech Stack:** Node.js >=22, Express 5.3, zod 4.6, `node:test`; existing Svelte 4, Vite 5, TipTap and Playwright. No new runtime dependency and no PostgreSQL, S3, email, hosting, or other production provider is selected in this plan.

**Spec:** `docs/superpowers/specs/2026-12-19-local-cloud-pwa-design.md`

**Delivery note:** This plan finishes the note-CRUD part of spec Slice 1 and delivers the first usable part of Slice 3 before the full Slice 2 parity backend. That reorders delivery so the result is a real web application rather than another identity-only stand. It does not renegotiate any product boundary. Tree/search/full parity, transfer, PWA/offline, desktop Cloud, and production deployment remain separate plans listed at the end.

## Global Constraints

- Local and Cloud are independent identities and stores. No automatic synchronization, import, merge, or silent Local fallback is added. A network/auth failure never opens Local data.
- This slice exposes only `notes.list`, `notes.read`, `notes.create`, and `notes.update`. Tree, search, tags as filters, rename/move/delete, attachments, trash, templates, saved searches, locks, history, export/import, Git, terminal, LAN/MCP, native shell integration, settings sync, and offline writes are absent or truthfully hidden, never dead buttons. Wiki-link source text remains portable Markdown, but wiki resolve/suggest/open/create-linked-note controls are hidden without `links.resolve`; external web links remain available.
- The existing Local application remains the default desktop entry and keeps its current routes, API calls, Markdown paths, Git behavior, editor conflict handling, and release artifact.
- Cloud web HTML and Cloud API are same-origin in this slice. Cookies remain `HttpOnly`, `Secure` in production, `SameSite=Lax`, `Path=/`; tokens never enter URLs, localStorage, or sessionStorage. Every cookie-authenticated mutation keeps the exact-Origin check.
- `requireSession` and `requireVerified` guard every vault read and write. `userId` comes only from `req.auth.user.id`; a client never supplies an owner/vault ID for authorization. Unknown, malformed, and other users' note UUIDs all receive the same `404 not_found`.
- Every error contains `{ detail, code }`. The single documented extension is `409 note_changed`, which also carries `currentVersion`; the client then refetches the current note. No stack, secret, filesystem path, or zod issue is exposed.
- Auth JSON keeps the existing `10kb` limit. Note JSON uses `20mb`, matching the current Local parser. Larger bodies receive `413 payload_too_large`; strict schemas reject missing fields, wrong types, and unknown keys.
- Cloud note IDs and revision versions are opaque UUIDs. `baseVersion` is required on every Cloud update. A stale update never retries automatically and never uses last-write-wins.
- Canonical Cloud `path` is a portable relative `.md` path without a `notes/` prefix. Each segment follows the Local name rules (including the 200-byte segment limit); the whole path is at most 1024 UTF-8 bytes, a new Cloud safety bound recorded as this plan's call. Absolute paths, backslashes, empty/dot/dot-dot/hidden segments, trailing slashes, control characters, and non-Markdown extensions are refused without silent normalization.
- Canonical Markdown keeps frontmatter, `[[wiki links]]`, and relative attachment references byte-for-byte. Cloud UUIDs and expiring URLs are never written into note bodies. Every note-derived HTML path keeps the existing sanitization boundary and restrictive CSP; this plan adds no unsanitized renderer. Raw-HTML notes keep the existing source-mode behavior.
- A write puts the new versioned object before the metadata pointer changes. Conflict/error paths remove only the new unreferenced object on a best-effort basis, never the current or older versions. Cleanup failure emits a fixed diagnostic and leaves the old pointer readable; no failure is hidden.
- Metadata is rebuildable from canonical Markdown plus owned timestamps/pointers. The only frontend source files imported by Cloud for presentation are the pure `parseFrontmatter` chain in `webui/frontend/src/lib/frontmatter.js` and `cardExcerpt` in `webui/frontend/src/lib/card-excerpt.js`; no Local config, database, route, note-service, or other process-global module may enter the Cloud import graph.
- List pages default to 36 notes and allow at most 100, ordered by `updatedAt DESC, id ASC`. This slice intentionally supports only that order; other sort controls stay hidden.
- Memory vault/object repositories and the dev outbox are development/test adapters with boolean `isMemoryAdapter` markers. Production composition refuses them before listening. The production CLI still refuses startup because real adapters and HTTPS deployment do not exist.
- The Cloud entry does not register a service worker and makes no PWA/offline/install claim in this slice. Logout and account switching use a full document reload so no account's in-memory notes survive into another session. A `/bootstrap` owner form exists only in the Vite development entry; production Cloud builds never render it, and the existing atomic bootstrap API guard remains authoritative in every environment.
- Frontend strings are added to both `en` and `ru` with no fallback. Theme values continue to come from `lib/themes.js`/CSS variables. Every new `src/lib` module has a sibling `node:test` file and a `docs/LIB.md` entry.
- New Cloud dependencies, if any are later approved, belong only in `cloud/api/package.json`; this plan adds none. Frontend and Electron dependency manifests remain unchanged.
- Every commit uses the required Mistral Vibe heredoc with `Generated by Mistral Vibe.` and `Co-Authored-By: Mistral Vibe <vibe@mistral.ai>`. No commit, push, merge, or production deployment is authorized by the plan alone.

## Review Focus

1. **Cross-user, unverified, and guessed-object access:** every vault route derives tenancy from the session and hides existence behind 404. Tests in Task 2 use two users, an unverified user, malformed UUIDs, and direct note/object access.
2. **Stale and concurrent writes:** compare-and-swap is atomic in the repository, and the UI never automatically retries a 409. Tests in Tasks 2 and 6 cover two racing updates, A→B→A content history with fresh revision UUIDs, reload, save-as-copy, and explicit manual merge.
3. **Malformed paths, oversized bodies, and non-Markdown input:** strict path/schema/body boundaries fail closed. Tests in Tasks 1–2 cover traversal, hidden/dot segments, 200-byte names, the 1024-byte path bound, unknown keys, and the 10kb/20mb parser split.
4. **Boot order, deep links, 401, and account switching:** no Local request or App mount occurs before a verified Cloud session, and no previous account's state survives. Tests in Tasks 4–6 and the Playwright slice intercept every request and exercise deep links/logout/account change.
5. **Adapter bypass and object/pointer failure:** raw Local `fetch`/SSE/attachment calls are capability-gated, while object-first writes and cleanup failures preserve the old readable version. Tests in Tasks 2, 5, and 6 inject repository/object failures and run a browser request allow-list; production memory-adapter refusal is tested in Task 2.

---

### Task 1: Define vault ports, portable paths, and memory adapters

**Files:**
- Create: `cloud/api/src/vault/contracts.js`
- Create: `cloud/api/src/vault/path.js`
- Create: `cloud/api/src/vault/path.test.js`
- Create: `cloud/api/support/memory-vault-repository.js`
- Create: `cloud/api/support/memory-vault-repository.test.js`
- Create: `cloud/api/support/memory-note-object-store.js`
- Create: `cloud/api/support/memory-note-object-store.test.js`

**Interfaces:**
- Consumes: `CloudError` and the epoch discipline already used by the identity foundation.
- Produces the following exact contracts; every method may be sync or async and every caller must await it.

```js
// VaultRepository
ensureVault({ userId, vaultId }) // atomic get-or-create; service supplies a candidate UUID, one vault per user
listNotes({ vaultId, limit, offset }) // { notes, total }, updatedAt DESC, id ASC
findNote({ vaultId, noteId }) // NoteRecord | null
findNoteByPath({ vaultId, path }) // NoteRecord | null
insertNote({ vaultId, noteId, path, currentVersion, now })
// -> { status: 'created', note } | { status: 'exists', note }, atomic on (vaultId, path)
compareAndSwapNote({ vaultId, noteId, baseVersion, nextVersion, now })
// -> { status: 'updated', note } | { status: 'conflict', note } | { status: 'missing' }

// NoteObjectStore
putVersion({ vaultId, noteId, version, content }) // canonical UTF-8 Markdown
getVersion({ vaultId, noteId, version }) // { content } | null
deleteVersion({ vaultId, noteId, version }) // exact unreferenced version only

// path.js
validatePortableNotePath(input) // returns the original valid string or throws 400 { detail: 'Invalid note path', code: 'invalid_path' } without echoing input
```

`NoteRecord` contains only `{ id, vaultId, path, currentVersion, createdAt, updatedAt }`, never note body text. Both adapters declare `isMemoryAdapter: true`; memory multi-step operations are synchronous with no intervening `await`. Production adapters must enforce ensure-vault/insert/CAS in cross-process transactions with enforceable unique constraints; a process-local mutex does not satisfy the contract.

- [ ] **Step 1: Write failing contract tests**

In `path.test.js`, port the Local `file-names.test.js` cases and add absolute/backslash/traversal/dot/hidden/trailing-slash/non-`.md` cases, a 200-byte segment boundary, and 1024/1025-byte whole-path boundaries. In repository tests, assert one vault per user, unique `(vaultId, path)`, deterministic pagination/tie order, missing-note behavior, and exactly one winner for two same-base compare-and-swap calls; the loser receives the current record. In object-store tests, assert vault/note/version isolation and exact-version deletion.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `cd cloud/api && node --test src/vault/path.test.js support/memory-vault-repository.test.js support/memory-note-object-store.test.js`
Expected: FAIL because the modules do not exist.

- [ ] **Step 3: Implement the ports and adapters**

Document the JSDoc contracts in `contracts.js`. Implement validation without importing `webui/backend/utils.js` (it loads process-global config). Keep memory state inside each factory instance. The service generates candidate vault/note/version UUIDs and passes them into the ports; repositories only enforce uniqueness and atomicity. Make insert/CAS/ensure-vault atomic across async callers, with `ensureVault` returning the existing vault when its `userId` is already present.

- [ ] **Step 4: Run the tests and verify they pass**

Run: `cd cloud/api && node --test src/vault/path.test.js support/memory-vault-repository.test.js support/memory-note-object-store.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

Stage only Task 1 files and commit with `feat(cloud): define vault storage contracts` using the required heredoc.

### Task 2: Implement canonical note use cases and the Cloud vault HTTP API

**Files:**
- Create: `cloud/api/src/vault/presenter.js`
- Create: `cloud/api/src/vault/presenter.test.js`
- Create: `cloud/api/src/vault/service.js`
- Create: `cloud/api/src/vault/service.test.js`
- Create: `cloud/api/src/vault/routes.js`
- Create: `cloud/api/src/vault/routes.test.js`
- Modify: `cloud/api/src/app.js`
- Modify: `cloud/api/src/app.test.js`
- Modify: `cloud/api/src/server.js`
- Modify: `cloud/api/src/server.test.js`
- Modify: `cloud/api/support/test-server.js`
- Modify: `cloud/api/src/auth/middleware.test.js`
- Modify: `cloud/api/src/auth/routes.test.js`
- Modify: `cloud/api/support/memory-auth-repository.test.js` (only to pass the two new explicit adapters)

**Interfaces:**
- Consumes: Task 1 ports and existing `requireSession`, `requireVerified`, `requireOrigin`, `CloudError`.
- Produces `createVaultService({ repo, objects, clock, generateId, onDiagnostic })` with:
  - `getVault({ userId }) -> { id }`
  - `listNotes({ userId, limit, offset }) -> { notes, total }`
  - `readNote({ userId, noteId }) -> NoteDetail`
  - `createNote({ userId, path, content }) -> NoteDetail`
  - `updateNote({ userId, noteId, content, baseVersion }) -> NoteDetail`
- `getVault` generates a candidate `vaultId` and calls `ensureVault({ userId, vaultId })`; create/update likewise supply all note/version UUIDs to Task 1 ports.
- Produces `NoteChangedError extends Error` with `{ status: 409, code: 'note_changed', currentVersion }`; the HTTP boundary maps it to `409 { detail: 'The note changed on the server', code: 'note_changed', currentVersion }`. Duplicate paths map to `409 { detail: 'A note with this path already exists', code: 'note_exists' }`.
- Produces `createVaultRouter({ service, repo, config, clock })`, mounted at `/api/cloud`, and extends `createApp`/`startServer`/`bootTestServer` with required `vaultRepo` and `noteObjects` arguments.

`presenter.js` exports `presentNoteSummary(record, content)` and `presentNoteDetail(record, content)`. It imports only the two approved pure frontend presentation chains via `../../../../webui/frontend/src/lib/frontmatter.js` and `../../../../webui/frontend/src/lib/card-excerpt.js`. DTOs are:

```js
NoteSummary = {
  id, path, name, excerpt, category, tags, pinned,
  version, createdAt, updatedAt
}
NoteDetail = NoteSummary & { content }
```

`name` is frontmatter `title` or the filename without `.md`; `version` is `currentVersion`. List responses never include `content`.

- [ ] **Step 1: Write failing presenter and service tests**

Assert frontmatter title/tags/category/pinned and excerpts come from Markdown; wiki links and relative attachment references remain unchanged; UUIDs never enter content. Inject object/pointer failures and prove: (1) object put precedes pointer mutation, (2) a failed create/update leaves the old version readable, (3) conflict/error cleanup targets only the new version, (4) cleanup failure calls `onDiagnostic('note_orphan_cleanup_failed')` without replacing the original result, (5) a missing current object returns fixed `500 note_object_missing`, never an empty note, and (6) A→B→A content history still rejects the original base version because every revision UUID is fresh.

- [ ] **Step 2: Run the new tests and verify they fail**

Run: `cd cloud/api && node --test src/vault/presenter.test.js src/vault/service.test.js`
Expected: FAIL because presenter/service do not exist.

- [ ] **Step 3: Implement the service write protocol**

Generate a fresh note/version UUID for each create/update. Put the new object first, then insert/CAS the metadata pointer. On duplicate path, stale base, missing note, or pointer error, best-effort delete only that new object and preserve the original conflict/error. Retain older version objects for the later history/retention plan. Derive every list/read DTO from the current canonical object; a page performs at most its bounded 36/100 object reads.

- [ ] **Step 4: Write failing HTTP and composition tests**

Cover the exact routes below, two-user isolation on every route, unverified 403, foreign/missing Origin on mutations, strict bodies/query, malformed/unknown UUID 404, pagination, duplicate path `409 note_exists`, stale update `409 note_changed` with the correct `currentVersion`, and no password/session/object internals in DTOs. Prove a note larger than 10kb succeeds, a JSON body over 20mb receives 413, and auth retains its 10kb limit. Extend adapter-guard tests so missing/unmarked/memory `vaultRepo` or `noteObjects` fails closed in every environment and memory adapters are refused in production before listen.

| Method | Path | Success |
| --- | --- | --- |
| GET | `/api/cloud/vault` | `200 { vault: { id }, capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'] }` |
| GET | `/api/cloud/notes?limit=36&offset=0` | `200 { notes: NoteSummary[], total, limit, offset, hasMore }` |
| POST | `/api/cloud/notes` body `{ path, content }` | `201 { note: NoteDetail }` |
| GET | `/api/cloud/notes/:id` | `200 { note: NoteDetail }` |
| PUT | `/api/cloud/notes/:id` body `{ content, baseVersion }` | `200 { note: NoteDetail }` |

All routes chain `requireSession -> requireVerified`; POST/PUT then chain `requireOrigin`. Do not apply the five-attempt auth limiter to note autosaves. This slice remains loopback-only; production request/storage quotas are a mandatory later deployment gate, not a claim made here.

- [ ] **Step 5: Run the HTTP tests and verify they fail**

Run: `cd cloud/api && node --test src/vault/routes.test.js src/app.test.js src/server.test.js`
Expected: FAIL because the router/composition arguments do not exist.

- [ ] **Step 6: Implement routes and explicit composition**

Mount a `20mb` JSON parser at `/api/cloud/notes` before the existing global `10kb` parser; body-parser's already-parsed marker prevents the second parse, while auth and unknown API routes retain their old behavior. Mount the vault router beside auth. Thread `vaultRepo` and `noteObjects` through every entry/fixture with no default. The opted-in development CLI constructs the Task 1 memory adapters; the production refusal still happens before importing them.

- [ ] **Step 7: Run the whole Cloud gate**

Run: `cd cloud/api && npm test && npm run check`
Run also on Node 22 when available: `/opt/homebrew/opt/node@22/bin/node --test 'src/**/*.test.js' 'support/**/*.test.js'`
Expected: all PASS on both supported runtimes.

- [ ] **Step 8: Commit**

Stage only Task 2 files and commit with `feat(cloud): expose personal vault notes API` using the required heredoc.

### Task 3: Add the frontend vault runtime, NoteRef, and Local/Cloud adapters

**Files:**
- Create: `webui/frontend/src/lib/vault/contract.js`
- Create: `webui/frontend/src/lib/vault/contract.test.js`
- Create: `webui/frontend/src/lib/vault/runtime.js`
- Create: `webui/frontend/src/lib/vault/runtime.test.js`
- Create: `webui/frontend/src/lib/vault/local-adapter.js`
- Create: `webui/frontend/src/lib/vault/local-adapter.test.js`
- Create: `webui/frontend/src/lib/vault/cloud-adapter.js`
- Create: `webui/frontend/src/lib/vault/cloud-adapter.test.js`
- Modify: `webui/frontend/src/lib/api/client.js`
- Modify: `webui/frontend/src/lib/api/client.test.js`
- Modify: `webui/frontend/src/lib/note-url.js`
- Modify: `webui/frontend/src/lib/note-url.test.js`
- Modify: `webui/frontend/src/main.js`
- Modify: `webui/frontend/src/test/setup.js`
- Modify: `docs/LIB.md`

**Interfaces:**
- Consumes: Task 2 HTTP DTOs and existing Local endpoints.
- Produces the shared reference and adapter contract:

```js
NoteRef = {
  id,             // Local: notes/Folder/A.md; Cloud: note UUID
  path,           // display-only UI path, notes/Folder/A.md in both modes
  portablePath,   // Folder/A.md, without the UI prefix
  name, isDir: false, version, modified,
  excerpt, category, tags, pinned
}
NoteSnapshot = {
  ref: NoteRef,
  content: string,
  info: {
    path, name, color, modified, created,
    metadata: { title, date, category, tags, pinned? },
    properties: Array, locked: boolean, unlocked: boolean
  }
}
// Local may retain additional fields from its existing /api/file-info DTO and leaves
// metadata.pinned absent when Local omitted it; Editor derives pin state from editedContent.
// Cloud always supplies pinned. Other unsupported values are null/false, not fetched.

VaultAdapter {
  listNotes({ limit, offset }) // { notes: NoteRef[], total, hasMore }
  openRoute(routeKey)          // { ref, snapshot? }; Local routeKey is a path without notes/, Cloud routeKey is a UUID
  readNote(ref)                // NoteSnapshot
  createNote({ title, category, tags, content }) // NoteRef
  createNoteAt({ portablePath, content })        // NoteRef; used for conflict copies
  updateNote(ref, { content, baseVersion, keepalive = false }) // { ref, version, modified }
}

configureVaultRuntime({ mode, user, vaultId, adapter, capabilities, onUnauthorized })
getVaultRuntime() // throws vault_runtime_missing when unconfigured; no production Local default
hasCapability(name)
requireCapability(name) // throws capability_required before any transport call
createLocalRuntime() // { mode: 'local', user: null, vaultId: 'local', adapter, capabilities, onUnauthorized: null }
createCloudRuntime({ user, vaultId, capabilities, onUnauthorized }) // Cloud runtime consumed by Task 4
```

The exact capability vocabulary is `notes.list`, `notes.read`, `notes.create`, `notes.update`, `notes.delete`, `notes.rename`, `notes.move`, `tree.read`, `search`, `links.resolve`, `tags.list`, `notes.properties`, `notes.color`, `notes.pins`, `favorites`, `map`, `attachments`, `trash`, `templates`, `savedSearches`, `locks`, `history`, `export`, `settings.sync`, `localGit`, `terminal`, `nativeMenu`, `localFiles`, `localPublish`, `lan`, `mcp`, `commandPalette`, `help`, and `cloud.session`. The Local runtime enumerates every capability except `cloud.session`, with `terminal`/`nativeMenu`/shell capabilities present only when their actual bridge exists. The Cloud runtime contains only the server-returned four note capabilities plus `cloud.session`; missing capabilities fail closed. `path` is never a Cloud authorization identifier.

- [ ] **Step 1: Write failing transport/contract tests**

Assert 204 and empty success responses resolve to `null` without changing existing JSON behavior. Test Local and Cloud DTO mapping, including frontmatter metadata and the display/portable path split. Test that Local `id === path`, Cloud `id` is the UUID, and every Cloud GET/PUT URL contains the UUID rather than `path` or `portablePath`. Given the same `portablePath` in both runtimes, assert the Local ref (`notes/A.md`) and Cloud ref (UUID) remain distinct and neither adapter calls the other runtime. Test `openRoute`: Local returns a ref without prefetch; Cloud returns ref + snapshot from one GET. Test `noteRoute(ref)` preserves every existing Local encoded-path case and uses the UUID for Cloud; the legacy string form remains an explicitly Local-only path form so existing callers/tests do not silently become Cloud requests, while a path-only Cloud ref/request throws `note_ref_required`. Test `getVaultRuntime()` throws `vault_runtime_missing` when unconfigured and `src/test/setup.js` installs `createLocalRuntime()` before each existing component test.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `cd webui/frontend && node --test src/lib/vault/*.test.js src/lib/api/client.test.js src/lib/note-url.test.js`
Expected: FAIL because the vault modules do not exist.

- [ ] **Step 3: Implement transport and runtime**

Keep `api/client.js` as the low-level transport; add only empty-response handling. Do not add a global base-URL switch. Runtime configuration is explicit, and Cloud adapters call same-origin `/api/cloud/*` with `credentials: 'same-origin'`. A Cloud 401 invokes the injected `onUnauthorized` once and rethrows; it never constructs or calls the Local adapter.

- [ ] **Step 4: Implement both adapters**

Local `readNote` preserves the current `/api/file` then `/api/file-info` sequence; create/update/list keep their current Local payloads. Local `openRoute` prefixes the route key with `notes/` and does not fetch; Local `createNoteAt` uses the existing explicit-create `POST /api/file?path=…&create=1` path and returns its ref. Cloud `readNote/openRoute` uses one Task 2 GET and builds every `NoteSnapshot.info` field above from the DTO/content. Cloud normal create applies the existing frontend `upsertFrontmatter` before `createNoteAt`; update sends `{ content, baseVersion }` by UUID. `main.js` configures `createLocalRuntime()` before mounting App, and `src/test/setup.js` installs the same explicit Local runtime in its existing async `beforeEach` for every component test. Node tests that exercise runtime-dependent wrappers install it in their own setup; there is no production or test-global silent Local fallback. Add the four new vault modules and their sibling tests to `docs/LIB.md` in this same change, as `AGENTS.md` requires; Task 7 adds only later modules.

- [ ] **Step 5: Run the tests and verify they pass**

Run: `cd webui/frontend && node --test src/lib/vault/*.test.js src/lib/api/client.test.js src/lib/note-url.test.js`
Run: `cd ../.. && npm run test:docs`
Expected: PASS, including all pre-existing Local transport/path cases and the LIB map freshness check.

- [ ] **Step 6: Commit**

Stage only Task 3 files and commit with `feat(cloud): add shared vault runtime adapters` using the required heredoc.

### Task 4: Add the Cloud entry, session gate, auth screens, and account bar

**Files:**
- Create: `webui/frontend/cloud.html`
- Create: `webui/frontend/src/cloud-main.js`
- Create: `webui/frontend/src/components/CloudRoot.svelte`
- Create: `webui/frontend/src/components/CloudRoot.test.js`
- Create: `webui/frontend/src/components/CloudAuthView.svelte`
- Create: `webui/frontend/src/components/CloudAuthView.test.js`
- Create: `webui/frontend/src/components/CloudSessionBar.svelte`
- Create: `webui/frontend/src/components/CloudSessionBar.test.js`
- Create: `webui/frontend/src/lib/cloud/session.js`
- Create: `webui/frontend/src/lib/cloud/session.test.js`
- Modify: `webui/frontend/src/App.svelte` (only the `embedded` layout prop in this task)
- Modify: `webui/frontend/vite.config.js`
- Modify: `webui/frontend/package.json`
- Modify: `webui/frontend/src/lib/strings.js`
- Modify: `docs/LIB.md`

**Interfaces:**
- Consumes: Task 3 `createCloudRuntime({ user, vaultId, capabilities, onUnauthorized })`, the Cloud adapter and existing identity routes.
- Produces non-persisted `cloudSession` state `{ status: 'loading' | 'anonymous' | 'unverified' | 'verified', user }` and `bootstrapCloudSession()`, `bootstrapOwner()`, `login()`, `logout()`, `acceptInvite()`, `verifyEmail()`, `requestVerification()`, `requestRecovery()`, `confirmRecovery()`, and `invite()` in `lib/cloud/session.js`.
- Produces `CloudRoot`, which dynamically imports App only after a verified session and vault capability response. Auth paths are exactly `/login`, `/invite`, `/verify`, `/recovery`, and development-only `/bootstrap`; any other anonymous path shows login while preserving that path in memory as `returnTo`. After login/verification CloudRoot restores `returnTo` without putting it in storage or a token URL. Logout/401/account change uses an injected full-reload function.

- [ ] **Step 1: Write failing session and boot tests**

Cover `/me` 401 -> anonymous, verified -> vault bootstrap, unverified -> auth-only state, login/logout/invite/recovery 204 handling, development bootstrap success/closed refusal, and server `code` -> localized error mapping. Assert no App import and no vault/Local request occurs before verification. Assert a `/notes/<uuid>` deep link is restored from in-memory `returnTo` after login, logout revokes then reloads, and a 401/account change clears session state and reloads rather than mounting Local. Build-level tests assert the production Cloud HTML never renders `/bootstrap`.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `cd webui/frontend && node --test src/lib/cloud/session.test.js && node_modules/.bin/vitest run src/components/CloudRoot.test.js src/components/CloudAuthView.test.js src/components/CloudSessionBar.test.js`
Expected: FAIL because the entry/session components do not exist.

- [ ] **Step 3: Implement the session and auth UI**

Use same-origin JSON requests with explicit credentials and no persisted tokens. `CloudAuthView` provides login, invite acceptance, email verification/request, recovery request/confirm, and localized generic errors. The Vite development entry also provides `/bootstrap` with bootstrap token, email, and password fields; `import.meta.env.PROD` removes that form and its route from the production Cloud UI. An unverified account can reach only these auth surfaces. `CloudSessionBar` shows the visible `Cloud` mode, account email, owner-only Invite action, and Logout; it contains no Local path/Git/terminal actions. Add every string to both locales. Add `lib/cloud/session.js` and its sibling test to `docs/LIB.md` in this same change, as `AGENTS.md` requires.

- [ ] **Step 4: Implement separate Vite entries**

Keep the default Local build input/output (`index.html` -> `dist`) unchanged. In Vite `mode === 'cloud'`, use `cloud.html` -> `dist-cloud`, proxy `/api/cloud` without a path rewrite and with `changeOrigin: true` to `VITE_CLOUD_API_URL`, and rewrite HTML history routes to `cloud.html` only in the Cloud dev server. Add `dev:cloud` and `build:cloud` scripts. The production CSP remains `connect-src 'self'`; no remote origin or asset is introduced. `cloud-main.js` installs the existing tooltips/keyboard/theme CSS but does not register or reuse `/sw.js`.

- [ ] **Step 5: Run focused tests and both builds**

Run: `cd webui/frontend && node --test src/lib/cloud/session.test.js && node_modules/.bin/vitest run src/components/CloudRoot.test.js src/components/CloudAuthView.test.js src/components/CloudSessionBar.test.js`
Run: `cd webui/frontend && npm run build && npm run build:cloud`
Run: `cd ../.. && npm run test:docs`
Expected: tests PASS; Local `dist` contains the existing entry, Cloud `dist-cloud` contains `cloud.html`, neither build changes the other's HTML/CSP contract, and the LIB map freshness check passes.

- [ ] **Step 6: Commit**

Stage only Task 4 files and commit with `feat(cloud): add web session and auth entry` using the required heredoc.

### Task 5: Reuse the existing App/board through capabilities and NoteRef navigation

**Files:**
- Modify: `webui/frontend/src/App.svelte`
- Modify: `webui/frontend/src/App.test.js`
- Modify: `webui/frontend/src/components/NotePage.svelte`
- Modify: `webui/frontend/src/components/NotePage.test.js`
- Modify: `webui/frontend/src/components/NoteBoard.svelte`
- Modify: `webui/frontend/src/components/NoteBoard.test.js`
- Modify: `webui/frontend/src/components/NoteCard.svelte`
- Modify: `webui/frontend/src/components/NoteCard.test.js`
- Modify: `webui/frontend/src/components/Header.svelte`
- Modify: `webui/frontend/src/components/Header.test.js`
- Modify: `webui/frontend/src/components/FirstRunWelcome.svelte`
- Modify: `webui/frontend/src/components/FirstRunWelcome.test.js`
- Modify: `webui/frontend/src/components/CreateNoteModal.svelte`
- Modify: `webui/frontend/src/components/CreateNoteModal.test.js`
- Modify: `webui/frontend/src/lib/dashboard.js`
- Modify: `webui/frontend/src/lib/dashboard.test.js`
- Modify: `webui/frontend/src/lib/sidebar-api.js`
- Modify: `webui/frontend/src/lib/sidebar-api.test.js`
- Modify: `webui/frontend/src/lib/search-results.js`
- Modify: `webui/frontend/src/lib/search-results.test.js`
- Modify: `webui/frontend/src/lib/strings.js`

**Interfaces:**
- Consumes: Task 3 `NoteRef`/runtime and Task 4 verified Cloud entry.
- Produces capability-gated shared App behavior; no new Cloud-specific board/editor implementation.

- [ ] **Step 1: Write failing Cloud workspace tests**

Render App with a verified Cloud runtime and mocked adapter. Assert the board lists refs, create returns and opens a UUID ref, and note dedupe/hydration uses `id`, not display path. Assert Cloud list requests never inherit a persisted Local `sort` or `tag`. Assert tree/search/settings/trash/templates/attachments/map/palette/Git/terminal/native-shell actions are absent with the Task 2 capability set. Assert no `/api/file`, `/api/notes/recent`, `/api/git`, `/api/settings`, `/api/events`, tag/directory-suggestion, or attachment request occurs; only approved `/api/cloud/*` calls are allowed. Retain all existing Local App tests unchanged.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `cd webui/frontend && node_modules/.bin/vitest run src/App.test.js src/components/NotePage.test.js src/components/NoteBoard.test.js src/components/NoteCard.test.js src/components/Header.test.js src/components/FirstRunWelcome.test.js src/components/CreateNoteModal.test.js && node --test src/lib/dashboard.test.js src/lib/search-results.test.js src/lib/sidebar-api.test.js`
Expected: FAIL on the new Cloud cases while the existing Local baseline remains green.

- [ ] **Step 3: Route all shared data through the runtime**

`dashboard.js` calls `listNotes`; `NotePage` calls `openRoute` and passes an optional Cloud `initialSnapshot` to Editor, while Local keeps its current no-prefetch/load sequence. App navigation carries the whole ref and calls `noteRoute(ref)`; Local path-only events remain compatible, Cloud path-only events are rejected. Create/open/recent flows preserve `id` and `portablePath` instead of reconstructing identity from `path`.

- [ ] **Step 4: Gate startup and UI capabilities**

In Cloud, App onMount loads only the note list, routing, locale/theme, and responsive state. It does not start menu-recent fetch, Git/conflict refresh, server preference sync, SSE, template settings, agent review, auto-sync, or local drop/shell handlers. Render Sidebar and each unsupported route only with its capability; unsupported direct URLs show a truthful localized unavailable state. Header search/tag filters, board opened/title sorting, pins/colors/grouping/context actions/drag-drop, template choices, and Local first-run import/sync/folder actions are hidden. Directory/tag suggestion lists are not fetched; the existing free-text category/tags controls remain usable without suggestions. Cloud empty/error states offer only supported note creation/retry and never suggest Local fallback.

- [ ] **Step 5: Fail closed on legacy wrappers**

Move the slice's `sidebar-api.js` operations to the runtime adapter. Local-only exports in shared wrappers call `requireCapability` before any fetch, so an accidental Cloud call rejects locally instead of hitting a Local URL. Search with no `search` capability clears state and performs no request. `sidebar-api.test.js` and every other modified Node test that touches the runtime installs `createLocalRuntime()` in its own setup before asserting the unchanged Local request shapes; add focused Cloud guards proving no transport call occurs without capability.

- [ ] **Step 6: Run focused and Local regression checks**

Run: `cd webui/frontend && node_modules/.bin/vitest run src/App.test.js src/components/NotePage.test.js src/components/NoteBoard.test.js src/components/NoteCard.test.js src/components/Header.test.js src/components/FirstRunWelcome.test.js src/components/CreateNoteModal.test.js && node --test src/lib/dashboard.test.js src/lib/search-results.test.js src/lib/sidebar-api.test.js`
Run: `cd webui/frontend && npm run check`
Expected: new Cloud tests and all existing Local tests/checks PASS.

- [ ] **Step 7: Commit**

Stage only Task 5 files and commit with `feat(cloud): reuse app shell through vault capabilities` using the required heredoc.

### Task 6: Move Editor load/save to the vault contract and add explicit Cloud conflict handling

**Files:**
- Modify: `webui/frontend/src/App.svelte`
- Modify: `webui/frontend/src/App.test.js`
- Modify: `webui/frontend/src/components/Editor.svelte`
- Modify: `webui/frontend/src/components/Editor.test.js`
- Modify: `webui/frontend/src/components/RichEditor.svelte`
- Modify: `webui/frontend/src/components/RichEditor.test.js`
- Modify: `webui/frontend/src/components/RichEditor.image.test.js`
- Modify: `webui/frontend/src/components/NoteFooter.svelte`
- Modify: `webui/frontend/src/components/NoteFooter.test.js`
- Modify: `webui/frontend/src/components/EditorHeader.svelte`
- Modify: `webui/frontend/src/components/NotePage.svelte`
- Modify: `webui/frontend/src/components/NotePage.test.js`
- Modify: `webui/frontend/src/lib/editor-api.js`
- Modify: `webui/frontend/src/lib/editor-api.test.js`
- Modify: `webui/frontend/src/lib/tabs.test.js`
- Modify: `webui/frontend/src/lib/note-export.js`
- Modify: `webui/frontend/src/lib/note-export.test.js`
- Modify: `webui/frontend/src/lib/print.js`
- Modify: `webui/frontend/src/lib/print.test.js`
- Modify: `webui/frontend/src/lib/editor-load-lifecycle.js`
- Modify: `webui/frontend/src/lib/editor-load-lifecycle.test.js`
- Modify: `webui/frontend/src/lib/editor-save-writer.js`
- Modify: `webui/frontend/src/lib/editor-save-writer.test.js`
- Modify: `webui/frontend/src/lib/editor-save-lifecycle.js`
- Modify: `webui/frontend/src/lib/editor-save-lifecycle.test.js`
- Modify: `webui/frontend/src/lib/attachments.js`
- Modify: `webui/frontend/src/lib/attachments.test.js`
- Modify: `webui/frontend/src/lib/local-file-open.js`
- Modify: `webui/frontend/src/lib/local-file-open.test.js`
- Create: `webui/frontend/src/components/CloudNoteConflictModal.svelte`
- Create: `webui/frontend/src/components/CloudNoteConflictModal.test.js`
- Create: `webui/frontend/src/lib/vault/conflict.js`
- Create: `webui/frontend/src/lib/vault/conflict.test.js`
- Modify: `webui/frontend/src/lib/strings.js`
- Modify: `docs/LIB.md`

**Interfaces:**
- Consumes: Task 3 `readNote/createNoteAt/updateNote` and Task 5 capability runtime. `Editor` accepts `export let initialSnapshot = null`; Task 5 supplies it only from Cloud `openRoute`, and the first load adopts it once before returning to ordinary `readNote(ref)` loads. Local always passes null.
- Produces ref-based wrappers `loadFileContent(ref)`, `loadFileInfo(ref)`, `saveFileContent(ref, rawContent, baseVersion)`, `saveFileMetadata(ref, payload)`, and `saveFileContentOnLeave(ref, rawContent, baseVersion)`.
- Updates controller hooks to `createLoadLifecycle` deps `readNote(noteRef)` and `createSaveWriter` deps `write(noteRef, text)`, `markFileSaved(noteRef, saved)`, and `loadFileContent(noteRef)`. Display/equality state may continue to compare `noteRef.path`; transport always receives the whole ref. `saveFileMetadata` maps Local `payload.base_version` to Cloud `baseVersion`, and leave-save calls `updateNote(ref, { content, baseVersion, keepalive: true })`.
- Produces `copyPathCandidates(portablePath, limit = 100)`: `Name (conflict copy).md`, then `Name (conflict copy 2).md` through 100, preserving folder and extension.
- Preserves the Task 5 route fix: `NotePage` swaps `currentFile`/`initialSnapshot` only after the latest successful open, keeps `openSeq`, intentionally unmounts on an empty path, and keeps the previous Editor plus a banner on route error. Save-as-copy navigation carries the new whole ref through the existing `navigate` event. `App` gates `syncBoardPins` with `localMode`; Editor gates every bridge/raw Local call by mode and capability, including the module-level `loadAgentCommand()` when `monosTerminal` exists, `refreshGitState`, pin/note-refresh subscriptions, tags/categories/folders, locks, export, trash, terminal and agent paths.

- [ ] **Step 1: Write failing editor contract tests**

Assert Cloud open performs one `readNote` and no backlinks/connections/Git/lock requests; Local open keeps its existing request order, conflict behavior, and file-info shape, including leaving `metadata.pinned` absent when Local omitted it. Assert content, metadata, and leave saves pass the ref's UUID and `baseVersion`; an empty Cloud base version fails client-side with `base_version_required` and sends nothing. Assert attachment/local-file actions are absent and their wrappers reject before fetch without the capability. Assert wiki resolve/suggest/open/create-linked-note controls make no `/api/notes/suggest` or `/api/notes/resolve-link` request without `links.resolve`, and tag/category suggestions make no Local request. Use a raw-HTML/script-like Markdown fixture and prove it keeps the existing source-mode/sanitized rendering path, with no new note-derived HTML sink and no CSP change. Keep every existing Local editor lifecycle/writer test green. Restore a rendered Cloud `NotePage` + real Editor case: `openRoute` performs one `readNote`, Editor adopts `initialSnapshot` once without a second read, and no Local request occurs even with `monosTerminal` installed. Retain the Local A→B same-Editor save-gate test and add the corresponding Cloud route-error/stale-answer cases. Gate `syncBoardPins` before Cloud mounts. Test `editor-api.js` directly: null/undefined/empty Cloud base versions fail with `base_version_required` before fetch; whitespace-only and truthy non-string values are not silently rewritten by the client and remain subject to the server's UUID/version validation. Local request order, payload shape, tab normalization and omitted `metadata.pinned` stay unchanged. An unconfigured runtime always throws `vault_runtime_missing` before transport, including for a Local-looking string ref; tests that mean Local install `createLocalRuntime()` explicitly. Editor-related Local raw wrappers fail closed themselves, not only at call sites: categories use `tags.list`, backlinks/mentions/wiki operations use `links.resolve`, neighbors use `map`, and export/print fetch or window-open wrappers require Local mode plus `export` before any external effect.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `cd webui/frontend && node --test src/lib/editor-api.test.js src/lib/tabs.test.js src/lib/note-export.test.js src/lib/print.test.js src/lib/editor-load-lifecycle.test.js src/lib/editor-save-writer.test.js src/lib/editor-save-lifecycle.test.js src/lib/vault/conflict.test.js src/lib/attachments.test.js src/lib/local-file-open.test.js && node_modules/.bin/vitest run src/App.test.js src/components/NotePage.test.js src/components/Editor.test.js src/components/CloudNoteConflictModal.test.js src/components/NoteFooter.test.js src/components/RichEditor.test.js src/components/RichEditor.image.test.js`
Expected: FAIL on the new Cloud cases.

- [ ] **Step 3: Implement ref-based load and save**

Wire Editor's load lifecycle to one `readNote(ref)` snapshot and adopt `content`, `version`, and `info` together. Optional backlinks/connections/conflict/lock data load only with their capabilities. Route content and frontmatter metadata saves through `updateNote`; Cloud never sends an unversioned overwrite. Preserve the existing 60KiB keepalive limit and before-unload warning, now using UUID + baseVersion and same-origin credentials.

- [ ] **Step 4: Write failing stale-write UI tests**

Simulate `409 note_changed`. Assert Editor fetches the latest snapshot, opens `CloudNoteConflictModal`, marks the note conflicted, and performs no automatic merge, retry, or autosave while the modal is open. Test each explicit action: reload adopts latest only after confirmation; save-as-copy tries `copyPathCandidates` on `note_exists`, creates a new UUID without changing the original, and opens the copy; manual merge shows latest read-only beside an editable merged text and updates the original only on explicit submit with `baseVersion = latest.version`. A second 409 refreshes latest and leaves the modal open. A failed latest fetch keeps the local dirty text and shows a localized error.

- [ ] **Step 5: Implement the conflict boundary**

Keep Local's existing `saveOrCombine` path unchanged. In Cloud, catch `note_changed` before that Local merge branch, suspend the save lifecycle, and open the modal. `conflict.js` contains only pure copy-path/conflict-state helpers; add the module and its sibling test to `docs/LIB.md` in the same change. The modal uses the existing kit `Modal`/`Portal`, theme tokens, keyboard focus, and both locales. No conflict marker text is silently written to canonical Cloud Markdown.

- [ ] **Step 6: Gate the remaining editor chrome**

Filter EditorHeader/NoteFooter/RichEditor actions by capability. This slice retains text formatting, external web links, wiki-link source formatting, core title/tags/category frontmatter editing without suggestion fetches, outline/text-only behavior, and the truthful save line. Wiki resolve/suggest/open/create-linked-note controls require `links.resolve` and are hidden in this slice. Attachments, local-file opening, locks, properties, history, export/print, color, trash, terminal/agent, and Git actions are hidden and their raw-fetch/window-open wrappers also fail closed before any external effect; call-site guards do not substitute for wrapper guards.

- [ ] **Step 7: Run editor and frontend regression checks**

Run: `cd webui/frontend && node --test src/lib/editor-api.test.js src/lib/tabs.test.js src/lib/note-export.test.js src/lib/print.test.js src/lib/editor-load-lifecycle.test.js src/lib/editor-save-writer.test.js src/lib/editor-save-lifecycle.test.js src/lib/vault/conflict.test.js src/lib/attachments.test.js src/lib/local-file-open.test.js && node_modules/.bin/vitest run src/App.test.js src/components/NotePage.test.js src/components/Editor.test.js src/components/CloudNoteConflictModal.test.js src/components/NoteFooter.test.js src/components/RichEditor.test.js src/components/RichEditor.image.test.js`
Run: `cd webui/frontend && npm test && npm run check`
Run: `cd webui/frontend && npm run build && npm run build:cloud`
Run: `npm run test:docs` from the repository root.
Expected: all PASS, including the unchanged Local suite, both builds, and the LIB/docs freshness gate.

- [ ] **Step 8: Commit**

Stage only Task 6 files and commit with `fix(cloud): refuse stale note writes explicitly` using the required heredoc. If the implementation needs any file outside this list (including `vault/cloud-adapter.js` or `vault/contract.js`), stop and request a controller amendment rather than expanding scope silently. Do not stage or delete generated `webui/frontend/dist-cloud/`.

### Task 7: Add the full-stack dev stand, browser acceptance, CI, and honest documentation

**Files:**
- Create: `scripts/cloud-dev.mjs`
- Create: `scripts/cloud-dev.test.mjs`
- Create: `cloud/api/support/dev-outbox-server.js`
- Create: `cloud/api/support/dev-outbox-server.test.js`
- Create: `webui/frontend/playwright.cloud.config.js`
- Modify: `webui/frontend/playwright.config.js`
- Create: `webui/frontend/e2e/cloud-vertical-slice.spec.js`
- Create: `webui/frontend/e2e/cloud-auth-and-conflict.spec.js`
- Modify: `package.json`
- Modify: `webui/frontend/package.json`
- Modify: `.gitignore`
- Modify: `.github/workflows/ci.yml`
- Modify: `webui/frontend/vite.config.js`
- Modify: `webui/frontend/src/lib/cloud/session.test.js`
- Modify: `webui/frontend/src/components/Header.svelte`
- Modify: `webui/frontend/src/components/Header.test.js`
- Modify: `webui/frontend/src/components/Editor.svelte`
- Modify: `webui/frontend/src/components/Editor.test.js`
- Modify: `cloud/api/README.md`
- Modify: `docs/CLOUD-API.md`
- Modify: `docs/architecture.md`
- Modify: `docs/LIB.md`
- Modify: `PRODUCT.md`
- Modify: `docs/superpowers/specs/2026-12-19-local-cloud-pwa-design.md` (delivery-link/note only)

**Interfaces:**
- Consumes: all previous tasks.
- Produces root `npm run dev:cloud`, frontend `test:e2e:cloud`, and a loopback-only manual stand with defaults web `http://localhost:5174`, API `http://127.0.0.1:8001`, and dev outbox `http://127.0.0.1:8002`.
- Produces a deterministic Cloud artifact boundary: `dist-cloud/` is ignored like `dist/`; the Vite Cloud fallback proxy targets `http://127.0.0.1:8001`, not Task 4's temporary `8100`; Cloud output contains shared fonts/icons but no `manifest.webmanifest` or `sw.js`, while Local `dist` keeps its existing PWA files byte-for-byte.

- [ ] **Step 1: Write failing dev-stand security tests**

In `support/dev-outbox-server.test.js`, assert the outbox server binds only `127.0.0.1`, exposes messages only from its explicit development outbox instance, and is never imported/mounted by the production CLI or `createApp`. Assert invite/verification/recovery/session codes never appear in normal API responses or logs; the separately generated bootstrap token appears only in the explicit development setup output. In `scripts/cloud-dev.test.mjs`, spawn the real parent script and assert invalid port/origin configuration fails before any listener and SIGINT/SIGTERM cleanup releases API, outbox, and Vite children.

In `webui/frontend/src/lib/cloud/session.test.js`, assert the Cloud fallback proxy target is `http://127.0.0.1:8001` while Local proxy/build behavior is unchanged. Exercise the Cloud-only artifact cleanup against a temporary output directory: `sw.js` and `manifest.webmanifest` are removed, every other `public/` file survives, and the Local configuration has no such cleanup. Add a real build-output assertion to the final gate rather than relying only on source-text matching.

Pin the parent contract in `scripts/cloud-dev.test.mjs`: the exact environment names and defaults below, distinct valid ports, the two exact loopback origins, validation before any listener, startup order API → outbox → Vite, readiness of all three, partial-startup cleanup, idempotent SIGINT/SIGTERM cleanup, and unexpected-child-exit cleanup. Pin the outbox HTTP surface to `GET /health` and `GET /messages` with optional exact `purpose`/`email` filters, an explicit-instance snapshot, and no mutation routes or other listeners.

Acceptance exposed two earlier-frontend regressions that also need component RED before their production fixes. In `Header.test.js`, render the real Cloud combination `showSearch: false` + `newNoteInHeader: true`: the note button is visible and dispatches `newNote`, search/quick-note/folder stay absent, and no fetch occurs. In `Editor.test.js`, drive the actual original → copy `currentFile` transition with a deferred copy read: copy POST/GET and content adoption occur, no additional PUT targets the original, the modal stays closed, a late source 409 cannot reopen it, and route failure restores the explicit conflict without writing the source.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `cd cloud/api && node --test support/dev-outbox-server.test.js`
Run: `cd ../.. && node --test scripts/cloud-dev.test.mjs`
Run: `cd webui/frontend && node --test src/lib/cloud/session.test.js`
Run: `cd webui/frontend && node_modules/.bin/vitest run src/components/Header.test.js src/components/Editor.test.js`
Expected: FAIL because the dev-only server and parent script do not exist, the deterministic proxy/artifact boundary is not implemented, and the two acceptance-discovered component regressions are present.

- [ ] **Step 3: Implement the manual full-stack stand**

`cloud-dev.mjs` composes the explicit memory auth/vault/object/rate-limit adapters and outbox through `startServer`, starts Vite in Cloud mode, and supplies a validated bootstrap token through the environment or prints a generated one once for local setup. It sets `CLOUD_ALLOWED_ORIGINS` to exactly `http://localhost:5174,http://127.0.0.1:5174` by default and passes `VITE_CLOUD_API_URL=http://127.0.0.1:8001` to the proxy. The separate support-only outbox HTTP server lets the developer read invite/verification/recovery codes without putting them in logs. It is not part of the shipped app or production composition. The script forwards signals and stops every child/listener.

The parent-owned configuration contract is explicit: `CLOUD_WEB_PORT=5174`, `CLOUD_PORT=8001`, `CLOUD_OUTBOX_PORT=8002`, optional `CLOUD_ALLOWED_ORIGINS`, and optional `CLOUD_BOOTSTRAP_TOKEN`. Ports must be distinct integers from 1 through 65535. The default origins are exactly `http://localhost:<webPort>,http://127.0.0.1:<webPort>` in that order; an override must name those same two canonical loopback origins for the selected web port, with no credentials, path, query, fragment, wildcard, or trailing slash. Validate everything before opening any listener, pass the exact branded object returned by `loadConfig(env)` unchanged to `startServer`, bind API/outbox only to `127.0.0.1`, and start Vite with host `localhost` and `strictPort`.

Startup order is API → outbox → both health checks → Vite → web readiness. Print a single `MONOS_CLOUD_DEV_READY` line with the three URLs only after all three answer. Any partial-startup failure cleans what already opened. Spawn Vite directly with Node rather than through npm so there is no unowned grandchild. SIGINT/SIGTERM cleanup is idempotent, awaits API/outbox/Vite shutdown with a bounded wait and kill escalation, and a second signal does not start a second cleanup. Unexpected child exit cleans the remaining listeners and exits nonzero. Never kill an unknown or pre-existing process; an occupied port fails the new stand instead.

If no bootstrap token is supplied, generate one cryptographically random token once and print it only in the explicit development setup output. Playwright supplies a known test-only token through the environment and uses fixed example.test credentials; reports and final responses redact tokens and outbox codes. The support-only outbox server exposes only `GET /health` and `GET /messages` (optional exact `purpose` and `email` filters), returning a snapshot `{ messages }` from the explicit `createOutboxMailer()` instance. It has no mutation/reset routes, reads no other adapter, binds only `127.0.0.1`, and has an idempotent `stop()` that closes keep-alive connections.

In `vite.config.js`, change the Cloud fallback proxy target from Task 4's temporary `8100` to `8001` and add a Cloud-build-only boundary for the Local PWA files Vite copies from `public/`: the Cloud artifact must not contain `sw.js` or `manifest.webmanifest`, while shared fonts/icons and the entire Local build remain unchanged. Implement this in the build configuration, not by deleting source `public/` files or manually cleaning generated directories. Add `webui/frontend/dist-cloud/` to `.gitignore` beside the existing `dist/` rule.

- [ ] **Step 4: Write the browser acceptance scenarios**

In `cloud-vertical-slice.spec.js`, bootstrap/login, create a note from the existing UI, see it on the board, open the existing editor, edit and save, reload, and prove the same Markdown/version returned by the Cloud API. Exercise a deep link, logout/login, 401 return to auth, and a 390px phone viewport. Intercept requests and fail on every Local API/Electron bridge attempt. In `cloud-auth-and-conflict.spec.js`, use the dev outbox for invite -> unverified denial -> verification, then prove reload, save-as-copy, and manual merge after a stale save; account switching never shows the previous account's notes. Run serially with `workers: 1` and `retries: 0`. Each spec file is a separate Playwright invocation with a fresh parent stand; tests within one file share that stand, so one-shot bootstrap state and the five-hit auth-route budget cannot leak between files. The frontend `test:e2e:cloud` script runs the two invocations sequentially. `playwright.cloud.config.js` includes only these two Cloud specs, starts the root parent with `reuseExistingServer: false`, and hands the known test token to both the parent and specs. Add exact exclusions for these two files to the existing `playwright.config.js`, so the Local and desktop-build suites never discover them; the release config's existing narrow `testMatch` needs no change.

Before rerunning acceptance, fix the two exposed earlier-frontend regressions without narrowing their scenarios. In `Header.svelte` only, decouple the creation controls from the outer `showSearch` guard while preserving the existing inner search/capability guards and Local layout: Cloud with `showSearch: false` and `newNoteInHeader: true` shows note creation but no search, quick-note, or folder control. Do not add a `search` capability or change `App.svelte`/API routes.

In `Editor.svelte` only, make save-as-copy a resolved-source transition rather than clearing the conflict before navigation. Cancel/source-suspend autosave, metadata, previous-note, destroy, and page-hide writes for the original throughout the handoff; the copy's successful POST and subsequent GET/adoption are the only original→copy writes/reads, and no PUT targets the original. Clear the transition and modal only when the copy snapshot is adopted, suppress a late source `note_changed`, and restore the explicit dirty conflict on route failure. Never automatically retry/update the original and do not change NotePage, save-lifecycle, save-writer, or adapters. Local save behavior and the existing whole-ref navigate event remain unchanged.

- [ ] **Step 5: Run the browser acceptance and verify it passes**

Run: `cd webui/frontend && npm run test:e2e:cloud`
Expected: all Cloud scenarios PASS on the real Vite + HTTP composition, not only mocked components.

- [ ] **Step 6: Wire CI and documentation**

Add root `build:cloud` as a delegation to the frontend script, and extend root `check:cloud` to run `node --check scripts/cloud-dev.mjs` before the existing Cloud API check so the parent is not orphaned. Add `cloud/api` `npm ci` to both CI jobs and `cloud/api/package-lock.json` to setup-node's `cache-dependency-path`. Add `npm run check:cloud` and `npm run test:cloud` to the check job, `npm run build:cloud` plus real Cloud/Local artifact-boundary assertions, and frontend `test:e2e:cloud` to the E2E job after the existing Local suite; current workflows do not run the existing Cloud suite, so this is required rather than optional. Extend root `test:cloud` to run `node --test scripts/cloud-dev.test.mjs` before `npm --prefix cloud/api test`, so the parent stand cleanup test is included rather than orphaned. Update `docs/CLOUD-API.md` with the five new routes/DTOs/errors and remove the statement that notes do not exist. `docs/architecture.md` records the two entries, same-origin session boundary, NoteRef identity split, capability set, allowed pure presentation imports, object-first write protocol, deterministic loopback URLs, and the ignored Cloud artifact/no-PWA boundary. `docs/LIB.md` lists every new frontend module/test. `PRODUCT.md` says only that a loopback Cloud web vertical slice exists in development and explicitly lists PWA/offline/desktop Cloud/full parity/transfer/production providers as not shipped. Link this plan from the spec's delivery note without changing its approved boundaries.

- [ ] **Step 7: Run every affected repository gate**

Run from `webui/frontend`: `node_modules/.bin/vitest run src/components/Header.test.js src/components/Editor.test.js`.
Run from `webui/frontend`: `node --test src/lib/cloud/session.test.js`, `npm test`, `npm run check`, `npm run build`, `npm run build:cloud`, and `npm run test:e2e:cloud`.
Run from `webui/backend`: `npm test` and `node --check index.js search.js database.js`.
Run from the root: `npm run test:cloud`, `npm run check:cloud`, `npm run test:electron`, `npm run test:docs`, `npm run test:release`, `npm run check:deps`, and `git diff --check`.
From the repository root, assert `test ! -e webui/frontend/dist-cloud/sw.js` and `test ! -e webui/frontend/dist-cloud/manifest.webmanifest`. Prove every other public root file survives byte-for-byte with `for f in apple-touch-icon.png icon-192.png icon-512.png icon-maskable-512.png icon.svg; do cmp "webui/frontend/public/$f" "webui/frontend/dist-cloud/$f"; done`, and prove shared fonts with `diff -qr webui/frontend/public/fonts webui/frontend/dist-cloud/fonts`. Prove Local PWA preservation with `cmp webui/frontend/public/sw.js webui/frontend/dist/sw.js` and `cmp webui/frontend/public/manifest.webmanifest webui/frontend/dist/manifest.webmanifest`. Confirm `git status --short` no longer reports generated `dist-cloud/` after the ignore rule.
Run the existing Local Playwright smoke suite and the pinned house-style check from `AGENTS.md`; inspect both `ci` and `House style` rather than assuming one covers the other.
Expected: every affected check and artifact assertion PASS; any failure is fixed before commit.

- [ ] **Step 8: Commit the verified vertical slice**

Stage only Task 7 files and commit with `docs(cloud): verify web vertical slice` using the required heredoc. Do not push or merge without a separate user request.

## Acceptance Evidence Required at Completion

- [ ] **Real web flow:** the Playwright run proves login -> existing board -> existing editor -> create/update -> reload -> same Cloud Markdown/version, at desktop and phone widths.
- [ ] **Independent stores:** Local tests/build/E2E remain green; the same portable name in Local and Cloud produces distinct refs with no cross-adapter call or synchronization; Cloud request logs contain no Local API or Electron bridge call, and no code path falls back to Local on 401/network failure.
- [ ] **Tenancy:** Task 2 two-user/unverified/direct-UUID tests pass for list/read/create/update and object access.
- [ ] **Portable canonical data:** presenter/service tests prove Markdown/frontmatter/wiki/relative references survive, metadata is derived, object-before-pointer failure cases leave the old version readable, and note-derived HTML keeps its sanitized/source-mode path under the unchanged CSP.
- [ ] **Concurrency:** racing repository updates have one winner; browser tests prove 409 offers only explicit reload/save-as-copy/manual merge and never auto-overwrites.
- [ ] **Session hygiene:** deep links survive login; logout/401/account change revoke/reload; no token is persisted and no previous account's notes appear.
- [ ] **Capability truth:** unsupported Local-only screens/actions are absent or truthfully unavailable; no dead control issues a request.
- [ ] **Localization/accessibility:** both locale key sets and component coverage tests pass; auth/conflict dialogs pass keyboard/focus checks and use theme tokens.
- [ ] **Operations honesty:** memory/outbox adapters are loopback development-only and refused in production; CI runs Cloud checks; `PRODUCT.md` and `docs/CLOUD-API.md` match the actual shipped slice.

## Self-Review

- [x] Spec sections 2, 6, 8.1–8.2, 9.1–9.3, 12, and the note-CRUD portion of Slice 1 map to Tasks 1–6; the early client vertical slice is explicitly recorded as a delivery-order change.
- [x] Every task has exact files, consumed/produced interfaces, a failing-test step, implementation, verification, and a commit; no step says only “handle edge cases.”
- [x] `NoteRef`, DTO field names, capability names, route paths, `baseVersion`/`currentVersion`, and adapter method names are consistent across all tasks.
- [x] All five Review Focus items have owning tests in the named tasks.
- [x] The plan does not claim tree/search/full parity, PWA/offline, desktop Cloud, export/import, production providers, or offline editing; those remain below.

## Later Plans — Not Delivered Here

| Next plan | Scope |
| --- | --- |
| Cloud portable parity | Tree, search, folders/tags, rename/move with wiki relinking, delete/trash/restore, attachments, templates, saved searches, locks, version history, and their shared UI capabilities |
| Explicit Local ↔ Cloud transfer | Versioned ZIP manifest, preview/collision report, attachments, optional declared history; no sync relationship |
| Installable PWA and desktop Cloud | Manifest/icons/service worker, user-namespaced read-only replica and quota reporting; a separately approved same-origin desktop session design |
| Production Cloud deployment | PostgreSQL, S3-compatible objects, real mailer/rate-limit store, HTTPS/hosting, quotas, retention/deletion, backup/restore, monitoring, and migration/runbooks |
| Offline Cloud editing | A new design for identities, outbox, conflicts, and deletion semantics; explicitly not smuggled into the read-only replica plan |

## Final Review Fix Wave 1 — restore conflict when the copy route fails

**Review BASE:** `1d2aa180a84c7205f076b2a866c95caeb2b586de`

**Review report:** `.superpowers/sdd/2026-12-19-cloud-web-vertical-slice/final-review-1d2aa18.md`

The final whole-branch review found one Important edge: Cloud save-as-copy POSTs the copy and dispatches navigation, but the copy GET happens in `NotePage.openRoute`. If that GET fails, NotePage intentionally keeps the previous `currentFile`; the Editor never sees the copy and can leave `cloudCopyHandoff` set with the modal closed and every original-targeting write suspended. The person can type into an editable-looking surface whose new edits do not save.

**Authorized files for this fix wave only:**
- Modify: `webui/frontend/src/components/NotePage.svelte`
- Modify: `webui/frontend/src/components/NotePage.test.js`
- Modify: `webui/frontend/src/components/Editor.svelte`
- Modify: `webui/frontend/src/components/Editor.test.js`

No other production or test file may change. The eight Minor review findings are explicitly deferred by the controller and are not scope for this wave.

- [ ] **Step 1: Add the real-composition RED regression.** In `NotePage.test.js`, render NotePage with the real Editor and the established RichEditor stub. Drive a genuine Cloud 409 → save-as-copy → `component.$set({ path: COPY_UUID })` flow where the copy GET fails inside `openRoute` before NotePage swaps `currentFile`. Assert the explicit dirty conflict modal returns, the dirty local text and latest server text remain available, no PUT targets the original, and an explicit conflict action remains usable. Retain the existing successful deferred-copy-read, late-source-409, Editor-level route-failure, and Local A→B tests unchanged in behavior.
- [ ] **Step 2: Run the focused tests and verify the new case fails.** Run `cd webui/frontend && node_modules/.bin/vitest run src/components/NotePage.test.js src/components/Editor.test.js`. Capture the new real-composition failure before editing production code.
- [ ] **Step 3: Carry the route failure across the existing component boundary.** NotePage must pass its route error and requested route key to the still-mounted Editor. Editor restores the explicit dirty conflict only when that key matches the active handoff copy identity. A normal pending copy GET must not restore early: no timer, arbitrary delay, or deferred guess is allowed. Clear the handoff when restoring so the modal, rather than a hidden marker, owns the suspended-write state. Never PUT/retry the original automatically; preserve the whole-ref navigate event, successful copy adoption, late-source-409 suppression, route-error banner, openSeq stale-answer protection, and every Local path.
- [ ] **Step 4: Run focused GREEN and affected gates.** Run the focused NotePage/Editor Vitest files, full frontend `npm test`, `npm run check`, `npm run build`, `npm run build:cloud`, and `npm run test:e2e:cloud`. Run root `npm run test:docs`, the real Local Playwright suite because NotePage/Editor are shared, the pinned house-style check, artifact assertions, `git diff --check`, and Node 22 Cloud repeats where affected. Reports must include actual counts and must not expose tokens or outbox codes.
- [ ] **Step 5: Commit only the authorized fix files.** Use subject `fix(cloud): restore conflict when copy route fails` and the required Mistral Vibe heredoc. Stop with NEEDS_CONTEXT rather than touching an unlisted file. One scoped independent re-review follows; there is no second fix wave.
