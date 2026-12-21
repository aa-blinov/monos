# Monos: независимые Local/Cloud и PWA

- **Status:** approved by the user on 2026-12-19; implementation is split into vertical-slice plans.
- **Date:** 2026-12-19
- **Scope:** a second, account-based Cloud variation of Monos in the same repository, installable PWA and desktop Cloud clients, and an explicit boundary with the existing local application.
- **First implementation plan:** `docs/superpowers/plans/2026-12-19-cloud-identity-foundation.md`.

## 1. Intent

The person wants to keep the existing local Monos application and add a web service with personal accounts. The browser client should be installable as a PWA and feel like a focused application rather than a documentation site. The desktop application can use the same Cloud client while retaining Local as its default mode.

The product has two independent data worlds:

- **Local** is the existing Electron application and its Markdown folder.
- **Cloud** is a separate account-owned vault served by a new web backend.

There is no automatic synchronization between Local and Cloud. A person moves data in one direction by an explicit export/import operation. The same client code should be reused where it is honest to do so, but a mode switch must never silently merge, replace, or synchronize vaults.

For the first Cloud release, creating and changing data requires a connection to the Cloud API. Offline mode provides the application shell and an explicitly read-only replica of Cloud data, including version history.

## 2. Agreed boundaries

These boundaries were confirmed in the product conversation and are not open implementation details:

1. Local and Cloud have independent identities and independent storage.
2. Equal note names or equal Markdown text do not make notes the same object.
3. Local → Cloud and Cloud → Local transfers are explicit export/import operations, not a sync relationship.
4. Import creates copies; it does not create a persistent link to the source vault.
5. Cloud writes are online in the first release.
6. Cloud offline mode is read-only and visibly labelled as such.
7. The existing local application remains available and keeps its current local-first behavior.
8. Cloud aims for almost full feature parity, excluding only explicitly Local-only capabilities.
9. Cloud PWA and desktop Cloud clients are both in the first release.
10. Cloud v1 includes server-side note-version history and a full read-only offline replica, subject to honest browser-quota reporting.

## 3. Goals

- Add invite-only registration, email verification, login, logout, recovery, and per-user Cloud data isolation.
- Provide one personal Cloud vault per user in the first release.
- Keep notes portable as Markdown, including frontmatter, wiki links, and attachments.
- Provide almost full parity for portable vault features; exclude only capabilities that inherently belong to the local shell or local machine.
- Reuse the existing design system, editor, board, search, themes, and English/Russian strings where practical.
- Deliver Cloud in both the installable PWA and the desktop client in the first release.
- Make the PWA responsive, keyboard-accessible, and comfortable on touch screens.
- Provide an offline application shell and a complete read-only replica when browser storage permits it, with visible partial-state reporting otherwise.
- Provide server-side note-version history and read-only access to downloaded history offline.
- Provide explicit, predictable ZIP export/import in both directions using the new versioned transfer format.
- Keep the existing Local test suite and release path working while Cloud is introduced.
- Document the new product boundary in `PRODUCT.md` and the architecture documents when implementation begins.

## 4. Non-goals for the first Cloud release

- Automatic Local ↔ Cloud synchronization.
- Offline Cloud create, edit, delete, move, or import operations.
- A background outbox or conflict-resolution engine for offline Cloud edits.
- Shared/team vaults, comments, real-time collaboration, and public note sharing.
- A terminal, node-pty, arbitrary shell commands, Finder integration, native macOS menus, arbitrary local-file opening, or desktop window controls in the PWA.
- Local Git synchronization, Local GitHub credentials, LAN access, local MCP, local agent review, and publishing to a local filesystem folder.
- Turning the existing local Express backend into a multi-user Internet service.
- Migrating the existing Electron data layout or changing Local note paths.
- Billing, subscriptions, analytics, advertising, and third-party trackers.
- Native iOS/Android application binaries; the first mobile target is the installable PWA.
- Importing legacy manifest-less ZIP files directly into Cloud; old Local backups remain readable by Local, and a converter can be designed separately if needed.

## 5. Anti-goals

