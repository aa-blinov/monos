# Changelog

All notable changes to monos. Versions are ordered newest first. From 2027 a version is the day of the release (2027.1.2); earlier ones are semver.

<!--
  The format is Keep a Changelog. Each entry says what changed and why it
  was worth changing.

  The traps do not go here. They go in AGENTS.md, because the changelog is
  read by the people who use the software and the traps are read by whoever
  works on the code next.
-->

## Unreleased

### Fixed

- **Cross-audience usability fixes across desktop and mobile.**
  - Printing and PDF export now work directly in browsers via a hidden iframe (even under strict CSP), respect note font size, render `![[embeds]]`, image widths (`|50%`), and footnotes, handle unlocked E2EE notes locally without HTTP 423 errors, and intercept `Ctrl/Cmd+P`.
  - Attaching images and PDFs now has an explicit button in the editor toolbar, slash menu, and mobile footer (no longer paste/drop-only); PDF embeds render a preview card on phones instead of a blank iframe; the image resize pill opens the clicked image instead of the first one and downloads the original file.
  - The `/` slash menu no longer fires mid-word (`CI/CD`, `https://`, `src/lib`) or swallows text, and now opens properly on Android IME keyboards.
  - Help and Calendar are reachable by mouse after the first note (account menu and Workspace → More), Help and empty-state hints point to the real section names, and `Ctrl/Cmd+K` includes Board, Inbox, Tasks, Shared, and Find in note.
  - Find in note is now available from the note's `…` menu, keyboard shortcuts work on Russian layouts (`Ctrl+H`, `Ctrl+Alt+F`, `Ctrl+G`, `Alt+1..9`), note headings scale proportionally with large font sizes, the writing preset preserves larger font choices, desktop outline persists across notes (depth H1–H4), and version history wraps long lines with localized labels.
  - Bulk color changes on the board no longer crash Svelte 5, bulk move offers existing folders via datalist, card menus include Select, Trash, and Clear color, dragging a card to a sidebar folder keeps you on the board, and `CreateNoteModal` lets you pick a folder.
  - Shared-note due dates and repeat rules persist through `PUT /property` while collaborating; owners opening their outgoing shares in `/shared` keep write and moderator rights; public links display expiration dates; API errors are localized in Russian.
  - Tasks lets you complete notes with a due date (so recurring deadlines advance) and links directly to Calendar; Calendar fixes Russian capitalization and overdue parity; E2EE setup asks to confirm the passphrase and honors `note.e2ee`; unlocked E2EE search supports multi-word and `tag:` queries and displays excerpts; the MCP JSON snippet prioritizes a newly created scoped token and warns when MCP is disabled.
  - Mobile touch targets across board filters, tasks, calendar, due dates, dictation, audio recording, offline banner, filter sheet, lightbox, and template picker are at least 44px; Focus mode on phones keeps an Edit/Done toggle; the offline banner shows the pending queue count and the mobile editor surfaces offline save status.
  - Wiki links with `#Heading` resolve and scroll to the heading; `/notes/suggest` honors `exclude`; property table queries support quotes, `-prop:` negation, and `<`, `<=`, `>`, `>=` comparisons while hiding internal `repeat`/`todo` keys.
  - Saved searches and tag filters run cleanly when triggered from an open note; `Cmd/Ctrl+Shift+F` toggles Focus mode back off; custom templates are localized and placed above the built-in library in both screens; card excerpts strip duplicate titles ending in punctuation.
- A link to another note opens it again: a tap on a phone, Ctrl/⌘+click while editing. Since the first of January the press was lost.

## 2027.1.2 — 2027-01-02

### Added

- **One motion system across the app and the landing page.** Dialogs, the command palette, menus, side panels, folders, pages, tabs, lists and toasts now open and close with the same few durations and curves; before, most of them appeared and vanished in one frame. On a phone the sidebar, the outline and the comments slide from their edge. With "reduce motion" on, nothing moves.
- **The site says which version it is and keeps itself current.** Settings and the landing page show the day and the commit of the build. An open page moves to a new version on its own while nobody is using it: after a minute in the background or ten quiet minutes on screen, never over unsaved text, an open dialog, a field in use, a recording or unlocked encrypted notes.
- **A printed note looks like the note.** The sheet and the PDF take the colours of your palette, the note's font, its line height and the interface language. Paper stays white, whatever the mode on the screen.

### Removed

- The leftovers of the retired local version: its terminal, git and Finder branches, its settings and its Help, which still sat in the app unseen.
- The handling of git merge conflicts in the editor and on the board. Two edits of one note still meet in the window that offers the newer version, a copy or a merge by hand.

### Fixed

- The Help no longer sends people to a desktop version that keeps notes on the computer.
- A hovered card on the board no longer loses its top edge and its shadow.
- Saved searches and your own templates are no longer overwritten when you save one before the list has loaded or after it failed to load.
- A taken note name offers a way out again, in a new note and in a template: open the note that has the name, or take the next number.
- Moving files to the trash no longer claims that some of them stayed behind when all of them moved.
- A refusal is shown in the server's words instead of a bare "HTTP 500", and a template that could not be stored stays in its form with the reason.
- The open note is marked among the tabs again, and the password and expiry fields of a published section have their hints back.
- A screen reader hears the current sort order of the properties table.

## 1.30.0 — 2026-12-30

### Added

- **Cloud MCP server with personal Bearer tokens.** Monos Cloud now exposes a stateless Streamable HTTP MCP endpoint at `/mcp` alongside a new **MCP** section in Cloud Settings (`/api/cloud/mcp`, `/api/cloud/mcp/token`). Each account manages one personal `mcp_…` token (stored only as a SHA-256 hash and 12-character prefix, shown once on enable or rotation, and automatically disabled on password recovery). AI agents get the same 19 note, tree, backlink, trash, and attachment tools plus `monos://tree` / `monos://note/{+path}` resources and `monos_read_note` / `monos_search` prompts, while locked notes are always refused and browser `Origin` headers are rejected.
- **Native desktop app as a Cloud client.** The Electron desktop app now defaults to Monos Cloud (`https://monos.blinov.monster`) while letting you switch between Cloud and Local notes at any time from Settings, the Cloud sign-in footer, the native menu, or the offline fallback screen. Cloud mode runs under a strictly isolated preload (`electron/cloud-preload.cjs`) with no shell, terminal, or Local filesystem IPC channels, keeps native title bar controls and menus integrated into a single unified 56px top bar on macOS and Windows (no extra title bar strip above the header) plus Cloud note printing, and falls back to a self-contained offline page when the server cannot be reached.
- **iPhone and Android mobile polish.** Added `100dvh` + `visualViewport` keyboard sizing, `viewport-fit=cover` safe-area padding across headers, drawers, footers, property panels, and notices, `interactive-widget=resizes-content`, 16px mobile input floor to stop iOS Safari auto-zoom, dynamic `<meta name="theme-color">` matching the active palette, a standalone `/cloud.webmanifest` + Home Screen metadata for Monos Cloud (without a service worker), `font-src 'self' data:` in the Cloud CSP, edge-swipe and swipe-to-dismiss drawer gestures, long-press card/tree context menus with a mobile `⋯` button on tree rows, scrollable wide Markdown tables and larger task checkboxes on phones, 44px slash/wiki-link menus, scroll-spy in Cloud Settings, and a redesigned Cloud auth screen with a unified brand + language/theme header pill and full-screen bottom thumb-zone actions on phones.

## 1.29.0 — 2026-12-23

### Added

- **Full portable Cloud parity.** Monos Cloud exposes all 25 portable capabilities alongside invite-only accounts and optimistic concurrency: folders and cursor-paged tree, rename/move with automatic wiki-link relinking, search and saved searches, tags and bulk tagging, custom properties table, favorites, pins, note colors, backlinks, unlinked mentions, note map, attachments (upload, preview/download with security headers, trash/restore), trash and restore, templates, opt-in AES-256-GCM note locking (re-sealed on logout or password recovery), version history view and restore, HTML-safe print, Cloud Settings (appearance synced via `/api/cloud/preferences`, account management, owner invites, logout), and versioned `monos-transfer.json` ZIP export/preview/import (also emitted by Local ZIP exports for clean Local-to-Cloud transfer). Hardware/OS-local capabilities (`settings.sync`, `localGit`, `terminal`, `nativeMenu`, `localFiles`, `localPublish`, `lan`, `mcp`) stay strictly Local-only.
- **Production Cloud runtime and deployment kit.** `cloud/api` now ships zero-dependency production adapters built on Node 22 built-ins: persistent SQLite (`node:sqlite` WAL mode) for auth, vault metadata, and rate limits, an atomic filesystem object store for versioned Markdown and attachment blobs, and SMTP (implicit TLS/STARTTLS, optional `AUTH PLAIN`) or HTTPS webhook mailers. Production startup enforces `CLOUD_DATA_DIR` and mail configuration, ignores `CLOUD_ALLOW_DEV_ADAPTERS`, serves the built Cloud SPA (`dist-cloud/cloud.html`) with strict security headers, CSP, and HSTS, and pairs with a root multi-stage `Dockerfile`, `cloud/deploy/` Compose + Caddy TLS template, and [docs/CLOUD-DEPLOY.md](docs/CLOUD-DEPLOY.md).
- **Independent Cloud identity and personal web slice.** Verified accounts sign in to isolated personal vaults with no automatic sync, import, merge, or silent fallback to Local. Stale writes open an explicit conflict dialog to reload, save a copy, or merge by hand, and copy handoff keeps editing paused until the copy opens or restores the conflict.

