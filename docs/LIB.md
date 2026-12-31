# `lib/` Module Map

Every pure-JS helper the frontend uses, organized by what it does. Use this when you're trying to find "is there already a function for X?" or when you want to know what to test when you change one.

The split rule: `lib/` is for **pure logic**. If a module imports Svelte or has UI side effects, it belongs in `components/` instead. Every entry below should be testable with `node --test` from `webui/frontend/src/lib/`.

## API wrappers

| Module | Purpose |
|--------|---------|
| `api/client.js` | Low-level `get` / `post` / `del` / `put` around `fetch` with consistent error handling (`ApiError`, status, body) |
| `api/client.test.js` | Tests for error envelope, query string handling, network failures |
| `editor-api.js` | Wraps `loadFileContent`, `saveFileContent`, `uploadAttachment` and the local MCP settings/token requests over the HTTP client |
| `sidebar-api.js` | Tree, recents, tags, directories, create/rename/move/delete operations |
| `shell-settings.js` | Load/save the shell-level settings JSON (theme, git config, sync interval) |
| `shell-settings.test.js` | Round-trip + corrupt-input behavior |

## Vault runtime

| Module | Purpose |
|--------|---------|
| `vault/contract.js` | The shared vault contract: the exact capability vocabulary, NoteRef identity rules (Local path vs Cloud UUID, `path` display-only), the display/portable path split, and the vault error codes (`vault_runtime_missing`, `capability_required`, `note_ref_required`) |
| `vault/contract.test.js` | Vocabulary freeze, error codes, UUID and path helpers, ref identity, and Local/Cloud ref independence over the same portable path |
| `vault/runtime.js` | The explicit vault runtime: `configureVaultRuntime` / `getVaultRuntime` (throws `vault_runtime_missing` when unconfigured, no silent Local default), `hasCapability` / `requireCapability`, `createLocalRuntime` / `createCloudRuntime` |
| `vault/runtime.test.js` | Unconfigured refusal, Local capability enumeration with bridge gating, Cloud capability filtering, fail-closed before transport, entry-point and test-setup wiring |
| `vault/local-adapter.js` | The Local `VaultAdapter` over the existing endpoints: the board's persisted sort/tag list payloads, the `/api/file` then `/api/file-info` read sequence, and the current create/update payloads |
| `vault/local-adapter.test.js` | Local request preservation, DTO mapping, the read sequence, `openRoute` without prefetch, capability fail-closed |
| `vault/cloud-adapter.js` | The Cloud `VaultAdapter` over `/api/cloud`: UUID-only request URLs, `credentials: 'same-origin'`, 401 invokes `onUnauthorized` once and rethrows, never falls back to Local |
| `vault/cloud-adapter.test.js` | UUID-only URLs, snapshot mapping from the Task 2 DTO, `note_ref_required` refusals, 401/network isolation, capability gating before transport |
| `vault/conflict.js` | The Cloud stale-write boundary as pure helpers: `copyPathCandidates(portablePath, limit = 100)` (`Name (conflict copy).md`, then numbered 2..100, folder and extension preserved), `isNoteChangedError` (409 `note_changed`), `isNoteExistsError` (409 `note_exists`). No transport, no runtime, no store |
| `vault/conflict.test.js` | Candidate naming order/limit/folder+extension preservation, and the exact 409 code shapes that are (and are not) a Cloud note_changed / note_exists |
| `cloud/session.js` | The non-persisted Cloud web session over `/api/cloud/auth` and `/api/cloud/vault`: `cloudSession` state (`loading`/`anonymous`/`unverified`/`verified`), `bootstrapCloudSession`/`login`/`logout`/`bootstrapOwner`/`verifyEmail`, password change, active sessions, owner user/invitation admin, the injected idempotent full-reload gate for 401 and account change, in-memory `returnTo` deep links, and server `code` → localized error mapping. No token is persisted and no Local fallback exists |
| `cloud/offline.js` | User-scoped IndexedDB mirror and offline write queue for Monos Cloud: `cloudOfflineState`, `registerCloudServiceWorker` (`/cloud-sw.js`), unlocked-note caching (locked notes are never persisted in plaintext), `enqueueOfflineWrite` preserving the initial `baseVersion`, `flushOfflineWrites`, and full cache wipe on logout or 401 |
| `cloud/collab.js` | Real-time Yjs CRDT collaboration client for shared Cloud notes: deterministic peer colors/names, WebSocket URL builder, binary sync/awareness/meta framing, initial-seed coordination, debounced checkpoint saves, and reconnect backoff |
| `cloud/collab-identity.js` | Zero-dependency collaborator identity helpers (`COLLAB_PALETTE`, `collabColorFor`, `collabDisplayName`) so views and share modals do not pull Yjs |
| `cloud/collab-identity.test.js` | Tests deterministic peer colors across `COLLAB_PALETTE` and display name extraction from email |
| `cloud/view-cache.js` | In-memory SWR cache for Cloud views (`getViewCache`, `setViewCache`, `invalidateViewCache`, `clearViewCache`), wiped on logout/401/account switch |
| `cloud/view-cache.test.js` | Tests get/set, prefix invalidation, and full cache clear |
| `cloud/notifications.js` | Persistent Cloud Inbox store over `/api/cloud/notifications`: `cloudNotifications`, `cloudUnreadCount`, refresh, mark-read, mark-all-read, and clear helpers |
| `cloud/session.test.js` | `/me` 401 → anonymous, verified → vault bootstrap and runtime install, unverified → auth-only, network failure rethrows unresolved, login/logout/invite/recovery 204 and error handling, bootstrap success and closed refusal, error-code mapping, no vault or Local request before verification, deep-link return, logout revoke-then-reload order, the 401/account-change gate, foreground revalidation (same-user stays mounted, 401/account-change gates, stale-answer discard, idle no-op), and the build-level guards: cloud.html, the mode-aware Vite config, production bootstrap absence, the deterministic Cloud proxy target `http://127.0.0.1:8001` with Local unchanged, and the Cloud-only artifact boundary (`removeCloudPwaArtifacts` removes `sw.js`/`manifest.webmanifest` from a Cloud output directory while every other public file and font survives byte-for-byte, wired only into the Cloud build) |