- Silently falling back from Cloud to Local when authentication or the network fails.
- Presenting a cached Cloud note as editable when its change cannot be saved.
- Claiming that a complete offline replica exists when quota failures or evictions left data out.
- Sharing IndexedDB, Cache Storage, or service-worker data between different accounts on one browser.
- Copying the whole frontend and backend into two permanently divergent products.
- Weakening Local path checks, HTML sanitization, or the rule that the terminal never gets an HTTP route.
- Treating a database row as the only copy of a Cloud note if the product still promises portable Markdown storage.
- Saving expiring signed attachment URLs into canonical Markdown or export manifests.
- Silently overwriting a newer note when an update's base version is stale.

## 6. Current code constraints

The current repository has a working local web stack, but it is not yet a multi-runtime client:

- `electron/main.cjs` starts the local Express backend and opens the built Svelte frontend.
- `webui/backend/` owns the local Markdown folder, SQLite index, Git operations, attachments, and LAN access. Its configuration is process-global and centered on `NOTES_DIR`.
- `webui/frontend/src/` contains the Svelte application. Many features call `/api/*` directly; `lib/api/client.js` is a transport helper, not yet a complete vault abstraction.
- Electron capabilities are exposed through bridges including `window.monosMenu`, `window.monosTerminal`, and `window.monosWindow`. These cannot be assumed to exist in a browser.
- `webui/frontend/src/lib/backup.js` and `webui/backend/routes/backup.js` already implement ZIP backup/import for the local vault, including path checks, size budgets, collision handling, and attachment relinking.
- Local wiki links are name/path-based, and Local rename has vault-wide relink behavior in `link-rename.js`. Cloud parity must include this behavior rather than silently dropping it.
- The current product record says there are no accounts and that Markdown files are the product. Cloud requires an explicit product-document update; it must not quietly contradict that record.

An implementation plan therefore starts with an inventory of direct API calls and Electron bridges. It must not begin by pointing the existing frontend at a new URL and calling the result compatible.

## 7. Approaches considered

| Approach | Benefit | Cost | Decision |
| --- | --- | --- | --- |
| Separate Cloud service with a shared client and storage adapters | Local remains isolated; Cloud security and deployment can evolve independently; UI and Markdown logic can be shared | Requires a deliberate frontend refactor and a second deployed service | **Chosen** |
| Add accounts and multi-user mode to the existing `webui/backend` | Reuses more current code initially | Mixes Internet authorization with local filesystem, LAN, Git, and Electron assumptions; high regression and security risk | Rejected |
| Local-first PWA with offline editing and synchronization from the start | Best offline editing experience | Requires sync identities, outbox, conflict resolution, deletion semantics, and cross-device testing before the first useful release | Deferred as a separate design |

The chosen approach is not two completely unrelated products. It is one repository with a preserved Local runtime, a new Cloud runtime, and shared product modules extracted incrementally.

## 8. Proposed repository and runtime shape

The existing directories stay in place initially; no big-bang directory move is part of this design.

```text
electron/                   existing Local shell and desktop Cloud host
webui/backend/              existing Local API and filesystem/index owner
webui/frontend/             shared client source; Local and Cloud entries
cloud/api/                  new account-based Cloud service, tests, and migrations
cloud/config/               deployment configuration after providers are chosen
docs/                       product, API, architecture, and release documentation
```

The frontend gets separate Local and Cloud build/entry configuration while retaining one source tree. A runtime session explicitly describes the selected vault and its capabilities. The PWA starts in Cloud mode and requires authentication; the desktop application starts in Local mode and only enters Cloud after an explicit user action. Both clients use the same Cloud adapter in the first release.

A future `packages/` extraction is allowed only after a module has a real second consumer. The first change should not move every component merely to make the repository look like a monorepo.

### 8.1 Vault adapter

Feature code should gradually depend on a vault contract rather than on a particular URL. The contract covers the approved parity scope:

- list/get/create/update/delete/rename/move note;
- folders, tags/frontmatter, pins/category, and folder presentation;
- note-scoped attachment upload/list/rename/delete;
- trash and restore;
- search with pagination, backlinks, templates, and saved searches;
- locked-note operations and note-version history;
- export and import;
- session/capability information.

