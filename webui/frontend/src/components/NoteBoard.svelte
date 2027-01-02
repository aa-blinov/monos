<script>
  import { fade, listFlip, PAGE, pop, rise, TOAST } from '../lib/motion.js';
  import { folderBreadcrumbs, groupNotesByFolder, parentBoardFolder } from '../lib/board-groups.js';
  import { menuItemClass, menuPanelClass } from '../lib/menu-style.js';
  import { createEventDispatcher, onMount, tick } from 'svelte';
  import { boardColumnCount, boardFolderBrowseMode, boardFolderSwitching, boardSort, boardTag, boardTree, fittingColumnCounts, homeRecentLoading, homeRecentTotal, homeTags, invalidateBoardFolderCache, loadHomeRecentNotes, loadHomeTags, noteKey, prefetchBoardFolder } from '../lib/dashboard.js';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { ArrowLeft, Check, CheckSquare, ChevronDown, ChevronRight, Copy, ExternalLink, Folder, FolderOpen, FolderPlus, FolderTree, Palette, PanelTop, Pin, Plus, SlidersHorizontal, Trash2, X } from 'lucide-svelte';
  import { pinNote, unpinNote } from '../lib/sidebar-pinned.js';
  import { writeNoteDragPayload } from '../lib/drag-payload.js';
  import { createIsPhoneStore } from '../lib/viewport.js';
  import BoardTags from './BoardTags.svelte';
  import FilterSheet from './FilterSheet.svelte';
  import FolderCard from './FolderCard.svelte';
  import NoteCard from './NoteCard.svelte';
  import { bulkNoteActionRequest, bulkTagRequest, setItemColorRequest } from '../lib/editor-api.js';
  import { createPullToRefreshController } from '../lib/pull-to-refresh.js';
  import { moveItemRequest } from '../lib/sidebar-api.js';
  import { displayFolderName, locale, localizedText } from '../lib/strings.js';
  import { boardBrowseFolders, boardColumns, boardGroupByColor, boardGroupByFolder, activeTheme } from '../stores.js';
  import { computeContextMenuPosition } from '../lib/context-menu-position.js';
  import { getNoteColorOptions } from '../lib/note-colors.js';
  import { Button, IconButton, Menu, SearchField } from '@monos/ui';
  import { get as getStore } from 'svelte/store';
  import { sidebarOpen, sidebarWidth } from '../lib/sidebar.js';

  export let notes = [];
  export let folders = [];
  export let currentFolder = '';
  export let canBrowseFolders = false;
  export let query = '';
  export let highlight = false;
  export let mobile = false;
  export let showCreateCard = false;

  // The board renders the runtime's refs. The runtime is installed before the
  // app mounts and changes only across a full document reload, so one snapshot
  // per mount is the truth.
  const vault = getVaultRuntime();
  const can = (name) => vault.capabilities.includes(name);
  const caps = {
    tags: can('tags.list'),
    tree: can('tree.read'),
    create: can('notes.create'),
    color: can('notes.color'),
    pins: can('notes.pins'),
    move: can('notes.move'),
    sort: can('tree.read'),
    context: can('notes.color') || can('notes.pins'),
  };

  const dispatch = createEventDispatcher();
  const phoneViewport = createIsPhoneStore();
  let filterSheetOpen = false;
  let mobileTagQuery = '';
  let selectMode = false;
  let selectedKeys = new Set();
  let bulkBusy = false;
  let bulkError = '';
  let bulkMoveFolder = '';
  let bulkTagInput = '';
  let bulkMode = ''; // '' | 'move' | 'tag' | 'color' | 'delete'
  let ptrDistance = 0;
  let ptrReady = false;
  let ptrRefreshing = false;

  const ptr = createPullToRefreshController({
    onRefresh: async () => {
      ptrRefreshing = true;
      try {
        window?.MonosAndroid?.haptic?.('confirm');
        await loadHomeRecentNotes({ queueIfBusy: true });
      } finally {
        ptrRefreshing = false;
        ptrDistance = 0;
        ptrReady = false;
      }
    },
  });

  function endPull(event) {
    // A cancelled touch (the system took the gesture) is not a release: it never refreshes.
    if (event.type === 'touchcancel') ptr.cancel();
    else void ptr.onTouchEnd();
    if (!ptr.state.refreshing) {
      ptrDistance = 0;
      ptrReady = false;
    }
  }

  function toggleCardSelect(note) {
    const key = noteKey(note);
    if (!key) return;
    selectMode = true;
    const next = new Set(selectedKeys);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    selectedKeys = next;
  }

  function clearSelection() {
    selectMode = false;
    selectedKeys = new Set();
    bulkMode = '';
    bulkError = '';
    bulkMoveFolder = '';
    bulkTagInput = '';
  }

  function selectAllVisible() {
    selectedKeys = new Set(visibleNotes.map((n) => noteKey(n)).filter(Boolean));
  }

  function selectedIds() {
    return visibleNotes.filter((n) => selectedKeys.has(noteKey(n)) && n.id).map((n) => n.id);
  }

  async function runBulkAction(action, extra = {}) {
    const ids = selectedIds();
    if (bulkBusy || ids.length === 0) return;
    bulkBusy = true;
    bulkError = '';
    const failed = [];
    let reason = '';
    try {
      // The server takes at most 200 notes in one request.
      for (let i = 0; i < ids.length; i += 200) {
        const batch = ids.slice(i, i + 200);
        try {
          const res = action === 'tag'
            ? await bulkTagRequest(visibleNotes.filter((n) => batch.includes(n.id)), String(extra.tag || '').trim())
            : await bulkNoteActionRequest(batch, { action, ...extra });
          for (const item of res?.failed || []) failed.push(item.id ?? item);
        } catch (err) {
          failed.push(...batch);
          reason = err?.body?.detail || $localizedText.cloud.errors.network;
        }
      }
      if (failed.length < ids.length) {
        invalidateBoardFolderCache();
        await loadHomeRecentNotes({ queueIfBusy: true });
        dispatch('treeChanged');
      }
      if (failed.length) {
        selectedKeys = new Set(visibleNotes.filter((n) => failed.includes(n.id)).map((n) => noteKey(n)));
        bulkError = $locale === 'ru'
          ? `Не получилось: ${failed.length} из ${ids.length}${reason ? ` (${reason})` : ''}`
          : `Failed: ${failed.length} of ${ids.length}${reason ? ` (${reason})` : ''}`;
      } else {
        clearSelection();
      }
    } finally {
      bulkBusy = false;
    }
  }

  let orderedNotes = [];
  let notesSignature = '';
  let contextMenu = { show: false, x: 0, y: 0, note: null };
  let folderContextMenu = { show: false, x: 0, y: 0, folder: null };
  let folderContextMenuEl = null;
  let folderContextMenuPos = { x: 0, y: 0 };
  let contextMenuEl = null;
  let contextMenuPos = { x: 0, y: 0 };
  const CONTEXT_MENU_MARGIN = 4;
  $: if (contextMenu.show && contextMenuEl) adjustContextMenuPosition();
  async function adjustContextMenuPosition() {
    await tick();
    if (!contextMenu.show || !contextMenuEl) return;
    const next = computeContextMenuPosition({
      x: contextMenu.x,
      y: contextMenu.y,
      // The layout box: the menu is still growing to its size, and its rect is smaller than where it lands.
      menuWidth: contextMenuEl.offsetWidth,
      menuHeight: contextMenuEl.offsetHeight,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      margin: CONTEXT_MENU_MARGIN,
    });
    contextMenuPos = { x: next.x, y: next.y };
    // From the keyboard (the Menu key, Shift+F10) the first item takes focus; with the mouse the menu itself does,
    // so Esc and the arrows are heard and no ring is drawn on an item nobody chose.
    if (contextMenu.byKeyboard) contextMenuEl.querySelector('button')?.focus();
    else contextMenuEl.focus({ preventScroll: true });
  }

  // Arrows, Home and End move through the items (and the colour swatches after them); Esc and Tab close the menu and
  // give focus back to the card it came from.
  function handleMenuKeys(event) {
    const items = [...(contextMenuEl?.querySelectorAll('button') ?? [])];
    const index = items.indexOf(document.activeElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(index + 1) % items.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1]?.focus();
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      closeContextMenu({ restoreFocus: true });
    }
  }
  // The board's own width, not the window's: the sidebar takes its share.
  let viewMenuOpen = false;
  let viewMenuRoot = null;
  let boardWidth = !mobile && typeof window !== 'undefined'
    ? Math.min(1152, Math.max(0, window.innerWidth - (getStore(sidebarOpen) ? getStore(sidebarWidth) : 0) - 112))
    : 0;

  $: colorOptions = getNoteColorOptions($activeTheme);
  function collectTreeFolders(node, prefix = '', acc = []) {
    for (const child of node?.children || []) {
      if (!child?.is_dir || !child.name) continue;
      const next = prefix ? `${prefix}/${child.name}` : child.name;
      acc.push(next);
      collectTreeFolders(child, next, acc);
    }
    return acc;
  }
  $: bulkFolderChoices = Array.from(new Set(collectTreeFolders($boardTree)));

  $: {
    const nextSignature = notes.map((note) => `${noteKey(note)}:${note.modified || note.lastOpened || ''}:${note.pinned ? 'p' : ''}`).join('|');
    if (nextSignature !== notesSignature) {
      notesSignature = nextSignature;
      // A reset (a pin toggled, a note changed) keeps the excerpts already read for the cards.
      const loaded = new Map(orderedNotes.filter(hasRealExcerpt).map((note) => [noteKey(note), note.excerpt]));
      // What reading a card's note taught (it is locked) is kept the same way, until the list says it itself.
      const learned = new Map(orderedNotes.filter((note) => note.locked).map((note) => [noteKey(note), { locked: note.locked }]));
      orderedNotes = notes.map((note) => {
        const withExcerpt = !hasRealExcerpt(note) && loaded.has(noteKey(note)) ? { ...note, excerpt: loaded.get(noteKey(note)) } : note;
        return learned.has(noteKey(note)) ? { ...learned.get(noteKey(note)), ...withExcerpt } : withExcerpt;
      });
      hydrateMissingExcerpts(notes);
    }
  }

  // One column on the narrowest phone: two cards of 170px held a title and half a line, and every note looked cut.
  $: gridClass = mobile
    ? 'grid grid-cols-1 auto-rows-fr items-stretch gap-3 min-[420px]:grid-cols-2 md:grid-cols-3'
    : 'grid auto-rows-fr items-stretch gap-4';
  // Only the counts that fit are offered; the chosen one is kept, and comes back when the board widens.
  $: availableColumnCounts = fittingColumnCounts(boardWidth);
  $: drawnColumns = boardColumnCount($boardColumns, availableColumnCounts);
  $: gridStyle = mobile ? '' : `grid-template-columns: repeat(${drawnColumns}, minmax(0, 1fr));`;
  $: visibleNotes = orderedNotes;
  // One grouping at a time: colour or folder. Two headings over the same card would say the card belongs to both.
  $: shouldGroupByFolder = $boardGroupByFolder && !query.trim();
  $: shouldGroupByColor = $boardGroupByColor && !query.trim() && !shouldGroupByFolder;
  $: visibleGroups = shouldGroupByFolder
    ? groupNotesByFolder(visibleNotes, { noFolder: $localizedText.app.board.noFolderGroup }, (top) => displayFolderName(top, $localizedText))
    : groupNotesByColor(visibleNotes, shouldGroupByColor);
  // "Pinned" and the rest get their own headings once something is pinned; without pins the board needs none, and a
  // grouping of its own is a heading already.
  $: sectioned = !shouldGroupByColor && !shouldGroupByFolder && !query.trim() && visibleNotes.some((note) => note.pinned);
  $: sections = sectioned ? splitPinned(visibleNotes, $boardSort, $localizedText) : [];
  $: displayGroups = sections.length > 0
    ? sections
    : visibleGroups.length > 0
      ? visibleGroups
      : [{ id: 'empty', color: null, label: '', notes: [], showHeading: false }];
  // The invitation to write sits first among the unpinned notes, not under the pinned heading.
  $: createGroupId = sectioned && sections.length > 1 ? 'rest' : displayGroups[0]?.id;
  $: sortOptions = [
    ['modified', $localizedText.app.board.sortModified],
    ['opened', $localizedText.app.board.sortOpened],
    ['title', $localizedText.app.board.sortTitle],
  ];

  onMount(() => { if (!query.trim()) void loadHomeTags(); });

  function splitPinned(items, sort, text) {
    const pinned = items.filter((note) => note.pinned);
    const rest = items.filter((note) => !note.pinned);
    const board = text.app.board;
    const groups = [{ id: 'pinned', color: null, label: board.pinnedGroup, notes: pinned, showHeading: true, hideCount: true }];
    if (rest.length > 0 || showCreateCard) {
      groups.push({ id: 'rest', color: null, label: sort === 'title' ? board.titleGroup : board.recentGroup, notes: rest, showHeading: true, hideCount: true });
    }
    return groups;
  }

  function chooseTag(tag) {
    $boardTag = tag;
    void loadHomeRecentNotes({ queueIfBusy: true });
  }

  function chooseSort(value) {
    $boardSort = value;
    void loadHomeRecentNotes({ queueIfBusy: true });
  }

  $: currentSortLabel = sortOptions.find(([value]) => value === $boardSort)?.[1] || '';
  // The long name is cut to «НЕДАВН…» on a phone, and a cut word names nothing: the short form says what it is.
  $: currentSortLabelShort = mobile
    ? ($boardSort === 'title' ? $localizedText.app.board.sortTitleShort : $boardSort === 'opened' ? $localizedText.app.board.sortOpenedShort : $localizedText.app.board.sortModifiedShort)
    : currentSortLabel;
  $: sortMenuItems = sortOptions.map(([value, label]) => ({ value, label, checked: $boardSort === value, testid: `board-sort-${value}` }));
  $: hasActiveViewGrouping = $boardGroupByColor || $boardGroupByFolder;
  $: showViewMenu = caps.color || caps.tree || (!mobile && availableColumnCounts.length > 1);
  $: breadcrumbs = currentFolder ? folderBreadcrumbs(currentFolder, (top) => displayFolderName(top, $localizedText)) : [];
  $: showFolderTiles = Array.isArray(folders) && folders.length > 0 && !query.trim() && !shouldGroupByColor && !shouldGroupByFolder;
  $: mobileFilterCount = (caps.sort && $boardSort !== 'modified' ? 1 : 0)
    + (hasActiveViewGrouping ? 1 : 0)
    + (canBrowseFolders && caps.tree && !$boardBrowseFolders && !hasActiveViewGrouping ? 1 : 0)
    + (caps.tags && $boardTag ? 1 : 0);
  $: filteredMobileTags = (() => {
    const needle = mobileTagQuery.trim().toLowerCase();
    const list = $homeTags || [];
    if (!needle) return list;
    return list.filter((entry) => String(entry?.tag || '').toLowerCase().includes(needle));
  })();

  function resetMobileFilters() {
    $boardSort = 'modified';
    $boardGroupByColor = false;
    $boardGroupByFolder = false;
    if (canBrowseFolders && caps.tree) $boardBrowseFolders = true;
    boardFolderBrowseMode.set($boardBrowseFolders);
    $boardTag = '';
    mobileTagQuery = '';
    void loadHomeRecentNotes({ queueIfBusy: true });
  }

  function handleWindowClick(event) {
    closeContextMenu();
    closeFolderContextMenu();
    if (viewMenuOpen && viewMenuRoot && !viewMenuRoot.contains(event.target)) {
      viewMenuOpen = false;
    }
  }

  function handleWindowKeydown(event) {
    if (selectMode && event.key === 'Escape') {
      event.stopPropagation();
      clearSelection();
      return;
    }
    if (viewMenuOpen && event.key === 'Escape') {
      event.stopPropagation();
      viewMenuOpen = false;
      viewMenuRoot?.querySelector('[data-testid="board-view-toggle"]')?.focus();
    }
  }

  let menuOpener = null;

  function closeContextMenu({ restoreFocus = false } = {}) {
    const opener = menuOpener;
    menuOpener = null;
    contextMenu = { show: false, x: 0, y: 0, note: null };
    if (restoreFocus === true && opener?.isConnected) opener.focus();
  }

  function closeFolderContextMenu() {
    folderContextMenu = { show: false, x: 0, y: 0, folder: null };
  }

  function createFolder(parent = currentFolder) {
    closeFolderContextMenu();
    dispatch('createFolder', parent ? { parent } : undefined);
  }

  function createNote(category = currentFolder) {
    closeFolderContextMenu();
    dispatch('createNote', category ? { category } : undefined);
  }

  function openFolder(path) {
    closeFolderContextMenu();
    dispatch('openFolder', path || '');
  }

  async function handleFolderContext(event) {
    if (!caps.tree) return;
    closeContextMenu();
    const { folder, x, y } = event.detail;
    if (typeof window !== 'undefined') {
      folderContextMenuPos = computeContextMenuPosition({
        x,
        y,
        menuWidth: 220,
        menuHeight: 160,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        margin: CONTEXT_MENU_MARGIN,
      });
    }
    folderContextMenu = { show: true, folder, x, y };
    await tick();
    folderContextMenuEl?.focus?.({ preventScroll: true });
  }

  async function handleDropNotesOnFolder(event) {
    if (!caps.move) return;
    const { folder, paths } = event.detail || {};
    if (!folder?.fullPath || !Array.isArray(paths) || paths.length === 0) return;
    try {
      for (const notePath of paths) {
        if (!notePath) continue;
        await moveItemRequest(notePath, folder.fullPath);
      }
      dispatch('folderMutated');
      invalidateBoardFolderCache();
      void loadHomeRecentNotes({ queueIfBusy: true });
    } catch (error) {
      console.error('Failed to move note to folder:', error);
    }
  }

  function hasRealExcerpt(note) {
    const excerpt = String(note?.excerpt || '').trim();
    return excerpt && !/^last opened:/i.test(excerpt);
  }

  async function hydrateMissingExcerpts(_nextNotes) {
    // Cloud list DTO already carries the presenter excerpt.
    return;
  }

  function groupNotesByColor(items, shouldGroup) {
    if (!shouldGroup) return [{ id: 'all', color: null, label: '', notes: items, showHeading: false }];

    const seen = new Map();
    for (const note of items) {
      const color = note?.color || '';
      if (!seen.has(color)) {
        const group = {
          id: color || 'none',
          color,
          label: color ? $localizedText.app.board.colorGroup(color) : $localizedText.app.board.noColorGroup,
          notes: [],
          showHeading: true,
        };
        seen.set(color, group);
      }
      seen.get(color).notes.push(note);
    }
    const order = ['', ...colorOptions];
    return [...seen.values()].sort((a, b) => {
      const aIndex = order.includes(a.color) ? order.indexOf(a.color) : order.length;
      const bIndex = order.includes(b.color) ? order.indexOf(b.color) : order.length;
      if (aIndex !== bIndex) return aIndex - bIndex;
      return a.id.localeCompare(b.id);
    });
  }

  function openFull(note) {
    if (!noteKey(note)) return;
    closeContextMenu();
    dispatch('openFull', note);
  }

  function revealNote(note) {
    if (!noteKey(note)) return;
    closeContextMenu();
    dispatch('reveal', { path: note.path });
  }

  async function copyPath(note) {
    if (!noteKey(note) || typeof navigator === 'undefined') return;
    closeContextMenu();
    await navigator.clipboard?.writeText?.(note.path);
  }

  async function recolorNote(note, color) {
    if (!noteKey(note)) return;
    const nextColor = color && note.color === color ? null : color;
    try {
      await setItemColorRequest(note, nextColor);
      const nextNote = { ...note, color: nextColor };
      orderedNotes = orderedNotes.map((item) => noteKey(item) === noteKey(note) ? nextNote : item);
      invalidateBoardFolderCache();
      closeContextMenu();
      dispatch('noteTouched', nextNote);
    } catch (error) {
      console.error('Failed to recolor note:', error);
    }
  }

  async function trashFromMenu(note) {
    if (!note?.id) return;
    closeContextMenu();
    try {
      await bulkNoteActionRequest([note.id], { action: 'delete' });
      invalidateBoardFolderCache();
      await loadHomeRecentNotes({ queueIfBusy: true });
      dispatch('treeChanged');
    } catch (error) {
      console.error('Failed to trash note:', error);
    }
  }

  // A card carries its path the way a tree row does, so dropping it on a folder in the
  // sidebar moves the file. The move itself belongs to the sidebar, which already owns it.
  // Order is deliberately not a thing here: /api/notes/reorder exists, but a manual order in
  // the rebuildable index would not follow the note to another device the way a pin does.
  function handleCardDragStart(event, note) {
    if (!caps.move || !noteKey(note)) return;
    writeNoteDragPayload(event.dataTransfer, [note.path]);
    event.dataTransfer?.setData?.('application/x-monos-source', 'board');
  }

  // Pin or unpin from the board itself; the sidebar's list and the card's mark follow through the shared store.
  async function togglePin(note) {
    if (!note?.path) return;
    const pinning = !note.pinned;
    closeContextMenu();
    try {
      if (pinning) await pinNote(note.path, note.title || note.name);
      else await unpinNote(note.path, note.title || note.name);
      invalidateBoardFolderCache();
    } catch (error) {
      console.error('Failed to change the pin:', error);
    }
  }

  function handleCardContext(event) {
    if (!caps.context) return;
    const { note, x, y, byKeyboard = false, opener = null } = event.detail;
    menuOpener = opener;
    if (typeof window !== 'undefined') {
      contextMenuPos = computeContextMenuPosition({
        x,
        y,
        menuWidth: 220,
        menuHeight: 260,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        margin: CONTEXT_MENU_MARGIN,
      });
    }
    contextMenu = { show: true, note, x, y, byKeyboard };
  }