## State and stores

| Module | Purpose |
|--------|---------|
| `stores/persisted.js` | `writable` wrapper that mirrors to `localStorage`, with `serialize` / `deserialize` / `migrate` options |
| `stores/persisted.test.js` | Migration, corrupt JSON, custom serializer, subscriber notifications |
| `app-shell.js` | Side-effect wrapper that wires the persisted stores to the document on load (theme application, font size, etc.) |
| `drag-data.js` | Serialize/deserialize drag payloads for the editor's attachment drag-and-drop |
| `drag-payload.js` | The payload a dragged note carries, so the file tree can move it wherever the drag started from |
| `mobile-gestures.js` | Pure touch gesture helpers for mobile drawers (edge-swipe open, swipe-to-dismiss) and long-press with synthetic click/contextmenu suppression |
| `mobile-gestures.test.js` | Tests for swipe classification, horizontal scroll ancestor opt-out, drawer drag offsets, and long-press timer/cancel/suppression |

## Theming and styling

| Module | Purpose |
|--------|---------|
| `themes.js` | Source of truth for six Monos editorial palettes (washi, canvas, fjord, grove, indigo, clay) in light and dark variants, legacy key aliases, and AA-checked `--code-*` roles; paired with `src/themes.css` |
| `themes.test.js` | Locks 1:1 parity between `themes.js` and `src/themes.css`, WCAG AA contrast across all 12 pairs, and legacy theme aliasing |
| `note-colors.js` | Ten-color palette per theme for tagging notes; `getNoteColorOptions(themeName)` |
| `note-colors.test.js` | Per-theme color list length, hex validity, legacy alias mapping, unknown theme falls back to washi |
| `form-field-alignment.test.js` | Reads `app.css` and asserts the global input rule carries no vertical geometry, so the cascade doesn't silently win over the field component's own height and shift the underline |
| `favorites.js` | Favourite notes: the `favorite` property, `loadFavoriteNotes`, `setFavoriteRequest`; used by `Editor.svelte` and `FavoritesView.svelte` |
| `favorites.test.js` | Which property lists mark a favourite |
| `tabs.js` | `replaceTabs` (tabs to spaces outside fenced code) and the saved `tabsToSpaces` setting; used by `editor-api.js` saves |
| `tabs.test.js` | Tab stops, fences kept, the save path |
| `note-mode.js` | `noteMode` — the mode a note opens in, `rich` or `source`, kept as a setting; `modeForNote` makes a note with raw HTML open as source whatever was chosen |
| `note-mode.test.js` | The two modes, the fallback, and raw HTML forcing source |
| `writing-preset.js` | `WRITING_PRESET` and `applyWritingPreset(stores)` — serif, a measure of about 65 characters, ordinary leading; one press from Settings and from the row over the text |
| `writing-preset.test.js` | The preset's parts, one write per part, and a missing store not breaking the press |
| `board-groups.js` | `folderOfNote` and `groupNotesByFolder` — the board read by project: one heading per folder, loose notes last |
| `board-groups.test.js` | Which folder a note is in, the order of headings, a nested folder's whole path, and an empty list |
| `fonts.js` | Available font families and size presets; consumed by `Settings.svelte` |

## Markdown and content