A note reference carries a stable ID within its own mode, a display path, and a version/concurrency token. Local paths remain Local identifiers; Cloud UUIDs remain Cloud identifiers. Neither is used as the other mode's identity.

**Design call from review:** updates use optimistic concurrency. If the supplied base version no longer matches, the API answers `409 note_changed` and returns the current version for refetch/conflict handling. The client must not overwrite the newer body silently or use last-write-wins; it offers reload, save-as-copy, or an explicit manual merge. This mirrors the existing Local `NoteChangedError` boundary.

`lib/api/client.js` remains the low-level HTTP transport. New `local` and `cloud` adapters translate the contract to their respective APIs. During migration, a compatibility facade may keep old callers working, but new feature code must not add more direct mode-specific fetches. Every new helper follows the repository rule: a sibling test and a `docs/LIB.md` entry.

### 8.2 Capability-driven UI

The client receives an explicit capability set, for example `terminal`, `nativeMenu`, `revealInFinder`, `systemOpen`, `localGit`, `localPublish`, and `offlineWrite`. Components render only supported actions or render a disabled action with a truthful explanation. There are no dead buttons and no attempts to call an absent Electron bridge.

The editor, Markdown rendering, board, search UI, tags, folders, attachments, trash, templates, saved searches, locks, history, themes, accessibility behavior, and both locales are shared candidates. Terminal/agent UI, native shell actions, Local Git, LAN/MCP, and local-filesystem publishing remain Local capabilities.

## 9. Cloud service

### 9.1 Service boundary

`cloud/api/` is a new Node.js service with its own application entry, configuration, tests, and deployment lifecycle. It does not import the local server entry point. Reusing small pure modules is encouraged; reusing the local process-global server composition is not.

The selected infrastructure architecture is PostgreSQL for accounts/sessions and rebuildable metadata/search state, plus S3-compatible object storage for canonical Markdown objects, versioned note bodies, and attachment binaries. The concrete hosting, email, backup, and object-storage providers are separate deployment choices and have not been selected yet. The service must remain deployable with HTTPS and backed-up persistent storage.

### 9.2 Data ownership and portability

Every Cloud query is scoped by the authenticated user and vault on the server. A client never supplies an arbitrary owner ID to authorize a read or write.

The first release has one personal vault per user. Cloud note IDs are UUIDs. Local paths and Cloud UUIDs are never treated as a shared synchronization identity.

The selected Cloud canonical representation is:

- Markdown note bodies as versioned objects/files, not only proprietary database rows;
- attachment binaries as objects with metadata;
- PostgreSQL metadata, account/session state, history pointers, and search indexes as derived or explicitly owned service state;
- a versioned export manifest that can reconstruct a portable vault.

The write protocol writes the new Markdown/object version before publishing its metadata pointer. A failed index update must not erase the note body. Orphaned objects and retry cleanup are handled explicitly. Note-version history uses these versioned objects plus server metadata; deleting history or account data has an explicit retention policy.

Likely persistent entities are `users`, `sessions`, `invites`, `vaults`, `notes`, `note_versions`, `attachments`, `templates`, `saved_searches`, and import/export job records. Folders, tags, backlinks, and search rows may be derived where that keeps the Markdown representation authoritative.

### 9.3 Authentication and invitations

The selected account method is email + password with verified email, Argon2id password hashing, secure server-side sessions, and account recovery. Magic-link or GitHub sign-in may be added later but is not part of v1.

Registration is **invite-only** for the beta. An administrator creates an invitation for an email address; public self-service sign-up is not available. The invitation and account-recovery flows have expiration, single-use, rate-limit, and revocation rules.

**Design call:** an invited but unverified account cannot read or write vault data. It can access only authentication, verification, and recovery pages. Verification is required before both read and write access, which is stricter and simpler than allowing unverified reads.

Regardless of the chosen provider:

- HTTPS is required in production.
- Session cookies are `HttpOnly`, `Secure`, and an appropriate `SameSite` value; tokens are not placed in URLs or persistent browser storage.
- Cookie-authenticated mutations have CSRF/origin protection.
- Login, invitation, recovery, and verification endpoints have rate limits and generic anti-enumeration responses.
- Logout revokes the server session and clears user-specific browser caches.
- Authorization is tested with two separate users, including direct object/attachment URLs.
- Per-account storage and request quotas plus administrative invite/revoke tooling are included because the service can still be abused by invited accounts.

### 9.4 Portable wiki links and attachments

These rules preserve the existing Markdown contract rather than inventing a Cloud-only representation:

- Canonical Cloud Markdown keeps portable wiki links such as `[[Name]]` and folder-qualified links. Cloud UUIDs are API/metadata identifiers and are not written into the note body as a replacement for wiki links.
- Cloud v1 includes Local-compatible name/path resolution, duplicate-name handling, rename/move, and rename-with-relink. Pure parsing/rewriting helpers should be shared where possible, with contract fixtures proving the same behavior in Local and Cloud.
- Attachments remain note-scoped. Canonical Markdown keeps portable relative references such as `![](_attachments/photo.png)` and `![[file.pdf]]`; short-lived signed URLs are generated only for a read/render response and are never saved into canonical Markdown.
- Export/import maps Cloud attachment object IDs back to portable relative paths and maps imported relative paths to new Cloud object IDs. Expiring URLs never appear in an export manifest as the canonical reference.

### 9.5 Cloud v1 operation scope

“Almost full parity” means the following portable vault features are included:

- note CRUD, rename/move, wiki-link resolution and relinking;
- folders, folder icons/colours, tags/frontmatter, category and pins;
- note-scoped attachments and attachment rename/delete;
- recoverable trash and restore;
- search, backlinks, board behavior, templates, and saved searches;
- locked notes and note-version history;
- export/import, themes, accessibility, and both locales.

The following remain explicitly Local-only in v1: terminal/agent and agent review, Local Git/GitHub sync, Finder/reveal/system-open/native window integration, LAN access, local MCP/clipper integrations, and publishing to a local filesystem folder. Locked notes must preserve sealed-note semantics; the Cloud service must not silently become the owner of plaintext lock keys.

## 10. PWA, desktop client, and offline behavior

The PWA includes a manifest, owned icons, standalone display, theme colors, safe-area handling, responsive navigation, visible focus, touch-sized controls, and an install path. “Native-feeling” means these web behaviors and careful interaction design, not a claim that browser APIs provide Electron capabilities. The desktop Cloud client uses the same adapter and capability rules while retaining its Local mode.

The service worker has two distinct responsibilities:

1. Cache the versioned static application shell so the application can open without a network.
2. Serve only explicitly approved read-only Cloud responses from user-namespaced browser storage when the network is unavailable.

Cloud reads are network-first. The offline replica includes notes, folders/metadata, templates, saved searches, note-version history, and attachment binaries. A replica manifest records the account, vault, object IDs, server versions, and cache timestamps. Attachment cache keys use stable object IDs, never expiring signed URLs.

**Quota rule:** the client may claim “full offline available” only after the replica manifest is complete. If browser quota or an eviction prevents any required object from being cached, the UI shows a precise partial-offline state and names what is unavailable. It never silently evicts data while continuing to claim a full replica. Download progress, cancellation, retry, and quota errors are visible. An explicit text-only replica may be offered as a user choice, but it is labelled partial and is not the default.

The UI shows that offline data is read-only and when it was last confirmed with the server. No POST/PUT/PATCH/DELETE request is queued for later in this phase. There is no background sync and no imaginary offline save.

Cache keys include the user/vault namespace and an authentication generation across IndexedDB, Cache Storage, and service-worker logic. Logout and account switching remove or isolate the previous account's data. A service worker must never answer one account's request with another account's cached response. Production PWA installation, full-replica behavior, and quota handling require HTTPS testing on real browser platforms, not only emulation.

## 11. Explicit Local ↔ Cloud transfer

The existing local ZIP backup is the starting reference, not a reason to weaken Cloud import safety.

The selected transfer decision is **new versioned format only for Cloud import**. To make Local → Cloud possible, Local export is extended to emit this versioned manifest while retaining the portable folder layout. Local import continues to accept both its existing manifest-less backups and the new format so existing Local behavior is not regressed. Cloud v1 rejects legacy manifest-less ZIPs with a clear explanation; a separate converter can be designed later.