### Fixed

- **Sidebar tree refreshes now commit atomically.** Expanded folders, rows, selection, and authoritative pins land together through a single mutation queue and parent-bound keyset cursors, so overlapping refreshes and stale responses cannot overwrite a newer selection or leave partial tree state behind.
- **Electron agent-detection tests no longer cancel on Node 22.** The timeout that settles the probe stays referenced while the promise is pending.

## 1.28.0 — 2026-12-13

### Added

- **A note can hold any file, not only pictures and PDFs.** Drag a film, a recording, a presentation or an archive into the text: the file is copied into the `_attachments` folder beside the note, and the note shows a card with the file's name and kind (`MP4`, `PDF`, `ZIP`). One click opens it with the application your computer has for that kind of file, and a folder opens in the file manager. Monos has no player and no viewer of its own: a note is a place to keep a file, not another app to learn. Attachments are limited to 512 MB, a film no longer has to fit in memory on its way in, and a 200 MB film lands in about a fifth of a second on the machine this was measured on.
- **Paths written in a note are clickable.** Type or paste `/Users/you/Documents/report.pdf`, `~/Documents`, `C:\Files\a.docx` or a `file:///…` address and it is drawn as a path; Ctrl/⌘+click (or Ctrl/⌘+Enter) opens a file with its own application and a folder in the file manager. A Markdown link to a file of the notes — `[Trip.mp4](_attachments/Trip.mp4)` — behaves the same way. The text itself is never rewritten, and a path that names nothing says «По этому пути ничего нет» instead of doing nothing.
- **Hold ⌥ while dropping a file to keep its path instead of copying it.** The file stays where it lies, and the note links to it: the way to mention a film on an external disk without a copy of it in the notes folder.
- **The attachments page lists every kind of attached file**, with a filter for video, audio and other files, and a card that opens what the app does not draw.
- «Open PDF» in a note now opens the document with the system's viewer instead of a page of the app's own window around the document. The frame of the PDF's pages inside the note stays.

### Changed

- **Dates in note names are ISO: `День 2026-10-14`, not `День 14.10.2026`.** A list of files sorts by text, and day first sorted a journal by day, then by month, then by year: the first of every month came before the second of any, whatever the year. Monthly notes are `2026-10`, quick notes `2026-10-14 08-40-12`, and dates shown in lists follow the same form. A date with a time still reads as a phrase («19 окт. в 21:22»). Notes already named the old way keep their names.

### Fixed

- Attaching a large film writes it to disk once instead of twice, and the ZIP export of a note refuses a bundle over 256 MB with a plain sentence instead of freezing the window while it builds one.
- A file that is neither a picture nor a PDF is handed over as a download, never drawn inside the app's own origin: a note from someone else's vault cannot run a page here.
- «1:1» had the same suggested name in both languages, and only the date format hid it; the Russian one is «Встреча 1-1» now.

## 1.27.5 — 2026-12-11

### Fixed

- Editor footer on phones: property labels no longer overlap neighbouring buttons, and footer actions are full 44px touch targets.
- Saving names the reason (path, foreign address, foreign origin) instead of one line for every refusal, and text typed just before leaving a note or closing the window reaches the file.
- The slash menu filters by what was typed after `/` (including Cyrillic and IME input) and deletes the whole trigger; menu hover now highlights the item under the pointer.
- The trash answers before any permanent delete: where the files lie, that nothing deletes itself, and when each note was deleted.
- Typing during a save is never overwritten by the older snapshot, and a note changed on disk by a sync reloads cleanly while preserving unsaved edits through the normal combine path.
- Dialog headings follow the page heading in screen-reader order.

### Changed

- Startup loads less up front: settings, trash, search results and dialogs load on first use, and the note tree pages 50 children at a time.

## 1.27.4 — 2026-12-09

### Fixed

- The board-card e2e helper now waits for the editor shell and title field by stable selectors instead of an English placeholder.

## 1.27.3 — 2026-12-09

### Fixed

- The board-card e2e helper now waits for the note route and retries once if excerpt hydration replaces the card before the click lands.

## 1.27.2 — 2026-12-09

### Fixed

- The release job now checks out the repository before reading `CHANGELOG.md`, so tag builds can publish their notes and artefacts.

## 1.27.1 — 2026-12-09

### Fixed

- Lazy-loading a note-tree folder no longer replaces its row or loses keyboard focus, so Enter opens and closes it exactly once.

## 1.27.0 — 2026-12-09

### Added

- Search now paginates with “Show more”, a total count and `path:` values that may contain spaces without quotes. The note tree loads folders on demand, and MCP can page through tree children, trash and attachments.
- Embedded notes render full Markdown, including tables, images and nested embeds, with visible cycle and depth limits. Third-party sync conflict copies can be previewed and conservatively merged before the copy is moved to recoverable trash.
- MCP can rename and move notes, restore trashed notes, and upload, read, rename, trash and restore image/PDF attachments. Git, terminal, settings, folder mutation and permanent deletion remain unavailable.

### Changed

- Full vault indexing runs in an Electron utility process, so a large library no longer blocks the desktop window. Print and PDF use the interface theme, radius and line height.
- Branch pushes run CI only; `v*` tags run Desktop Builds and publish release notes extracted from the matching `CHANGELOG.md` entry. The separate release workflow is manual recovery for existing artefacts.

### Fixed

- Attachment REST and MCP now share one service for path confinement, MIME and size checks, locked-note handling, recoverable trash and collision-safe restore.

## 1.26.1 — 2026-12-09

### Fixed

- MCP search now honours `search_content`, so AI clients can find text inside note bodies as well as titles, tags and properties.

## 1.26.0 — 2026-12-09

### Changed

- Updated `@monos/ui` to 3.5.0. Selected, pressed and current states now use the kit's accent role consistently across filters, navigation, settings, editor panels, conflict choices, history and attachments.
- Updated Mermaid, KaTeX, DOMPurify, markdown-it, PostCSS and Lucide to patched releases. The production audit has no high or critical findings; the remaining Svelte advisories apply to SSR, which this app does not use.
- CI now runs the real backend, frontend, Electron, documentation, build and dependency checks instead of placeholder commands.

### Fixed

- Phone access can no longer change the desktop agent command, use the stored GitHub credential or trigger Git writes. Only appearance and reading preferences are shared with another device.
- A failed save no longer discards the draft when switching notes or closing the app. Ctrl/Cmd+S saves immediately, and large Cyrillic notes are checked against the browser's keepalive limit in bytes.
- Print, ZIP import, publish, clipper and trash restore refuse paths that lead outside the notes folder through symlinks.
- Saving a note no longer overwrites a neighbouring `<note>.tmp` file, uppercase `.MD` and `.TXT` notes are indexed, and signal shutdown leaves the final save to the Electron shell.
- Embedded notes refresh after their source changes, and the editor loads only when a note is opened.
- Selected controls keep their accent surface under hover and keyboard focus. Map zoom controls and the Help section pager now provide 44px touch targets on phones.

## 1.25.1 — 2026-12-01

### Changed

- The board no longer repeats the notes-folder path. «+ Folder» now stands before «+ Note» in the sticky bar, with the same order in the phone header; tags sit below the creation buttons on the right, and tag filters and card tags use solid, consistent controls.

## 1.25.0 — 2026-12-01

### Added

- MCP support for AI apps, off by default. A local client can search, read, create, update and move notes to the recoverable trash, read the note tree and backlinks, and use note resources and prompts. Connect over Streamable HTTP with the separate MCP token, or use the stdio command that bridges to the already running app. MCP stays on this computer even when phone access is on, and never exposes the terminal, git credentials, settings, attachments, lock bypasses or permanent deletion. The complete guide is `docs/MCP.md`.

### Changed

- Updated the HTTP body parser, upload handler and query-string override to patched releases; the production dependency audit is clean.

## 1.24.18 — 2026-12-01

### Fixed

- Pinned notes no longer push the tree down through an 88px empty gap. With pins present the tree heading keeps its 32px reading height and the first row starts no more than 48px below the pinned list; without pins the heading still lines up with the app's top row.

## 1.24.17 — 2026-12-01

### Fixed

- The notes tree no longer adds a second left gutter. Its icons now sit 16px from the sidebar edge, level with the header, instead of starting at 24px after the container padding and the row padding stacked.

## 1.24.16 — 2026-12-01

### Changed

- The interface kit is updated to `@monos/ui` v3.4.0. The app keeps its own layout and wording; the update brings the kit's current overlay, focus and component fixes.

### Fixed

- Inline and fenced code in the rich editor use Medeo Mono, like the source view and the rest of the app's code, instead of the system monospace face.

## 1.24.15 — 2026-12-01

### Changed