| Module | Purpose |
|--------|---------|
| `note-format.js` | `displayNoteName(note)` strips `.md`; `recentPathLabel(note, fallback)` formats a "Quick Notes" style folder label |
| `note-format.test.js` | Edge cases: missing fields, mixed case extension, fallback behavior |
| `preview-html.js` | Renders a sanitized HTML preview of a markdown source; consumed by the Template Library and editor preview pane |
| `markdown-editor-content.js` | TipTap-friendly serialization of the editor's content; `![[name.ext]]` becomes an image, a PDF frame or a file card by its extension, and an unknown extension stays a note embed |
| `wiki-links.js` | `parseWikiLink`, `findWikiLinks`, `replaceWikiLinks`, `wikiLinkSpans`, `newNoteForWikiLink` for `[[Note Title]]` syntax |
| `wiki-links.test.js` | Multiple links per line, deduplication, malformed input, trailing punctuation |
| `wiki-link-decorations.js` | `collectWikiLinks(doc)`, `wikiLinkAt`, `wikiLinkStatus`, `collectBareUrls(doc)`, `isOpenableUrl` — wiki links of an editor document with positions (code skipped) and what each one leads to; drives the `WikiLinks` editor extension |
| `wiki-link-decorations.test.js` | Positions across marks, code and inline nodes; found, ambiguous and missing answers; folder and heading in a new note's name |
| `card-excerpt.js` | `cardExcerpt(markdown)` — the words a note card shows: Markdown removed, a heading followed by a colon, list items by commas |
| `card-excerpt.test.js` | Lists, headings, tables, code, callouts, links and long text |
| `word-diff.js` | `wordDiff` — the words that differ between the two versions of a conflicting part, marked in both columns |
| `word-diff.test.js` | Changed words only, text rebuilt byte for byte, empty side, long passages left unmarked |
| `conflict-properties.js` | `frontmatterEnd`, `propertyEntries`, `mergeProperties`, `describeProperties` — a conflict inside the properties block: shown as named values, "both" merges by key |
| `conflict-properties.test.js` | Block end with markers inside, readable values, tag union, two dates refused |
| `three-way-merge.js` | `mergeThreeWay` — combines an open note's edit with what a sync wrote under it; overlapping parts become conflict markers |
| `three-way-merge.test.js` | Separate edits merge, same edit taken once, overlapping edits give a readable conflict |
| `strings-coverage.test.js` | Every `$localizedText` key a component asks for exists in every language: a missing one renders as "undefined" |
| `terminal.js` | `terminalBridge`, `terminalOpen`, `toggleTerminal`, `terminalTheme`, `clampTerminalHeight` — the agent terminal: present only in the desktop app, coloured by the theme |
| `agents.js` | `AGENTS`, `agentForCommand`, `agentLabel`, `askStyle`, `agentCommand`, `installedCommands`, `detectInstalledAgents` — the coding agents Monos knows by name (command, how a first question is given), the one chosen in Settings, and which of them this computer has |
| `agents.test.js` | Catalogue without repeats, an agent known by the first word of a command, labels, how each agent takes a question, found agents in the catalogue's order |
| `agent-icons.js` | `AGENT_ICONS`, `agentIcon` — a coloured mark drawn by hand for each agent (no remote assets) |
| `agent-icons.test.js` | A mark for every agent and no extra, hex colours, a glyph that stands out from its colour, markup without scripts or links |
| `terminal.test.js` | Theme colours with fallbacks, selection colour xterm can parse, panel height limits |
| `notes-events.js` | `listenForNoteChanges` — files changed outside Monos (an agent) arrive over `/api/events`; the open note rereads, the board and tree refresh |
| `notes-events.test.js` | Change events reach the app, malformed ones are ignored, no EventSource is harmless |
| `agent-review.js` | `agentReview`, `agentTouched`, `agentReviewOpen`, `refreshAgentReview`, `ensureAgentCheckpoint`, `agentDiff`, `keepAgentChanges`, `revertAgentChanges` — what the agent changed, waiting for review |
| `agent-review.test.js` | Review list and note marks, keep and revert send their paths, a server error leaves an empty list |
| `terminal-links.js` | `findNoteLinks`, `notePathsOf` — note paths in terminal output (spaces and any letters), matched against the notes that exist, made clickable |
| `terminal-links.test.js` | Paths with spaces, the longest match, quoted, `./` and absolute paths; non-notes and word fragments ignored |
| `git-conflicts.js` | `conflictedNotes`, `conflictedFiles`, `gitConnected`, `revealConflicts`, `refreshConflicts`, `conflictNotePath` — what is in a sync conflict (notes and other files) and whether a repository is connected |
| `git-conflicts.test.js` | Server paths to note paths, conflict and clean states, offline |
| `help-content.js` | `helpSections(locale)` — the in-app Help: sections and topics in Markdown, RU and EN with the same ids, ending with a FAQ |
| `help-content.test.js` | Same sections and topics in both languages, no empty or repeated topics, common questions are findable |
| `help-search.js` | `searchHelp(sections, query)`, `plainText` — every word must match, title matches first, ё as е, an excerpt around the match |
| `help-search.test.js` | Ranking, ё, Markdown marks ignored, empty query |
| `keyboard-state.js` | `keyboardIsUp`, `watchKeyboard` — marks the root `data-keyboard` while the on-screen keyboard is up, so the `short` variant compacts the header and toolbar |
| `keyboard-state.test.js` | Needs a focused field and a lost keyboard of height; marks and clears the root |
| `trashed-clash.js` | `isTrashedNameClash`, `clashPath` — a rename or move into a name held by a note in the Trash is told apart from a plain clash, and the path to restore is named |
| `trashed-clash.test.js` | Only 409 with the trashed code counts; the path is the new name in the same folder |
| `trash-undo.js` | `announceTrashed`, `trashedNote`, `undoTrash`, `trashedNotice` — a note moved to the trash can be brought back (pinned again) from the app's notice for a few seconds |
| `trash-undo.test.js` | Name and pin remembered, a newer notice wins, undo restores and re-pins |
| `qr-code.js` | `qrPath(text)` — a QR code as one SVG path with its quiet zone, made locally for the phone-access address |
| `qr-code.test.js` | Finder patterns in place, size grows with the text |
| `note-refresh.js` | `flushOpenNote` and `announceNoteLinksUpdated`: window events that save the open note before a rename and reload it when the server rewrote its links |
| `note-refresh.test.js` | Flush waits for every listener's save; announce stays silent when no links changed |
| `local-graph.js` | `layoutLocalGraph` places the note in the centre of a small canvas, its neighbours on a ring and the links between them; `truncateLabel` shortens titles to fit |
| `local-graph.test.js` | Centre and ring positions, edges to notes outside the answer dropped, empty and partial graphs, label truncation by characters |
| `properties.js` | `propertyName`, `propertyValueFrom` and `isCalendarDate` check a property name and a form value against its type, as the server does; `propertyInputText` and `propertyInputType` feed the inputs |
| `properties.test.js` | Name rules (managed keys and YAML characters refused), calendar dates, values per type, list text in a field |
| `callouts.js` | `calloutMarker` reads an Obsidian callout marker (`[!warning] Title`) from a quote's first line, `calloutTone` picks its colour family, `unescapeCalloutMarkers` keeps the marker bare when the note is saved |
| `soft-break.js` | `SoftBreak`, a TipTap node for a single newline inside a paragraph: the editor shows it as a space, and saving writes the newline back |
| `blank-line.js` | `EditableParagraph` writes an empty line as `&nbsp;` (Obsidian's convention) so it survives a save, and `isBlankLineNode` reads it back as an empty paragraph |
| `note-url.js` | `noteRoute` builds a note's address with every path segment encoded (a name with `#`, `%`, `?` stays one address); `repairPercentEncoding` mends a broken `%` in a typed address |
| `note-source.js` | Cuts a note's text into top-level blocks and writes the document back block by block: a block nobody touched keeps its original text and gap, so an edit elsewhere never respells it |
| `note-markdown.js` | `createNoteMarkdown(editor)`: remembers the text a note was opened from and serializes the document through `note-source.js`; the editor's only way to produce Markdown |
| `markdown-fidelity.js` | Serializer overrides that escape only what would read back as something else (`[^1]`, `a < b`, `~sub~`, `\|` in tables) and keep list start, `)` delimiter, bullet marker and tightness |
| `document-title.js` | The browser tab's title per route ("Trash — Monos", "CV — Monos") |
| `search-field.js` | `SEARCH_INPUT_CLASS`, `SEARCH_ICON_CLASS`, `SEARCH_BUTTON_CLASS`, `SEARCH_CLEAR_CLASS`, and `*_COMPACT_CLASS` a size down — the board search's look, shared by every search box (`SearchField.svelte`, the header, the palette, the terminal's find bar) |
| `search-field.test.js` | The board look, and every search box in the app built from it |
| `service-worker.js` | `shouldRegisterServiceWorker` says whether the app registers its install worker (`public/sw.js`): a production build, HTTPS and a browser that supports it |
| `chunk-reload.js` | One-shot lazy-chunk load error detection and cooldown-guarded page reload (`isChunkLoadError`, `tryChunkReloadOnce`) for stale deploy chunks |
| `chunk-reload.test.js` | Tests chunk error matching, offline guard, 30s reload cooldown, and storage error handling |
| `callouts.test.js` | Marker type and title, plain quotes and link-like brackets not taken for callouts, tone by type, escaped markers restored on save |
| `richEditorExtensions.js` | TipTap extension set used by the rich editor |
| `rich-editor-paste.js` | Paste handler for the rich editor: images, links, plain text fallbacks |
| `rich-editor-clipboard.js` | Paste/drop mechanics lifted out of `RichEditor.svelte`: image/PDF/any-file insertion (a file becomes a card the system opens), Markdown paste, note-link drag payload, drop-position insertion; the editor instance arrives as an argument |
| `rich-editor-clipboard.test.js` | Fake-editor tests for image insertion and path escaping, Markdown/image paste, drag payload parsing, drop-position selection, PDF embed, drag kind, note-link drop |
| `rich-editor-input.js` | Text-entry paths that are not keystrokes: dictation/IME Markdown bursts (parsed like a paste, replacing exactly the range the input event names) and the URL prompt's answer (link over the extended selection, or an image node) |
| `rich-editor-input.test.js` | Burst detection vs plain typing, burst insertion range, link/image prompt application and its guards, prompt copy per kind |
| `rich-editor-find.js` | Find-in-note core lifted out of `RichEditor.svelte`: match counting/position from decorations, term application, stepping, and the counter label format delegation |
| `rich-editor-content.js` | Editor content lifecycle lifted out of `RichEditor.svelte`: debounced serialization flush, echo suppression for externally supplied content, whole-document replacement without a history entry; the editor instance arrives as an argument |
| `rich-editor-content.test.js` | Fake-editor tests for serialize fallback/bound serialization, debounce and flush-once semantics, history-free replacement with link-status clearing, and the external-apply decision matrix |
| `rich-editor-keys.js` | The editor's keydown/keyup routing lifted out of `RichEditor.svelte`: which open menu (wiki suggestions before the slash menu) claims a key, the unclaimed-key fallthrough to the unmodified `/` trigger, and the keyup query-refresh/execute split; the component performs the named action |
| `rich-editor-keys.test.js` | Classifier tests: wiki precedence over slash when both are open, slash claims, fallthrough of unclaimed keys including `/` under an open menu, modifier guards on the trigger, keyup refresh vs execute |
| `rich-editor-wiki-bar.js` | The wiki-link bar's sequencing lifted out of `RichEditor.svelte`: which link the caret is in, placement with keep-last-place on a failed measure, and activation (cached status, pending resolution, ambiguous caret placement); editor/DOM reads arrive as dependencies |
| `rich-editor-wiki-bar.test.js` | Fake-editor controller tests: link/external bar selection and placement, no-editor/editable/focus/selection guards, found/missing/ambiguous activation, silent failed resolution |
| `rich-editor-menu-placement.js` | The typing menus' placement sequencing lifted out of `RichEditor.svelte`: slash anchor at the `/`, wiki anchor at the `[[`, anchor clamped to before the caret, full (uncapped) menu height, keep-last-place on a failed measure; geometry stays computeMenuPosition in `rich-editor-suggestions.js` |
| `rich-editor-menu-placement.test.js` | Placement tests: below-caret position, anchor clamping, throwing/null measurements keeping the last place, width fallback and full-height reads |
| `rich-editor-callbacks.js` | The editor-creation callbacks' sequencing lifted out of `RichEditor.svelte`: content updates mark dirty behind the editable guard, selection changes never do, both refresh active/find/slash-query in order, transaction/focus/blur re-read the wiki bar; plus the slash menu's trigger recovery and open→refresh→settle order |
| `rich-editor-callbacks.test.js` | Callback tests with recording hooks: update ordering and the editable guard, selection updates without dirty-marking, wiki-bar refresh on transaction/focus/blur, trigger positions, opening order |
| `rich-editor-execute.js` | The menu picks' execution sequencing lifted out of `RichEditor.svelte`: slash command (trigger captured before the menu closes, whole trigger deleted, command run last; no command leaves the menu open) and wiki suggestion (replace only a real selection, close only after replacing); editor writes arrive as hooks |
| `rich-editor-execute.test.js` | Execution tests with recording fakes: capture-before-close proves the whole-query delete, fallbacks without trigger/at trigger, no-editor close-only, closing-bracket absorption, nothing-to-insert leaves the list open |
| `rich-editor-find.test.js` | Real EditorState (no DOM) tests: match state mapping, term application and clearing, next/previous stepping wrap, no-view/no-term guards, label delegation |
| `property-panels.js` | The note footer's property-panel orchestration lifted out of `Editor.svelte`: one panel open at a time, toggle/close/commit-before-close sequencing, outside-press and Escape decisions; side effects arrive as hooks |
| `editor-footer-menu.js` | The note footer's «…» menu lifted out of `Editor.svelte`: grouped items (state, note, file, view) and their conditions — locked hides favorite/agent, conflict hides history, phone hides copy-path/reveal; pick routing (menu closes first, anchored panels anchored before opening, flush before raw mode) and the save-line texts; labels, icons and actions arrive as arguments |
| `editor-footer-menu.test.js` | Builder tests: full desktop order and separators, label/icon-fill switching with pin/favorite/raw/focus state, locked/phone/no-file/no-shell item sets; pick routing order and save-line precedence/is-error cases |
| `editor-save-lifecycle.js` | The editor's save sequencing lifted out of `Editor.svelte`: autosave timer arming/guards, the «saved» message timeout, and flush-before-leave (flush the editor first, wait out an in-flight save briefly, save through the guarded path, report cleanliness); the guarded writer stays in the component |
| `editor-save-lifecycle.test.js` | Controller tests with fake save and tiny delays: autosave arm/fire-once/guards/cancel, saved-message fade and reset, flush ordering, conflict refusal, in-flight wait and deadline, failed save |
| `editor-save-writer.js` | The note writer lifted out of `Editor.svelte`: saveContent's guard order (path, flush, dirty, saving, conflict), tab normalisation before the snapshot, snapshot adoption shared with the destroy-time final save (no messages/normalisation/rescheduling there), and the image-rename save (server-rewrote read-back vs local link replacement through the shared write tail); server write and clock arrive as hooks |
| `editor-save-writer.test.js` | Writer tests with a fake write and fixed clock: guard order and refusals, happy-path ordering and adoption, tab normalisation into the snapshot, typing/note-switch during save not overwritten, failure/rethrow, destroy guards and silent write, image-rename guards/server-rewrote/local branches and failures |
| `editor-load-lifecycle.js` | The note-opening gauntlet, the reload-after-pull watcher and the metadata save lifted out of `Editor.svelte`: request ids with staleness checks after every await, previous-note save gate, locked-conflict and 423 branches, conflict knowledge before text is shown, only the latest request clearing loading; reload guarded before and after the read (dirty/saving/note-switch/version), 404-while-open goes home; debounced frontmatter metadata save with 409-combine; fetches and state writes arrive as hooks |
| `editor-load-lifecycle.test.js` | Fake-fetch lifecycle tests: start guards, happy-path adoption, previous-save gate, mid-load note switch, locked conflict, 423 vs generic failure, superseded request not clearing loading, raw-mode/conflict-state/fileInfo pure decisions, metadata debounce/guards/adoption/409 |
| `editor-conflict-resolve.js` | The editor's conflict fetch/resolve sequencing lifted out of `Editor.svelte`: entry lookup by note path, sides loading gated on the note still being shown, the three resolutions (locked side/merged text, deleted-side keep/remove, per-region merge applied last-part-back with the 409/400 no-git fallthrough) and sendResolution's refresh-then-decide order; HTTP and editor state arrive as hooks |
| `editor-conflict-resolve.test.js` | Resolver tests with a fake transport: entry find/null cases, sides gating, sendResolution branches (waiting/manual/sent/new-conflict/offline), locked/deleted resolution order and guards, region merge ordering, partial resolution, no-git fallthroughs, server refusal |
| `property-panels.test.js` | Controller transitions: toggle open/close with focus-restore intent, switch committing the outgoing panel first, outside-press rules, silent reset on note change, subscribe/unsubscribe |
| `rich-editor-suggestions.js` | Pure cores of the slash and wiki suggestion menus lifted out of `RichEditor.svelte`: slash query matching (substring + subsequence over id/shortcut/localized label), trigger recovery and query reading over the document, the `[[…` context parse, shared menu-placement maths, suggestion stepping, the latest-only suggestions fetch guard, slash-query advance decisions, wiki refresh predicate, picked-suggestion range, active-index clamp, the wiki-link bar's show-decision and position, and the slash/wiki open-close-step state controllers the component mirrors, plus the slash query-refresh sequencing (refreshSlashQuery: trigger recovery, caret-backtrack close, advance with hasMatches) |
| `rich-editor-suggestions.test.js` | Slash matching incl. Cyrillic labels, trigger walk-back, wiki context validity window, menu placement (below/above/capped/clamped), index stepping wrap, stale-fetch discard and error-to-empty |
| `markdown-burst.js` | `isMarkdownBurst(text)` tells an input event that carries Markdown (dictation, IME, a line inserted at once) from typing, so the rich editor parses it instead of keeping the syntax as escaped text |
| `markdown-burst.test.js` | Plain text stays plain, block and inline markers are detected, a bare `2024.` is not a list |