The transfer manifest records format version, explicit direction (Local → Cloud or Cloud → Local), exported-at time, and object/reference mappings. The archive contains Markdown, attachments, folder presentation data, templates/saved searches where supported, and a report of unresolved references. It excludes credentials, session tokens, SQLite indexes, `.git`, `.monos`, `.trash`, hidden local state, and unrelated local settings. Note-version history is included only when the manifest explicitly declares it; it is never silently mixed into an ordinary note transfer.

Import is a previewed operation:

- show counts, sizes, collisions, unsupported entries, and unresolved links before committing;
- never overwrite an existing destination note by default;
- use an explicit collision policy, with unique-name copies as the safe default;
- relink references only within the imported set where the mapping is known;
- report skipped and renamed items afterward;
- make the operation transactional where the destination technology permits it, or provide a recoverable partial-failure report.

The operation creates independent destination objects. It does not store a sync cursor or schedule a future round. Large archives require streaming or bounded temporary storage and explicit quotas; the Cloud service must not copy the local backend's in-memory budget blindly. HTML produced from imported Markdown continues to pass through the shared safety rules.

## 12. Security and privacy requirements

- Deny cross-user note, vault, attachment, history, template, import, and export access by default; test it with two accounts.
- Validate upload size, path names, MIME/magic bytes, and attachment download behavior.
- Use short-lived, scoped attachment URLs where object storage requires URL access; never persist them as canonical references.
- Keep the existing HTML sanitization boundary for note-derived HTML and enforce a restrictive CSP.
- Do not add remote fonts, analytics, telemetry, or third-party assets.
- Do not expose a shell, arbitrary filesystem path, Local Git credential, or Electron bridge through Cloud.
- Define retention/deletion behavior for account deletion, cached data, object versions, history, and backups before launch.
- Keep secrets in server configuration/secret management, never in the repository or PWA bundle.
- Protect invitation, verification, recovery, and administrative endpoints with the same tenancy and audit discipline as note routes.

## 13. Delivery slices and exit criteria

### Slice 0 — Design approval and inventory

Approve this document and select deployment inputs needed for implementation planning. Inventory direct frontend API calls, Electron bridges, parity features, transfer-format changes, and documentation/test impacts. Write the Cloud API contract and tenancy tests before implementation.

### Slice 1 — Cloud foundation

Invite/verify/register/login/logout/recovery, one personal vault, canonical Markdown object writes, and create/read/update/delete/list for notes. Prove two-user isolation, validation, session revocation, optimistic-concurrency conflicts, and rebuildable-index behavior.

### Slice 2 — Cloud parity backend

Add rename/move with wiki relinking, folders, tags/frontmatter, attachments, trash/restore, templates, saved searches, locks, and note-version history. Each operation has authorization and portability tests; Local-only capabilities remain absent.

### Slice 3 — Shared online clients

Introduce the vault contract and Cloud adapter without regressing Local. Deliver the approved online operation set in both Cloud PWA and desktop Cloud client, with explicit capabilities and both locales. Run the existing Local checks alongside the new Cloud tests.

### Slice 4 — Explicit transfer

Add the versioned manifest to Local export, accept it in Local import while retaining legacy Local import support, and deliver Cloud import/export in the new format only. Include preview, collision handling, attachments, optional declared history, and a post-operation report. Verify that no sync relationship is created.

### Slice 5 — Installable PWA and full read-only replica

Add the manifest/service worker, user-namespaced full replica, history and attachment caching, completeness/quota reporting, offline indicators, and logout/cache isolation. Test real-browser HTTPS behavior and verify that every offline mutation is refused with an explanation.

### Slice 6 — Release hardening for both clients

Complete accessibility, recovery, backup/restore, retention, monitoring, documentation, and release checks for PWA and desktop Cloud together. Offline Cloud editing remains a new design, not a hidden extension of this slice.

### Delivery note (recorded 2026-12-19; no approved boundary changes)