- The template library opens with the ready sheets and puts personal templates after them. «Topic map» and «Atomic note» replace MOC and Zettel, the Russian tags are translated, and creating a note from a card is a bold word rather than a sixth filled button; «New template» is the page's one filled action.
- The board has one clear way to write. The sidebar's create control is a quiet icon, and the dashed invitation is not drawn inside a folder group, where it read as if that folder were already chosen.
- The Settings strip calls its second question «Sync» and offers «Set up sync» when it is not connected. The sync section says plainly that devices meet through the person's own private GitHub repository, and the palette describes the action as sending changes and receiving new ones.
- «Show file» sits with the note's file actions, apart from the reading mode «Text only». The note menu scrolls inside a bounded height on a phone instead of covering the note from title to footer.
- Help names the phone's header «+», keeps keyboard keys in the shortcut table, and gives the phone's scrolling section strip a visible next control.

### Fixed

- The Library row now marks Tags and Saved Searches as the current place while their panels are open, instead of leaving the row unmarked on the board.
- Phone help no longer sends a reader to the «+ Note» button in the filter bar: that button exists on a computer, while a phone creates from the «+» in its header.

## 1.24.14 — 2026-11-30

### Changed

- The note menu is grouped: state, the note itself, the file, the view, and «Move to trash» apart from all of them. Thirteen rows on one sheet put «Pin» beside «Copy file path» and left the destroying action telling itself apart by colour alone. On a phone the two rows that need a desktop — «Copy file path» and «Show file in Finder» — are gone, and so is the terminal.
- «Print all notes as one PDF» is a quiet word again. Framed beside «Download ZIP» it was the loudest thing in the backup block while being its rarest action; the two archives keep their frames.
- A template card offers making a note and not hiding the template: «Create note» stands first in a frame, «Hide template» follows as a quiet word. Inside the first group the plain sheets come first — a chapter, a lecture note, notes on a book — and «Topic / MOC» and «Zettel» moved down, where a person arrives later.
- The board says where the notes live along the left edge the cards stand on, instead of in the middle of the row.
- Settings opens its strip with a name of its own, «This computer», so on a phone the folder and the repository no longer read as the first block of whichever part is marked above them.
- Help names the button before the key: «+ Note» and «New note», with ⌘N offered as the desktop way. It also answers what happens to the notes if the app is deleted, and what a locked note leaves in the file — the text is cipher, and another editor cannot read it.

## 1.24.13 — 2026-11-30

### Fixed

- A press inside «Fields» or «Export» no longer closes the panel before the button runs. Moved under «…», the panels stopped sitting inside their own anchor, and the away-press check took every click inside them for a click outside; export did nothing at all.

### Changed

- The bottom row of a note holds what changes the note: the folder, the tags, the due date, the links, the marks of state, and «…». The note's fields, its history, export and «Move to trash» are named in the menu, on a computer exactly as on a phone — eleven icons of one weight put «To trash» next to «Tags», and a destroying action beside an everyday one reads as another everyday one.
- A phone's formatting row now shows the headings. The four view settings — type size, measure, leading and the writing preset — stood last in the row and pushed the headings and the checklist past the right edge of a scroll nobody could see the end of; they wait in «…» with their names and a mark on the value in force, together with «Checklist» and «Quote».
- Help names the sections that exist: the folder is in «Data», GitHub in «Sync», the phone in «Devices». Before the table of keys it says the keys work in the desktop app, because on a phone there is no keyboard to press them on. The buttons that moved into «…» are named where they now live.
- The template library opens with what a person writes. Its first screen was a daily note, a weekly review, OKR, the Eisenhower matrix and GTD, and a writer looking for a chapter left the screen.
- The three cards of «New note» say which of them the «Create» button makes: the blank one is marked «default», and a line under the title says the same. Three cards of one weight left a person guessing what would appear after the press.
- The sync block leads with «Sign in with GitHub» instead of describing the three fields as the whole setup: the fields are the manual way in.

## 1.24.12 — 2026-11-30

### Changed

- The board names the notes folder as a place, not as a printout. A caps label, wide letter-spacing and a monospace `/var/folders/…` line read as diagnostics; the sentence now says where the notes live in the interface's own letter, shows the folder's last steps, and the whole path is one tap away — tooltip, «Данные», «Скопировать путь», «Показать в Finder».
- The map fills its field. The fit stopped at a scale of 2.2 however much room was left, so six notes sat in one blob in the middle of a thousand pixels of emptiness; four readers of a review said the map answered nothing. Dots start at 5px instead of 3.2, and the count under the field is written at reading size instead of a whisper.
- The keyboard ring is the theme's accent, drawn away from the edge. In the theme's own ink it made a filled button look like a frame inside a frame — two dark lines with a light gap — and «+ Заметка» under the keyboard read as a broken border. A ring in another colour is a ring.
- «Печать всех заметок одним PDF» is a framed button again. Made a quiet word last round, it read as a caption to the button beside it, and two readers said they would walk past the export they were looking for.

## 1.24.11 — 2026-11-30

### Fixed

- «Выбрать папку…» no longer runs into its own frame. The framed button carried a host `px-0` that beat the padding of the kit, so the label sat flush against the border and the ellipsis crossed it; three readers of a review took the one control that changes where notes live for a button already pressed, or a broken one. The frame now has air on both sides.
- «Скачать ZIP», «Выбрать ZIP» and «Печать всех заметок одним PDF» in «Данные» read as actions again, not as section headings. Bold caps words without a frame looked the same as the title above them; the two archives are now framed buttons and printing is a word that takes a plate on hover.
- The pair in «Новая заметка» stands at the right edge and is a size larger, with air around both words. «ОТМЕНА» ran along its own border and the two buttons sat at the left edge of a dialog whose form ends at the bottom right, so the last thing a person sees looked like the least finished.
- Help is set in the letter of a note, not a size smaller. The measure came last round but not the type, so a line held about a hundred characters instead of eighty, and three readers said the text had become no narrower, only smaller. Lists and code inside Help follow the same letter as its paragraphs.

## 1.24.10 — 2026-11-30

### Changed

- The strip Settings opens with asks two questions and offers no third answer. «Сменить папку» stood beside «Показать в Finder» and «Скопировать путь» as an equal command, so three buttons answered one question and a reader could not tell which of them the app expected. The folder is changed in «Данные», where the full path and its copy button already are, and the strip keeps the two things it can do to the path it names.
- Help reads at the width of a note. Round after round its readers called it documentation, and the reason was the line: a paragraph across a 1440px window is two hundred characters. The text now follows the content width setting, as the note body does.

## 1.24.9 — 2026-11-30

### Changed

- The three commands the palette suggests over a note search stand under their own heading, «Frequent commands», and the sentence that says nothing matched comes first. Under the heading «Commands» three readers read the rows as the answer to their query.
- «An empty field shows every command» is said once, in the empty result, and no longer in the subtitle, where it wrapped over the key hints.

## 1.24.8 — 2026-11-30

### Changed

- The palette answers a query that matches no command with the three commands a person reaches for first — new note, sync, quick open — under the heading they belong to. Four rounds of readers took an empty «Commands» section for «this app has none», and the line that explained it made the palette read like a note.

## 1.24.7 — 2026-11-30

### Fixed

- The list of Settings sections marks one place again: hovering a neighbour painted the same box as the open section, and two readers of a review saw two sections marked at once. Hover moves the colour of the text only.
- The palette says «an empty field shows every command» once, in its subtitle. Repeating it in the empty result put the same sentence twice within a hundred pixels.

## 1.24.6 — 2026-11-30

### Fixed

- The marked part of Settings is the part on screen. The list named the last heading that crossed a line near the top, so half a screen of «Data» was labelled «Appearance», and three rounds of a review read the tabs as wrong.
- The palette says in its own line that an empty field shows every command. The explanation after an empty result helped, but two readers still took the palette for a list of links.

## 1.24.5 — 2026-11-30

### Changed

- A note opens in a narrower column by default: about 74 characters a line instead of a hundred. Two of six readers of a review asked for the measure «Только текст» gives, and a hundred characters is not a measure to read prose in. A width chosen in the menu is kept as it is.
- The folder line on a phone ends with an arrow and is underlined. Underlined grey text read as a caption, and five of six readers said they would never have tapped it.
- The top of Settings copies the folder path on any screen, next to the button that shows it in Finder. Copying works everywhere, showing in Finder does not: on a phone the reveal has nothing to open.

## 1.24.4 — 2026-11-30

### Changed

- On a phone the notes folder is one line with the folder's last steps, and a tap leads to the whole path in Settings → Data. The same answer in four rows pushed the first card to the middle of the screen, and five of six readers of a review asked for it to be folded away.
- The palette says when a query matches no command: «No command matches «глав». Clear the field to see them all». Silence read as «there are no commands here», and two readers said so.
- The search field's tooltip is one sentence. The operators were printed there in full, and four readers read the hover as the app teaching them syntax instead of searching. The table lives in Help, where a person looks for it.

## 1.24.3 — 2026-11-30

### Changed

- The board says where the notes live above the cards, under the filters. The line was at the foot of a long board, past the last card, and all six readers of a review said they could not tell where their notes were.
- On a phone the way to write is a square plus in the header, not a labelled pill. The word took a third of the row and squeezed the search beside it into a strip; the name is still there for a screen reader and on hover.
- The notes folder in the top of Settings is named by its last steps without a leading ellipsis: `Monos/notes`. `…/monos-e2e-ABU5ND/notes` read as a file that failed to open, while the whole path and its copy button wait in the Data section.
- The review screenshots now stand in for the desktop shell, so the board's folder line, Show in Finder and Copy path appear in them at all, and the Data section is one of the frames.