## Templates

| Module | Purpose |
|--------|---------|
| `note-templates.js` | Built-in template catalog (Daily Note, Meeting Notes, Project Brief, 1:1, Research, Topic MOC, Atomic Note, etc.) and `buildTemplateContent` to render them |
| `template-library.js` | Manages custom user templates, hidden-library flags, persistence to `localStorage` |
| `template-preview.js` | `extractTemplateMetadata(markdown)` splits a template's "Label: value" header from its body so the preview can show fields in a grid |
| `template-preview.test.js` | Typical templates, missing H1, no-blank-line variants, URL values, multi-word labels |
| `date-format.js` | `isoDate(date)` writes 2026-10-14 in both languages — the date becomes a file name, and a list of files sorts by text; `isoMonth` (2026-10) and `isoStamp` (title of quick and daily notes) follow it. `interfaceDateTime` and `relativeDay` are for things a person reads, not for names |
| `date-format.test.js` | Russian and ISO dates, months, the time stamp with dashes, no colons in file names |
| `file-name.js` | `fileNameProblem(name)` names what a name cannot be: forbidden characters (the Windows set), a trailing dot or space, a reserved device name, too many bytes — or null; the backend applies the same rules |
| `file-name.test.js` | Allowed names, each forbidden character, edge dots and spaces, reserved names, the UTF-8 length limit, empty input |
| `quick-note-rename.js` | `resolveQuickNoteRename(current, new, ext='.md')` decides if a quick note should be renamed before opening |
| `quick-note-rename.test.js` | Case-insensitive equality, empty input, extension normalization |