Delivery against the slices above is recorded here without altering any boundary in this document. In development and unreleased: the note-CRUD portion of Slice 1 (invite-only identity with verified email, sessions, recovery, rate-limited routes, and one personal vault with canonical Markdown note list/create/read/update plus optimistic-concurrency conflict responses) and an early client vertical slice — an explicit delivery-order change from Slice 3 — consisting of a loopback browser client over the real full-stack development stand, with real-browser acceptance for bootstrap, login/logout, invite and email verification, note create/read/update with reload persistence, deep links, stale-save conflict handling (reload, save-as-copy, manual merge), and account switching. The implementing plan is [2026-12-19-cloud-web-vertical-slice.md](../plans/2026-12-19-cloud-web-vertical-slice.md). Not delivered: note delete, parity operations, the installable PWA and offline replica, the desktop Cloud client, explicit transfer, and release hardening (the remainder of Slices 1–6).

## 14. Acceptance criteria

- A Local vault and a Cloud vault can contain the same note name without being merged or synchronized.
- An import creates independent copies and reports collisions; it never silently overwrites destination data.
- Cloud accepts only the new versioned transfer format; Local export produces it, and Local import still accepts old Local backups.
- Two Cloud users cannot read or mutate each other's notes, attachments, history, templates, or exports, including by guessing IDs/URLs.
- Invited but unverified users cannot read or write vault data; invitation and recovery flows expire and can be revoked.
- A stale update receives `409 note_changed`; the newer note is never silently overwritten.
- Canonical/exported Markdown retains portable wiki and relative attachment references, never expiring signed URLs.
- Rename/move behavior and duplicate-name wiki resolution match the approved Local-compatible contract fixtures.
- Offline Cloud UI is visibly read-only; no offline change is acknowledged as saved.
- “Full offline available” appears only when the replica manifest is complete; quota failures produce a visible partial state.
- Logout/account switching cannot expose the previous account's cached notes, history, or attachments.
- The PWA installs and opens its shell offline under HTTPS; unavailable Electron actions are absent or truthfully disabled.
- Cloud PWA and desktop Cloud client expose the approved parity scope while Local remains the desktop default.
- Local Markdown files, Local paths, and the existing Local test/release behavior remain intact.
- English and Russian strings, tests, API/architecture documentation, and `PRODUCT.md` are updated together.

## 15. Recorded product decisions and design calls

The user selected the following product choices during design review:

1. **Scope:** almost full parity, with the explicit inclusion/exclusion list in §9.5.
2. **Registration:** invite-only beta; no public self-service sign-up in v1.
3. **Account method:** email + password with verification and recovery.
4. **Transfer format:** Cloud import accepts only the new versioned format, not legacy manifest-less Local ZIPs.
5. **Infrastructure architecture:** PostgreSQL + S3-compatible object storage, with canonical versioned Markdown objects and derived indexes.
6. **First-release clients:** Cloud PWA and desktop Cloud client together; Local remains the desktop default.
7. **Offline and history:** full read-only offline replica plus server-side note-version history in v1, with honest quota/partial-state reporting.

Additional design calls made to resolve review findings and keep the choices implementable:

- Unverified invited accounts can access auth/verification/recovery pages but cannot read or write vault data.
- Local export emits the new manifest so Local → Cloud remains possible; Local import retains legacy backup support.
- Canonical Markdown never stores Cloud UUIDs as wiki-link replacements or expiring signed attachment URLs.
- Stale updates use `409 note_changed`, never silent last-write-wins.
- “Full offline” includes attachments and history, but the UI claims completeness only after verifying the replica manifest; quota-limited replicas are labelled partial.

**Deployment inputs not yet selected:** concrete hosting/PostgreSQL/S3 providers, email provider, backup target, and production budget/quotas. These do not change the product boundaries above, but they must be fixed before the production deployment plan is approved.

## 16. Left to the implementation builder

Exact route names, migration names, component refactor order, replica download/eviction implementation, test fixtures, and deployment manifests may be decided during planning after design approval. They must preserve the boundaries and acceptance criteria in this document rather than renegotiating them silently. Provider selection requires the deployment inputs listed in §15 rather than an invented default.