## 1.24.2 — 2026-11-30

### Changed

- On a phone the board writes through one button in the header, and the floating one is gone. It sat over the last card, and three readers caught themselves tapping it while scrolling. The filter row keeps its own «Заметка» from the tablet width up, so a screen never shows two ways to the same thing.
- The board names the notes folder in full instead of its last steps. `…/monos-e2e-…/notes` was a path nobody could check in Finder, and two readers said it left them unable to tell where their notes were. A long path wraps to a second line there, where there is room for one.
- Settings → Data copies the folder path with one button, next to the one that shows it in Finder. A path a person can paste is a path they can check, back up or quote, and retyping it from a screenshot is not that.

## 1.24.1 — 2026-11-30

### Changed

- The notes folder is written as a person reads it: the last steps of the path in the line, the whole path in the tooltip. `/var/folders/…` printed in full read as "your notes are in a temporary folder", and four of six readers named it as the reason they would not trust the app.
- The board's row has one height: the tag chips, the order box and «+ Заметка» stand 44px tall, and the button closes the row at its right edge instead of sitting between the filters.
- On a phone the formatting row starts with bold and italic: undo and redo were first, and the two things a thumb reaches for were pushed off the edge.
- The save line on a phone reads from the left, like a status line, instead of floating in the middle of an empty strip.
- The board's folder and date on a card are written in ordinary words. Nine cards of CAPS WITH TRACKING above the excerpt were all shouting, and the title should be the loudest thing on a card.
- In the palette a command is matched by whole words, not by letters scattered through its line: «глав» reached «Горячие клавиши» through the letters inside «клавиши», and a note called «Глава 2» was pushed to the third section.

## 1.24.0 — 2026-11-30

### Added

- The board has a way to write on it. On a phone a large button sits at the bottom right, under the thumb; on a desktop the same action stands in the sticky bar, in sight while the cards scroll. Four of six readers looked for it on the board, found only the sidebar behind a menu button, and stopped there.
- The note says where its file is: the folder button carries the path of the .md file in its tooltip, and the menu by the last button copies that path or shows the file in Finder. A reader who wanted to open the note in vim had to go to Settings to guess.
- The trash answers the two questions asked before pressing "Delete forever": the files wait in the hidden `.trash` folder inside the notes folder, nothing is deleted by itself, and every note says when it was deleted.

### Changed

- On a phone the board has one way to write, not two: the large button at the bottom right, and the invitation card steps away there. Five of six readers asked which of the two they were supposed to press, and the floating one covered the last card.
- On a phone the order of the board is named in a word that fits — «Недавние» instead of «НЕДАВН…».
- Three pinned notes are shown on a phone, the rest wait behind "Показать все": fifteen pins took the whole panel, and the folders a person came for started below the fold.
- The map no longer writes a name over a neighbouring dot. A label that would cover another note's dot is dropped, so a name means the dot under it.

## 1.23.9 — 2026-11-30

### Added

- The palette runs commands, not only finds notes. Sync now, change the colour theme, the keyboard table, the notes folder in Finder — and each one finds by the words a person actually types: «коммит» and `git` reach Sync, «shell» reaches the terminal. Three of six readers typed a command, got notes, and closed the palette.
- The note's bar tells where its changes are in the repository: a branch icon that is quiet grey when everything is sent, yellow with unsent changes, red in a conflict, and sends on a press. Trusting the app with work notes needs that answer in the note, not behind Settings.
- ⌘⇧S syncs, and the Help lists it.

### Changed

- On a phone the note's bar carries what changes the note — folder, tags, due, links — and the menu by the last button carries the rest: fields, history, export. Eight cells of 44px do not fit into 390px, so for three rounds the labels collided and the counters hung over their neighbours.
- The save line on a phone is a quiet strip above the bar instead of a bordered box that read as an input field.
- Settings answers the two questions it opens with: the notes folder now has «Показать в Finder» and «Сменить папку» beside the path, the heading that repeated the nav item is gone, and the language select no longer stretches across the column.

## 1.23.8 — 2026-11-29

### Added

- The board can be read by project: one heading per folder, loose notes last, and the colour grouping steps aside when it comes on. A folder with two hundred notes was one sheet with a small grey word on each card.
- The note's bar says when the text last reached the file — "Сохранено, 21:50" — and says plainly when it has not. The word "saved" used to flash for three seconds and go, so a written note and an unwritten one looked alike.

### Changed

- The formatting row keeps the everyday shape of a paragraph and four rare tools at most, however wide the window; the rest wait in the menu by name. Seventeen glyphs of equal weight read as a control panel, and the person who wanted to write instead went looking for the width setting.
- The map names its notes in a young vault. By links alone every note stayed a nameless dot in an empty field.
- Favourites and attachments share one empty screen with the trash and the map: a title and the sentence after it. Three screens had three shapes.

## 1.23.7 — 2026-11-29

### Added

- «Только текст» is a switch in the note's own header, remembered across notes: one column of about 68 characters, no sidebar, no toolbars, no counters. The mode existed behind a menu item and a key, so the people who wanted it never found it.
- Settings open with the two answers people came for: the notes folder with "Show in Finder", and the repository line — branch, how many changes have not left this computer, when it last synced. Both used to sit behind tabs.
- A lecture and a chapter joined the template library. Everything there was planning, and a person who writes or studies closed that screen.

### Changed

- Phone footer buttons share the width of the bar and keep a gap, so neighbouring names no longer run together and no word is cut.
- The command palette's second line lost its capitals and no longer repeats a whole template description cropped to "…": the category is enough to tell two templates apart.

## 1.23.6 — 2026-11-29

### Added

- The writing preset is one press above the text, not a trip to Settings: the row over the note carries a feather that turns it into a page — serif, a measure of about 65 characters, ordinary leading. A person writing prose had to gather three settings from two panels before the first paragraph.
- The sidebar's foot says where you are: the place behind "Library" takes a checkmark in its menu and the row itself takes the surface while you stand inside it, and Settings marks the open settings screen. Four different screens lived behind one row that looked the same everywhere.

### Changed

- The four rows of the sidebar's foot are set the same way. The sync row was 12px in a 14px foot and read as a different screen's text.
- Phone footer buttons share the width of the bar instead of standing 44px each, so "История" is no longer cut to "Истор…". A cut word names nothing, and the bar exists to name its buttons.
- Settings' strip marks the open part with a strip of colour on its left; hovering a neighbouring part no longer looks like a second selection.
- The favourites list reads from its left edge. The name sat in the middle of the row, where nothing else in the app is.

## 1.23.5 — 2026-11-29

### Added

- A writing preset in Settings → Appearance: serif, a measure of about 65 characters, ordinary leading, in one press. Writing prose used to start with finding four separate settings.
- ⌘⇧F in a note leaves only the text: the sidebar, the formatting row and the footer go together, and Esc brings them back. On the board the same key still searches.
- Notes as source, kept as a setting: the switch in the note header remembers, and Settings → Appearance shows it, so a note read as Markdown opens as Markdown next time.
- The board names the folder the notes live in, with New folder and Show in Finder beside it. Where the files are was only in Settings → Data.

### Changed

- Connecting a GitHub repository no longer uploads anything by itself. Uploading is a switch, off until it is turned on, and the Sync button says how many files it will send before it is pressed.
- On a phone the note's footer carries a short word under every icon, the settings sections wrap instead of running past the right edge, the command palette drops its key combinations, and the formatting row fades at the edge while there are buttons beyond it. Eight bare icons were eight guesses.

### Fixed

- The help said deleting a folder was immediate and permanent and that folders never reach the trash, while the app has moved whole folders there for months. It says what the app does now, in both languages.

## 1.23.4 — 2026-11-29

### Changed

- One top row on every screen. The app bar was 53px with 36px icon buttons while a note's own top row was 56px with 40px ones, so the same button (the sidebar toggle becomes the back arrow) stepped down four pixels and moved sideways whenever a note opened. Both are 56px now, with 40px controls on a computer and 44px centred on a phone, and the sidebar's heading takes the same row instead of ending thirteen pixels above the bar's edge.
- A phone's app bar was 61px against the 56px of a note's row; the sidebar's sheet put its close button six pixels below the button beside it. Both sit on the one row now.

## 1.23.3 — 2026-11-29

### Added

- Signing in with GitHub, for a build that carries its own OAuth app: the app shows a short code, the person types it on github.com and the key stops being the only way in. No client secret is stored, and the token goes into the same keychain entry the key used — a vault that already had a key still sees the button, because that is exactly who needs to replace it.

### Changed

- Settings are a page of the window, not a window of their own: the note list stays beside them, the back button is where every other page has it, and ⌘W on that page returns to the board instead of closing a second window.
- A link to the outside world opens in the person's browser from every window of the app. The settings window had no such rule, so the GitHub sign-in page opened inside a window with the app's own traffic lights and no address bar — which reads as the app asking for a password.

## 1.23.2 — 2026-11-29

### Changed

