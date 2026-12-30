# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

The product ships as a desktop app (Electron 44) whose interface is a web app. The same backend serves the notes to a phone or another computer on the local network, when the person allows that. The Markdown files on disk are the product in every mode.

## Users

The owner confirmed this audience on 2026-10-11: a public product for a broad audience, anyone with a laptop who wants local notes and does not want to hand them to a cloud service.

Three things follow from that answer:

- Onboarding, obviousness and a short setup come before depth and power.
- The audience is not assumed to live in Markdown and Git. Wiki links, frontmatter and repository-backed sync have to read as ordinary things an app does rather than as machinery for people who already know the tools.
- The same behaviour on every shipped platform is part of the experience, not a packaging detail.

There is no second audience. No team, no shared vault and no enterprise edition is described anywhere in the repository, and there is nothing to count: the app is distributed through GitHub Releases, with no download numbers, no accounts and no testimonials. This describes the shipped local app; the separate Cloud surface recorded below has its own invite-only accounts.

## Product Purpose

Monos is a local-first desktop notes app. A person writes notes, links them to each other, finds them again later, and can still read every one of them in a plain text editor years afterwards, without an account, a subscription, or a service that may change its mind about the data. This purpose governs the local app; the approved Cloud direction is a separate, explicitly account-based world recorded below, not a change to this one.

Success for the user is a note that is still there, still readable and still in the same place next year. Success for the product is that the Markdown file on disk is the only copy, and that the index beside it can be thrown away and rebuilt at any time.

## Positioning

A neighbouring notes product stores your notes in a database, on a server, or in a proprietary format, and asks you to trust it with the thing you are thinking. This one writes a Markdown file and stops there.

Three differences a neighbour could not copy without changing what it is:

- **The file is the only copy.** SQLite is a rebuildable cache. Deleting `notes.db` costs a reindex and nothing else.
- **The folder can leave.** `notes/` can be opened in any editor, put under any other version control, or copied somewhere else. Monos never moves notes between folders and never writes to a folder it did not open.
- **Sync is the person's own repository.** The notes folder is the git repository. In the local product there is no Monos account, no Monos server and no Monos copy of anything; the separate self-hosted Monos Cloud service is recorded below.

The public site states it as: "A calm notes app that does not trap your knowledge."

## Cloud (self-hosted production runtime)

The approved design ([docs/superpowers/specs/2026-12-19-local-cloud-pwa-design.md](docs/superpowers/specs/2026-12-19-local-cloud-pwa-design.md)) adds a separate, account-based Cloud world beside the local app: independent identities and storage, no automatic synchronization, and explicit export/import as the only transfer between them. Local remains the shipped desktop default and keeps its current local-first behavior.

What ships in `v1.29.0` is the **Cloud identity foundation, full portable Cloud parity** (25 portable
capabilities plus `cloud.session`), and the **zero-dependency single-node production runtime**:
invite-only email/password accounts with verified email, Argon2id password hashing, server-side sessions,
recovery, rate-limited auth routes, folders and cursor-paged tree, rename/move with wiki-link relinking,
search and saved searches, tags and bulk tagging, custom properties table, favorites, pins, note colors,
backlinks, unlinked mentions, note map, attachments (upload, preview/download, trash/restore), trash and
restore, templates, opt-in AES-256-GCM note locking (re-sealed on logout, recovery, or restart), version
history view and restore, HTML-safe print, Cloud Settings (`CloudSettings.svelte`), and versioned
`monos-transfer.json` ZIP export/preview/import (also emitted by Local ZIP exports). Hardware/OS-local
capabilities (`settings.sync`, `localGit`, `terminal`, `nativeMenu`, `localFiles`, `localPublish`, `lan`) remain strictly Local-only.

Starting in `v1.30.0`, Monos Cloud also includes a stateless Streamable HTTP **MCP server** (`/mcp`) with
per-account Bearer tokens managed in Cloud Settings → MCP (SHA-256 hash stored, shown once on enable or
rotation, disabled automatically on password recovery, `Origin` rejected, locked notes always refused),
and the **Electron desktop app** defaults to Monos Cloud (`https://monos.blinov.monster`) while remaining
switchable between Cloud and Local notes at any time. Desktop Cloud mode runs with an isolated preload
(`electron/cloud-preload.cjs` — no shell, terminal, or Local filesystem access), native title bar/menus,
Cloud note printing, and a self-contained offline fallback page.