## Search and command palette

| Module | Purpose |
|--------|---------|
| `search-query.js` | Parses the search input into terms, quoted phrases, and exclusions |
| `search-query.test.js` | Quotes, exclusions, mixed syntax |
| `search-results.js` | Ranks and groups raw matches; consumed by the search panel |
| `search-results.test.js` | Score ordering, empty results, group boundaries |
| `search.js` | Search highlighting for result cards: `getSearchTerms` (the query terms, phrase first), `highlightExcerpt` (marks in escaped text), `searchSnippet` (the window around a match) |
| `search.test.js` | End-to-end behavior with mock notes |
| `command-palette.js` | Item model and keyboard navigation logic for the Cmd+K palette |
| `command-palette.test.js` | Filtering, selection wrapping, disabled items |
| `shortcut-label.js` | `shortcutLabel(text)` renders `Ctrl+K` as `⌘K` on macOS and `Shift` as `⇧`; `isMacPlatform()` decides which form to show |
| `shortcut-label.test.js` | Labels stay as written off macOS, macOS symbols, empty input |

## Paths and IDs

| Module | Purpose |
|--------|---------|
| `paths.js` | `normalizeNotePath`, `stripNotesPrefix`, etc. — single source of truth for the `notes/` path convention shared between frontend and backend |
| `paths.test.js` | Trailing slashes, leading slashes, double slashes, root |
| `router.js` | History-based SPA router (`location`, `useLocation`, `syncLocation`, `navigate`, `noteRouteParam`) replacing `svelte-routing` for Svelte 5 |
| `router.test.js` | `navigate` push/replace, `syncLocation`, `useLocation`, and percent-decoding in `noteRouteParam` |