- Upper-case labels come in one letter-spacing and the small heading above a section in a second one. Eight to twelve values had grown for the same look, so a label on the board, a label in Settings and a label in a dialog were spaced three ways. Barely visible one at a time; the interface read as slightly out of tune.
- The gaps between things are 4, 8, 12, 16, 24, 32 and 64 pixels, and 48 stays as the page's side margin. A gap of 20 had no role and showed up 55 times — Settings mixed 16 and 20 between sections of one list — and 28, 40 and 80 stood in a few places where nothing else did. A card is 16 everywhere, and 12 on a phone for the card and the gap around it together.

### Fixed

- The map was the only page whose title was smaller than the title everywhere else.
- The sub-headings on the welcome screen, in the help, on a locked note and in the sidebar sat between the text and a title, at a size of their own; they take the size in between.
- A card in the trash carried a single size while a card on the board stepped up on a wide screen.

## 1.23.1 — 2026-11-29

### Fixed

- The desktop build of 1.23.0 stopped at its own checks: the sort menu on the board leaves the page with a transition, and a test runner in which nothing moves waited for an animation that never finishes. Nothing changes in the app — this release is the same one, built and published.

## 1.23.0 — 2026-11-29

### Changed

- The interface kit is the current one (3.0.0). A button shows its rank now: one filled button per screen — the main action — a framed one for a second action of the same weight, and words, with a plate on hover, for everything below that. A filled red button marks what destroys, and it stands in the confirm dialog rather than on a card or in a row of a list. Every button used to be words, so the main action, a passing link and a quiet one looked alike.
- A dialog's footer no longer keeps its own copy of that look: Cancel is framed and the confirm is filled, in create, rename, confirm and info alike.
- The note colour, the day chips and the conflict choices show which one is chosen. They named a variant the kit never had (`ghost`, `outline`), both fell back to the same button, and the chosen one looked exactly like the rest.
- In a field, focus is full ink at two pixels instead of a lighter shade of the same grey, and a control's edge is darker — three to one against the page and against a card in every theme. Under a finger every control is 44 pixels tall, a tablet included, not only a narrow window.
- Menus, popovers and dialogs grow from the trigger they belong to and leave faster than they arrive; with reduced motion the state simply changes.

### Fixed

- The command menu of «/» no longer slides over the line it belongs to. When the commands are taller than the room under the caret, the menu stays under the caret and scrolls, and the arrow keys keep the highlighted command in view.

## 1.22.1 — 2026-11-02

### Fixed

- The tag list on the board (the "All tags" menu) and the link bar of the editor centred their labels. A button centres its text, and the label sat in a box stretched over the row; the box now aligns left, as every list does.
- In a window with the app's own top strip (macOS, Windows), the sidebar and the Structure column of a narrow window began at the very top and put their close cross on the traffic lights. They now begin under the strip.
- Settings, sync: the two "send my changes" checkboxes stood side by side in one line; they are one under the other.

## 1.22.0 — 2026-11-02

### Added

- The agent button in the terminal has an arrow beside it: a menu of the agents found on this computer, the one in use ticked, and "Another command…", which opens a field to type any command and runs it in the folder of the open note. Before, only the agent chosen in Settings could be started, and that was Claude Code until someone found the setting.
- The app looks for agents itself. The desktop shell asks the person's own shell (login and interactive, so nvm, Homebrew and `~/.local/bin` are seen) and the folders of PATH which of the known commands exist; Settings lists the found ones first and marks the rest as not found, but they can still be chosen.
- The catalogue grew from five agents to twenty-one: Claude Code, Codex, Gemini CLI, OpenCode, Cursor CLI, GitHub Copilot, Qwen Code, Droid, Auggie, Mistral Vibe, Cline, Aider, Goose, Amp, Crush, Kiro, Kilo Code, Grok, Junie, Codebuff and OpenHands.
- Each agent has its own coloured mark instead of the grey robot, in the terminal, the Settings list, the "Ask the agent" menu item and the bottom bar of a note the agent changed. The marks are drawn in the app (no remote assets) and are simplified glyphs, not the companies' exact logos.

### Changed

- "Ask the agent about this note" starts agents that cannot take a question on their command line (Aider, Goose, Amp and others) without typing one, instead of passing the question as a file name.

## 1.21.0 — 2026-11-02

### Fixed

- Search results showed the time the index first saw a note ("Today, 01:09") instead of the date it was changed. The result now carries `modified`, which the card prints first.
- Settings: the part names in the left column stand at the left edge instead of the centre.
- Favorites and the "page not found" screen start at the same left edge and top as every other page; before, their column was centred and narrower.
- Attachments: "Recently deleted" looked like a section title above the grid. It is a button with a trash icon at the right edge. The filter chips are 36px tall on a phone, the map's zoom buttons 40px.
- The due-date popover lays its quick choices out two by two; "In a week" no longer stands alone on a line.
- Notes table: a cell with no value shows a short rule instead of nothing, so an empty row no longer looks like a table that failed to load.
- Settings: the colour theme names are no longer cut with an ellipsis in a window 1024 to 1100 pixels wide; six cards in a row start at 1280.
- A note, a selection or a folder moved to the trash leaves the board at once, and the board no longer logs a 410 for the card of a note that is gone.
- The folder and note menus in the sidebar carry icons, like the card menu on the board.
- On a phone the path above a note reads "… / Folder" instead of three parts cut at both ends, and the strip of Settings parts no longer shows a scrollbar.

## 1.20.0 — 2026-11-01

### Added

- The agent starts where you are: Start and Ask the agent open the shell in the folder of the open note, one terminal tab for each folder ("claude (Work)"). Before, every launch went to the whole notes folder, whatever note was open.
- A note the agent changed shows a blue icon in its bottom bar, one press from the review.

### Fixed

- Notes table: after typing in the filter, the first click on a cell did nothing, because the suggestions under the field left the page and the table jumped up under the pointer. They now float over the table.
- Notes table: column headers started 12 to 20 pixels to the right of the values under them; they line up now.

## 1.19.2 — 2026-10-28

### Fixed

- The terminal measures its cell after Medeo Mono has loaded, so the text no longer comes out spaced for another font.

### Added

- The terminal shows the icons of a shell prompt (the git branch, powerline) with the bundled Symbols Nerd Font.

## 1.19.1 — 2026-10-27

### Changed

- Medeo Sans is the default interface face; code stays in Medeo Mono. A saved JetBrains Mono (the old default) becomes Medeo Sans.
- The landing page keeps its section menu on a phone, and lists the look of the app before the optional sync.

## 1.19.0 — 2026-10-27

### Added

- On macOS and Windows the window has its own top bar: one strip, the same on both systems, that the window is moved by. The traffic lights and the Windows buttons stay the system's, tinted to the theme.
- Medeo Mono, Medeo Sans and Medeo Pixel ship with the app (Latin and Cyrillic, real italics). Medeo Mono is the default face.

### Changed

- JetBrains Mono, Inter and Source Serif 4 are gone from the font list. A saved choice moves to Medeo Mono or Medeo Sans, and a serif moves to Georgia.
- The landing page: a compact footer, larger tap targets, a copy button that still works when the browser refuses the clipboard.

## 1.18.0 — 2026-10-25

### Added

- The editor shows four more things the file could already hold. `==highlighted==` is a highlight, `H~2~O` a
  subscript and `x^2^` a superscript; each has a button among the extra tools of the toolbar and an input rule (type
  `==text==`). A footnote reference `[^1]` is a small raised label and its definition `[^1]: text` is a paragraph of
  its own that can be edited. The slash menu offers heading 3 and heading 4 next to 1 and 2.
- Text that only looks like a mark stays text: `a == b`, `~5 minutes`, `x^2` without a closing caret, `\==x==`,
  anything in code, and a reference with no definition.

### Changed

- A single `~word~` is a subscript now (`~~strike~~` is unchanged). The file keeps what was written: opening a note
  rewrites nothing, and an edited paragraph writes the marks back as `==..==`, `~..~`, `^..^`.

## 1.17.11 — 2026-10-24

### Fixed

- A table whose delimiter row has one or two hyphens (`| :-- | --: |`, `| - | - |`, or a table with no outer pipes)
  is a table again. The editor asked for three hyphens, so these tables stayed as lines of text; Markdown only needs one,
  with a colon at either end for alignment. The file is not changed by opening it.
- Headings of level 5 and 6 are headings in the editor. The schema listed levels 1 to 4, so an H5 was drawn as big as
  an H1. They now come in decreasing sizes and keep their level when the heading is edited.

## 1.17.10 — 2026-10-24

### Fixed

- The terminal's tab strip scrolls when the shells do not fit, and the shell that was just opened or picked is brought
  into view. The strip had no room of its own (a `<div>` around it was never closed), so the buttons at the right
  moved with every shell and the sixth one ran past the window edge.
- The "Create from template" dialog scrolls the way it was meant to. The whole dialog used to grow taller than the
  window and scroll as one (the buttons left the screen) because the kit's Modal wraps its content in a block that
  did not take the height of the window. Now the template list and the preview scroll each in their own column and the
  buttons stay at the bottom; the template editor form is the same. Template cards read left aligned like the rest.
- "Run Claude Code" and "Review changes" have a row of their own under the tabs, flush right, and stay where they are
  however many shells are open. The menu and the hide button stay at the right of the tab row.

## 1.17.9 — 2026-10-24

### Fixed