In `NODE_ENV=production`, `cloud/api` runs on Node 22 adapters (SQLite WAL with FTS5 trigram search
indexing for auth, vault metadata, note index, and rate limits; atomic filesystem store with startup
garbage collection for pruned versions and orphan blobs; HTTP Range streaming for attachments; `sharp`
WebP and `pdftoppm` PDF page-1 thumbnails; async streaming ZIP export; live SSE updates over
`/api/cloud/events`; account password change, session management, owner user/invite controls, named
MCP tokens and audit logging; SMTP or HTTPS webhook mailers), serves the built Cloud SPA with
CSP/HSTS/security headers, and ships with a multi-stage `Dockerfile`, `cloud/deploy/` Compose + Caddy
TLS template, and [docs/CLOUD-DEPLOY.md](docs/CLOUD-DEPLOY.md). The Cloud web build ships its own
isolated `cloud-sw.js` app-shell service worker (stripping Local `sw.js` and `manifest.webmanifest`)
plus a user-scoped IndexedDB mirror and offline write queue (locked notes are never cached in
plaintext, and logout/401 wipes offline state). The route contract is documented in
[docs/CLOUD-API.md](docs/CLOUD-API.md) and the architecture boundary in
[docs/architecture.md](docs/architecture.md).

Multi-node horizontal scaling is not yet included, and physical iPhone/Android hardware testing
remains open (mobile PWA and offline behavior were verified in Chromium emulation). Login equalizes the Argon2id work factor and the generic
request routes return uniform bodies, but these do not eliminate timing side channels —
verification/recovery mail timing can still differ between known and unknown accounts, an accepted residual
mitigated by rate limiting rather than a claim that timing cannot reveal account existence.

## Operating Context

- Distribution goes through `electron-builder`: an NSIS installer on Windows, a DMG on macOS, and an AppImage and a deb on Linux. The release workflow builds all four and attaches them to the GitHub release.
- On startup the Electron main process resolves the operating system's application data directory, starts the Express backend on a random free port, serves the built Svelte frontend through it, and opens a BrowserWindow at that address.
- User data lives in `%APPDATA%/Monos/MonosData` on Windows and `~/Library/Application Support/Monos/MonosData` on macOS: `notes/` with the Markdown files and the attachments, and `.data/notes.db` with the index.
- The daily loop: take a quick note from the sidebar, scan recent notes on the board, edit with wiki links and backlinks, search across titles, tags and bodies, and adjust the settings.
- Git sync is optional and operates on the person's own notes folder, never on the application source repository. The app can make that repository itself when the key allows it: a private repository with no first commit, under the person's own account. A build that carries a registered GitHub app signs the person in with a short code typed in a browser, so the key is not the only way in; the sign-in page itself opens in the person's own browser, never in a window of the app. Conflict resolution is a first-class screen, because the sync is user-driven and two devices really can disagree. Connecting a repository sends nothing by itself: uploading is a switch a person turns on, and the Sync button says how many files it will send before it is pressed.
- The agent terminal runs on the device that holds the notes. It is a shell in the desktop app's main process, the page reaches it through a preload bridge, and the backend has no terminal route. The Wi-Fi view carries notes only.
- MCP is an opt-in local integration for AI apps. It exposes note search, read, create, update, recoverable trash, tree, backlinks, resources and prompts over Streamable HTTP or a stdio bridge to the already running desktop app. It has its own bearer token, accepts direct loopback connections only, never inherits the LAN token, and remains unavailable from other devices even when the Wi-Fi view is on. It has no terminal, git, settings, attachment, lock-bypass or permanent-deletion capability. The complete contract is in `docs/MCP.md`.
- Distribution of the software: GitHub Releases for the installers, GitHub Pages for the landing page.
- The interface ships in English and Russian, both complete.

## Capabilities and Constraints

**Data model**