## Sidebar and dashboard

| Module | Purpose |
|--------|---------|
| `sidebar.js` | Sidebar open/width stores (`sidebarOpen`, `sidebarWidth`, `isResizingSidebar`) and their clamps; the component's own methods are exported from `Sidebar.svelte` itself via `bind:this` |
| `sidebar.test.js` | Width clamping and store defaults |
| `sidebar-utils.js` | Tree manipulation helpers: sort, filter, find-by-path |
| `sidebar-utils.test.js` | Tree shape edge cases |
| `sidebar-pinned.js` | Frontmatter-backed pins: `pinnedNotes` / `pinsKnown` / `pinEvents` stores + `isPinned` / `pinNote` / `unpinNote` / `markPinned` / `forgetPin` / `pinSyncMark` / `setPinnedFromList` / `migrateLegacyPins` |
| `sidebar-pinned.test.js` | Authoritative list sync, race protection with `pinSyncMark`, optimistic pin/unpin rollback, `pinEvents`, and legacy localStorage migration |
| `tooltip.js` | `installTooltips(document)`, `tooltipClass`, `placeTooltip`, `hintOf` — the app's one tooltip: every `title=`/`data-tooltip` shows in the kit tooltip look after the same delay, beside or under its element, kept on screen |
| `tooltip.test.js` | Label vs sentence look, placement below/above/right and inside the window, where the hint comes from |
| `tree-icons.js` | Named lucide icons used by the tree and sidebar, exported as one `Icon` object (no namespace import, so unused icons are tree-shaken) |
| `tree-icons.test.js` | Every imported icon is exported by `lucide-svelte` |
| `sidebar-api.js` | Wrappers for the sidebar's HTTP endpoints (see also API wrappers above) |
| `sidebar-tree-builder.js` | Builds a fresh lazy tree off-side through keyset pages; previous loaded paths are requirements to find again, raw cursors stay separate from deduped children, and absence is accepted only after exhaustion |
| `sidebar-tree-builder.test.js` | Nested expansion, root/nested pagination shifts, pending targets, proven absence versus request failure, dedupe/raw-count progress, repeated cursors and cancellation |
| `sidebar-mutation-queue.js` | One FIFO for tree append/expand/select/refresh, single-flight refresh with one coalesced rerun, synchronous intent invalidation, unlocked internal refresh and destruction guards |
| `sidebar-mutation-queue.test.js` | Mutation ordering, overlapping refresh coalescing, newest-intent wins, failure without commit, self-deadlock refusal, destroy and burst stress |
| `context-menu-position.js` | `computeContextMenuPosition(rect, menuSize, viewport)` — keeps the right-click menu inside the viewport; `availableMenuHeight` and the `fitMenuHeight` action keep a dropdown above the window's bottom edge |
| `context-menu-position.test.js` | Bottom overflow, left overflow, exact fit |
| `menu-style.js` | `menuPanelClass`, `menuItemClass`, `menuDangerClass`, `menuSeparatorClass` — one look for every menu the app draws itself (panel, left-aligned sentence-case rows, destructive row, separator), the same as the kit's `Menu` |
| `menu-style.test.js` | Rows are left aligned and one size, no literal colours, the destructive row changes only colour |
| `terminal-header-layout.test.js` | The terminal header's structure, read from the source (the page has no terminal): tabs in their own shrinking box, menu and hide at the right, the agent button in a row of its own flush right |
| `dashboard.js` | `buildDashboardSections(notes, opts)` — what cards appear on the home view, in what order, with what grouping |
| `dashboard.test.js` | Empty notes, mixed categories, color grouping on/off |