- macOS no longer says that "support for Intel apps is ending" for the Apple-silicon app. The packages with native code
  (better-sqlite3, node-pty) ship a prebuilt binary for every system and processor, and the build had copied them all
  into the app, among them an Intel `spawn-helper`. After packaging, a macOS build now keeps the prebuilds of its own
  processor only (`scripts/prune-prebuilds.cjs`): no Mach-O file other than arm64 is left in the arm64 app, and the
  database and the terminal files still load.

## 1.17.8 — 2026-10-24

### Fixed

- The hint of an icon button (the "More" button at the right of the note's footer was the visible case) is placed
  again. Since the move onto the kit the button's node was never handed to the hint, so the hint had no position: it
  was drawn on top of the button and ran past the window edge. It now sits above the button, aligned to its right edge
  and inside the window. The same node reaches the panels that give focus back to a button when they close.

## 1.17.7 — 2026-10-24

### Changed

- Every menu now looks the same. The sort menu, the context menus of the sidebar and of a board card, the terminal's
  menu and the editor's view and more-tools menus share one panel and one row: sentence case, left aligned, the same
  height and spacing, a coloured row only for the destructive one (`lib/menu-style.js`). The sidebar menu used to be
  upper case, widely spaced and centred, the card menu bold.

## 1.17.6 — 2026-10-24

### Fixed

- A choice kept on the server (sort order of attachments, board columns and the like) is no longer undone by a reload right
  after the click. The reloaded page could read the settings before the write from the closing page had landed, and the
  older server value won. A choice the server has not confirmed is marked in the browser's copy, wins on the next load
  and is sent again; the mark goes once the server has it.

### Changed

- Pinned notes in the sidebar show the note name only. The folder line under each name read like a second note in the
  list and was hard to tell apart; the path is still shown inside the note once it is open. The rows now follow the
  tree's numbers: 32px tall, 4px apart (they were 2px) and the same right edge (they ran 8px past it).

## 1.17.5 — 2026-10-24

### Fixed

- The app no longer freezes on launch while macOS asks for the keychain password. Loading the settings used to decrypt
  the GitHub token every time, and after an update the keychain asks again (the signature changes), so the window stayed
  empty until the password was typed. The settings now answer with `git_token_set` only; the token is read from the
  keychain on its own route when a GitHub call really needs it (the sync section of Settings coming into view, a
  sync). Signing out clears the token at once. Saving the settings never writes an empty token over the stored one.

## 1.17.4 — 2026-10-24

### Fixed

- The macOS app opens after a download. The build had no signing identity, so the bundle's seal did not match its
  `Info.plist` (`codesign --verify` failed with "code has no resources but signature indicates they must be present"),
  and with the quarantine mark a browser puts on a file macOS did not start the app at all. An ad-hoc signature over the
  whole bundle (`scripts/adhoc-sign.cjs`, run after packaging; a real identity is left alone, and the build fails if the
  signature does not verify) puts it on the usual path for an app that is not notarized: macOS says it could not check
  the developer and **Open Anyway** in Privacy & Security opens it, as the release notes describe. Checked on a copy of
  the arm64 build with the quarantine mark set: it reaches that dialog; the 1.17.3 build did not start.

## 1.17.3 — 2026-10-24

### Fixed

- Text buttons in the first-run cards and in the New note dialog line up with the text above them instead of standing
  16px to the right of it.
- 1.17.2 was tagged but never published: its macOS Intel build could not download headers from electronjs.org. Its only
  change, the sound library in the Linux package, is part of this release.
- The packaged macOS app (arm64) was built and run for this release: native menu, window, backend on a random port,
  Cyrillic note create and search, the New note command from the Note menu.

## 1.17.2 — 2026-10-24

### Fixed

- The Linux `.deb` now declares the sound library it needs (`libasound2t64 | libasound2`). A minimal Ubuntu install
  without it could not start the app at all. The package was installed and run in an Ubuntu 24.04 container for this
  check: the app starts, the backend answers, a note named `C# notes` is created and trashed to `notes/.trash`.

## 1.17.1 — 2026-10-24

### Fixed

- A note that ends with a horizontal rule, a code fence, a table or a list no longer gets its last block glued to the
  text you type after it (`***` followed by `QQ` was written as `***QQ`, which destroyed the rule). The desktop
  builds of 1.17.0 stopped on this, so 1.17.0 has no installers; 1.17.1 replaces it.
- A mixed bullet and task list stays one list after an edit, and table column alignment survives an edit.
- On a short phone screen the editor keeps 61% of the height for text (the header, toolbar and footer compact when the
  keyboard is up), and renaming a note into the name of a trashed one explains itself and offers to restore it.
- The interface kit is `@monos/ui` 1.5.3: no Svelte warning from its fields, and a focus trap that skips controls
  that are not in the tab order.

## 1.17.0 — 2026-10-24

A release-readiness pass: a QA review of the backend, the interface and the user paths, and the fixes it led to.

### Security

- With network access on, the clipper token is no longer handed to other devices, and the GitHub token is returned only
  to this computer. Publishing and the settings routes that write outside the notes folder are this-computer only.
- The notes folder's `.git`, `.monos` and any dot-folder can no longer be written, renamed or deleted through the API.
  Paths are normalised once, so `notes/./Note.md` cannot dodge the trash and lock checks.
- A published or printed note can no longer carry a script: links are checked against a scheme allow-list after entities
  are decoded, and print and publish pages ship a restrictive Content-Security-Policy.
- A zip import is bounded (per entry, in total and by entry count), checks every entry name first and either applies
  fully or reports what it skipped; symlinks inside the notes folder are ignored.

### Fixed

- Notes with `#` or `%` in their name open again (the address is encoded segment by segment; a broken `%` in a page
  address no longer returns an error).
- The first-run "Start writing" button has a readable label and a 44px height.
- The editor no longer rewrites a note behind your back: strikethrough, `\|` in table cells, footnotes, `![[embeds]]`,
  fence languages, list numbering, `<` `>` `&`, task lists and the end of the file all survive; a block you did not
  touch is written back byte for byte.
- Deleting a note moves it to a hidden `.trash` folder next to its place, so the trash survives a rebuilt index, reaches
  other devices through sync and is left out of exports. Deleting a folder goes to the trash too. Folder icons and
  colours are kept in `.monos/folders.json`.
- Moving a note carries its pictures along. A trashed note no longer blocks its name; the New note dialog offers to
  restore it. Duplicates are named "copy" or "копия" to match the interface language.
- Search finds text with a double quote and text typed in a different Unicode form (`Café`, decomposed `й`).
- Saving never overwrites a file that is not valid UTF-8, and rejects names the system cannot hold on every folder
  level. A case-only rename works on macOS.
- Publishing builds the new site before replacing the old one. Errors from the API are `{ detail, code }` with no paths.
- The last moments of typing are saved when a browser tab is closed or reloaded. Board sort, columns, grouping, content
  width, line spacing and similar choices are kept on the server, so a new port on launch no longer resets them.
- Phone layout: the note footer is one row of icons, touch targets are at least 44px, a short screen leaves room to
  write, the trash notice no longer covers the sidebar footer, and the palette and the card menu work from the keyboard.
- Contrast of error, warning and success text, long titles and the conflict-copy row, the tab title of every page, and a
  real "Not found" page.

## 1.16.37 — 2026-10-24

### Changed

- The interface kit is `@monos/ui` 1.5.0: typefaces with a picker, iPhone and
  Android profiles, a mind map and a sectioned landing page. The app itself
  looks the same; it keeps its own font list in Settings.

## 1.16.36 — 2026-10-24

### Fixed

- The board's retry button and the trash notice's dismiss and undo buttons are
  kit `Button`s; the last native text buttons were left behind by the move onto
  `@monos/ui`.
- The phone note footer: the Folder and Links buttons stack the icon over the
  label again, and the property buttons wrap to a second row instead of
  overlapping the History and Export icons.
- Rows that put `justify-between` on a kit `Button` (related notes, attachment
  folders, a Settings list) spread their name and count again, and the
  ambiguous wiki-link picker stacks the name over the path. Both came from the
  kit `Button` label wrapper; the app is on `@monos/ui` 1.3.1.
- Attachments: the thumbnails, the note links and the row above the grid lose
  the kit button's side padding, so they line up with the cards and the broken
  image label is no longer cut.

## 1.16.35 — 2026-10-22

### Changed

- A housekeeping release: Playwright artifacts are no longer tracked and
  `test-results/` is ignored, so the house-style check passes on the tag.

## 1.16.34 — 2026-10-22

### Fixed

- The new-note, template, agent-review, help-result and continue-work cards
  declare `flex`, so their multi-line content stacks inside the card instead of
  spilling across the row.
- Site screenshots were taken again.

## 1.16.33 — 2026-10-22

### Fixed

- Kit `Button` keeps its label and trailing icon on one line, so the board's
  "Recently changed" trigger no longer drops its chevron under the text.
- `@monos/ui` is `1.1.20`.
- Site screenshots were taken again.

## 1.16.32 — 2026-10-22

### Changed

- The UI migration is complete: every visible button, chip, menu row, field,
  select and text area in the app is a kit primitive. The last categories were
  the note map, command palette, sidebar header/footer, favourites, trash,
  conflict views, info/confirm modals, agent settings, the wiki-link bar, the
  raw-source editor and the note table.
- Deliberate native exceptions are documented in the README: the outline drag
  handle, OS-drawn file/colour/date inputs and `TooltipIconSelect`'s transparent
  select.
- The new-note, template, agent-review, help-result and continue-work cards use
  `Card as="button"` instead of a text `Button`, so their multi-line content is
  not truncated.
- `FieldControl` gained native-listener glue in hosts that need `Enter`/`Escape`
  on a specific field.
- Site screenshots were taken again.

## 1.16.31 — 2026-10-22

### Changed

- Every native `<select>` and `<textarea>` in app components is the kit's
  `FieldControl`; the remaining text/password inputs in templates, renames,
  saved searches, agent settings, tags, folders and locks are `FieldControl`.
- Only the outline column's drag handle stays a native `<button>` (it owns
  pointer capture), and a few file/date/color inputs stay native.