- Markdown files are the source of truth. The SQLite index is a cache and can be rebuilt from the folder at any moment, so an index update is never the only copy of anything.
- The frontend talks to the backend over `/api/*` and never touches the filesystem.
- Every notes folder gets its own index file, so switching folders does not mix two vaults.
- **The trash is a folder, not a flag in the index.** A deleted note moves to `.trash/` inside the notes folder, at the same place in the tree it came from (`Projects/Plan.md` rests at `.trash/Projects/Plan.md`), with a small file beside it, `Plan.md.trash.json`, that holds the place it was deleted from and the time. A deleted folder moves there whole, notes and pictures together. Because it is files: deleting `notes.db` loses no trashed note and no deletion date; git commits the move, so a deletion reaches the other devices and a clone made later shows the same trash; the export and the import skip `.trash` as they skip every hidden folder, so a trashed note is never exported and never revived. A restore puts the note back where it was, makes the folder again if it is gone, brings back the pictures that went with its folder, and never replaces a live note: a taken name becomes `Name (restored).md`. Two notes deleted from the same place stay two entries (the older one is renamed `Name (deleted <date>).md` in the trash), so the trash list, which names a note by the place it was deleted from, never repeats a path. A note that is in `.trash/` without a sidecar (put there by hand, or by Obsidian) is a trashed note dated by its file. Vaults from before this keep their trash in the index only: the first start moves those files into `.trash/` with the time they were deleted, then ignores the old `trashed_at` column for good.
- **Folder icons and colours live in `.monos/folders.json`**, on this computer like the templates beside it (the `.monos/` folder is not synced). The `folder_config` table is a copy that every index pass fills from the file, never the other way round, so rebuilding the index keeps every icon. The export carries them as `monos-folders.json` and the import gives them to folders that have none.
- **A note embed is a read-only full Markdown view of another note.** `![[Note]]` renders headings, lists, tables, code and images; a local image resolves from the embedded note's own folder. Nested embeds expand recursively, but a cycle, eight levels of nesting or 32 expanded notes stops with a visible explanation instead of pulling in the whole vault. The source note keeps the portable `![[Note]]` syntax.
- **A note may hold any file, and the system opens it.** `_attachments` next to a note keeps pictures, PDFs, films, recordings, presentations and archives alike; a file is copied there as it is, up to 512 MB (`MONOS_MAX_ATTACHMENT_BYTES` lowers the limit). A picture is drawn in place, a PDF shows its pages in a frame with a way to open the document in the system's viewer, and everything else is a card with the file's name and kind that one click opens with the application the system has for it. The app builds no player and no viewer of its own, and a file that is neither a picture nor a PDF is handed to the window as a download, so a file from someone else's vault never runs inside the app's own origin.
- **A path written in a note is clickable.** `/Users/me/report.pdf`, `~/Documents`, `C:\Files\a.docx` and `file:///…` are drawn as paths, and Ctrl/⌘+click opens a file with its own application and a folder in the file manager; a Markdown link to a file of the notes behaves the same way. The text is never rewritten — the path stays exactly as typed — and a path that names nothing says so in the window. The shell decides what a path is, and a file that would be *run* rather than opened (`.command`, `.app`, `.sh`, `.exe`) is shown in the file manager instead of being launched from a note. A file dropped with ⌥ held is not copied at all: its path is written into the note, which is how a film on an external disk is linked where it lies.
- **A date that becomes a file name is ISO.** `День 2026-10-14`, not `День 14.10.2026`: a list of files sorts by text, and day first put the first of every month before the second of any. Monthly notes are `2026-10`, quick notes are `2026-10-14 08-40-12`, and the interface shows bare dates the same way in both languages; a date with a time still reads as a phrase in Russian (`19 окт. в 21:22`).
- **A sync service's conflict copy can be merged without throwing either file away.** Settings → Links and notes offers a preview that combines non-overlapping changes; overlapping parts stay marked and use the normal conflict chooser. Applying checks that neither file changed after the preview, saves the original through the ordinary note service, then moves the copy to the recoverable trash.

**Internationalization**

- The `en` and `ru` string trees are written at the same time. There is no fallback to English, and a test compares the two key sets.
- A key that exists in one locale and not in the other is a bug.

**Theming**