## i18n

| Module | Purpose |
|--------|---------|
| `strings.js` | The complete en + ru string tree. Adding a key requires updating both blocks |
| `i18n/t.js` | `localizedText` derived store + `t(keyPath, ...args)` accessor; locale detection and fallback live in `strings.js` (`detectLocale`, `isSupportedLocale`) |
| `i18n/t.test.js` | Subscription, fallback to en on missing key, formatter functions |

## Editor helpers

| Module | Purpose |
|--------|---------|
| `outline.js` | Builds the heading outline from markdown/TipTap content for the outline panel |
| `raw-html.js` | Does a note hold raw HTML (tags or comments) outside code? Such a note opens as source text, because the visual editor cannot keep tags |
| `raw-html.test.js` | Tags, comments, code fences, front matter, autolinks and comparisons |
| `note-map.js` | The pure parts of the map of notes: neighbours, hops from the note in focus, dot size, fitting and zooming the view, hit test, which labels are drawn and where they fit |
| `note-map.test.js` | Adjacency, hops, opacity, fit and zoom, hit test, label rules and placement, search |
| `related-notes.js` | The rows of a note's Related panel: each linked note with the direction of the link (out, in, both) |
| `related-notes.test.js` | Order, backlinks the graph left out, old answers without a relation |
| `outline.test.js` | Nested headings, empty documents, heading-level edges |
| `motion.js` | `scrollBehavior()`: `auto` when the user asked for reduced motion, `smooth` otherwise |
| `motion.test.js` | Smooth by default, instant under `prefers-reduced-motion` |
| `categories.js` | Category field helpers: `normalizeCategory`, `canonicalCategory` (reuses an existing spelling, ignoring case) and `filterCategories` for the suggestions |
| `categories.test.js` | Whitespace cleanup, case-insensitive matching, prefix matches ranked first |
| `tags.js` | Tag requests and filtering: `loadTagStats`, `renameTag`, `deleteTag`, `filterTagStats` |
| `tags.test.js` | Request paths for rename/delete, filter matching |
| `frontmatter.js` | YAML frontmatter helpers: `splitFrontmatter`, `parseFrontmatter`, `upsertFrontmatter`, `setFrontmatterKey`, plus the due-date helpers `dueStatus` and `dueLabel` |
| `due-input.js` | `parseDueInput(text)` accepts an ISO (`2026-12-24`) or dotted (`24.12.2026`) date and returns the stored `YYYY-MM-DD`, or refuses it; `formatDueInput(due, locale)` is the reverse for the field |
| `due-input.test.js` | Dotted and ISO input, two-digit years, impossible dates, leap years, the display form per language |
| `git-history.js` | Note history served by git: list the revisions of a note, read one with its diff, restore one (`noteHistoryRequest`, `noteRevisionRequest`, `restoreNoteRevisionRequest`) |
| `git-history.test.js` | Request paths and methods, error text taken from the backend |
| `markdown-extras.js` | Turns TipTap math and Mermaid nodes back into markdown (`convertMarkdownExtras`) and finds inline `$…$` formulas (`findInlineMath`) |
| `markdown-extended.js` | markdown-it plugins for what CommonMark leaves as text: `==highlight==`, `H~2~O`, `x^2^` and footnotes (`[^1]`, `[^1]: text`); shared by the editor's parser and the block splitter in `note-source.js` |
| `extended-markdown-nodes.js` | TipTap marks (highlight, subscript, superscript) and nodes (footnote reference and definition) with the serializers that write them back as `==x==`, `~x~`, `^x^`, `[^1]` and `[^1]: text` |
| `reminders.js` | Due-date reminders: notification permission, and at most one native notification per note and due date (`notifyDue`, `wasNotified`) |
| `richEditorExtras.js` | TipTap nodes for inline math, math blocks, Mermaid diagrams, note embeds, PDF frames and file cards (`FileAttachment`, written back as `![[name.ext]]`) |
| `richEditorExtras.test.js` | Node names, which TipTap uses to tell the nodes apart |
| `saved-searches.js` | Saved searches stored next to the notes: load, add (saving the same query again only renames it), rename, remove; rolls back when the disk write fails |
| `saved-searches.test.js` | Add, rename and remove; the empty query; rollback on a failed write |
| `task-progress.js` | Counts finished and total task-list items in a note (`taskProgress`) and formats the status line (`formatTaskProgress`) |
| `word-stats.js` | `wordStats(text)` — word/character counts and estimated reading time (200 wpm) |
| `word-stats.test.js` | Empty text, rounding up to 1 minute, whitespace handling |
| `quick-switcher.js` | Quick-switcher parsing and filtering: `note:`, `tag:` prefixes, fuzzy note matching |
| `quick-switcher.test.js` | Prefix parsing, tag filters, ranking |