- Site screenshots were taken again.

## 1.16.30 — 2026-10-22

### Changed

- All remaining native `<button>` elements in app components are now kit
  controls; only the outline drag handle stays a native button because it owns
  pointer capture.
- Note map, command palette, sidebar header/footer, favorites, trash, conflict
  views, info/confirm modals, agent settings and the editor's wiki-link bar are
  included.
- Site screenshots were taken again.

## 1.16.29 — 2026-10-22

### Changed

- The sidebar's modals and template cards are on kit controls; only the theme
  cards in Settings are rendered with `Card`.
- Settings' conflict links, publish, broken/orphan/stale lists, conflict-copy
  actions and clipper token are kit `Button`.
- Attachments' note lists, folder choices, load-more, zoom, copy and trash are
  kit controls; one test selector was relaxed for button text.
- Site screenshots were taken again.

## 1.16.28 — 2026-10-22

### Changed

- The notes table's sort headers, note links and cells are kit `Button`.
- The tag panel and saved-searches panel are on kit `Button`/`IconButton`; the
  terminal agent actions and context menu are kit `Button`.
- Site screenshots were taken again.

## 1.16.27 — 2026-10-22

### Changed

- The continue-work, rename, URL-prompt, quick-note-saved, agent-review,
  note-history, locked-conflict and first-run modals are on kit buttons.
- Help's section chips are `FilterChip`; sections, topics, results and "top" are
  `Button`; `aria-current` stays.
- Site screenshots were taken again.

## 1.16.26 — 2026-10-22

### Changed

- The template manager is on kit `Button`; the template row actions and its
  modal footer are kit controls.
- The conflict view's whole-note choices, per-region choices and Apply are kit
  `Button`; `aria-pressed` and the diff rendering stay.
- The rich editor's table/code tools are kit `Button`, and its "more" trigger is
  `IconButton`.
- Site screenshots were taken again.

## 1.16.25 — 2026-10-22

### Changed

- The rich editor's table/code-block tools are the kit's `Button`, and its
  "more tools" trigger is the kit's `IconButton`.
- Site screenshots were taken again.

## 1.16.24 — 2026-10-22

### Changed

- The new-note modal's cancel/create/open-existing/numbered-copy actions are the
  kit's `Button`.
- Site screenshots were taken again.

## 1.16.23 — 2026-10-22

### Changed

- The rich editor's find bar buttons are the kit's `IconButton`; view options
  and the "more tools" menu items are the kit's `Button`.
- Site screenshots were taken again.

## 1.16.22 — 2026-10-22

### Changed

- Settings' git authenticate/connect/sync/refresh/conflict actions and the LAN
  copy/show-QR/renew actions are the kit's `Button`.
- Site screenshots were taken again.

## 1.16.21 — 2026-10-22

### Changed

- The sidebar's "Создать", phone sync row and the review/conflict rows are the
  kit's `Button`; the create button has `tree-new-note` for tests.
- Site screenshots were taken again.

## 1.16.20 — 2026-10-22

### Changed

- The sidebar's twelve context-menu actions are the kit's `Button`; their
  custom positioning, role and destructive colour stay.
- Site screenshots were taken again.

## 1.16.19 — 2026-10-22

### Changed

- The attachments view's text actions (retry, select, trash, restore, undo,
  copy, load more) are the kit's `Button`, and its previous/next controls are
  the kit's `IconButton`.
- Site screenshots were taken again.

## 1.16.18 — 2026-10-22

### Changed

- The attachments view's filter chips are the kit's `FilterChip`, its kind and
  sort selects are `FieldControl`, and its folder picker is a `Button`.
- Site screenshots were taken again.

## 1.16.17 — 2026-10-22

### Changed

- The board's card context menu uses the kit's `Button` for its five actions
  and `IconButton` for the colour swatches; positioning and Escape stay.
- Site screenshots were taken again.

## 1.16.16 — 2026-10-22

### Changed

- The folder/category trigger in the editor footer is the kit's `Button`; the
  panel's `aria-haspopup`, `aria-expanded` and focus return stay.
- Site screenshots were taken again.

## 1.16.15 — 2026-10-22

### Changed

- The due-date clear control is the kit's `IconButton`, and related-note rows
  are the kit's `Button`.
- Site screenshots were taken again.

## 1.16.14 — 2026-10-22

### Changed

- The board's tag chips, "all tags" trigger and tag options use the kit's
  `FilterChip` and `Button`.
- `@monos/ui` is `1.1.19`: `FilterChip` keeps its slot on one line.
- Site screenshots were taken again.

## 1.16.13 — 2026-10-22

### Changed

- The note-colour panel's "no colour" and swatches use the kit's `Button` and
  `IconButton`; the colour is still written to the note.
- Site screenshots were taken again.

## 1.16.12 — 2026-10-22

### Changed

- The note title is the kit's `FieldControl` in `bare` mode; Enter, blur,
  readonly-on-conflict and the title commit path stay.
- `@monos/ui` is `1.1.17`: `FieldControl` takes `bare`.
- Site screenshots were taken again.

## 1.16.11 — 2026-10-22

### Changed

- The notes table's column toggles, "more columns" and filter suggestions are
  the kit's `Button`.
- Site screenshots were taken again.

## 1.16.10 — 2026-10-22

### Changed

- The note-properties panel uses the kit's `FieldControl` for values and types,
  `IconButton` for removal and `Button` for adding a property.
- Site screenshots were taken again.

## 1.16.9 — 2026-10-22

### Changed

- The editor's related-notes trigger, "show on map" and "link mention"
  actions are the kit's `Button`; the trigger still returns focus to the panel.
- Site screenshots were taken again.

## 1.16.8 — 2026-10-22

### Changed

- The export formats in the editor's Export panel are the kit's `Button`.
- Site screenshots were taken again.

## 1.16.7 — 2026-10-22

### Changed

- The due-date quick picks and the calendar button in the editor are the kit's
  `Button`.
- Site screenshots were taken again.

## 1.16.6 — 2026-10-22

### Changed

- The notes table's inline cell editor is the kit's `FieldControl`; focus,
  select-all, Enter to save, Escape to cancel and the write error stay.
- Site screenshots were taken again.

## 1.16.5 — 2026-10-22

### Changed

- The outline's phone close button is the kit's `IconButton`; focus return and
  the `lg` visibility stay the same.
- Site screenshots were taken again.

## 1.16.4 — 2026-10-22

### Changed

- The lock panel's passphrase fields are the kit's `FieldControl`, and its
  lock, relock and remove actions are the kit's `Button`.
- Site screenshots were taken again.

## 1.16.3 — 2026-10-22

### Changed

- Settings' print, export, import, attachments and git-reset actions are the
  kit's `Button`.
- Site screenshots were taken again.

## 1.16.2 — 2026-10-22

### Changed

- The board's order menu is the kit's `Menu`; its checked item is a
  `menuitemradio` with a check mark.
- `@monos/ui` is `1.1.15`: `Menu` items take `checked`.
- Site screenshots were taken again.

## 1.16.1 — 2026-10-22

### Changed

- The notes table's column search is the kit's `SearchField`.
- Site screenshots were taken again.

## 1.16.0 — 2026-10-22

### Changed

- The terminal's find bar uses the kit's `SearchField` and `IconButton`; the
  previous, next and close actions keep their labels.
- `@monos/ui` is `1.1.14`: `SearchField` takes `clearable`.
- Site screenshots were taken again.

## 1.15.9 — 2026-10-22

### Changed

- The terminal's shell tabs are the kit's `Tabs` in `bare` mode with `closable`;
  `terminal-tab` and `terminal-tab-close` hooks survive.
- `@monos/ui` is `1.1.13`: `Tabs` takes `closable`, `closeLabel` and a `bare`
  variant; items take `testid`, `closeTestid` and `class`.
- Site screenshots were taken again.

## 1.15.8 — 2026-10-22

### Changed

- Settings' git repository and branch selects are the kit's `FieldControl`;
  every select in Settings now uses the kit field.
- Site screenshots were taken again.

## 1.15.7 — 2026-10-22

### Changed

- Settings' appearance selects — language, font, sizes, tabs, content width and
  line height — are the kit's `FieldControl`.
- `@monos/ui` is `1.1.12`: `FieldControl` keeps its value in step on `change`,
  so a bound store updates before its change handler runs.
- Site screenshots were taken again.

## 1.15.6 — 2026-10-22

### Changed

- Settings' token, owner, device name, auto-sync interval and commit message
  are the kit's `FieldControl`.