- Six palettes (gruvbox, github, dracula, nord, solarized, catppuccin), each in a light and a dark variant, chosen through two persisted stores: the palette and the mode (`light`, `dark`, `system`).
- `lib/themes.js` holds the token values. Components read CSS variables and never hardcode a colour.
- Switching the theme sets CSS variables without a re-render, so it stays constant time.
- The two secondary text steps, `--text-secondary` and `--text-tertiary`, are held to 4.5:1 on every surface where they are used, and a test measures that for all six palettes in both modes.

**Privacy**

- No accounts in the local product, no analytics, no telemetry. The ordinary local interface needs no login; optional phone access and MCP use separate bearer tokens, and MCP is loopback-only. The self-hosted Cloud runtime adds invite-only accounts as an independent surface and adds no analytics or telemetry either.
- The interface opens no network connection of its own. The `@monos/ui` font preset (`JetBrains Mono`, `IBM Plex Sans`, and `Source Serif 4`) is shipped in the repository rather than fetched from a CDN, and a remote font or asset would break that property.
- The repository carries no personal notes. The `notes/` directory is runtime data.

**Search**

- SQLite FTS5 with a trigram tokenizer, so a query matches inside a word: `сеть` finds «подсеть».
- Search is paginated: the interface loads 50 results at a time, says how many matches exist and offers “Show more” instead of silently truncating the list.

**Performance**

- The backend runs inside the desktop app's main process, so a slow route is a frozen window. Measured on a vault of 5,300 notes, a full index at startup went from 28 s to 6 s, and to 0.5 s once the index exists. A sync still holds the main thread for about 0.2 s, and a pull of 300 changed notes for about 0.5 s.

**Finding the way around**

- The command palette is one list of actions and notes behind ⌘K: every screen (tags, the notes table, the map, favourites, attachments, templates, saved searches, trash), the actions that work on the notes folder (new note, sync, the folder in Finder), the view (colour theme, light or dark, sidebar, help, the keyboard table), and the terminal and the agent where the shell exists. A command is found by the words a person types, not only by its own label: «коммит» and `git` reach Sync, «shell» reaches the terminal.
- The note's bottom bar says where its changes are in the repository: a branch mark that is quiet grey when everything is sent, yellow with unsent changes and red in a conflict, with the branch, the count and the last sync in its tooltip, and a press syncs. The same answer is in the sidebar by the sync row. Trusting work notes to an app needs that answer while writing, not behind Settings.
- The Settings strip calls the second question «Sync», not «Repository», and when it is not connected it offers one action, «Set up sync», that goes straight to that section. The section says plainly that sync between devices uses the person's own private GitHub repository.
- On a phone the bar carries what changes the note (folder, tags, due, links) and the menu by the last button carries the rest (fields, history, export, trash, lock, colour). Labels stay whole words at that width. «Show file» sits with the file actions, apart from the reading mode «Text only», and the menu scrolls inside a bounded height instead of covering the whole note.
- The template library opens with plain writing sheets and ordinary names: «Topic map» and «Atomic note», not MOC and Zettel. Personal templates come after the ready library, and the page has one filled action, «New template»; creating a note from a card is a bold word rather than another filled button.
- Help names the phone's header «+» before the desktop filter button, keeps keyboard keys in the shortcut table, and gives the phone's scrolling section strip a visible next control.

**The board and the trash**

- The board keeps creation in one place: a framed «+ Folder» before the filled «+ Note» in the sticky bar on a desktop, and the same order as two square buttons in the phone's header. The notes-folder location is not repeated on the board; it stays in Settings → Data with Copy path and Show in Finder. Tags sit under the creation buttons, right-aligned above the cards, as solid filter buttons rather than dashed outlines; on a phone the single Tags button stays in the filter row. The sidebar's create control is a quiet icon, not a third equal button. The dashed invitation card belongs to the ungrouped board; inside a folder group it looked as if that folder were already chosen, so it is not drawn there.
- Pinned notes keep three rows on a phone, with the rest behind one press; on a desktop the list stays whole, capped at a third of the panel and scrolling inside.
- The trash names its place and its rule before anything is pressed: the files wait in the hidden `.trash` folder inside the notes folder, nothing expires by itself, and every note carries the date it was deleted.

**Desktop behaviour**