</script>

<svelte:window on:click={handleWindowClick} on:keydown={handleWindowKeydown} />

{#if !query.trim()}
{#if $phoneViewport}
<!-- Compact phone bar: full visible path (or context) on the left, single Filters BottomSheet trigger on the right. -->
<div class="sticky top-0 z-30 mb-2 bg-[var(--bg-primary)] pb-2 before:absolute before:inset-x-0 before:bottom-full before:h-2 before:bg-[var(--bg-primary)] before:content-['']">
  <div data-testid="board-toolbar" class="flex items-start justify-between gap-2">
    <div class="min-w-0 flex-1">
      {#if currentFolder}
        <nav
          class="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 text-xs leading-5 text-[var(--text-secondary)]"
          aria-label={$localizedText.app.board.foldersHeading}
          data-testid="board-folder-breadcrumbs"
        >
          <button
            type="button"
            data-testid="board-folder-up"
            aria-label={$localizedText.app.board.folderBack}
            class="-ml-1.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-ui text-[var(--text-secondary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
            on:pointerdown={() => prefetchBoardFolder(parentBoardFolder(currentFolder))}
            on:click={() => openFolder(parentBoardFolder(currentFolder))}
          >
            <ArrowLeft size="16" strokeWidth="1.7" aria-hidden="true" />
          </button>
          <button
            type="button"
            data-testid="board-breadcrumb-root"
            class="min-h-8 rounded-ui px-1 text-left text-xs font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
            on:pointerdown={() => prefetchBoardFolder('')}
            on:click={() => openFolder('')}
          >
            {$localizedText.app.board.allFolders}
          </button>
          {#each breadcrumbs as crumb, index (crumb.path)}
            <ChevronRight size="12" strokeWidth="1.7" class="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
            {#if index === breadcrumbs.length - 1}
              <span class="break-words px-1 text-xs font-semibold text-[var(--text-primary)]" aria-current="location">{crumb.name}</span>
            {:else}
              <button
                type="button"
                class="min-h-8 rounded-ui px-1 text-left text-xs font-medium break-words text-[var(--text-secondary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
                on:pointerdown={() => prefetchBoardFolder(crumb.path)}
                on:click={() => openFolder(crumb.path)}
              >
                {crumb.name}
              </button>
            {/if}
          {/each}
        </nav>
      {:else}
        <div class="flex min-h-9 min-w-0 flex-wrap items-center gap-1.5">
          <span class="text-xs font-semibold text-[var(--text-primary)]">
            {canBrowseFolders && $boardBrowseFolders && !hasActiveViewGrouping ? $localizedText.app.board.allFolders : currentSortLabelShort}
          </span>
          {#if $boardTag}
            <button
              type="button"
              data-testid="board-active-tag-chip"
              aria-label={$localizedText.app.board.clearTag}
              class="monos-pill-active inline-flex h-7 items-center gap-1 rounded-ui px-2 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-secondary)]"
              on:click={() => chooseTag('')}
            >
              <span>#{$boardTag}</span>
              <X size="12" strokeWidth="1.7" aria-hidden="true" />
            </button>
          {/if}
        </div>
      {/if}
    </div>
    {#if caps.sort || showViewMenu || caps.tags}
      <button
        type="button"
        data-testid="board-filters-trigger"
        aria-haspopup="dialog"
        aria-expanded={filterSheetOpen}
        class="inline-flex h-9 max-sm:min-h-11 shrink-0 items-center gap-1.5 rounded-ui px-2.5 text-xs font-medium normal-case tracking-normal transition {mobileFilterCount > 0 ? 'monos-pill-active text-[var(--text-primary)]' : 'bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
        on:click={() => {
          filterSheetOpen = true;
          mobileTagQuery = '';
          if (caps.tags && $homeTags.length === 0) void loadHomeTags();
        }}
      >
        <SlidersHorizontal size="14" strokeWidth="1.7" aria-hidden="true" />
        <span>{$localizedText.app.board.filtersButton(mobileFilterCount)}</span>
      </button>
    {/if}
  </div>
  {#if currentFolder && $boardTag}
    <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        data-testid="board-active-tag-chip"
        aria-label={$localizedText.app.board.clearTag}
        class="monos-pill-active inline-flex h-7 items-center gap-1 rounded-ui px-2 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-secondary)]"
        on:click={() => chooseTag('')}
      >
        <span>#{$boardTag}</span>
        <X size="12" strokeWidth="1.7" aria-hidden="true" />
      </button>
    </div>
  {/if}
</div>

<FilterSheet
  bind:open={filterSheetOpen}
  title={$localizedText.app.board.filtersTitle}
  testId="board-filter-sheet"
  canReset={mobileFilterCount > 0}
  on:reset={resetMobileFilters}
>
  {#if caps.sort}
    <div class="space-y-2">
      <div class="text-xs font-medium text-[var(--text-secondary)]">{$localizedText.app.board.sortLabel}</div>
      <div class="grid grid-cols-3 gap-1.5" role="group" aria-label={$localizedText.app.board.sortLabel}>
        {#each sortOptions as [value] (value)}
          {@const shortLabel = value === 'title' ? $localizedText.app.board.sortTitleShort : value === 'opened' ? $localizedText.app.board.sortOpenedShort : $localizedText.app.board.sortModifiedShort}
          <button
            type="button"
            data-testid={`board-sort-${value}`}
            aria-pressed={$boardSort === value}
            class="inline-flex h-9 items-center justify-center rounded-ui px-2 text-xs font-medium transition {$boardSort === value ? 'monos-pill-active font-semibold text-[var(--text-primary)]' : 'bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
            on:click={() => chooseSort(value)}
          >{shortLabel}</button>
        {/each}
      </div>
    </div>
  {/if}

  {#if showViewMenu}
    <div class="space-y-2 {caps.sort ? 'border-t border-[var(--monos-hairline)] pt-3' : ''}">
      {#if canBrowseFolders && caps.tree}
        <button
          type="button"
          data-testid="board-browse-folders"
          aria-pressed={$boardBrowseFolders}
          class="flex min-h-10 w-full items-center gap-2 rounded-ui px-3 text-left text-xs font-medium transition {$boardBrowseFolders && !hasActiveViewGrouping ? 'monos-pill-active font-semibold text-[var(--text-primary)]' : 'bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
          on:click={() => {
            const next = !$boardBrowseFolders;
            $boardBrowseFolders = next;
            if (next) {
              $boardGroupByColor = false;
              $boardGroupByFolder = false;
            }
            boardFolderBrowseMode.set(next && !$boardGroupByColor && !$boardGroupByFolder);
            if (!next && currentFolder) {
              filterSheetOpen = false;
              openFolder('');
              return;
            }
            void loadHomeRecentNotes({ queueIfBusy: true });
          }}
        >
          <Folder size="14" strokeWidth="1.7" aria-hidden="true" />
          <span>{$localizedText.app.board.browseFolders}</span>
          {#if $boardBrowseFolders}
            <Check size="14" strokeWidth="1.7" class="ml-auto shrink-0 text-[var(--ui-accent-text)]" aria-hidden="true" />
          {/if}
        </button>
      {/if}
      {#if caps.color || caps.tree}
        <div class="space-y-1.5">
          <div class="text-xs font-medium text-[var(--text-secondary)]">{$localizedText.app.board.groupLabel}</div>
          <div class="grid grid-cols-3 gap-1.5" role="group" aria-label={$localizedText.app.board.groupLabel}>
            <button
              type="button"
              data-testid="board-group-none"
              aria-pressed={!$boardGroupByColor && !$boardGroupByFolder}
              class="inline-flex h-9 items-center justify-center rounded-ui px-2 text-xs font-medium transition {!$boardGroupByColor && !$boardGroupByFolder ? 'monos-pill-active font-semibold text-[var(--text-primary)]' : 'bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
              on:click={() => { $boardGroupByColor = false; $boardGroupByFolder = false; boardFolderBrowseMode.set($boardBrowseFolders); void loadHomeRecentNotes({ queueIfBusy: true }); }}
            >{$localizedText.app.board.groupNone}</button>
            {#if caps.color}
              <button
                type="button"
                data-testid="board-group-color"
                aria-pressed={$boardGroupByColor}
                class="inline-flex h-9 items-center justify-center gap-1 rounded-ui px-2 text-xs font-medium transition {$boardGroupByColor ? 'monos-pill-active font-semibold text-[var(--text-primary)]' : 'bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
                on:click={() => { $boardGroupByColor = !$boardGroupByColor; if ($boardGroupByColor) $boardGroupByFolder = false; boardFolderBrowseMode.set($boardBrowseFolders && !$boardGroupByColor && !$boardGroupByFolder); void loadHomeRecentNotes({ queueIfBusy: true }); }}
              >
                <Palette size="12" strokeWidth="1.7" aria-hidden="true" />
                <span>{$localizedText.app.board.groupByColorShort}</span>
              </button>
            {/if}
            {#if caps.tree}
              <button
                type="button"
                data-testid="board-group-folder"
                aria-pressed={$boardGroupByFolder}
                class="inline-flex h-9 items-center justify-center gap-1 rounded-ui px-2 text-xs font-medium transition {$boardGroupByFolder ? 'monos-pill-active font-semibold text-[var(--text-primary)]' : 'bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
                on:click={() => { $boardGroupByFolder = !$boardGroupByFolder; if ($boardGroupByFolder) $boardGroupByColor = false; boardFolderBrowseMode.set($boardBrowseFolders && !$boardGroupByColor && !$boardGroupByFolder); void loadHomeRecentNotes({ queueIfBusy: true }); }}
              >
                <FolderTree size="12" strokeWidth="1.7" aria-hidden="true" />
                <span>{$localizedText.app.board.groupByFolderShort}</span>
              </button>
            {/if}
          </div>
        </div>
      {/if}
    </div>
  {/if}

  {#if caps.tags && $homeTags.length > 0}
    <div class="space-y-2 border-t border-[var(--monos-hairline)] pt-3">
      <div class="text-xs font-medium text-[var(--text-secondary)]">{$localizedText.app.board.tagsLabel}</div>
      {#if $homeTags.length > 8}
        <SearchField
          data-testid="board-mobile-tags-filter"
          bind:value={mobileTagQuery}
          placeholder={$localizedText.tags.filter}
          label={$localizedText.tags.filter}
          clearLabel={$localizedText.header.closeSearch}
          size="sm"
          class="w-full monos-search-field"
        />
      {/if}
      <div class="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto" role="group" aria-label={$localizedText.app.board.tagsLabel}>
        <button
          type="button"
          data-testid="board-mobile-tag-all"
          aria-pressed={!$boardTag}
          class="inline-flex h-8 items-center rounded-ui px-2.5 text-xs font-medium transition {!$boardTag ? 'monos-pill-active font-semibold text-[var(--text-primary)]' : 'bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
          on:click={() => chooseTag('')}
        >{$localizedText.app.board.allTags}</button>
        {#each filteredMobileTags as entry (entry.tag)}
          <button
            type="button"
            data-testid="board-tag-option"
            aria-pressed={$boardTag === entry.tag}
            class="inline-flex h-8 items-center gap-1 rounded-ui px-2.5 text-xs font-medium transition {$boardTag === entry.tag ? 'monos-pill-active font-semibold text-[var(--text-primary)]' : 'bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
            on:click={() => chooseTag($boardTag === entry.tag ? '' : entry.tag)}
          >
            <span>#{entry.tag}</span>
            <span class="tabular-nums text-[var(--text-tertiary)]">{entry.count}</span>
          </button>
        {:else}
          <span class="py-2 text-xs text-[var(--text-tertiary)]">{$localizedText.tags.emptyFiltered}</span>
        {/each}
      </div>
    </div>
  {/if}
</FilterSheet>
{:else}
<!-- Single calm sticky bar: sort, view popover (grouping + columns), and inline tags on the left; creation on the right. -->
<div class="sticky top-0 z-30 mb-3 flex items-center gap-2 bg-[var(--bg-primary)] pb-3 before:absolute before:inset-x-0 before:bottom-full before:h-4 before:bg-[var(--bg-primary)] before:content-[''] sm:-top-2 sm:-mt-2 lg:-top-4 lg:-mt-4">
  <div data-testid="board-toolbar" class="relative z-30 flex min-w-0 flex-1 items-center gap-1 sm:gap-1.5">
    {#if caps.sort}
    <Menu
      items={sortMenuItems}
      label={$localizedText.app.board.sortLabel}
      placement="bottom"
      align="start"
      width="auto"
      menuTestid="board-sort-menu"
      class="inline-flex shrink-0 items-center"
      on:select={(event) => chooseSort(event.detail.value)}
    >
      <svelte:fragment slot="trigger" let:open let:toggle let:triggerProps>
        <Button variant="text" size="sm"
          type="button"
          id="board-sort"
          {...triggerProps}
          aria-label={`${$localizedText.app.board.sortLabel}: ${currentSortLabel}`}
          class="inline-flex h-9 max-sm:!h-11 max-sm:!min-h-11 max-sm:max-w-36 cursor-pointer items-center gap-1 rounded-ui bg-transparent px-2 text-xs font-medium normal-case tracking-normal text-[var(--text-secondary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] {open ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]' : ''}"
          on:click={toggle}
        >
          <span class="truncate">{mobile ? currentSortLabelShort : currentSortLabel}</span>
          <ChevronDown size="12" strokeWidth="1.7" class="shrink-0 transition-transform {open ? 'rotate-180' : ''}" aria-hidden="true" />
        </Button>
      </svelte:fragment>
    </Menu>
    {/if}
    {#if showViewMenu}
      <div class="sm:relative shrink-0" bind:this={viewMenuRoot}>
        <Button
          variant="text"
          size="sm"
          type="button"
          data-testid="board-view-toggle"
          aria-haspopup="dialog"
          aria-expanded={viewMenuOpen}
          class="inline-flex h-9 max-sm:!h-11 max-sm:!min-h-11 items-center gap-1.5 rounded-ui px-2 text-xs font-medium normal-case tracking-normal transition {hasActiveViewGrouping ? 'monos-pill-active text-[var(--text-primary)]' : viewMenuOpen ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'}"
          on:click={() => { viewMenuOpen = !viewMenuOpen; }}
        >
          <SlidersHorizontal size="14" strokeWidth="1.7" aria-hidden="true" />
          <span>{$localizedText.app.board.viewLabel}</span>
          {#if hasActiveViewGrouping}
            <span class="h-2 w-2 rounded-full bg-[var(--monos-cta)]" aria-hidden="true"></span>
          {/if}
        </Button>
        {#if viewMenuOpen}
          <div
            in:pop out:pop
            data-testid="board-view-menu"
            role="dialog"
            aria-label={$localizedText.app.board.viewLabel}
            class="absolute left-0 top-full z-40 mt-2 w-[min(15rem,calc(100vw-2rem))] max-sm:inset-x-0 max-sm:w-auto space-y-3 rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-primary)] p-3 shadow-overlay"
          >
            {#if canBrowseFolders && caps.tree}
              <div class="space-y-1 border-b border-[var(--monos-hairline)] pb-3">
                <Button
                  variant="text"
                  size="sm"
                  type="button"
                  data-testid="board-browse-folders"
                  aria-pressed={$boardBrowseFolders}
                  class="min-h-9 max-sm:min-h-11 w-full justify-start gap-2 rounded-ui px-2 text-xs font-medium normal-case tracking-normal {$boardBrowseFolders && !hasActiveViewGrouping ? 'monos-pill-active font-semibold text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'}"
                  on:click={() => {
                    const next = !$boardBrowseFolders;
                    $boardBrowseFolders = next;
                    if (next) {
                      $boardGroupByColor = false;
                      $boardGroupByFolder = false;
                    }
                    boardFolderBrowseMode.set(next && !$boardGroupByColor && !$boardGroupByFolder);
                    if (!next && currentFolder) {
                      openFolder('');
                      return;
                    }
                    void loadHomeRecentNotes({ queueIfBusy: true });
                  }}
                >
                  <Folder size="14" strokeWidth="1.7" aria-hidden="true" />
                  <span>{$localizedText.app.board.browseFolders}</span>
                  {#if $boardBrowseFolders}
                    <Check size="14" strokeWidth="1.7" class="ml-auto shrink-0 text-[var(--ui-accent-text)]" aria-hidden="true" />
                  {/if}
                </Button>
              </div>
            {/if}
            {#if caps.color || caps.tree}
              <div class="space-y-1">
                <div class="px-2 pb-1 text-[length:var(--text-whisper)] font-medium text-[var(--text-tertiary)]">{$localizedText.app.board.groupLabel}</div>
                <Button
                  variant="text"
                  size="sm"
                  type="button"
                  data-testid="board-group-none"
                  aria-pressed={!$boardGroupByColor && !$boardGroupByFolder}
                  class="min-h-9 max-sm:min-h-11 w-full justify-start gap-2 rounded-ui px-2 text-xs font-medium normal-case tracking-normal {!$boardGroupByColor && !$boardGroupByFolder ? 'monos-pill-active font-semibold text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'}"
                  on:click={() => { $boardGroupByColor = false; $boardGroupByFolder = false; boardFolderBrowseMode.set($boardBrowseFolders); void loadHomeRecentNotes({ queueIfBusy: true }); }}
                >
                  <span>{$localizedText.app.board.groupNone}</span>
                  {#if !$boardGroupByColor && !$boardGroupByFolder}
                    <Check size="14" strokeWidth="1.7" class="ml-auto shrink-0 text-[var(--ui-accent-text)]" aria-hidden="true" />
                  {/if}
                </Button>
                {#if caps.color}
                  <Button
                    variant="text"
                    size="sm"
                    type="button"
                    data-testid="board-group-color"
                    aria-pressed={$boardGroupByColor}
                    class="min-h-9 max-sm:min-h-11 w-full justify-start gap-2 rounded-ui px-2 text-xs font-medium normal-case tracking-normal {$boardGroupByColor ? 'monos-pill-active font-semibold text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'}"
                    on:click={() => { $boardGroupByColor = !$boardGroupByColor; if ($boardGroupByColor) $boardGroupByFolder = false; boardFolderBrowseMode.set($boardBrowseFolders && !$boardGroupByColor && !$boardGroupByFolder); void loadHomeRecentNotes({ queueIfBusy: true }); }}
                  >
                    <Palette size="14" strokeWidth="1.7" aria-hidden="true" />
                    <span>{$localizedText.app.board.groupByColorShort}</span>
                    {#if $boardGroupByColor}
                      <Check size="14" strokeWidth="1.7" class="ml-auto shrink-0 text-[var(--ui-accent-text)]" aria-hidden="true" />
                    {/if}
                  </Button>
                {/if}
                {#if caps.tree}
                  <Button
                    variant="text"
                    size="sm"
                    type="button"
                    data-testid="board-group-folder"
                    aria-pressed={$boardGroupByFolder}
                    class="min-h-9 max-sm:min-h-11 w-full justify-start gap-2 rounded-ui px-2 text-xs font-medium normal-case tracking-normal {$boardGroupByFolder ? 'monos-pill-active font-semibold text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'}"
                    on:click={() => { $boardGroupByFolder = !$boardGroupByFolder; if ($boardGroupByFolder) $boardGroupByColor = false; boardFolderBrowseMode.set($boardBrowseFolders && !$boardGroupByColor && !$boardGroupByFolder); void loadHomeRecentNotes({ queueIfBusy: true }); }}
                  >
                    <FolderTree size="14" strokeWidth="1.7" aria-hidden="true" />
                    <span>{$localizedText.app.board.groupByFolderShort}</span>
                    {#if $boardGroupByFolder}
                      <Check size="14" strokeWidth="1.7" class="ml-auto shrink-0 text-[var(--ui-accent-text)]" aria-hidden="true" />
                    {/if}
                  </Button>
                {/if}
              </div>
            {/if}
            {#if !mobile && availableColumnCounts.length > 1}
              <div class="space-y-1.5 {caps.color || caps.tree ? 'border-t border-[var(--monos-hairline)] pt-3' : ''}">
                <div class="px-2 text-[length:var(--text-whisper)] font-medium text-[var(--text-tertiary)]">{$localizedText.app.board.columnsLabel}</div>
                <div class="flex items-center gap-1" role="group" aria-label={$localizedText.app.board.columnsLabel}>
                  {#each availableColumnCounts as columnCount}
                    <IconButton
                      bare
                      class="h-8 flex-1 rounded-ui px-2 text-xs tabular-nums normal-case tracking-normal transition {drawnColumns === columnCount ? 'monos-pill-active font-semibold text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'}"
                      label={$localizedText.app.board.columns(columnCount)}
                      pressed={drawnColumns === columnCount}
                      on:click={() => $boardColumns = String(columnCount)}
                    >
                      {columnCount}
                    </IconButton>
                  {/each}
                </div>
              </div>
            {/if}
          </div>
        {/if}
      </div>
    {/if}
    {#if caps.tags}
      <BoardTags on:choose={(event) => chooseTag(event.detail)} />
    {/if}
  </div>
  <!-- Creation closes the single row. The folder recedes behind the single filled Note button. -->
  <div class="hidden shrink-0 items-center gap-2 sm:flex">
    {#if visibleNotes.length > 0}
      <Button
        variant="quiet"
        size="sm"
        type="button"
        data-testid="board-select-toggle"
        class="h-9 shrink-0 items-center px-2.5 text-xs font-medium normal-case tracking-normal {selectMode ? 'ui-selected text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
        on:click={() => { if (selectMode) clearSelection(); else selectMode = true; }}
      >{selectMode ? ($locale === 'ru' ? 'Готово' : 'Done') : ($locale === 'ru' ? 'Выбрать' : 'Select')}</Button>
    {/if}
    {#if caps.tree}
    <Button
      variant="quiet"
      size="sm"
      type="button"
      data-testid="board-new-folder"
      class="h-9 shrink-0 items-center gap-1.5 px-3 font-medium normal-case tracking-normal text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
      on:click={() => createFolder()}
    >
      <FolderPlus size="14" strokeWidth="1.7" aria-hidden="true" />
      <span>{$localizedText.app.board.newFolderShort}</span>
    </Button>
    {/if}
    {#if caps.create}
    <Button
      variant="primary"
      size="sm"
      type="button"
      data-testid="board-new-note"
      class="monos-cta h-9 shrink-0 items-center gap-1.5 px-3 font-semibold normal-case tracking-normal"
      on:click={() => createNote()}
    >
      <Plus size="14" strokeWidth="1.7" aria-hidden="true" />
      <span>{$localizedText.app.board.newNoteShort}</span>
    </Button>
    {/if}
  </div>
</div>
{/if}
{/if}

{#if !$phoneViewport && currentFolder && !query.trim()}
  <nav
    class="mb-4 flex min-w-0 flex-wrap items-center gap-1 text-sm text-[var(--text-secondary)]"
    aria-label={$localizedText.app.board.foldersHeading}
    data-testid="board-folder-breadcrumbs"
  >
    <Button
      variant="text"
      size="sm"
      type="button"
      data-testid="board-folder-up"
      class="inline-flex h-9 max-sm:min-h-11 shrink-0 items-center gap-1 rounded-ui px-2 text-xs font-medium normal-case tracking-normal text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
      on:pointerdown={() => prefetchBoardFolder(parentBoardFolder(currentFolder))}
      on:mouseenter={() => prefetchBoardFolder(parentBoardFolder(currentFolder))}
      on:click={() => openFolder(parentBoardFolder(currentFolder))}
    >
      <ArrowLeft size="14" strokeWidth="1.7" aria-hidden="true" />
      <span>{$localizedText.app.board.folderBack}</span>
    </Button>
    <span class="text-[var(--text-tertiary)]" aria-hidden="true">/</span>
    <Button
      variant="text"
      size="sm"
      type="button"
      data-testid="board-breadcrumb-root"
      class="inline-flex h-9 max-sm:min-h-11 shrink-0 items-center rounded-ui px-2 text-xs font-medium normal-case tracking-normal text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
      on:pointerdown={() => prefetchBoardFolder('')}
      on:mouseenter={() => prefetchBoardFolder('')}
      on:click={() => openFolder('')}
    >
      <span>{$localizedText.app.board.allFolders}</span>
    </Button>
    {#each breadcrumbs as crumb, index (crumb.path)}
      <ChevronRight size="14" strokeWidth="1.7" class="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
      {#if index === breadcrumbs.length - 1}
        <span class="max-w-[14rem] truncate px-1 text-xs font-semibold text-[var(--text-primary)]" aria-current="location">{crumb.name}</span>
      {:else}
        <Button
          variant="text"
          size="sm"
          type="button"
          class="inline-flex h-9 max-sm:min-h-11 max-w-[12rem] shrink-0 items-center truncate rounded-ui px-2 text-xs font-medium normal-case tracking-normal text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
          on:pointerdown={() => prefetchBoardFolder(crumb.path)}
          on:mouseenter={() => prefetchBoardFolder(crumb.path)}
          on:click={() => openFolder(crumb.path)}
        >
          <span class="truncate">{crumb.name}</span>
        </Button>
      {/if}
    {/each}
  </nav>
{/if}

<div
  class="space-y-8"
  role="presentation"
  bind:clientWidth={boardWidth}
  on:touchstart={(e) => ptr.onTouchStart(e, e.currentTarget.closest('[data-board-scroll]'))}
  on:touchmove={(e) => {
    const st = ptr.onTouchMove(e, e.currentTarget.closest('[data-board-scroll]'));
    ptrDistance = st.distance;
    ptrReady = st.ready;
  }}
  on:touchend={endPull}
  on:touchcancel={endPull}
>
  {#if ptrDistance > 8 || ptrRefreshing}
    <div
      data-testid="board-ptr-indicator"
      class="flex items-center justify-center overflow-hidden text-xs text-[var(--text-secondary)] transition-[height]"
      style={`height: ${ptrRefreshing ? 36 : ptrDistance}px;`}
    >
      {ptrRefreshing
        ? ($locale === 'ru' ? 'Обновляем…' : 'Refreshing…')
        : ptrReady
          ? ($locale === 'ru' ? 'Отпустите для обновления' : 'Release to refresh')
          : ($locale === 'ru' ? 'Потяните вниз для обновления' : 'Pull down to refresh')}
    </div>
  {/if}
  <!-- A folder is a place: entering one and leaving it both arrive as a page does. -->
  {#key currentFolder}
  <div in:rise={PAGE} class="space-y-8">
  {#if currentFolder && !showFolderTiles && visibleNotes.length === 0 && !query.trim() && !$homeRecentLoading && !$boardFolderSwitching}
    <div class="flex min-h-48 flex-col items-center justify-center gap-3 rounded-ui border border-dashed border-[var(--border-subtle)] px-4 py-8 text-center" data-testid="board-folder-empty">
      <p class="font-serif text-lg font-bold tracking-tight text-[var(--text-primary)]">{$localizedText.app.board.emptyFolder}</p>
      <p class="max-w-sm text-sm text-[var(--text-secondary)]">{$localizedText.app.board.emptyFolderHint}</p>
      <div class="mt-2 flex flex-wrap items-center justify-center gap-2">
        {#if caps.tree}
          <Button variant="secondary" size="sm" type="button" class="normal-case tracking-normal font-medium" on:click={() => createFolder(currentFolder)}>
            <FolderPlus size="14" strokeWidth="1.7" aria-hidden="true" />
            <span>{$localizedText.app.board.newSubfolder}</span>
          </Button>
        {/if}
        {#if caps.create}
          <Button variant="primary" size="sm" type="button" class="monos-cta normal-case tracking-normal font-semibold" on:click={() => createNote(currentFolder)}>
            <Plus size="14" strokeWidth="1.7" aria-hidden="true" />
            <span>{$localizedText.app.board.newNoteHere}</span>
          </Button>
        {/if}
      </div>
    </div>
  {:else}
  {#each displayGroups as group, groupIndex (group.id)}
    <section in:fade class="space-y-3">
      {#if group.showHeading}
        <div class="flex items-center gap-2.5 text-xs font-semibold tracking-normal text-[var(--text-secondary)]">
          <span
            class="h-2 w-2 rounded-full border {group.id === 'pinned' && !group.color ? 'border-[var(--monos-cta)] bg-[var(--monos-cta)]' : 'border-[var(--border-subtle)]'}"
            style={group.color ? `background: ${group.color};` : undefined}
            aria-hidden="true"
          ></span>
          <span>{group.label}</span>
          {#if !group.hideCount}<span class="font-normal text-[var(--text-tertiary)]">{group.notes.length}</span>{/if}
        </div>
      {/if}
      <div class={gridClass} style={gridStyle} role="list">
        {#if showFolderTiles && groupIndex === 0}
          {#each folders as folder (folder.path)}
            <!-- A card glides to its new place when its neighbours change; `animate:` works on an element only. -->
            <div class="h-full w-full min-w-0" animate:listFlip in:fade out:fade>
            <FolderCard
              {folder}
              compact={mobile}
              acceptDrop={caps.move}
              on:open={(event) => openFolder(event.detail.path)}
              on:prefetch={(event) => prefetchBoardFolder(event.detail?.path)}
              on:context={handleFolderContext}
              on:dropNotes={handleDropNotesOnFolder}
            />
            </div>
          {/each}
        {/if}
        {#if showCreateCard && !mobile && !shouldGroupByFolder && group.id === createGroupId && !query.trim() && caps.create}
          <!-- An invitation, not a note: a dashed outline that steps forward on hover, so the first slot
               does not weigh like a blank card. Inside a folder group it looked as if that folder were already chosen. -->
          <Button variant="text" size="sm"
            type="button"
            data-testid="board-create-card"
            class="{mobile ? 'h-14 flex-row gap-2 px-3' : 'h-52 flex-col gap-2 px-4 py-4 sm:px-4'} group flex w-full items-center justify-center overflow-hidden rounded-ui border border-dashed border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_18%,transparent)] text-center text-[var(--text-secondary)] transition hover:border-[var(--text-primary)] hover:bg-[color-mix(in_srgb,var(--bg-secondary)_45%,transparent)] hover:text-[var(--text-primary)] focus-visible:border-[var(--text-tertiary)] focus-visible:text-[var(--text-primary)]"
            on:click={() => createNote()}
          >
            <span class="flex {mobile ? 'flex-row' : 'flex-col'} items-center justify-center gap-2">
              <span class="flex h-8 w-8 items-center justify-center rounded-ui border border-current">
                <Plus size="16" strokeWidth="1.7" aria-hidden="true" />
              </span>
              <span class="block text-xs normal-case tracking-normal font-medium">
                {$localizedText.app.homeActions.newNote.replace(/^\+\s*/, '')}
              </span>
            </span>
          </Button>
        {/if}
        {#each group.notes as note (noteKey(note))}
          <div class="h-full w-full min-w-0" animate:listFlip in:fade out:fade>
          <NoteCard
            {note}
            {query}
            {highlight}
            compact={mobile}
            selectable={selectMode}
            selected={selectedKeys.has(noteKey(note))}
            draggable={!selectMode && !highlight && caps.move}
            on:toggleSelect={(event) => toggleCardSelect(event.detail.note)}
            on:dragStart={(event) => handleCardDragStart(event.detail.event, event.detail.note)}
            on:open={(event) => openFull(event.detail)}
            on:context={handleCardContext}
          />
          </div>
        {/each}
      </div>
    </section>
  {/each}
  {/if}
  </div>
  {/key}
</div>

{#if selectMode}
  <div
    in:pop={TOAST} out:fade
    data-testid="board-bulk-bar"
    class="fixed bottom-4 left-1/2 z-40 flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 flex-wrap items-center gap-2 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 shadow-2xl"
  >
    <span class="text-xs font-semibold tabular-nums text-[var(--text-primary)]">
      {$locale === 'ru' ? `Выбрано: ${selectedKeys.size}` : `Selected: ${selectedKeys.size}`}
    </span>
    <Button variant="quiet" size="sm" class="h-7 max-sm:min-h-11 px-2 text-xs normal-case tracking-normal" on:click={selectAllVisible}>
      {$locale === 'ru' ? 'Все' : 'All'}
    </Button>
    <Button variant="quiet" size="sm" class="h-7 max-sm:min-h-11 px-2 text-xs normal-case tracking-normal" disabled={selectedKeys.size === 0 || bulkBusy} on:click={() => { bulkMode = bulkMode === 'move' ? '' : 'move'; }}>
      {$locale === 'ru' ? 'В папку' : 'Move'}
    </Button>
    <Button variant="quiet" size="sm" class="h-7 max-sm:min-h-11 px-2 text-xs normal-case tracking-normal" disabled={selectedKeys.size === 0 || bulkBusy} on:click={() => { bulkMode = bulkMode === 'tag' ? '' : 'tag'; }}>
      {$locale === 'ru' ? 'Тег' : 'Tag'}
    </Button>
    <Button variant="quiet" size="sm" class="h-7 max-sm:min-h-11 px-2 text-xs normal-case tracking-normal" disabled={selectedKeys.size === 0 || bulkBusy} on:click={() => { bulkMode = bulkMode === 'color' ? '' : 'color'; }}>
      {$locale === 'ru' ? 'Цвет' : 'Color'}
    </Button>
    <Button variant="text" size="sm" class="h-7 max-sm:min-h-11 px-2 text-xs normal-case tracking-normal !text-[var(--red-text)]" disabled={selectedKeys.size === 0 || bulkBusy} on:click={() => { bulkMode = bulkMode === 'delete' ? '' : 'delete'; }}>
      {$locale === 'ru' ? 'В корзину' : 'Trash'}
    </Button>
    <Button variant="text" size="sm" class="h-7 max-sm:min-h-11 px-2 text-xs normal-case tracking-normal" on:click={clearSelection}>
      {$locale === 'ru' ? 'Отмена' : 'Cancel'}
    </Button>
    {#if bulkError}
      <p class="w-full text-xs text-[var(--red-text)]" role="alert" data-testid="board-bulk-error">{bulkError}</p>
    {/if}
    {#if bulkMode === 'delete'}
      <div in:fade class="flex w-full items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-1.5 text-xs">
        <span class="text-[var(--text-secondary)]">{$locale === 'ru' ? `Переместить в корзину: ${selectedKeys.size}?` : `Move ${selectedKeys.size} note(s) to trash?`}</span>
        <Button variant="danger" size="sm" disabled={bulkBusy} class="h-7 max-sm:min-h-11 px-2.5 text-xs normal-case tracking-normal" on:click={() => void runBulkAction('delete')}>{$locale === 'ru' ? 'Подтвердить' : 'Confirm'}</Button>
      </div>
    {:else if bulkMode === 'move'}
      <form in:fade class="flex w-full items-center gap-1.5 border-t border-[var(--border-subtle)] pt-1.5" on:submit|preventDefault={() => void runBulkAction('move', { targetFolder: bulkMoveFolder })}>
        <input type="text" list="board-bulk-folders" bind:value={bulkMoveFolder} placeholder={$locale === 'ru' ? 'Папка (пусто = корень)' : 'Folder (empty = root)'} class="h-7 max-sm:min-h-11 flex-1 rounded-ui border border-[var(--border-subtle)] bg-transparent px-2 text-xs outline-none" />
        <datalist id="board-bulk-folders">
          {#each bulkFolderChoices as folderPath (folderPath)}
            <option value={folderPath}></option>
          {/each}
        </datalist>
        <Button variant="primary" size="sm" type="submit" disabled={bulkBusy} class="h-7 max-sm:min-h-11 px-2.5 text-xs normal-case tracking-normal">{$locale === 'ru' ? 'Перенести' : 'Apply'}</Button>
      </form>
    {:else if bulkMode === 'tag'}
      <form in:fade class="flex w-full items-center gap-1.5 border-t border-[var(--border-subtle)] pt-1.5" on:submit|preventDefault={() => void runBulkAction('tag', { tag: bulkTagInput })}>
        <input type="text" bind:value={bulkTagInput} placeholder={$locale === 'ru' ? 'Имя тега' : 'Tag name'} class="h-7 max-sm:min-h-11 flex-1 rounded-ui border border-[var(--border-subtle)] bg-transparent px-2 text-xs outline-none" />
        <Button variant="primary" size="sm" type="submit" disabled={bulkBusy || !bulkTagInput.trim()} class="h-7 max-sm:min-h-11 px-2.5 text-xs normal-case tracking-normal">{$locale === 'ru' ? 'Добавить' : 'Apply'}</Button>
      </form>
    {:else if bulkMode === 'color'}
      <div in:fade class="flex w-full flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-1.5">
        <button type="button" class="h-6 max-sm:min-h-11 rounded-ui border border-[var(--border-subtle)] px-2 text-xs" on:click={() => void runBulkAction('color', { color: null })}>{$locale === 'ru' ? 'Без цвета' : 'None'}</button>
        {#each colorOptions as color (color)}
          <button type="button" class="h-6 w-6 max-sm:h-11 max-sm:w-11 rounded-full border border-[var(--border-subtle)]" style="background: {color};" aria-label={$localizedText.app.board.applyColor(color)} on:click={() => void runBulkAction('color', { color })}></button>
        {/each}
      </div>
    {/if}
  </div>
{/if}
{#if folderContextMenu.show && folderContextMenu.folder}
  <div in:pop={{ side: 'point' }} out:pop={{ side: 'point' }}
    bind:this={folderContextMenuEl}
    class="fixed z-[130] w-56 max-sm:w-72 max-h-[70dvh] overflow-y-auto {menuPanelClass}"
    style="left: {folderContextMenuPos.x}px; top: {folderContextMenuPos.y}px;"
    role="menu"
    tabindex="-1"
    on:click|stopPropagation
    on:keydown={(event) => { if (event.key === 'Escape') closeFolderContextMenu(); }}
  >
    <Button variant="quiet" size="md" role="menuitem" on:click={() => openFolder(folderContextMenu.folder.path)} class={menuItemClass}>
      <FolderOpen size="14" strokeWidth="1.7" aria-hidden="true" /> {$localizedText.app.board.openFolder}
    </Button>
    {#if caps.create}
      <Button variant="quiet" size="md" role="menuitem" on:click={() => createNote(folderContextMenu.folder.path)} class={menuItemClass}>
        <Plus size="14" strokeWidth="1.7" aria-hidden="true" /> {$localizedText.app.board.newNoteHere}
      </Button>
    {/if}
    {#if caps.tree}
      <Button variant="quiet" size="md" role="menuitem" on:click={() => createFolder(folderContextMenu.folder.path)} class={menuItemClass}>
        <FolderPlus size="14" strokeWidth="1.7" aria-hidden="true" /> {$localizedText.app.board.newSubfolder}
      </Button>
    {/if}
  </div>
{/if}

{#if !query.trim() && $homeRecentTotal !== null && orderedNotes.length > 0 && (Boolean($boardTag) || orderedNotes.length < $homeRecentTotal || $homeRecentTotal > 12)}
  <p class="mt-6 text-center text-xs normal-case tracking-normal text-[var(--text-tertiary)]" data-testid="board-count">
    {$localizedText.app.board.shownOf(Math.min(orderedNotes.length, $homeRecentTotal), $homeRecentTotal)}
  </p>
{/if}

{#if contextMenu.show}
  <div in:pop={{ side: 'point' }} out:pop={{ side: 'point' }}
    bind:this={contextMenuEl}
    class="fixed z-[130] w-56 max-sm:w-72 max-h-[70dvh] overflow-y-auto {menuPanelClass}"
    style="left: {contextMenuPos.x}px; top: {contextMenuPos.y}px;"
    role="menu"
    tabindex="-1"
    on:click|stopPropagation
    on:keydown={handleMenuKeys}
  >
    {#if caps.pins}
    <Button variant="quiet" size="md" role="menuitem" data-testid="card-pin-toggle" on:click={() => togglePin(contextMenu.note)} class={menuItemClass}>
      <Pin size="14" strokeWidth="1.7" fill={contextMenu.note?.pinned ? 'currentColor' : 'none'} aria-hidden="true" /> {contextMenu.note?.pinned ? $localizedText.sidebar.context.unpin : $localizedText.sidebar.context.pin}
    </Button>
    {/if}
    <Button variant="quiet" size="md" role="menuitem" on:click={() => openFull(contextMenu.note)} class={menuItemClass}>
      <ExternalLink size="14" strokeWidth="1.7" aria-hidden="true" /> {$localizedText.app.board.openFull}
    </Button>
    <Button variant="quiet" size="md" role="menuitem" on:click={() => revealNote(contextMenu.note)} class={menuItemClass}>
      <PanelTop size="14" strokeWidth="1.7" aria-hidden="true" /> {$localizedText.editorHeader.revealInTree}
    </Button>
    <Button variant="quiet" size="md" role="menuitem" on:click={() => copyPath(contextMenu.note)} class={menuItemClass}>
      <Copy size="14" strokeWidth="1.7" aria-hidden="true" /> {$localizedText.app.board.copyPath}
    </Button>
    <Button variant="quiet" size="md" role="menuitem" data-testid="card-select-toggle" on:click={() => { const n = contextMenu.note; closeContextMenu(); toggleCardSelect(n); }} class={menuItemClass}>
      <CheckSquare size="14" strokeWidth="1.7" aria-hidden="true" /> {$locale === 'ru' ? 'Выбрать' : 'Select'}
    </Button>
    {#if contextMenu.note?.id}
      <Button variant="quiet" size="md" role="menuitem" data-testid="card-trash" on:click={() => void trashFromMenu(contextMenu.note)} class="{menuItemClass} !text-[var(--red-text)]">
        <Trash2 size="14" strokeWidth="1.7" aria-hidden="true" /> {$localizedText.editor.moveToTrash}
      </Button>
    {/if}

    {#if caps.color}
    <div class="mt-1 border-t border-line px-4 py-2">
      <div class="mb-2 flex items-center justify-between gap-2 text-[length:var(--text-whisper)] uppercase text-[var(--text-secondary)] tracking-[0.12em]">
        <span class="flex items-center gap-2"><Palette size="12" strokeWidth="1.7" aria-hidden="true" /> {$localizedText.app.board.color}</span>
        {#if contextMenu.note?.color}
          <button type="button" data-testid="card-color-clear" class="text-[length:var(--text-whisper)] normal-case tracking-normal text-[var(--text-secondary)] hover:text-[var(--text-primary)] max-sm:min-h-11 max-sm:px-2" on:click={() => void recolorNote(contextMenu.note, null)}>
            {$locale === 'ru' ? 'Без цвета' : 'None'}
          </button>
        {/if}
      </div>
      <div class="grid grid-cols-5 gap-1.5">
        {#each colorOptions as color}
          <!-- The swatch is 24px; on a phone the button around it is 44px, the size of a finger. -->
          <IconButton
            bare
            tooltipText=""
            class="group flex h-6 w-6 items-center justify-center max-sm:h-11 max-sm:w-11"
            label={$localizedText.app.board.applyColor(color)}
            on:click={() => recolorNote(contextMenu.note, color)}
          >
            <span class="block h-6 w-6 rounded-full border transition group-hover:scale-110 {contextMenu.note?.color === color ? 'border-[var(--text-primary)]' : 'border-transparent'}" style="background: {color};"></span>
          </IconButton>
        {/each}
      </div>
    </div>
    {/if}
  </div>
{/if}