- The tag panel's rename field is the kit's `FieldControl`.
- Site screenshots were taken again.

## 1.15.5 — 2026-10-22

### Changed

- The command palette's search is the kit's `SearchField`, with the same
  combobox semantics and a native key path for arrows and Enter.
- `@monos/ui` is `1.1.11`: `SearchField` takes `clearOnEscape`, so the palette
  closes instead of clearing its query.
- Site screenshots were taken again.

## 1.15.4 — 2026-10-22

### Changed

- The editor's `⋯` menu is the kit's `Menu`; pin, favourite, terminal, agent,
  lock, focus, raw mode, colour and trash keep their rows and test hooks.
- `@monos/ui` is `1.1.10`: `Menu` takes a bindable `open`, and items take
  `iconProps` and `class`.
- Site screenshots were taken again.

## 1.15.3 — 2026-10-22

### Changed

- The terminal's `⋯` menu is the kit's `Menu`; search, restart and the agent
  rules keep their actions and test hooks.
- Site screenshots were taken again.

## 1.15.2 — 2026-10-22

### Changed

- The sidebar's "Other" menu is the kit's `Menu`; its links, separators, danger
  item and `open-*` test hooks survive.
- `@monos/ui` is `1.1.9`: `Menu` items take `href` and `testid`, and the list
  takes `menuTestid`.
- Site screenshots were taken again.

## 1.15.1 — 2026-10-22

### Changed

- Settings' theme mode is the kit's `SegmentedControl`.
- The focus-mode exit is the kit's `Button`.
- Site screenshots were taken again.

## 1.15.0 — 2026-10-22

### Changed

- The pinned section is the kit's `SidebarSection`; its rows are `SidebarItem`.
  The collapse hook, the `pinned-toggle` and `pinned-list` hooks and the drag
  payload survive.
- The board card is the kit's `Card` in `bare` mode; the tint, proportional
  serif and hover lift stay in `NoteCard`.
- `@monos/ui` is `1.1.8`.
- Site screenshots were taken again.

## 1.14.0 — 2026-10-22

### Changed

- The outer sidebar is the kit's `Sidebar`, with `scroll={false}` and
  `bordered={false}` because Monos owns the scroll and the resize border. Its
  background right-click menu still opens; a row's own menu wins.
- `@monos/ui` is `1.1.5`: `Sidebar` takes `scroll` and `bordered` and forwards
  the body's `contextmenu`.
- Site screenshots were taken again.

## 1.13.0 — 2026-10-22

### Changed

- The sidebar foot — Other, Terminal and Settings — is made of the kit's
  `SidebarItem`; the Other trigger too. The three rows keep their order, their
  `aria-pressed` state and their menu.
- `@monos/ui` is `1.1.4`.
- Site screenshots were taken again.

## 1.12.0 — 2026-10-22

### Changed

- The note tree rows are the kit's `SidebarItem`. Drag-and-drop, the context
  menu, keyboard menu, selected colours and the `aria-current` marker survive.
- `@monos/ui` is `1.1.4`: `SidebarItem` takes `style` and forwards drag,
  context-menu and keyboard events.
- Site screenshots were taken again.

## 1.11.0 — 2026-10-22

### Changed

- The note's tag panel is the kit's `TagInput`. Tags keep their `#` prefix,
  "Remove tag alpha" labels, the draft-is-accepted-on-close behaviour and the
  same `property-tags` and `tag-suggestions` test hooks.
- `@monos/ui` is `1.1.3`: `TagInput` takes `ariaLabel`, `testid`,
  `suggestionsTestid`, `prefix`, `commitOnBlur` and a per-tag `removeLabel`.
- Site screenshots were taken again.

## 1.10.1 — 2026-10-22

### Fixed

- The header search and the icon buttons beside it now share one height:
  36px on a desktop and 44px on a phone, from the kit's `sm`/`md`/`lg` scale.
- `@monos/ui` is `1.1.1`: `Select` `sm`, `SearchField` `md` and
  `SegmentedControl` no longer disagree with the rest of the controls.
- Site screenshots were taken again.

## 1.10.0 — 2026-10-22

### Changed

- `@monos/ui` is now `1.0.7`. Its field contract is available as
  `FieldControl` and `@monos/ui/field`.
- `formFieldClass()` delegates to `fieldControlClass()`: every native input,
  select and textarea in Monos now uses the kit's height, underline, leading
  and focus, while the labels and product behaviour stay in their components.
- The field geometry is now 44px on a phone, from the kit's touch rule.
- Site screenshots were taken again.

## 1.9.0 — 2026-10-22

### Changed

- `@monos/ui` is now `1.0.5`. Its `Modal` keeps a stack of dialogs, preserves
  focus in a child control that autofocuses, returns focus on destroy and takes
  host `widthClass`, `titleClass` and `descriptionClass`.
- `ModalShell` is the kit's `Modal`; the app keeps its title face, its widths
  and its `close` event. Nested dialogs answer Escape one at a time.
- Site screenshots were taken again.

## 1.8.0 — 2026-10-22

### Changed

- `@monos/ui` is now `1.0.4`. Its `IconButton` gained a `bare` mode and its
  `SearchField` gained `inputEl` and a `trailing` slot.
- `TooltipIconButton` is the kit's `IconButton` in bare mode; all 49 icon
  buttons now use the kit primitive while Monos keeps its tooltip placement.
- `SearchField` is the kit's `SearchField`; the header uses the same component,
  with the Save-search action in its trailing slot. The app's `inputEl` binding
  and string `input` event are preserved.
- Site screenshots were taken again.

## 1.7.1 — 2026-10-22

### Fixed

- Express 5 no longer accepts a bare `*` route. The SPA fallback now uses a
  regular expression; without it the desktop app failed at boot with
  "Missing parameter name at index 1: *" and no window opened.
- The full acceptance run now passes on the dev app: 23 of 23 steps, including
  a clean install, a real note, the native menus, the terminal, a phone-sized
  window and a restart.

## 1.7.0 — 2026-10-22

### Changed

- The palette is now read from the kit's `themes.css`; `applyTheme()` sets
  `data-theme` and `data-mode`, and Monos's older variables are aliases of the
  `--ui-*` roles. Every screen, including the editor and terminal surfaces, now
  reads the kit palette.
- `Checkbox` is the kit's checkbox; the app keeps its props and change event.
- The page keeps `color-scheme: normal`: the kit themes set it at the root, but
  a page-wide scheme changed caret placement in the editor, so form controls
  keep their own mode.
- Site screenshots were taken again from the current app.

## 1.6.0 — 2026-10-22

### Added

- The UI token layer now comes from [`@monos/ui`](https://github.com/aa-blinov/monos-ui)
  `1.0.3`: its `tokens.css`, Tailwind preset and semantic `--ui-*` roles are wired
  into the app, with Monos's existing theme variables as the aliases.
- The Settings Help action and the notes-folder actions use the kit's `Button`.
  The rest of the product components stay in Monos and move one primitive at a
  time, as the kit's migration guide describes.
- Site screenshots were taken again from the current app.

### Changed

- `@monos/ui` is a Git dependency pinned to the `v1.0.3` tag; the kit source is
  compiled by the same Vite pipeline as the app.

## 1.5.1 — 2026-10-22

### Added

- The sidebar foot now has one **Other** menu for the map, favorites, tags,
  attachments, properties, saved searches, templates and trash. The foot keeps
  three rows on a phone as well as on a desktop: Other, Terminal, Settings.
- A note can be added to or removed from favorites from the sidebar's context
  menu; the item reads the note's own properties when the menu opens.
- Folder icons use the same picker as note icons.

### Changed

- The terminal left the board header. It opens from the sidebar foot and the
  foot of a note, and **⌘J** still works.
- Help is its own last part of Settings and is listed in the settings
  navigation; the old link at the bottom of the page is gone.
- The board's order control is a menu, not a native select, so it follows the
  kit's focus ring and accent; tags and order stay pinned above the cards.
- The header's quick-note action is icon-only; the label lives in its tooltip.
- Board card titles stop at two lines on a phone.
- Dependencies follow the current Electron 44 line; Express 5 and better-sqlite3 13
  are in place, and the backend copy of better-sqlite3 matches the app.

### Fixed

- Favorites from the sidebar and card context menus stay in sync with the
  note's current property.
- The sidebar footer fits a short phone window, with Settings always visible.
- The editor's "More" menu and the board sort menu stay inside the viewport.
- Notes-table and help links say **Other** instead of **Tools**.

## 1.5.0 — 2026-10-21

### Added

- The app speaks macOS like a macOS app: a native menu bar, a Dock menu, native
  context menus, a settings window of its own, a window that remembers its size and
  place, and `Reveal in Finder` for a note.
- A file dropped from Finder opens the note, when it is a note of the notes folder.
  Nothing else is imported, and nothing is copied into the folder.
- What happens in the background is told by the system: notes that arrived, a sync
  round that failed, a conflict to resolve. The app stays quiet while the window is
  in front, and a click on the notification shows what it was about.
- `⌘F` finds inside the note, `⌃⌘F` takes the window full screen.

### Fixed

- A note dropped outside the notes folder is refused in the window, with a line that
  says why, instead of a system dialog over the text.
- A file that lives behind a link (a temporary folder, a symlinked notes folder) is
  recognised as being inside the notes folder.