## Backup, print and clipping

| Module | Purpose |
|--------|---------|
| `backup.js` | ZIP export/import for the notes folder — shared by Settings and the empty board |
| `backup.test.js` | Filename from headers, error paths, empty selection |
| `print.js` | Print a note or a whole folder; PDF save, plus the browser print view. Captures the interface theme tokens, radius and leading so the sheet matches the current light/dark palette |
| `note-export.js` | `exportFileName(title, ext)` makes a safe file name; `markdownToPlainText(md)` drops the markup; `fetchNoteHtml(path)` reads the print view; `downloadFile(name, content, type)` starts the download |
| `note-export.test.js` | File names from titles, plain text from Markdown (headings, lists, task marks, code, tables), the print view request and its errors |
| `print.test.js` | Request shapes, desktop-only error, print-view URLs |
| `clipper.js` | Reads the web-clipper token from the app (app origin only) |
| `clipper.test.js` | Token fetch, refusal path |
| `folder-path.js` | `readablePath`: a folder as a person reads it — the last steps of the path, the whole one in the tooltip, never `/var/folders/…` in full |
| `git-state.js` | `gitState` store and `describeGitState`: `/api/git/status` in one state (none, clean, dirty, conflict) for the note's bar and the sidebar's tooltip |
| `palette-keywords.js` | Words people search a command by when its label does not contain them — «коммит» finds Sync, «shell» finds the terminal |
| `git-sync.js` | Background pull: on launch and on a timer, never while a note is unsaved |
| `design-tokens.test.js` | Design-system guard: control, icon, spacing, radius and stroke scales |
| `conflict-markers.js` | Detects and resolves git merge-conflict markers inside a note's raw Markdown |
| `conflict-markers.test.js` | Region parsing, zdiff3 base section, resolution, setext false positive |

## Icons and visual

| Module | Purpose |
|--------|---------|
| `icons.js` | Available `lucide-svelte` icon names for the icon picker: the shared list, the folder-only glyphs, and the note list without them |
| `attachments.js` | Helpers for the editor's attachment model (sort, dedupe, find by name); `imageNameFor` keeps a picture's own name unless it is a generic one, `markdownLinkPath` escapes spaces and parentheses for a Markdown link; `attachmentKindFromName` and `attachmentExtension` name a kind the way the backend does, `isAttachableFile` takes any file but a note |
| `file-paths.js` | `findLocalPaths(text)` gives the local paths in a piece of text with their positions (`/Users/…`, `~/…`, `C:\…`, `file:///…`), `looksLikeLocalPath` judges a whole inline-code span (spaces inside), `localPathFromHref` turns a Markdown link target into a path or refuses it |
| `file-paths.test.js` | Paths in sentences with trailing punctuation, home and Windows paths, addresses and dates that are not paths, a slash alone, spaces in code |
| `local-file-open.js` | `resolveLocalFilePath(notePath, raw)` — a path of the person's own stays as it is, `_attachments/…` resolves from the note; `openLocalPath` asks the shell and answers `{ok, kind}` / `{ok: false, code}`; `openFailureText` turns that answer into a line for the window |
| `local-file-open.test.js` | The shell's answers passed through, a thrown call, the browser's download fallback, and the text of each refusal |
| `rich-editor-file-links.js` | `collectLocalFileLinks(doc)`, `localFileLinkAt` and the `LocalFileLinks` extension: paths in the text, in inline code and in links to files of the notes are decorated, and Ctrl/⌘+click opens them; the text is never rewritten |
| `rich-editor-file-links.test.js` | Positions in the document, a link to a file and one to a web page, inline code with spaces, a code block that is not a path |
| `open-tabs.js` | Multi-note tab list store (`openTabs`, `openTab`, `closeTab`, `updateTabTitle`, `renameTab`, `clearTabs`) persisted in `sessionStorage` |
| `open-tabs.test.js` | Tab cap (12), title updates, rename tracking, neighbor fallback on close |
| `user-css.js` | Custom user stylesheet store (`userCss`), `isSafeMode` (`?safemode=1`), and `applyUserCss` (`<style id="monos-user-css">`) |
| `user-css.test.js` | Safe-mode query detection |
| `cloud/e2ee.js` | Client-side zero-knowledge E2EE (`PBKDF2-SHA256` 310k + `AES-256-GCM`), armored `MONOS E2EE NOTE` format, and volatile session key store |
| `cloud/e2ee.test.js` | Round-trip encrypt/decrypt, wrong passphrase rejection, memory wipe on lock |

## Adding a New Module

1. Put the source in `lib/<feature>.js`.
2. Put the test in `lib/<feature>.test.js`.
3. Use `node:test` and `node:assert/strict` — match the existing style.
4. If the module exposes a function for a class string, tests should assert that the right Tailwind utilities are present so the visual behavior can't drift.
5. Add a one-line entry to the table above.