- The app is a macOS app first: a native menu bar, a Dock menu, native context menus, settings as a screen of the same window, a window that remembers its size and place, and `Reveal in Finder` for a note.
- A file dropped from Finder opens the note, when it is a note of the notes folder. Nothing else is imported and nothing is copied into the folder: the person decides what goes into their notes.
- What happens in the background is told by the system, not by the window: notes that arrived, a sync round that failed, a conflict to resolve. The app stays quiet while the window is in front, because the person can see it there.
- A click on that notification brings the app forward and shows what it was about.

**Shipping gates**

- Backend syntax and API tests, `svelte-check`, the frontend unit tests, the Playwright suite and the production frontend build all run before a release.
- A MAJOR version bump is reserved for a breaking change to note storage, the public API, the sync behaviour or the desktop data layout.

**Not true today**

- The app is not notarized and not code-signed. macOS and Windows both ask once on the first launch.
- There is no automatic update.
- The network access for a phone is plain HTTP, so it is only safe on a network the person trusts. Monos serves no HTTPS of its own.
- MCP has no remote or LAN transport. A cloud agent, phone or another computer cannot connect to this computer's MCP endpoint; stdio is a local bridge to an already running Monos instance.
- Installing on a real phone has not been tested; the manifest and the icons were checked in browser emulation only.

## Brand Commitments

- **Name:** Monos. The identifiers are `app.monos.notes` (appId) and `app.monos.notes.desktop` (desktopName).
- **Voice:** calm and plain. The headline is "A calm notes app that does not trap your knowledge." Restraint carries the personality: no exclamation marks, no urgency, no marketing voice.
- **Owned assets:** the application icon in `build/`, generated by `scripts/generate-app-icons.mjs`, and the landing page with its eight screenshots in `site/`.
- **No fabricated proof.** There are no testimonials, user counts, benchmarks or prices in the project, and none may be invented for an About page or a trust section.
- **No monetization scaffolding.** No billing or subscription surfaces exist, and the product record does not anticipate any. Accounts exist only in the separate self-hosted Cloud surface above, not in the shipped local app.

## Evidence on Hand

- Real screenshots in `site/media/`: dashboard, editor, search, quick switcher, settings, templates, conflicts and a narrow window.
- A live landing page in `site/index.html`, published by `.github/workflows/pages.yml`.
- A working release pipeline: `.github/workflows/desktop-build.yml` builds the Windows, macOS and Linux installers and attaches them to a GitHub release.
- Issue forms for bug reports and feature requests in `.github/ISSUE_TEMPLATE/`.
- Maintained documentation in `docs/`, kept honest by `docs/docs-freshness.test.js`, which also fails when a module in `webui/frontend/src/lib/` has no test.
- Test suites that run in CI: the backend on `node:test`, the frontend on `node:test` and vitest, and 84 Playwright spec files.
- **Absent, and not to be invented:** testimonials, customer logos, user numbers, press coverage, performance claims beyond the measured figures above, and pricing.

## Product Principles

1. **The file is the product.** A note must survive as valid, portable Markdown at every moment. Never trade file correctness for index speed, interface convenience or a nicer preview.
2. **Speed is felt, not claimed.** Opening, searching and saving have to feel immediate, and any pause a person can notice needs a measured reason behind it.
3. **Two languages, one product.** English and Russian are written key for key, with no fallback. A missing Russian string is a defect, not a deferral.
4. **Plain and calm beat clever.** The interface is a web interface in a window. Familiar web behaviour, and restraint carries the character.
5. **A broad audience deserves obviousness.** Someone who has never opened a Markdown file must be able to start, find and trust their notes without a tutorial.

## Accessibility & Inclusion

- Every interface string exists in both English and Russian, including the modal and error copy.
- The interface works from an ultrawide desktop down to a narrow window. The responsive behaviour is enforced by the `isMobile` derived store and by the Playwright scale-boundary suite, which covers narrow, short, desktop and ultrawide sizes.
- The two secondary text steps of every palette are held to WCAG AA at 4.5:1 on every surface where they appear, and a test measures each pair, so a theme cannot drift below the bar without a red build.
- Russian was written by the author rather than translated by a machine.

Open, and worth stating plainly: there is no accessibility statement, and the phone installation has not been tried on real hardware. Printed notes and PDFs use the interface's current theme tokens, including light and dark mode, radius and leading.
