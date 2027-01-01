<script context="module">
  export const supportsExternalBootCurtain = true;

  // In Cloud-only Monos every note ref is identified by its server UUID.
  export function toNavRef(detail) {
    if (!detail || typeof detail !== 'object') return null;
    if (detail.id) return detail;
    return null;
  }
</script>

<script>
  import { onDestroy, onMount, tick } from 'svelte';
  import { fade } from 'svelte/transition';
  import { FilePlus, FolderPlus, Plus } from 'lucide-svelte';
import { get } from 'svelte/store';
  import { location as routerLocation, navigate, noteRouteParam, syncLocation } from './lib/router.js';
  import { Button, FieldControl, IconButton, Modal, Portal, Spinner } from '@monos/ui';
  import PageLoader from './components/PageLoader.svelte';
  import Sidebar from './components/Sidebar.svelte';
  import Header from './components/Header.svelte';
  import NoteBoard from './components/NoteBoard.svelte';
  import CreateNoteModal from './components/CreateNoteModal.svelte';
  import { themes, nextThemeName } from './lib/themes.js';
  import { fontOptions, fontSizeOptions, lineHeightOptions, contentWidthOptions, editorFontSizeOptions } from './lib/fonts.js';
  import { applyTheme, applyTypographyVars, detectDarkMode, dismissBootSplash, normalizeNotePath } from './lib/app-shell.js';
  import { noteRoute } from './lib/note-url.js';
  import { documentTitle } from './lib/document-title.js';
  import { capturePrintAppearance } from './lib/print.js';
  import TitleBar from './components/TitleBar.svelte';
  import { startPreferenceSync, flushPreferences } from './lib/stores/persisted.js';
  import { displayFolderName, isSupportedLocale, localizedText, locale } from './lib/strings.js';
  import { activeTheme, boardBrowseFolders, boardGroupByColor, boardGroupByFolder, themeMode, fontFamily, fontSize, lineHeight, contentWidth, editorFontSize, noteView, searchQuery, searchResults, searchHasMore, searchTotal, searchLoadingMore, searchError, isSearching, editorState, noteSaveSignal, editorViewCommand, editorAction, menuState, updateMenuState } from './stores.js';
  import { pinnedNotes, pinsKnown } from './lib/sidebar-pinned.js';
  import { boardFolder, boardFolderBrowseMode, boardFolderSwitching, boardTree, homeRecentNotes, homeRecentHasMore, homeRecentLoading, homeRecentAppending, homeRecentLoaded, homeRecentError, boardTag, invalidateBoardFolderCache, loadBoardTree, loadHomeRecentNotes, loadHomeTags, noteKey, openBoardFolderAtomic, seedBoardTree, seedHomeTags, trimBoardFolderCache, warmVisibleBoardFolders } from './lib/dashboard.js';
  import { boardFoldersAt, hasAnyFolders, normalizeBoardFolder, parentBoardFolder } from './lib/board-groups.js';
  import { createIsPhoneStore } from './lib/viewport.js';
  import { invalidateViewCache, trimViewCache } from './lib/cloud/view-cache.js';
  import { getCloudClientId } from './lib/vault/cloud-adapter.js';
  import { isChunkLoadError, tryChunkReloadOnce } from './lib/chunk-reload.js';
import { pickAndImport } from './lib/backup.js';
  import { focusNoteBody, settingsSection } from './stores.js';
  import { sidebarOpen, sidebarWidth, isResizingSidebar, toggleSidebar, setSidebarOpen, setSidebarWidth, saveSidebarWidth, clampSidebarWidth, defaultSidebarWidth, SIDEBAR_CONSTANTS } from './lib/sidebar.js';
  import { commandPaletteOpen, commandPaletteMode, openCommandPalette, closeCommandPalette } from './lib/command-palette.js';
  import { hasAltMod, hasPrimaryMod, matchesCodeOrKey } from './lib/keyboard-shortcuts.js';
  import { urlSearchQuery, searchUrlReady, restoredInitialUrlSearch, searchParamFromUrl, syncSearchUrl } from './lib/search-query.js';
  import { loadShellSettings, parseShellSettings } from './lib/shell-settings.js';
  import { runSearch, loadMoreSearch, clearSearchResults } from './lib/search-results.js';
  import { createNoteRequest, renameItemRequest } from './lib/sidebar-api.js';
  import { saveFileContent, uploadAttachment } from './lib/editor-api.js';
  import { isoDate } from './lib/date-format.js';
  import { buildStarterNotes } from './lib/starter-notes.js';
  import { getVaultRuntime } from './lib/vault/runtime.js';
  import { announceNoteLinksUpdated, announceNotesPulled, flushOpenNote, NOTE_LINKS_UPDATED_EVENT } from './lib/note-refresh.js';
  import { loadTemplateSettings, seedTemplateSettings } from './lib/template-settings.js';
  import { seedSavedSearches } from './lib/saved-searches.js';
  import { loadCloudBootstrap } from './lib/cloud/bootstrap.js';
  import { dismissTrashedNotice, trashedNotice, undoTrash, UNDO_TRASH_MS } from './lib/trash-undo.js';
  import NotFound from './components/NotFound.svelte';
  import { listenForCloudEvents } from './lib/notes-events.js';
  import { refreshCloudNotifications, seedCloudUnreadCount } from './lib/cloud/notifications.js';
  import NoteTabBar from './components/NoteTabBar.svelte';
  import { applyUserCss, userCss } from './lib/user-css.js';
  import { closeTab, openTab, openTabs, renameTab, updateTabTitle } from './lib/open-tabs.js';
  import { attachEdgeSwipeOpen, attachSwipeDismiss } from './lib/mobile-gestures.js';

  // Task 4: the Cloud entry mounts App under its own account bar. The embedded
  // layout drops the desktop title bar and fills the host's remaining height
  // instead of the whole viewport. The Local default (embedded = false) keeps
  // the exact current layout; Task 5 builds on this prop.
  export let embedded = false;
  export let externalBootCurtain = false;
  export let onBootCurtainChange = null;

  // The vault runtime is installed before App mounts (main.js, or the Cloud
  // session after verification) and changes only across a full document
  // reload, so one capability snapshot per mount is the truth. Cloud holds only
  // the four note capabilities plus cloud.session: everything Local-only below
  // starts only with its capability (or in Local mode, for Local-product
  // surfaces that have no capability name), so a Cloud startup loads nothing
  // but the note list, routing, locale/theme and responsive state.
  const vault = getVaultRuntime();
  const can = (name) => vault.capabilities.includes(name);
  const caps = {
    tree: can('tree.read'),
    search: can('search'),
    tags: can('tags.list'),
    create: can('notes.create'),
    templates: can('templates'),
    trash: can('trash'),
    settings: can('settings.sync') || can('export'),
    map: can('map'),
    attachments: can('attachments'),
    favorites: can('favorites'),
    pins: can('notes.pins'),
    properties: can('notes.properties'),
    savedSearches: can('savedSearches'),
    tasks: can('notes.read'),
    inbox: can('notes.read'),
    shared: can('notes.read'),
    palette: can('commandPalette'),
    help: can('help'),
  };

  // An address the app does not know is shown as such (the Not found page), not silently swapped for another page.
  const initialRoutePath = typeof window !== 'undefined' ? window.location.pathname : '/';

  let tagPanelOpen = false;
  let savedSearchPanelOpen = false;
  let isDarkMode = false;
  let isMobile = typeof window !== 'undefined' ? window.innerWidth < 1024 : false;
  // A phone hides the board's creation row, so the header carries folder and note creation in that order; from the
  // tablet width up the board bar has room for both.
  let isPhone = typeof window !== 'undefined' ? window.innerWidth < 640 : false;
  // Set Cloud sidebar width and mobile collapsed state before the first render to eliminate mount-time CLS.
  if (typeof localStorage !== 'undefined') {
    const migrated = localStorage.getItem('cloudSidebarScaleV1');
    const saved = localStorage.getItem(SIDEBAR_CONSTANTS.WIDTH_KEY);
    if (!migrated) {
      if (!saved || Number(saved) >= 300) {
        setSidebarWidth(SIDEBAR_CONSTANTS.CLOUD_DEFAULT_WIDTH);
      }
      localStorage.setItem('cloudSidebarScaleV1', '1');
    } else if (!saved) {
      sidebarWidth.set(SIDEBAR_CONSTANTS.CLOUD_DEFAULT_WIDTH);
    }
  }
  if (isMobile) setSidebarOpen(false);
  let headerComponent;
  let sidebarComponent;
  // Подсказка в углу: она говорит, что произошло, и молчит через несколько секунд.
  let notice = '';
  let noticeAction = null;
  let noticeTimer;

  function showNotice(text, { action = null, ms = 4000 } = {}) {
    notice = text;
    noticeAction = action;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { notice = ''; noticeAction = null; }, ms);
  }

  function showLinksNotice(event) {
    const { updatedLinks, failedPaths = [] } = event.detail;
    const parts = [];
    if (updatedLinks) parts.push($localizedText.app.linksUpdated(updatedLinks));
    if (failedPaths.length) parts.push($localizedText.app.linksNotUpdated(failedPaths.length));
    if (!parts.length) return;
    showNotice(parts.join(', '));
  }

  onMount(() => {
    if (!caps.settings) return;
    window.addEventListener('pagehide', flushPreferences);
    return () => window.removeEventListener('pagehide', flushPreferences);
  });
  onMount(() => window.addEventListener(NOTE_LINKS_UPDATED_EVENT, showLinksNotice));
  onDestroy(() => {
    window.removeEventListener(NOTE_LINKS_UPDATED_EVENT, showLinksNotice);
    if (externalBootCurtain) onBootCurtainChange?.(false);
  });
  let systemThemeSignal = 0;
  let routePath = initialRoutePath;
  const ROUTE_SPECS = [
    { path: '/tasks', place: 'openTasks', cap: 'tasks', view: 'tasks', title: (t) => t.sidebar?.tasks || '' },
    { path: '/calendar', place: 'openCalendar', cap: 'tasks', view: 'calendar', title: (t) => t.sidebar?.calendar || (get(locale) === 'ru' ? 'Календарь' : 'Calendar') },
    { path: '/inbox', place: 'openInbox', cap: 'inbox', view: 'inbox', title: (t) => t.sidebar?.inbox || '' },
    { path: '/shared', prefix: '/shared/', place: 'openShared', cap: 'shared', view: 'shared', title: (t) => t.sidebar?.shared || '' },
    { path: '/settings', place: '', cap: 'settings', view: 'cloudSettings', title: (t) => t.sidebar?.settings || '' },
    { path: '/help', place: '', cap: 'help', view: 'help', title: (t) => t.help?.title || '' },
    { path: '/map', place: 'openMap', cap: 'map', view: 'map', title: (t) => t.map?.title || '' },
    { path: '/favorites', place: 'openFavorites', cap: 'favorites', view: 'favorites', title: (t) => t.favorites?.title || '' },
    { path: '/attachments', place: 'openAttachments', cap: 'attachments', view: 'attachments', title: (t) => t.attachments?.title || '' },
    { path: '/properties', place: 'openProperties', cap: 'properties', view: 'properties', title: (t) => t.properties?.tableTitle || t.properties?.title || '' },
    { path: '/templates', place: 'openTemplatesManager', cap: 'templates', view: 'templates', title: (t) => t.sidebar?.templates || '' },
    { path: '/trash', place: 'openTrash', cap: 'trash', view: 'trash', title: (t) => t.sidebar?.trash || '' },
  ];
  const matchRouteSpec = (pathname) => ROUTE_SPECS.find((spec) => pathname === spec.path || (spec.prefix && pathname.startsWith(spec.prefix))) || null;

  $: isDashboardRoute = routePath === '/';
  $: matchedRouteSpec = matchRouteSpec(routePath);
  $: isNoteOpen = routePath.startsWith('/notes/');
  $: isSharedNoteOpen = /^\/shared\/(?:note\/[^/]+|[^/]+\/[^/]+)\/?$/.test(routePath.split(/[?#]/)[0]);
  const phoneViewport = createIsPhoneStore();
  $: showNoteTabs = !$phoneViewport && !activeSearchQuery && noteRouteParam(routePath) !== null && $openTabs.length >= 2 && !$menuState.focus;
  $: showHeaderBack = !isDashboardRoute && (isMobile || !$sidebarOpen || routePath.startsWith('/shared/'));
  $: headerSectionTitle = (isDashboardRoute || !matchedRouteSpec) ? '' : matchedRouteSpec.title($localizedText);
  $: sidebarShowsAccountMenu = caps.tree && !isMobile && $sidebarOpen;
  $: currentPlace = routePath === '/settings' ? ''
    : matchedRouteSpec?.place
      || (tagPanelOpen ? 'openTags' : savedSearchPanelOpen ? 'openSavedSearches' : '');
  $: settingsOpen = routePath === '/settings';

  $: requiredRouteCap = matchedRouteSpec?.cap || null;
  $: unavailableRoute = requiredRouteCap && !caps[requiredRouteCap] ? routePath : null;

  let boardScrollContainer = null;
  let boardScrollTop = 0;
  let pendingBoardScrollTop = null;
  let dashboardNeedsRefresh = false;
  let lastSeenNoteSaveAt = 0;
  let continueWorkOpen = false;
  let autoPullState = { conflicts: false, received: 0 };
  let importStatus = '';
  let importError = '';

  let showCreateNoteModal = false;
  let mobileFabMenuOpen = false;
  let createNoteInitialCategory = '';
  $: if (routePath !== '/' || showCreateNoteModal) mobileFabMenuOpen = false;
  let savedQuickNote = null;
  let infoModal = null; // { title, message }

  function folderParamFromUrl() {
    if (typeof window === 'undefined') return '';
    return normalizeBoardFolder(new URLSearchParams(window.location.search).get('folder') || '');
  }

  function boardUrlForFolder(folderPath) {
    const clean = normalizeBoardFolder(folderPath);
    return clean ? `/?folder=${encodeURIComponent(clean)}` : '/';
  }

  async function openBoardFolder(targetPath, { replace = false } = {}) {
    const next = normalizeBoardFolder(targetPath);
    if (next === $boardFolder) return;
    await openBoardFolderAtomic(next, {
      onCommit: (committed) => {
        if (typeof window !== 'undefined' && routePath === '/') {
          const targetUrl = boardUrlForFolder(committed);
          if (`${window.location.pathname}${window.location.search}` !== targetUrl) {
            navigate(targetUrl, { replace });
          }
        }
        boardScrollTop = 0;
        if (boardScrollContainer) boardScrollContainer.scrollTop = 0;
      },
    });
  }

  let showFolderSwitchBar = false;
  let folderSwitchBarTimer = null;
  $: {
    if ($boardFolderSwitching) {
      if (!folderSwitchBarTimer && !showFolderSwitchBar) {
        folderSwitchBarTimer = setTimeout(() => {
          folderSwitchBarTimer = null;
          if ($boardFolderSwitching) showFolderSwitchBar = true;
        }, 120);
      }
    } else {
      if (folderSwitchBarTimer) {
        clearTimeout(folderSwitchBarTimer);
        folderSwitchBarTimer = null;
      }
      showFolderSwitchBar = false;
    }
  }

  $: boardFolderBrowseMode.set($boardBrowseFolders && !$boardGroupByColor && !$boardGroupByFolder);
  $: isFolderBrowseUiActive = caps.tree
    && !$boardTag
    && !$boardGroupByColor
    && !$boardGroupByFolder
    && $boardBrowseFolders
    && (Boolean($boardFolder) || hasAnyFolders($boardTree));
  $: boardFolderSlice = boardFoldersAt($boardTree, $boardFolder, (top) => displayFolderName(top, $localizedText));
  $: visibleBoardFolders = isFolderBrowseUiActive ? boardFolderSlice.folders : [];
  $: hasBoardContent = $homeRecentNotes.length > 0 || visibleBoardFolders.length > 0 || Boolean($boardFolder);
  $: if (isDashboardRoute && $homeRecentLoaded && isFolderBrowseUiActive && !$boardFolderSwitching) {
    const targets = visibleBoardFolders.slice(0, 6).map((f) => f.path);
    if ($boardFolder) targets.push(parentBoardFolder($boardFolder));
    if (targets.length > 0) warmVisibleBoardFolders(targets);
  }

  boardFolderBrowseMode.set(get(boardBrowseFolders) && !get(boardGroupByColor) && !get(boardGroupByFolder));
  if (routePath === '/') {
    boardFolder.set(folderParamFromUrl());
  }
  if (!$urlSearchQuery) urlSearchQuery.set(searchParamFromUrl().trim());
  if (caps.search && $urlSearchQuery) $searchQuery = $urlSearchQuery;

  // The palette's code loads on first open, then it stays mounted: its query and list state survive
  // between opens exactly as they did when it was imported statically. The board opens without it.
  let paletteModule = null;
  let paletteLoading = false;
  $: if (caps.palette && $commandPaletteOpen && !paletteModule && !paletteLoading) {
    paletteLoading = true;
    import('./components/CommandPalette.svelte')
      .then((module) => { paletteModule = module.default; })
      .catch((err) => {
        console.error('Failed to load CommandPalette:', err);
        closeCommandPalette();
        if (!(isChunkLoadError(err) && tryChunkReloadOnce())) {
          showNotice($localizedText.cloud.errors.network);
        }
      })
      .finally(() => { paletteLoading = false; });
  }

  $: isDarkMode = typeof window !== 'undefined' ? (systemThemeSignal, detectDarkMode($themeMode)) : false;
  $: if (typeof document !== 'undefined') document.documentElement.classList.toggle('dark', isDarkMode);
  $: applyTheme($activeTheme, isDarkMode);
  // The browser chrome takes the page colour of the chosen palette. (The mode for native option lists is set
  // in app.css, on the selects alone: `color-scheme` on the whole page made the editor's caret unreliable.)
  $: if (typeof document !== 'undefined') {
    const pageColor = themes[$activeTheme]?.[isDarkMode ? 'dark' : 'light']?.['--bg-primary'];
    if (pageColor) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', pageColor);
  }
  $: applyTypographyVars({
    lineHeight: $lineHeight,
    contentWidth: $contentWidth,
    editorFontSize: $editorFontSize,
    fontSize: $fontSize,
    fontFamily: $fontFamily,
    lineHeightOptions,
    contentWidthOptions,
    editorFontSizeOptions,
    fontSizeOptions,
    fontOptions,
  });
  $: printAppearance = capturePrintAppearance({
    theme: $activeTheme,
    mode: isDarkMode ? 'dark' : 'light',
    lineHeight: $lineHeight,
  });
  // An emptied search field ends the search. The query from the URL only seeds the
  // field on first load (below); falling back to it here kept old results on screen.
  // Without the search capability no search surface renders at all.
  $: activeSearchQuery = isDashboardRoute && caps.search ? $searchQuery.trim() : '';
  $: boardLoadFailedHint = $localizedText.app.board.loadFailedHintCloud;
  $: if (caps.search && !$searchUrlReady && isDashboardRoute && $urlSearchQuery && !$restoredInitialUrlSearch) {
    restoredInitialUrlSearch.set(true);
    $searchQuery = $urlSearchQuery;
    void runRestoredSearch($urlSearchQuery);
  }
  $: if (boardScrollContainer && isDashboardRoute && pendingBoardScrollTop !== null) {
    restoreBoardScrollPosition();
  }
  $: if ($noteSaveSignal?.savedAt && $noteSaveSignal.savedAt !== lastSeenNoteSaveAt) {
    handleNoteSaved($noteSaveSignal);
  }

  function isKnownAppRoute(pathname) {
    return pathname === '/'
      || pathname.startsWith('/notes/')
      || Boolean(matchRouteSpec(pathname));
  }

  function setRoutePath(pathname) {
    routePath = pathname;
  }

  $: if ($routerLocation?.pathname && $routerLocation.pathname !== routePath) {
    routePath = $routerLocation.pathname;
  }

  // The wide window remembers whether its sidebar was open; a narrow window always starts with it closed,
  // because there the sidebar covers the note.
  let desktopSidebarOpen = true;
  $: if (!isMobile) desktopSidebarOpen = $sidebarOpen;

  function updateMobileState() {
    const wasMobile = isMobile;
    isMobile = window.innerWidth < 1024;
    isPhone = window.innerWidth < 640;
    if (isMobile && $sidebarOpen) setSidebarOpen(false);
    if (wasMobile && !isMobile) setSidebarOpen(desktopSidebarOpen);
    // Fit the width to the window without saving it: only the person's own resize is remembered.
    if (!isMobile) sidebarWidth.set(clampSidebarWidth($sidebarWidth));
  }

  let pendingGoAt = 0;

  function handleKeydown(e) {
    if (e.key === 'Escape' && mobileFabMenuOpen && !e.defaultPrevented) {
      mobileFabMenuOpen = false;
      return;
    }
    // Escape closes the narrow-window menu, unless the palette or a dialog already used it.
    if (e.key === 'Escape' && isMobile && $sidebarOpen && !e.defaultPrevented) {
      setSidebarOpen(false);
      tick().then(() => document.querySelector('header button[aria-expanded], [data-testid="sidebar-toggle"]')?.focus?.());
      return;
    }
    const key = e.key.toLowerCase();
    const target = e.target;
    const isTypingTarget = target
      && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);

    if (!isTypingTarget && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const hasOpenDialog = Boolean(
        showCreateNoteModal
        || $commandPaletteOpen
        || folderShareModal
        || (typeof document !== 'undefined' && document.querySelector('[role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"]')),
      );
      if (!hasOpenDialog && (e.key === '[' || e.code === 'BracketLeft') && caps.tree) {
        pendingGoAt = 0;
        e.preventDefault();
        toggleSidebar();
        return;
      }
      if (!hasOpenDialog && pendingGoAt > 0 && Date.now() - pendingGoAt < 800) {
        const code = e.code;
        pendingGoAt = 0;
        if (code === 'KeyI' && caps.inbox) { e.preventDefault(); void openInbox(); return; }
        if (code === 'KeyS' && caps.settings) { e.preventDefault(); void openSettings(); return; }
        if (code === 'KeyT' && caps.tasks) { e.preventDefault(); void openTasks(); return; }
        if (code === 'KeyH') { e.preventDefault(); goHome(); return; }
      }
      if (!hasOpenDialog && e.code === 'KeyG' && !e.shiftKey) {
        pendingGoAt = Date.now();
        return;
      }
      if (!hasOpenDialog && e.code === 'KeyC' && !e.shiftKey && caps.create) {
        pendingGoAt = 0;
        e.preventDefault();
        openNewNoteFlow();
        return;
      }
      pendingGoAt = 0;
    } else if (e.key !== 'Shift') {
      pendingGoAt = 0;
    }

    if (caps.palette && hasPrimaryMod(e) && matchesCodeOrKey(e, 'KeyK', 'k')) {
      e.preventDefault();
      openCommandPalette('commands');
      return;
    }
    // Help: ⌘/ is the desktop menu's accelerator; in a browser (no menu) the page answers the same key.
    if (caps.help && hasPrimaryMod(e) && matchesCodeOrKey(e, 'Slash', '/')) {
      e.preventDefault();
      openHelp();
      return;
    }
    // «?» — шпаргалка клавиш, как в редакторах: тот, кто ищет клавиши, не должен читать всю справку.
    if (caps.help && e.key === '?' && !isTypingTarget && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      helpRequest += 1;
      openHelp('settings/shortcuts');
      return;
    }
    if (caps.palette && hasPrimaryMod(e) && matchesCodeOrKey(e, 'KeyO', 'o')) {
      e.preventDefault();
      openCommandPalette('notes');
      return;
    }
    // In text ⌘B is bold; the sidebar toggles only when the caret is not in a field or the note.
    if (caps.tree && hasPrimaryMod(e) && matchesCodeOrKey(e, 'KeyB', 'b') && !isTypingTarget) {
      e.preventDefault();
      toggleSidebar();
      return;
    }
    if (caps.create && ((hasPrimaryMod(e) && !e.shiftKey && matchesCodeOrKey(e, 'KeyN', 'n')) || (hasAltMod(e) && matchesCodeOrKey(e, 'KeyN', 'n')))) {
      e.preventDefault();
      openNewNoteFlow();
      return;
    }
    if (caps.settings && hasPrimaryMod(e) && !e.shiftKey && matchesCodeOrKey(e, 'Comma', ',')) {
      e.preventDefault();
      void openSettings();
      return;
    }
    if (caps.search && isDashboardRoute && ((hasPrimaryMod(e) && e.shiftKey && matchesCodeOrKey(e, 'KeyF', 'f')) || (!isTypingTarget && key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey))) {
      e.preventDefault();
      headerComponent?.openSearch?.();
    }
    // ⌘⇧F на доске ищет, в заметке — оставляет только текст: одна клавиша на то и на другое, где бы ты ни был.
    // На телефоне клавиши нет; там тот же переключатель стоит в «…» заметки.
    if (!isDashboardRoute && $menuState.hasNote && hasPrimaryMod(e) && e.shiftKey && matchesCodeOrKey(e, 'KeyF', 'f')) {
      e.preventDefault();
      editorViewCommand.set({ kind: 'focus', id: Date.now() });
    }
    // ⌘F ищет по тексту заметки; в терминале та же клавиша ищет по выводу.
    // ⌃⌘F — полный экран: системная клавиша macOS, ищет страница в этом случае нет.
    const inTerminal = Boolean(target?.closest?.('[data-testid="terminal-panel"]'));
    const inRawSource = Boolean(typeof document !== 'undefined' && document.querySelector('[data-testid="raw-source"]'));
    const fullScreenKey = e.metaKey && e.ctrlKey;
    if (hasPrimaryMod(e) && matchesCodeOrKey(e, 'KeyF', 'f') && !e.shiftKey && !fullScreenKey && !inTerminal && !inRawSource && $menuState.hasNote) {
      e.preventDefault();
      editorAction.set('find');
    }
  }

  // Desktop Cloud client exposes a strictly isolated bridge (no shell, terminal, or Local menu IPC).
  const desktopCloudBridge = typeof window !== 'undefined' && window.monosDesktop?.mode === 'cloud'
    ? window.monosDesktop
    : null;
  $: if (desktopCloudBridge) desktopCloudBridge.setMenuLocale?.($locale);
  $: document.documentElement.lang = $locale;
  let windowTitle = '';
  $: windowTitle = (documentTitle({ route: routePath, noteTitle: $menuState.noteTitle, texts: $localizedText }));
  $: document.title = windowTitle;
  $: updateMenuState({ sidebar: $sidebarOpen, printAppearance });
  $: if (desktopCloudBridge) desktopCloudBridge.setMenuState?.($menuState);
  let helpRequest = 0;

  function runMenuCommand(command, payload) {
    if (command === 'new-note') openNewNoteFlow();
    else if (command === 'open-note') openCommandPalette('notes');
    else if (command === 'palette') openCommandPalette('commands');
    else if (command === 'toggle-sidebar') toggleSidebar();
    else if (command === 'focus') editorViewCommand.set({ kind: 'focus', id: Date.now() });
    else if (command === 'outline') editorViewCommand.set({ kind: 'outline', id: Date.now() });
    else if (command === 'settings') openSettings();
    else if (command === 'save') editorAction.set('save');
    else if (command === 'find' && $menuState.hasNote) editorAction.set('find');
    else if (command?.startsWith('format-') && $menuState.hasNote) editorAction.set(command);
    else if (command === 'select-all') selectAllInFocus();
    else if (command === 'delete-selection') deleteSelectionInFocus();
    else if (command === 'close-note') showDashboard();
    else if (command === 'open-board') showDashboard();
    else if (command === 'open-recent' && payload?.id) {
      handleNavigate({ detail: { id: payload.id, path: payload.path || '', name: payload.name || '', isDir: false } });
    }
    else if (command === 'help') openHelp();
    else if (command === 'shortcuts') { helpRequest += 1; openHelp('settings/shortcuts'); }
  }

  function selectAllInFocus() {
    const active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA') && typeof active.select === 'function') {
      active.select();
      return;
    }
    editorAction.set('select-all');
  }

  function deleteSelectionInFocus() {
    const active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA') && typeof active.setRangeText === 'function') {
      const start = active.selectionStart;
      const end = active.selectionEnd;
      if (start === end) return;
      active.setRangeText('', start, end, 'end');
      active.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    editorAction.set('delete-selection');
  }

  let stopNoteChanges = () => {};
  let stopUserCss = () => {};
  let stopDesktopMenuCommands = () => {};
  onDestroy(() => {
    stopNoteChanges();
    stopUserCss();
    stopDesktopMenuCommands();
  });

  const VIEW_LOADERS = {
    searchResults: () => import('./components/SearchResults.svelte'),
    notePage: () => import('./components/NotePage.svelte'),
    settings: () => import('./components/CloudSettings.svelte'),
    cloudSettings: () => import('./components/CloudSettings.svelte'),
    help: () => import('./components/HelpView.svelte'),
    tasks: () => import('./components/TasksView.svelte'),
    calendar: () => import('./components/CalendarView.svelte'),
    inbox: () => import('./components/InboxView.svelte'),
    shared: () => import('./components/SharedFoldersView.svelte'),
    trash: () => import('./components/TrashView.svelte'),
    templates: () => import('./components/TemplateManager.svelte'),
    properties: () => import('./components/PropertiesView.svelte'),
    favorites: () => import('./components/FavoritesView.svelte'),
    attachments: () => import('./components/AttachmentsView.svelte'),
    map: () => import('./components/NoteMap.svelte'),
  };
  const ASYNC_DATA_VIEWS = new Set([
    'notePage', 'tasks', 'calendar', 'inbox', 'shared', 'trash', 'properties', 'favorites', 'attachments', 'map',
  ]);
  let loadedViews = {};
  let viewLoadError = '';
  const pendingViews = new Map();

  function ensureView(key) {
    if (!key || loadedViews[key] || pendingViews.has(key)) return;
    const loader = VIEW_LOADERS[key];
    if (!loader) return;
    if (viewLoadError === key) viewLoadError = '';
    const flight = loader()
      .then((mod) => {
        loadedViews = { ...loadedViews, [key]: mod.default };
        if (viewLoadError === key) viewLoadError = '';
      })
      .catch((err) => {
        console.error(`Failed to load view "${key}":`, err);
        if (isChunkLoadError(err) && tryChunkReloadOnce()) return;
        viewLoadError = key;
      })
      .finally(() => {
        pendingViews.delete(key);
      });
    pendingViews.set(key, flight);
  }

  function prefetchView(key) {
    if (!key) return;
    if (typeof navigator !== 'undefined' && (navigator.onLine === false || navigator.connection?.saveData)) return;
    if (loadedViews[key] || pendingViews.has(key)) return;
    const loader = VIEW_LOADERS[key];
    if (!loader) return;
    const flight = loader()
      .then((mod) => {
        loadedViews = { ...loadedViews, [key]: mod.default };
      })
      .catch(() => { /* ignore background prefetch error */ })
      .finally(() => {
        pendingViews.delete(key);
      });
    pendingViews.set(key, flight);
  }

  let idlePrefetchScheduled = false;
  function scheduleIdlePrefetch() {
    if (idlePrefetchScheduled || typeof window === 'undefined') return;
    if (typeof navigator !== 'undefined') {
      if (navigator.onLine === false || navigator.connection?.saveData) return;
      const eff = String(navigator.connection?.effectiveType || '');
      if (eff === 'slow-2g' || eff === '2g') return;
    }
    idlePrefetchScheduled = true;
    const lowMem = (typeof navigator !== 'undefined' && navigator.deviceMemory && navigator.deviceMemory <= 4) || isMobile;
    const keys = lowMem ? ['notePage'] : ['notePage', 'searchResults'];
    const run = () => {
      for (const key of keys) {
        prefetchView(key);
      }
    };
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(run, { timeout: 3000 });
    } else {
      setTimeout(run, 1800);
    }
  }

  $: activeViewKey = activeSearchQuery
    ? 'searchResults'
    : unavailableRoute
      ? null
      : noteRouteParam(routePath) !== null
        ? 'notePage'
        : (matchedRouteSpec?.view || null);

  $: if (activeViewKey) ensureView(activeViewKey);

  let bootCurtainActive = embedded;
  if (externalBootCurtain && bootCurtainActive) onBootCurtainChange?.(true);
  $: if (externalBootCurtain) onBootCurtainChange?.(bootCurtainActive);
  let bootRouteReady = false;
  let bootSidebarReady = !caps.tree;
  let bootCurtainTimer = null;
  function markBootRouteReady() {
    bootRouteReady = true;
  }
  $: initialReady = unavailableRoute || activeSearchQuery || Boolean(viewLoadError)
    ? true
    : (routePath === '/'
      ? ($homeRecentLoaded || Boolean($homeRecentError))
      : activeViewKey
        ? (ASYNC_DATA_VIEWS.has(activeViewKey) ? bootRouteReady : Boolean(loadedViews[activeViewKey]))
        : true) && (!caps.tree || bootSidebarReady);
  $: if (bootCurtainActive && initialReady) {
    bootCurtainActive = false;
    dismissBootSplash();
    if (bootCurtainTimer) {
      clearTimeout(bootCurtainTimer);
      bootCurtainTimer = null;
    }
    scheduleIdlePrefetch();
  }

  onMount(() => {
    if (!isMobile) setSidebarOpen(true);
    if (embedded && bootCurtainActive) {
      bootCurtainTimer = setTimeout(() => {
        bootCurtainActive = false;
        dismissBootSplash();
        bootCurtainTimer = null;
      }, 3500);
    }
    updateMobileState();
    syncLocation();
    setRoutePath(window.location.pathname);
    if (routePath === '/') $noteView = 'board';
    // A link to a note opens that note, also in a fresh window or from another device, where the
    // remembered view is still the board.
    if (routePath.startsWith('/notes/')) $noteView = 'list';
    // The note list is the one load every vault supports; the runtime adapter owns the request.
    if (vault.mode === 'cloud' && (caps.tree || caps.tags || caps.settings || caps.templates)) {
      void loadCloudBootstrap().then((boot) => {
        if (boot) {
          seedBoardTree(boot.tree);
          if (caps.tags) seedHomeTags(boot.tags);
          if (caps.templates && boot.templates) seedTemplateSettings(boot.templates);
          if (boot.savedSearches) seedSavedSearches(boot.savedSearches);
          seedCloudUnreadCount(boot.unreadNotifications);
          if (caps.settings) applyParsedShellSettings(parseShellSettings(boot.preferences, themes));
        } else {
          if (caps.tags && routePath === '/') void loadHomeTags();
          void refreshCloudNotifications();
          if (caps.settings) void applyShellSettings();
          if (caps.templates) void loadTemplateSettings();
        }
        void loadHomeRecentNotes();
      });
    } else {
      void loadHomeRecentNotes();
      if (caps.tags && routePath === '/') void loadHomeTags();
      void refreshCloudNotifications();
    }
    stopNoteChanges = listenForCloudEvents({
      selfClientId: getCloudClientId(),
      focusThrottleMs: 10000,
      onChanged: (event) => {
        if (event?.kind === 'preferences_changed' || event?.kind === 'templates_changed' || event?.kind === 'saved_searches_changed') {
          return;
        }
        if (event?.kind === 'due_reminder') {
          const reminderTitle = event.title || ($locale === 'ru' ? 'Напоминание' : 'Reminder');
          const dueText = String(event.due || '').replace('T', ' ');
          showNotice(dueText ? `${reminderTitle} (${dueText})` : reminderTitle);
          if (typeof Notification === 'function' && Notification.permission === 'granted') {
            try {
              new Notification(event.title || ($locale === 'ru' ? 'Напоминание Monos' : 'Monos Reminder'), {
                body: dueText ? `${$locale === 'ru' ? 'Срок' : 'Due'}: ${dueText}` : '',
              });
            } catch { /* ignore */ }
          }
        } else if (event?.kind === 'notifications_changed') {
          void refreshCloudNotifications();
          return;
        } else if (event?.kind === 'mention') {
          void refreshCloudNotifications();
          const targetName = event.noteTitle || (event.notePath ? event.notePath.split('/').pop().replace(/\.md$/i, '') : '');
          const text = $locale === 'ru'
            ? `${event.authorEmail || 'Пользователь'} упомянул вас${targetName ? ` в «${targetName}»` : ''}`
            : `${event.authorEmail || 'Someone'} mentioned you${targetName ? ` in "${targetName}"` : ''}`;
          showNotice(text, {
            ms: 8000,
            action: {
              label: $locale === 'ru' ? 'Открыть' : 'Open',
              onClick: () => {
                notice = '';
                noticeAction = null;
                if (event.noteShareId) {
                  void openShared({ detail: { noteShareId: event.noteShareId, comments: true } });
                } else if (event.shareId) {
                  void openShared({ detail: { shareId: event.shareId, noteId: event.noteId, comments: true } });
                } else if (event.noteId) {
                  navigate(`/notes/${encodeURIComponent(event.noteId)}?comments=1`);
                  setRoutePath(`/notes/${encodeURIComponent(event.noteId)}`);
                  clearSearch();
                }
              },
            },
          });
          if (typeof Notification === 'function' && Notification.permission === 'granted') {
            try { new Notification(text, { body: String(event.excerpt || '') }); } catch { /* ignore */ }
          }
        } else if (event?.kind === 'comments_changed') {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('monos:cloud-comments-changed', { detail: event }));
          }
          return;
        } else if (event?.kind === 'shares_changed') {
          void sidebarComponent?.refreshShares?.();
          return;
        }
        invalidateViewCache();
        invalidateBoardFolderCache();
        void loadBoardTree();
        void loadHomeRecentNotes({ queueIfBusy: true });
        void sidebarComponent?.loadTree?.();
      },
    });
    stopUserCss = userCss.subscribe((css) => {
      applyUserCss(css);
    });
    stopDesktopMenuCommands = desktopCloudBridge ? (desktopCloudBridge.onMenuCommand?.(runMenuCommand) || (() => {})) : (() => {});
    if (vault.mode !== 'cloud') {
      if (caps.settings) void applyShellSettings();
      if (caps.templates) void loadTemplateSettings();
    }
    if (caps.search) restoreSearchFromUrl();
    searchUrlReady.set(true);
    const handlePopState = () => {
      setRoutePath(window.location.pathname);
      if (!isKnownAppRoute(routePath)) {
        clearSearch();
        return;
      }
      if (routePath === '/') {
        const nextFolder = folderParamFromUrl();
        $noteView = 'board';
        if (nextFolder !== $boardFolder) {
          void openBoardFolderAtomic(nextFolder, {
            onCommit: () => {
              boardScrollTop = 0;
              if (boardScrollContainer) boardScrollContainer.scrollTop = 0;
            },
          });
        } else {
          enterDashboardFromNote();
        }
      }
      if (routePath !== '/') clearSearch();
    };
    window.addEventListener('popstate', handlePopState);
    const trimMemory = () => {
      trimViewCache(4);
      trimBoardFolderCache(2);
      try { window.__monosReleaseAsr?.(); } catch { /* ignore */ }
    };
    window.__monosTrimMemory = trimMemory;
    const handlePageHide = () => {
      try { window.__monosReleaseAsr?.(); } catch { /* ignore */ }
    };
    window.addEventListener('pagehide', handlePageHide);
    const handleSharedFiles = () => { void consumeAndroidSharedFiles(); };
    const handleUpdateAvailable = (info) => {
      if (!info?.available || !info?.downloadUrl) return;
      const ver = String(info.version || '').trim();
      const msg = $locale === 'ru'
        ? `Доступно обновление Monos ${ver}`
        : `Monos update ${ver} is available`;
      showNotice(msg, {
        ms: 15000,
        action: {
          label: $locale === 'ru' ? 'Скачать' : 'Download',
          onClick: () => window.MonosAndroid?.downloadUpdate?.(info.downloadUrl),
        },
      });
    };
    window.__monosOnSharedFiles = handleSharedFiles;
    window.__monosOnUpdateAvailable = handleUpdateAvailable;
    if (caps.create) void consumeAndroidSharedFiles();
    if (typeof window !== 'undefined' && window.location?.search) {
      const params = new URLSearchParams(window.location.search);
      const action = params.get('action');
      const shareTitle = (params.get('shareTitle') || '').trim();
      const shareText = (params.get('shareText') || '').trim();
      if (action || shareTitle || shareText) {
        params.delete('action');
        params.delete('shareTitle');
        params.delete('shareText');
        const nextSearch = params.toString();
        window.history.replaceState({}, '', `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash || ''}`);
        if (shareTitle || shareText) {
          if (caps.create) {
            const title = (shareTitle || shareText.split(/\r?\n/)[0] || 'Shared note').slice(0, 80).trim();
            void createNoteRequest({ title, category: '', tags: [], content: shareText ? `${shareText}\n` : '' })
              .then((data) => {
                const created = data?.note || data;
                if (created?.id) {
                  promoteRecentNote(created);
                  handleNavigate({ detail: { id: created.id, path: created.path || `${title}.md`, name: created.name || title, isDir: false } });
                  if (sidebarComponent) void sidebarComponent.loadTree();
                }
              })
              .catch(() => {});
          }
        } else if ((action === 'new-note' || action === 'new') && caps.create) {
          openNewNoteFlow();
        } else if (action === 'voice' && caps.create) {
          const title = $locale === 'ru' ? `Голос ${isoDate()}` : `Voice ${isoDate()}`;
          void createNoteRequest({ title, category: '', tags: [], content: '' })
            .then((data) => {
              const created = data?.note || data;
              if (created?.id) {
                promoteRecentNote(created);
                handleNavigate({ detail: { id: created.id, path: created.path || `${title}.md`, name: created.name || title, isDir: false } });
                if (sidebarComponent) void sidebarComponent.loadTree();
                setTimeout(() => editorViewCommand.set({ kind: 'voice', id: Date.now() }), 300);
              }
            })
            .catch(() => {});
        } else if (action === 'search' && caps.search) {
          openCommandPalette('search');
        }
      }
    }
    const systemThemeQuery = window.matchMedia?.('(prefers-color-scheme: dark)');
    const handleSystemThemeChange = () => { systemThemeSignal += 1; };
    systemThemeQuery?.addEventListener?.('change', handleSystemThemeChange);
    systemThemeQuery?.addListener?.(handleSystemThemeChange);
    return () => {
      if (bootCurtainTimer) {
        clearTimeout(bootCurtainTimer);
        bootCurtainTimer = null;
      }
      if (window.__monosTrimMemory === trimMemory) delete window.__monosTrimMemory;
      if (window.__monosOnSharedFiles === handleSharedFiles) delete window.__monosOnSharedFiles;
      if (window.__monosOnUpdateAvailable === handleUpdateAvailable) delete window.__monosOnUpdateAvailable;
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('popstate', handlePopState);
      systemThemeQuery?.removeEventListener?.('change', handleSystemThemeChange);
      systemThemeQuery?.removeListener?.(handleSystemThemeChange);
    };
  });

  $: if (caps.search && $searchUrlReady && isDashboardRoute) syncSearchUrl($searchQuery);

  // keepalive: the last choice before the window closes still gets there.
  function sendPreferences(payload) {
    return vault.adapter.cloudPut('/api/cloud/preferences', payload, { keepalive: true });
  }

  function applyParsedShellSettings(settings) {
    if (settings) startPreferenceSync(settings.all, sendPreferences);
    if (settings?.theme) $activeTheme = settings.theme;
    if (settings?.themeMode) $themeMode = settings.themeMode;
    if (settings?.locale && isSupportedLocale(settings.locale) && get(locale) !== settings.locale) {
      locale.set(settings.locale);
    }
    if (caps.settings) {
      try {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (tz && settings?.all?.timeZone !== tz) void sendPreferences({ timeZone: tz });
      } catch { /* ignore */ }
    }
    applyTheme($activeTheme, isDarkMode);
  }

  async function applyShellSettings() {
    applyParsedShellSettings(await loadShellSettings(themes));
  }

  function clearSearch() {
    urlSearchQuery.set('');
    $searchQuery = '';
    clearSearchResults();
  }

  async function runRestoredSearch(query) {
    await runSearch(query);
  }

  function restoreSearchFromUrl() {
    if (!isDashboardRoute) return;
    if ($restoredInitialUrlSearch) return;
    const query = ($searchQuery || $urlSearchQuery || searchParamFromUrl()).trim();
    if (!query) return;
    urlSearchQuery.set(query);
    $searchQuery = query;
    void runRestoredSearch(query);
  }

  function openNewNoteFlow(event = null) {
    createNoteInitialCategory = event?.detail?.category ?? (isDashboardRoute ? $boardFolder : '');
    showCreateNoteModal = true;
  }

  let seedingStarter = false;

  async function openTodayNote() {
    if (!caps.create) return;
    try {
      const title = isoDate();
      const data = await createNoteRequest({ title, category: 'Daily', tags: [], content: '', openIfExists: true });
      const created = data?.note || data;
      if (created?.id) {
        promoteRecentNote(created);
        handleNavigate({ detail: { id: created.id, path: created.path || `Daily/${title}.md`, name: created.name || title, isDir: false } });
        if (sidebarComponent) void sidebarComponent.loadTree();
      }
    } catch (err) {
      showNotice(err?.message || $localizedText.cloud.errors.network);
    }
  }

  async function seedStarterNotes() {
    if (!caps.create || seedingStarter) return;
    seedingStarter = true;
    let createdCount = 0;
    try {
      const samples = [...buildStarterNotes($locale)].reverse();
      for (let i = 0; i < samples.length; i += 1) {
        if (i > 0) await new Promise((resolve) => setTimeout(resolve, 2));
        try {
          await createNoteRequest(samples[i]);
          createdCount += 1;
        } catch (err) {
          if (err?.status !== 409) throw err;
        }
      }
      invalidateBoardFolderCache();
      await Promise.all([
        loadBoardTree(),
        loadHomeRecentNotes({ queueIfBusy: true }),
        caps.tags ? loadHomeTags() : Promise.resolve(),
      ]);
      if (sidebarComponent) void sidebarComponent.loadTree();
      if (createdCount > 0) showNotice($localizedText.app.welcome.starterDone(createdCount));
    } catch {
      showNotice($localizedText.app.welcome.starterFailed);
    } finally {
      seedingStarter = false;
    }
  }

  // The notice after a note went to the trash. It stays while the pointer or focus is on it, so a slow
  // reader is never raced by the timer.
  let trashTimer = null;
  let trashNoticeHeld = false;
  let undoTrashError = '';
  $: scheduleTrashNotice($trashedNotice, trashNoticeHeld);
  // A note that went to the trash leaves the board's list at once. Left there until the next reload, its card stayed
  // and the board read the text of a file that was no longer there (410 in the console). Undo reloads the list.
  $: if ($trashedNotice) dropFromBoard($trashedNotice.notes.map((note) => note.path));

  // `paths` may name folders: their notes go with them.
  function dropFromBoard(paths) {
    const gone = (path) => paths.some((item) => path === item || path.startsWith(`${item}/`));
    invalidateBoardFolderCache();
    homeRecentNotes.update((current) => (current.some((note) => gone(note.path)) ? current.filter((note) => !gone(note.path)) : current));
    void loadBoardTree();
  }

  function scheduleTrashNotice(notice, held) {
    clearTimeout(trashTimer);
    if (!notice || held) return;
    trashTimer = setTimeout(() => dismissTrashedNotice(notice.id), UNDO_TRASH_MS);
  }

  async function undoLastTrash() {
    const notice = $trashedNotice;
    if (!notice) return;
    undoTrashError = '';
    try {
      const restored = await undoTrash(notice);
      invalidateBoardFolderCache();
      await loadBoardTree();
      void loadHomeRecentNotes({ queueIfBusy: true });
      if (sidebarComponent) await sidebarComponent.loadTree();
      if (restored.length === 1) openCreatedNote(restored[0], restored[0].name);
    } catch (error) {
      console.error('Failed to restore the note:', error);
      undoTrashError = $localizedText.app.trashUndoFailed;
    }
  }

  function openCreatedNote(data, fallbackTitle) {
    // The created ref keeps its identity (id, portablePath); a Local path-only
    // answer stays compatible through toNavRef.
    const resolved = data && !data.id && data.path
      ? { ...data, id: vault.adapter.resolveNoteId?.(data.path) }
      : data;
    const ref = toNavRef(resolved ? { ...resolved, name: resolved.name || fallbackTitle } : null);
    if (!ref) return;
    handleNavigate({ detail: ref });
  }

  async function handleNoteCreated(data, title) {
    if (data?.path) focusNoteBody.set(data.path);
    if (isMobile) setSidebarOpen(false);
    invalidateBoardFolderCache();
    await Promise.all([
      sidebarComponent ? sidebarComponent.loadTree() : Promise.resolve(),
      loadBoardTree(),
      loadHomeRecentNotes({ queueIfBusy: true }),
    ]);
    openCreatedNote(data, title);
  }

  async function handlePickTemplate() {
    if (isMobile) {
      setSidebarOpen(true);
      await tick();
    }
    sidebarComponent?.openTemplates();
  }

  function handleBoardScroll(event) {
    if (pendingBoardScrollTop !== null) return;
    const container = event.currentTarget;
    boardScrollTop = container.scrollTop || 0;
    if ($noteView !== 'board' || !$homeRecentHasMore || $homeRecentLoading) return;
    if (container.scrollHeight - container.scrollTop - container.clientHeight < 640) {
      void loadHomeRecentNotes({ append: true });
    }
  }

  function rememberBoardScrollPosition() {
    if (!boardScrollContainer) return;
    boardScrollTop = boardScrollContainer.scrollTop || 0;
  }

  function scheduleBoardScrollRestore() {
    pendingBoardScrollTop = boardScrollTop;
  }

  function restoreBoardScrollPosition() {
    if (pendingBoardScrollTop === null || !boardScrollContainer) return;
    const savedScrollTop = pendingBoardScrollTop;
    boardScrollContainer.scrollTop = savedScrollTop;
    boardScrollTop = savedScrollTop;
    pendingBoardScrollTop = null;
  }

  async function refreshDashboardAfterNoteSave() {
    rememberBoardScrollPosition();
    const savedScrollTop = boardScrollTop;
    dashboardNeedsRefresh = false;
    await loadHomeRecentNotes();
    pendingBoardScrollTop = savedScrollTop;
    await tick();
    restoreBoardScrollPosition();
  }

  function shouldRefreshDashboardOnReturn() {
    return dashboardNeedsRefresh || $editorState.dirty || $editorState.saving;
  }

  function enterDashboardFromNote() {
    if (shouldRefreshDashboardOnReturn()) {
      refreshDashboardAfterNoteSave();
      return;
    }
    scheduleBoardScrollRestore();
  }

  function openRecentNote(note) {
    const ref = toNavRef(note);
    if (!ref) return;
    continueWorkOpen = false;
    $noteView = 'list';
    handleNavigate({ detail: ref });
  }

  // The board's pin marks follow the sidebar's list at once, whichever side the pin was changed on.
  function syncBoardPins(pinned, boardNotes) {
    const paths = new Set(pinned.map((note) => normalizeNotePath(note.path)));
    const stale = boardNotes.some((note) => Boolean(note.pinned) !== paths.has(normalizeNotePath(note.path)));
    // Only a real difference is written back: setting the store notifies even when nothing changed.
    if (!stale) return;
    homeRecentNotes.set(boardNotes.map((note) => {
      const should = paths.has(normalizeNotePath(note.path));
      return Boolean(note.pinned) === should ? note : { ...note, pinned: should };
    }));
  }
  // Also when the board's own list arrives: an answer that was in flight during a pin carries the old marks.
  // Gated by localMode or notes.pins so unprivileged Cloud slices never rewrite board refs from Local pin state.
  $: if (caps.pins && $pinsKnown) syncBoardPins($pinnedNotes, $homeRecentNotes);

  let lastWidgetPayload = '';
  let consumingSharedFiles = false;

  async function consumeAndroidSharedFiles() {
    if (consumingSharedFiles || !caps.create || typeof window === 'undefined') return;
    const raw = window.MonosAndroid?.consumePendingSharedFiles?.();
    if (!raw) return;
    consumingSharedFiles = true;
    try {
      const payload = JSON.parse(raw);
      const files = Array.isArray(payload?.files) ? payload.files : [];
      const sharedTitle = String(payload?.title || '').trim();
      const sharedText = String(payload?.text || '').trim();
      if (!files.length && !sharedText && !sharedTitle) return;
      const firstName = String(files[0]?.name || '').trim();
      const fallbackTitle = firstName ? firstName.replace(/\.[^.]+$/, '') : 'Shared note';
      const title = (sharedTitle || (sharedText ? sharedText.split(/\r?\n/)[0] : '') || fallbackTitle).slice(0, 80).trim();
      const data = await createNoteRequest({ title, category: '', tags: [], content: '' });
      const created = data?.note || data;
      if (!created?.id) return;
      const lines = [];
      if (sharedText) lines.push(sharedText);
      for (const entry of files) {
        const name = String(entry?.name || `file-${Date.now()}`).trim();
        const mime = String(entry?.mime || 'application/octet-stream').trim();
        const b64 = String(entry?.base64 || '');
        if (!b64) continue;
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
        const file = new File([bytes], name, { type: mime });
        const att = await uploadAttachment(created, file, name);
        const rel = att?.relativePath || `_attachments/${name}`;
        lines.push(mime.startsWith('image/') ? `![${name}](${rel})` : `[${name}](${rel})`);
      }
      if (lines.length) {
        await saveFileContent(created, `${lines.join('\n\n')}\n`, created.version || '');
      }
      promoteRecentNote(created);
      handleNavigate({ detail: { id: created.id, path: created.path || `${title}.md`, name: created.name || title, isDir: false } });
      if (sidebarComponent) void sidebarComponent.loadTree();
    } catch {
      showNotice($locale === 'ru' ? 'Не удалось сохранить полученные файлы' : 'Could not save shared files');
    } finally {
      consumingSharedFiles = false;
    }
  }

  function syncAndroidWidget(pinned, recent) {
    if (typeof window === 'undefined' || !window.MonosAndroid?.updateWidgetData) return;
    const seen = new Set();
    const items = [];
    for (const entry of [...(pinned || []), ...(recent || [])]) {
      if (!entry || items.length >= 3) break;
      const key = noteKey(entry) || entry.path;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const title = String(entry.name || entry.title || '').trim();
      if (!title) continue;
      items.push({ title, path: noteRoute(entry) });
    }
    const json = JSON.stringify({ items });
    if (json === lastWidgetPayload) return;
    lastWidgetPayload = json;
    try { window.MonosAndroid.updateWidgetData(json); } catch { /* ignore */ }
  }

  $: syncAndroidWidget($pinnedNotes, $homeRecentNotes);

  function promoteRecentNote(note) {
    const ref = toNavRef(note);
    if (!ref) return;
    homeRecentNotes.update((current) => {
      const hasNote = current.some((item) => noteKey(item) === noteKey(ref));
      return hasNote
        ? current.map((item) => noteKey(item) === noteKey(ref) ? { ...item, ...ref } : item)
        : [ref, ...current];
    });
  }

  function openContinueWork() {
    if ($homeRecentNotes.length === 0) {
      openCommandPalette('notes');
      return;
    }
    continueWorkOpen = true;
  }

  function startArchiveImport() {
    importStatus = '';
    importError = '';
    pickAndImport({
      onDone: async (data) => {
        importStatus = $localizedText.cloud.settings.importDone(Number(data?.imported ?? 0));
        await loadHomeRecentNotes();
      },
      onError: (detail) => {
        importError = $localizedText.settings.backupError(detail);
      },
    });
  }

  function openAllRecentNotes() {
    continueWorkOpen = false;
    openCommandPalette('notes');
  }


  function canLeaveNote({ skipFlush = false } = {}) {
    return skipFlush || !isNoteOpen ? true : flushOpenNote();
  }

  async function showDashboard({ refreshTree = false, replace = false, closeSidebar = true, skipFlush = false, resetFolder = false } = {}) {
    const leave = canLeaveNote({ skipFlush });
    if (leave !== true && !(await leave)) return;
    const wasDashboard = isDashboardRoute;
    const nextFolder = resetFolder ? '' : $boardFolder;
    const folderChanged = nextFolder !== $boardFolder;
    if (resetFolder) boardFolder.set('');
    const shouldRestoreBoardScroll = !wasDashboard && !refreshTree && !folderChanged;
    $noteView = 'board';
    // The tree stays where the user left it on a wide screen; only the narrow menu closes here.
    if (closeSidebar && isMobile) setSidebarOpen(false);
    setRoutePath('/');
    navigate(boardUrlForFolder(nextFolder), { replace });
    clearSearch();
    if (shouldRestoreBoardScroll) {
      enterDashboardFromNote();
    } else {
      boardScrollTop = 0;
      if (boardScrollContainer) boardScrollContainer.scrollTop = 0;
      void loadHomeRecentNotes({ queueIfBusy: true });
    }
    if (refreshTree) {
      void loadBoardTree();
      if (sidebarComponent) sidebarComponent.loadTree();
    }
  }
  function goHome() { void showDashboard({ closeSidebar: false }); }
  async function navigateToRoute(path, url = path) {
    const leave = canLeaveNote();
    if (leave !== true && !(await leave)) return;
    if (isDashboardRoute) rememberBoardScrollPosition();
    setRoutePath(path);
    clearSearch();
    navigate(url);
  }
  const openSettings = () => navigateToRoute('/settings');
  function openSettingsAt(section) {
    settingsSection.set(section);
    void openSettings();
  }
  const openHelp = (topic = '') => {
    const wanted = typeof topic === 'string' ? topic : '';
    return navigateToRoute('/help', wanted ? `/help?topic=${wanted}` : '/help');
  };
  const openTrash = () => navigateToRoute('/trash');
  const openTasks = () => navigateToRoute('/tasks');
  const openCalendar = () => navigateToRoute('/calendar');
  const openInbox = () => navigateToRoute('/inbox');
  const openTemplatesManager = () => navigateToRoute('/templates');
  const openPropertiesView = () => navigateToRoute('/properties');
  const openFavorites = () => navigateToRoute('/favorites');
  const openAttachments = () => navigateToRoute('/attachments');
  const openMap = (focus = '') => navigateToRoute('/map', focus ? `/map?focus=${encodeURIComponent(focus)}` : '/map');

  let copySharePrompt = null; // { kind, token, error, busy, password }

  async function runDuplicateShare({ kind, token, password = '' }) {
    try {
      const runtime = getVaultRuntime();
      const res = await runtime.adapter.cloudPost('/api/cloud/shares/duplicate', {
        kind,
        token,
        ...(password ? { password } : {}),
      });
      copySharePrompt = null;
      if (typeof window !== 'undefined') {
        const cleanUrl = window.location.pathname + window.location.hash;
        window.history.replaceState(null, '', cleanUrl);
      }
      if (sidebarComponent?.loadTree) await sidebarComponent.loadTree();
      void loadHomeRecentNotes();
      showNotice($locale === 'ru' ? `Скопировано заметок: ${res?.importedNotes || 1}` : `Copied ${res?.importedNotes || 1} note(s)`);
      if (res?.firstNoteId) {
        handleNavigate({ detail: { id: res.firstNoteId, path: '', name: '', isDir: false } });
      }
    } catch (err) {
      if (err?.body?.code === 'wrong_password' || err?.status === 403) {
        copySharePrompt = {
          kind,
          token,
          password,
          busy: false,
          error: password ? ($locale === 'ru' ? 'Неверный пароль' : 'Incorrect password') : '',
        };
        return;
      }
      copySharePrompt = null;
      showNotice(err?.body?.detail || ($locale === 'ru' ? 'Не удалось скопировать ссылку' : 'Failed to copy shared link'));
    }
  }

  onMount(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const token = params.get('copyShare') || '';
    const kind = params.get('kind') === 'folder' ? 'folder' : 'note';
    if (!token) return;
    void runDuplicateShare({ kind, token });
  });

  let folderShareModal = null;

  function openFolderShareModal(event) {
    const folderPath = String(event?.detail?.folderPath || '').replace(/^notes\/?/, '').trim();
    if (!folderPath) return;
    folderShareModal = { folderPath, tab: event?.detail?.tab === 'publish' ? 'publish' : 'collab' };
  }

  async function openShared(event = null) {
    const shareId = typeof event?.detail?.shareId === 'string' ? event.detail.shareId.trim() : '';
    const noteShareId = typeof event?.detail?.noteShareId === 'string' ? event.detail.noteShareId.trim() : '';
    const noteId = typeof event?.detail?.noteId === 'string' ? event.detail.noteId.trim() : '';
    const folder = typeof event?.detail?.folder === 'string' ? event.detail.folder.replace(/^notes\/?/, '').trim() : '';
    const tab = typeof event?.detail?.tab === 'string' ? event.detail.tab.trim() : '';
    const commentsQs = event?.detail?.comments ? '?comments=1' : '';
    let target = '/shared';
    if (noteShareId) {
      target = `/shared/note/${encodeURIComponent(noteShareId)}${commentsQs}`;
    } else if (shareId) {
      target = noteId
        ? `/shared/${encodeURIComponent(shareId)}/${encodeURIComponent(noteId)}${commentsQs}`
        : `/shared/${encodeURIComponent(shareId)}`;
    } else if (folder) {
      const qs = new URLSearchParams({ folder });
      if (tab) qs.set('tab', tab);
      target = `/shared?${qs.toString()}`;
    }
    return navigateToRoute(target.split('?')[0], target);
  }
  function handleTabSelect(event) {
    const tab = event.detail;
    if (!tab) return;
    handleNavigate({ detail: { id: tab.id, path: tab.path, name: tab.title, isDir: false } });
  }
  function normTabPath(p) {
    return String(p || '').replace(/^notes\/?/, '').trim();
  }
  function handleTabClose(event) {
    const tab = event.detail;
    if (!tab) return;
    const activeKey = noteRouteParam(routePath);
    const activeNorm = normTabPath(activeKey);
    const tabNorm = normTabPath(tab.path);
    const closingActive = Boolean(activeKey && (
      (tab.id && tab.id === activeKey)
      || (activeNorm && tabNorm && tabNorm === activeNorm)
    ));
    const neighbor = closeTab(tab.id || tab.path);
    if (closingActive) {
      if (neighbor) handleTabSelect({ detail: neighbor });
      else goHome();
    }
  }

  function openTagPanel() {
    tagPanelOpen = true;
  }

  /** Запрос, который панель предложит сохранить. */
  let pendingSearchQuery = '';

  function openSavedSearchPanel(event) {
    // Кнопка в строке поиска передаёт текущий запрос — панель сохранит именно его.
    pendingSearchQuery = typeof event?.detail === 'string' ? event.detail : $searchQuery.trim();
    savedSearchPanelOpen = true;
  }

  /** Запуск сохранённого поиска: кладём запрос в строку и уходим на доску. */
  function runSavedSearch(event) {
    const query = String(event?.detail?.query || '').trim();
    if (!query) return;
    savedSearchPanelOpen = false;
    showDashboard({ closeSidebar: true });
    searchQuery.set(query);
    // The header searches as you type; a query put in from here has to be run, or the board shows
    // "nothing found" for notes that are there.
    void runSearch(query);
  }

  /** Клик по тегу в панели ведёт в поиск по нему — панель это вход, а не тупик. */
  function searchByTag(event) {
    tagPanelOpen = false;
    showDashboard({ closeSidebar: true });
    const query = `#${event.detail.tag}`;
    searchQuery.set(query);
    void runSearch(query);
  }

  function createQuickNoteFromHeader() {
    sidebarComponent?.createQuickNoteFromClipboard?.();
  }

  function handleSidebarResize(event) {
    setSidebarWidth(event.clientX);
  }

  function stopSidebarResize() {
    if (!$isResizingSidebar) return;
    isResizingSidebar.set(false);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    saveSidebarWidth($sidebarWidth);
    window.removeEventListener('pointermove', handleSidebarResize);
    window.removeEventListener('pointerup', stopSidebarResize);
    window.removeEventListener('mousemove', handleSidebarResize);
    window.removeEventListener('mouseup', stopSidebarResize);
  }

  function startSidebarResize(event) {
    if (isMobile || !$sidebarOpen || $isResizingSidebar) return;
    event.preventDefault();
    isResizingSidebar.set(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', handleSidebarResize);
    window.addEventListener('pointerup', stopSidebarResize);
    window.addEventListener('mousemove', handleSidebarResize);
    window.addEventListener('mouseup', stopSidebarResize);
  }

  function resetSidebarWidth() {
    setSidebarWidth(defaultSidebarWidth());
  }

  function handleSidebarResizeKeydown(event) {
    if (isMobile || !$sidebarOpen) return;

    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      setSidebarWidth($sidebarWidth - 16);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      setSidebarWidth($sidebarWidth + 16);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setSidebarWidth(SIDEBAR_CONSTANTS.MIN_WIDTH);
    } else if (event.key === 'End') {
      event.preventDefault();
      setSidebarWidth(SIDEBAR_CONSTANTS.MAX_WIDTH);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      resetSidebarWidth();
    }
  }

  function resolveNavDetail(detail) {
    if (!detail) return null;
    if (typeof detail === 'string') {
      const id = vault.adapter?.resolveNoteId?.(detail);
      return id ? { id, path: detail, isDir: false } : { path: detail, isDir: false };
    }
    if (!detail.id && detail.path) {
      const id = vault.adapter?.resolveNoteId?.(detail.path);
      if (id) return { ...detail, id };
    }
    return detail;
  }

  function handleNavigate(event) {
    const ref = toNavRef(resolveNavDetail(event?.detail));
    if (!ref) return;
    let nextPath;
    try {
      nextPath = noteRoute(ref);
    } catch (err) {
      console.error('Note navigation refused:', err?.code || err);
      return;
    }
    if (isDashboardRoute) rememberBoardScrollPosition();
    $noteView = 'list';
    setRoutePath(nextPath);
    navigate(nextPath);
    if (ref.path && sidebarComponent) sidebarComponent.setSelected(ref.path);
    if (isMobile && !ref.isDir) setSidebarOpen(false);
    clearSearch();
  }

  async function handleOpenQuickNote(event) {
    const { note, renameTo } = event.detail;
    savedQuickNote = null;
    let nextPath = note.path;
    if (renameTo && renameTo !== note.name) {
      try {
        if (!(await flushOpenNote())) return;
        const result = await renameItemRequest(note.path, renameTo);
        announceNoteLinksUpdated(result);
        if (result?.path) {
          nextPath = result.path;
        } else {
          // бэкенд не вернул новый путь — собираем вручную из dir + filename
          const dir = note.path.split('/').slice(0, -1).join('/');
          nextPath = dir ? `${dir}/${renameTo}` : renameTo;
        }
        if (sidebarComponent) await sidebarComponent.loadTree();
      } catch (err) {
        console.error('Failed to rename quick note:', err);
        // открываем со старым именем
      }
    }
    handleNavigate({ detail: { path: nextPath, name: renameTo || note.name, isDir: false } });
  }

  async function revealInTree(event) {
    const path = event.detail?.path;
    if (!path) return;
    if (!$sidebarOpen) {
      setSidebarOpen(true);
      await tick();
    }
    sidebarComponent?.setSelected(path);
  }

  function handleNoteColorChanged(event) {
    const { path, color } = event.detail || {};
    if (!path) return;
    homeRecentNotes.update((current) =>
      current.map((note) => note.path === path ? { ...note, color } : note));
    if (sidebarComponent) sidebarComponent.loadTree();
  }

  // A note renamed from its title: the tree shows the new name and the address follows the file.
  async function handleNoteRenamed(event) {
    const note = event.detail;
    if (!note?.path) return;
    renameTab(note.id || note.oldPath || note.path, note);
    const nextPath = noteRoute(note);
    setRoutePath(nextPath);
    navigate(nextPath, { replace: true });
    if (sidebarComponent) {
      await sidebarComponent.loadTree();
      sidebarComponent.setSelected?.(note.path);
    }
    dashboardNeedsRefresh = true;
  }

  function handleNoteSaved(eventOrDetail) {
    const detail = eventOrDetail?.detail || eventOrDetail || {};
    if (detail.savedAt && detail.savedAt === lastSeenNoteSaveAt) return;
    if (detail.savedAt) lastSeenNoteSaveAt = detail.savedAt;
    if ((detail.id || detail.path) && detail.title) updateTabTitle(detail.id || detail.path, detail.title);
    dashboardNeedsRefresh = true;
    invalidateViewCache();
    invalidateBoardFolderCache();
    if (isDashboardRoute) refreshDashboardAfterNoteSave();
  }

  function handlePaletteCommand(event) {
    if (event.detail?.id === 'openTemplate') {
      sidebarComponent?.openTemplates(event.detail.templateId);
      return;
    }
    if (event.detail === 'quickOpen') {
      openCommandPalette('notes');
      return;
    }
    closeCommandPalette();
    if (event.detail === 'continueWork') openContinueWork();
    if (event.detail === 'openSettings') openSettings();
    if (event.detail === 'toggleSidebar') toggleSidebar();
    if (event.detail === 'newNote') openNewNoteFlow();
    if (event.detail === 'openTemplates') openTemplatesManager();
    if (event.detail === 'openTags') openTagPanel();
    if (event.detail === 'openTrash') openTrash();
    if (event.detail === 'openHelp') openHelp();
    if (event.detail === 'openSavedSearches') openSavedSearchPanel();
    if (event.detail === 'openProperties') openPropertiesView();
    if (event.detail === 'openMap') openMap();
    if (event.detail === 'openCalendar') void openCalendar();
    if (event.detail === 'openAttachments') openAttachments();
    if (event.detail === 'openFavorites') openFavorites();
    // Синхронизация из палитры и по ⌘⇧S идёт тем же путём, что и строка в боковой панели:
    // она знает про незаписанную заметку и про правки агента, ждущие проверки.
    if (event.detail === 'syncNow') sidebarComponent?.startSync?.();
    if (event.detail === 'toggleTheme') $themeMode = isDarkMode ? 'light' : 'dark';
    // Шесть палитр листаются по кругу: настройку вида не нужно открывать, чтобы сменить цвета.
    if (event.detail === 'cycleTheme') $activeTheme = nextThemeName($activeTheme);
    if (event.detail === 'shortcuts') { helpRequest += 1; openHelp('settings/shortcuts'); }
  }

  function refreshAfterTrashChange() {
    void loadHomeRecentNotes();
    sidebarComponent?.loadTree?.();
  }

  function handleNotesImported() {
    sidebarComponent?.loadTree?.();
    void loadHomeRecentNotes();
  }

  function rememberSettingsRoute() {
    setRoutePath('/settings');
  }

  let sidebarDragX = 0;

  function edgeSwipeOpenAction(node) {
    const detach = attachEdgeSwipeOpen(node, {
      enabled: () => isMobile && caps.tree && !$sidebarOpen,
      onOpen: () => setSidebarOpen(true),
    });
    return { destroy: detach };
  }

  function sidebarSwipeDismissAction(node) {
    const detach = attachSwipeDismiss(node, {
      direction: 'close-left',
      enabled: () => isMobile && $sidebarOpen,
      onOffset: (px) => { sidebarDragX = px; },
      onDismiss: () => {
        sidebarDragX = 0;
        setSidebarOpen(false);
      },
    });
    return { destroy: detach };
  }

  async function handleTrashRestored(event) {
    const note = event.detail;
    if (!note?.path) {
      refreshAfterTrashChange();
      return;
    }

    handleNavigate({
      detail: {
        path: note.path,
        name: note.name || note.path.split('/').pop(),
        isDir: false,
      },
    });
    void loadHomeRecentNotes();
    if (sidebarComponent) {
      await sidebarComponent.loadTree();
      sidebarComponent.setSelected(note.path);
    }
  }

</script>

<svelte:window on:resize={updateMobileState} on:keydown={handleKeydown} />

  <div class="{embedded ? 'flex min-h-0 flex-1 flex-col' : 'app-viewport flex flex-col'} bg-[var(--bg-primary)] text-[var(--text-primary)] font-sans antialiased overflow-hidden"
    role="presentation"
    use:edgeSwipeOpenAction
  >
    {#if !embedded}
      <TitleBar />
    {/if}
    {#if bootCurtainActive && !externalBootCurtain}
      <div class="fixed inset-0 z-50 flex flex-col bg-[var(--bg-primary)] text-[var(--text-primary)]" data-testid="app-boot-loader">
        <PageLoader full immediate label={$localizedText.cloud.loading} />
      </div>
    {/if}
    <!-- The first Tab stop: past the sidebar straight to the content. -->
    <a
      href="#main-content"
      class="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-[400] focus:rounded-ui focus:border focus:border-[var(--border-subtle)] focus:bg-[var(--bg-primary)] focus:px-3 focus:py-2 focus:text-sm focus:text-[var(--text-primary)]"
      on:click|preventDefault={() => document.getElementById('main-content')?.focus()}
    >{$localizedText.app.skipToContent}</a>

    {#if paletteModule}
      <svelte:component
        this={paletteModule}
        open={$commandPaletteOpen}
        mode={$commandPaletteMode}
        on:close={closeCommandPalette}
        on:command={handlePaletteCommand}
        on:openNote={(e) => handleNavigate({ detail: e.detail })}
      />
    {/if}

    {#if continueWorkOpen}
      {#await import('./components/ContinueWorkModal.svelte') then continueWorkModule}
        <svelte:component
          this={continueWorkModule.default}
          open={continueWorkOpen}
          notes={$homeRecentNotes}
          onClose={() => continueWorkOpen = false}
          onOpenNote={openRecentNote}
          onOpenAll={openAllRecentNotes}
        />
      {:catch err}
        {(() => { continueWorkOpen = false; if (!(isChunkLoadError(err) && tryChunkReloadOnce())) showNotice($localizedText.cloud.errors.network); return ''; })()}
      {/await}
    {/if}

    <div class="flex flex-1 overflow-hidden relative lg:bg-[var(--monos-substrate-bg)]" class:invisible={bootCurtainActive}>
      {#if caps.tree && isMobile && $sidebarOpen}
        <button
          transition:fade={{ duration: 150 }}
          class="fixed inset-0 bg-scrim z-40"
          on:click={toggleSidebar}
          aria-label={$localizedText.app.closeMenu}
        ></button>
      {/if}

      {#if caps.tree}
      <nav
        aria-label={$localizedText.app.sidebarLabel}
        class="{isMobile ? 'fixed inset-y-0 left-0 z-50 w-full sm:w-80 sm:max-w-[85vw] flex flex-col' : 'relative shrink-0 flex flex-col'}
               {isMobile ? (sidebarDragX !== 0 ? 'transition-none' : 'transition-transform duration-200 ease-out') : ''}
               {!$sidebarOpen ? (isMobile ? '-translate-x-full' : 'w-0') : ''}
               overflow-hidden"
        data-testid="sidebar-shell"
        inert={!$sidebarOpen}
        use:sidebarSwipeDismissAction
        style={!isMobile && $sidebarOpen ? `width: ${$sidebarWidth}px;` : (isMobile && $sidebarOpen && sidebarDragX !== 0 ? `transform: translateX(${sidebarDragX}px);` : '')}
      >
        <Sidebar
          bind:this={sidebarComponent}
          onPrefetch={prefetchView}
          on:navigate={handleNavigate}
          on:ready={() => { bootSidebarReady = true; }}
          on:itemsDeleted={(event) => dropFromBoard(event.detail)}
          on:fileDeleted={() => showDashboard({ replace: true, closeSidebar: false, skipFlush: true })}
          on:folderCreated={() => { invalidateBoardFolderCache(); void loadBoardTree(); }}
          on:openSettings={openSettings}
          on:openTrash={openTrash}
          on:openTags={openTagPanel}
          on:openProperties={openPropertiesView}
          on:openMap={() => openMap()}
          on:openAttachments={openAttachments}
          on:openFavorites={openFavorites}
          on:openSavedSearches={openSavedSearchPanel}
          on:openTemplatesManager={openTemplatesManager}
          on:openTasks={openTasks}
          on:openCalendar={openCalendar}
          on:openInbox={openInbox}
          on:openShared={openShared}
          on:openFolderShare={openFolderShareModal}
          on:openQuickSwitcher={() => openCommandPalette('notes')}
          on:toggleSidebar={toggleSidebar}
          on:openCreateNote={openNewNoteFlow}
          on:goHome={() => void showDashboard({ resetFolder: true, closeSidebar: false })}
          on:treeMutated={() => { invalidateBoardFolderCache(); void loadBoardTree(); }}
          on:quickNoteSaved={(e) => { savedQuickNote = e.detail; promoteRecentNote(e.detail); if (isMobile) setSidebarOpen(false); }}
          on:quickNoteIssue={(e) => { infoModal = { title: $localizedText.sidebar.modals.quickNoteNotCreated, message: e.detail }; if (isMobile) setSidebarOpen(false); }}
          on:syncError={(e) => { infoModal = { title: $localizedText.sidebar.errors.syncFailed, message: e.detail }; if (isMobile) setSidebarOpen(false); }}
          on:syncOk={() => { autoPullState = { ...autoPullState, error: null }; }}
          mobile={isMobile}
          autoPullState={autoPullState}
          gitConfigured={false}
          {currentPlace}
          {settingsOpen}
          showAccountMenu={sidebarShowsAccountMenu}
          isDark={isDarkMode}
          isDashboard={isDashboardRoute}
        />
        {#if !isMobile && $sidebarOpen}
          <span role="presentation" on:pointerdown={startSidebarResize} on:mousedown={startSidebarResize} on:dblclick={resetSidebarWidth}>
            <IconButton
              bare
              type="button"
              label={$localizedText.app.resizeSidebar}
              class="absolute inset-y-0 right-0 z-20 w-3 cursor-col-resize touch-none border-0 bg-transparent p-0 outline-none group"
              on:keydown={handleSidebarResizeKeydown}
            >
              <span class="absolute inset-y-0 right-0 w-px bg-transparent transition group-hover:bg-[color-mix(in_srgb,var(--text-secondary)_30%,transparent)] group-focus:bg-[color-mix(in_srgb,var(--text-secondary)_40%,transparent)] group-focus-visible:w-0.5 group-focus-visible:bg-[var(--text-primary)]"></span>
            </IconButton>
          </span>
        {/if}
      </nav>
      {/if}

      <!-- The sidebar runs the full height on every page; the bar above the content belongs to the content
           column, so opening a note (which brings its own header) does not shift the tree. -->
      <div class="flex min-w-0 flex-1 flex-col overflow-hidden {$sidebarOpen ? 'lg:py-2 lg:pr-2 lg:pl-0' : 'lg:p-2'}">
      <div class="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-primary)] lg:rounded-ui lg:border lg:border-[var(--monos-hairline)] lg:[box-shadow:var(--monos-sheet-shadow)]" data-testid="cloud-inset-sheet">
        <!-- A note brings its own header (back, sidebar, trash beside the folder path); the app bar is for the rest. -->
        {#if !isNoteOpen && !isSharedNoteOpen}
        <Header
          bind:this={headerComponent}
          on:toggleSidebar={toggleSidebar}
          on:goHome={goHome}
          on:createQuickNote={createQuickNoteFromHeader}
          showBack={showHeaderBack}
          showSearch={isDashboardRoute && caps.search}
          title={headerSectionTitle}
          onOpenQuickSearch={!isDashboardRoute && caps.search ? () => openCommandPalette('notes') : null}
          sidebarOpen={$sidebarOpen}
          showCloudAccount={!sidebarShowsAccountMenu}
          newFolderInHeader={false}
          newNoteInHeader={false}
          on:newFolder={() => sidebarComponent?.openNewFolder?.()}
          on:newNote={openNewNoteFlow}
          on:saveSearch={openSavedSearchPanel}
          on:openSettings={openSettings}
          on:openInbox={openInbox}
        />
        {/if}
      <main id="main-content" tabindex="-1" class="flex flex-1 flex-col overflow-hidden relative outline-none" data-has-tabs={showNoteTabs ? 'true' : undefined}>
        {#if showNoteTabs}
          <NoteTabBar
            activeId={noteRouteParam(routePath) || ''}
            activePath={noteRouteParam(routePath) || ''}
            on:select={handleTabSelect}
            on:close={handleTabClose}
          />
        {/if}
        {#if viewLoadError && viewLoadError === activeViewKey}
          <div class="flex flex-1 flex-col items-center justify-center gap-4 px-4 py-8 text-center" role="alert" data-testid="view-load-error">
            <p class="max-w-sm text-sm text-[var(--text-secondary)]">{$localizedText.cloud.errors.network}</p>
            <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" on:click={() => ensureView(viewLoadError)}>{$localizedText.cloud.retry}</Button>
          </div>
        {:else if activeSearchQuery}
          {#if loadedViews.searchResults}
            <svelte:component
              this={loadedViews.searchResults}
              query={activeSearchQuery}
              results={$searchResults}
              hasMore={$searchHasMore}
              total={$searchTotal}
              loadingMore={$searchLoadingMore}
              isSearching={$isSearching}
              error={$searchError}
              mobile={isMobile}
              on:openResult={(e) => handleNavigate({ detail: e.detail })}
              on:reveal={revealInTree}
              on:clear={clearSearch}
              on:retry={() => runSearch(activeSearchQuery)}
              on:loadMore={loadMoreSearch}
            />
          {:else}
            <PageLoader label={$localizedText.searchResults.searching} />
          {/if}
        {:else}
        {#if unavailableRoute}
          <!-- A known address whose screen the current vault does not carry: say so
               instead of mounting a Local screen that would issue Local requests. -->
          <section class="flex h-full flex-col overflow-y-auto px-4 py-4 sm:block sm:py-6 lg:px-12 lg:py-8" data-testid="route-unavailable">
            <div class="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between sm:gap-4">
              <div class="min-w-0 max-w-xl">
                <h1 class="font-serif text-3xl tracking-tight text-[var(--text-primary)]">{$localizedText.app.unavailable.title}</h1>
                <p class="mt-3 text-sm leading-relaxed text-[var(--text-secondary)]">{$localizedText.app.unavailable.text}</p>
              </div>
              <Button variant="primary" size="lg" class="shrink-0 normal-case tracking-normal font-semibold max-sm:mt-auto max-sm:mb-[var(--safe-bottom)] max-sm:w-full sm:ml-auto" on:click={goHome} data-testid="route-unavailable-home">{$localizedText.app.notFound.home}</Button>
            </div>
          </section>
        {:else}
        {#if noteRouteParam(routePath) !== null}
          {#if loadedViews.notePage}
            <svelte:component
              this={loadedViews.notePage}
              path={noteRouteParam(routePath)}
              editorCommand={$editorViewCommand}
              showCloudAccount={!sidebarShowsAccountMenu}
              on:ready={markBootRouteReady}
              on:navigate={handleNavigate}
              on:goHome={goHome}
              on:renamed={handleNoteRenamed}
              on:openSettings={openSettings}
              on:openInbox={openInbox}
              on:fileDeleted={() => showDashboard({ refreshTree: true, replace: true, closeSidebar: false, skipFlush: true })}
              on:fileOpened={(e) => {
                markBootRouteReady();
                const detail = e.detail;
                const selectedPath = typeof detail === 'string' ? detail : detail?.path;
                if (sidebarComponent && selectedPath) sidebarComponent.setSelected(selectedPath);
                if (detail) {
                  const routeId = noteRouteParam(routePath);
                  if (typeof detail === 'string') {
                    const resolvedId = routeId || vault.adapter.resolveNoteId?.(detail) || detail;
                    openTab({ id: resolvedId, path: detail });
                  } else {
                    openTab({
                      id: detail.id || routeId || vault.adapter.resolveNoteId?.(detail.path) || detail.path,
                      path: detail.path || '',
                      title: detail.title || detail.name || '',
                    });
                  }
                }
              }}
              on:fileSaved={handleNoteSaved}
              on:noteColorChanged={handleNoteColorChanged}
              on:revealInTree={revealInTree}
              on:showOnMap={(e) => openMap(e.detail.path)}
              on:openFolderShare={openFolderShareModal}
            />
          {:else}
            <div class="flex h-full flex-col">
              <div class="min-h-14 shrink-0 border-b border-[var(--monos-hairline)] bg-[var(--bg-primary)]" aria-hidden="true"></div>
              <PageLoader />
            </div>
          {/if}
        {:else if routePath === '/settings'}
          {#if loadedViews.cloudSettings}
            <svelte:component this={loadedViews.cloudSettings} on:notesImported={handleNotesImported} on:navigate={handleNavigate} />
          {:else}
            <PageLoader />
          {/if}
        {:else if routePath === '/help'}
          {#key helpRequest}
            {#if loadedViews.help}
              <svelte:component this={loadedViews.help} />
            {:else}
              <PageLoader />
            {/if}
          {/key}
        {:else if routePath === '/tasks'}
          {#if loadedViews.tasks}
            <svelte:component
              this={loadedViews.tasks}
              on:ready={markBootRouteReady}
              on:openNote={(event) => handleNavigate({ detail: { id: event.detail.id, path: event.detail.path, name: event.detail.name, isDir: false } })}
            />
          {:else}
            <PageLoader />
          {/if}
        {:else if routePath === '/calendar'}
          {#if loadedViews.calendar}
            <svelte:component
              this={loadedViews.calendar}
              on:ready={markBootRouteReady}
              on:openFull={handleNavigate}
            />
          {:else}
            <PageLoader />
          {/if}
        {:else if routePath === '/inbox'}
          {#if loadedViews.inbox}
            <svelte:component this={loadedViews.inbox} on:ready={markBootRouteReady} />
          {:else}
            <PageLoader />
          {/if}
        {:else if routePath === '/shared' || routePath.startsWith('/shared/')}
          {#if loadedViews.shared}
            <svelte:component this={loadedViews.shared} {routePath} showCloudAccount={!sidebarShowsAccountMenu} on:ready={markBootRouteReady} on:sharesChanged={() => sidebarComponent?.refreshShares?.()} on:openSettings={openSettings} on:openInbox={openInbox} />
          {:else}
            <PageLoader />
          {/if}
        {:else if routePath === '/trash'}
          {#if loadedViews.trash}
            <svelte:component this={loadedViews.trash} on:ready={markBootRouteReady} on:restored={handleTrashRestored} on:deleted={refreshAfterTrashChange} />
          {:else}
            <PageLoader />
          {/if}
        {:else if routePath === '/templates'}
          {#if loadedViews.templates}
            <svelte:component this={loadedViews.templates} />
          {:else}
            <PageLoader />
          {/if}
        {:else if routePath === '/properties'}
          {#if loadedViews.properties}
            <svelte:component this={loadedViews.properties} on:ready={markBootRouteReady} on:navigate={handleNavigate} />
          {:else}
            <PageLoader />
          {/if}
        {:else if routePath === '/favorites'}
          {#if loadedViews.favorites}
            <svelte:component this={loadedViews.favorites} on:ready={markBootRouteReady} on:navigate={handleNavigate} />
          {:else}
            <PageLoader />
          {/if}
        {:else if routePath === '/attachments'}
          {#if loadedViews.attachments}
            <svelte:component this={loadedViews.attachments} on:ready={markBootRouteReady} on:navigate={handleNavigate} />
          {:else}
            <PageLoader />
          {/if}
        {:else if routePath === '/map'}
          {#if loadedViews.map}
            <svelte:component
              this={loadedViews.map}
              on:ready={markBootRouteReady}
              on:open={(event) => handleNavigate({ detail: { path: event.detail, isDir: false } })}
              on:clearFocus={() => navigate('/map', { replace: true })}
            />
          {:else}
            <PageLoader />
          {/if}
        {:else if routePath === '/'}
          <div bind:this={boardScrollContainer} class="safe-bottom-scroll {hasBoardContent && isMobile && caps.create ? 'safe-bottom-scroll-fab' : ''} relative h-full overflow-y-auto px-4 pt-2 pb-4 sm:py-6 lg:px-12 lg:py-8" data-board-scroll on:scroll={handleBoardScroll}>
            {#if showFolderSwitchBar}
              <div class="monos-loader-fade pointer-events-none fixed inset-x-0 top-0 z-40 h-0.5 bg-[var(--monos-cta)] opacity-75" data-testid="board-folder-switch-bar" aria-hidden="true"></div>
            {/if}
            <div class="mx-auto max-w-6xl">
              {#if !$homeRecentLoaded && !$homeRecentError}
                <PageLoader label={$localizedText.sidebar.loading} />
              {:else if !hasBoardContent}
                {#if $homeRecentError}
                  <div class="flex min-h-[60vh] flex-col items-center justify-center text-center">
                    <h1 class="text-3xl font-bold tracking-tight text-[var(--text-primary)]">
                      {$localizedText.app.board.loadFailed}
                    </h1>
                    <p class="mt-3 max-w-sm text-sm leading-relaxed text-[var(--text-secondary)]">
                      {boardLoadFailedHint}
                    </p>
                    <Button variant="primary" class="mt-8 normal-case tracking-normal font-semibold" on:click={() => loadHomeRecentNotes()}>
                      {$localizedText.app.board.retry}
                    </Button>
                  </div>
                {:else if $homeRecentLoading || !$homeRecentLoaded}
                  <PageLoader label={$localizedText.sidebar.loading} />
                {:else if $boardTag}
                  <h1 class="sr-only">{$localizedText.app.board.homeHeading}</h1>
                  <NoteBoard
                    notes={[]}
                    mobile={isMobile}
                    showCreateCard={false}
                    on:createFolder={(e) => sidebarComponent?.openNewFolder?.(e.detail?.parent || '')}
                    on:createNote={openNewNoteFlow}
                  />
                  <div class="flex min-h-32 flex-col items-center justify-center gap-3 px-4 py-8 text-center" data-testid="board-tag-empty">
                    <p class="text-sm text-[var(--text-secondary)]">
                      {$locale === 'ru' ? `Нет заметок с тегом #${$boardTag}` : `No notes tagged #${$boardTag}`}
                    </p>
                    <Button variant="secondary" size="sm" type="button" class="normal-case tracking-normal font-medium" on:click={() => { $boardTag = ''; void loadHomeRecentNotes({ queueIfBusy: true }); }}>
                      {$locale === 'ru' ? 'Сбросить фильтр' : 'Clear filter'}
                    </Button>
                  </div>
                {:else}
                  {#await import('./components/FirstRunWelcome.svelte') then welcomeMod}
                    <svelte:component
                      this={welcomeMod.default}
                      mobile={isMobile}
                      terminal={false}
                      {seedingStarter}
                      on:newNote={openNewNoteFlow}
                      on:todayNote={openTodayNote}
                      on:importNotes={() => openSettingsAt('cloud-settings-data')}
                      on:seedStarter={seedStarterNotes}
                      on:openHelp={openHelp}
                    />
                  {/await}
                {/if}
              {:else}
                <h1 class="sr-only">{$localizedText.app.board.homeHeading}</h1>
                <NoteBoard
                  notes={$homeRecentNotes}
                  folders={visibleBoardFolders}
                  currentFolder={isFolderBrowseUiActive ? $boardFolder : ''}
                  canBrowseFolders={caps.tree}
                  mobile={isMobile}
                  showCreateCard={false}
                  on:openFolder={(e) => openBoardFolder(e.detail)}
                  on:folderMutated={() => { invalidateBoardFolderCache(); void loadBoardTree(); void sidebarComponent?.loadTree?.(); }}
                  on:createFolder={(e) => sidebarComponent?.openNewFolder?.(e.detail?.parent || '')}
                  on:createNote={openNewNoteFlow}
                  on:openFull={(e) => openRecentNote(e.detail)}
                  on:reveal={revealInTree}
                  on:noteTouched={(e) => promoteRecentNote(e.detail)}
                />
                {#if $homeRecentAppending}
                  <div class="flex justify-center py-6 text-[var(--text-tertiary)]">
                    <Spinner size="sm" label={$localizedText.sidebar.loading} />
                  </div>
                {/if}
              {/if}
            </div>
          </div>
          {#if hasBoardContent && isMobile && caps.create && !showCreateNoteModal}
            {#if mobileFabMenuOpen}
              <button
                type="button"
                tabindex="-1"
                aria-label={$localizedText.modal.close}
                class="fixed inset-0 z-30 cursor-default bg-transparent sm:hidden"
                on:click={() => mobileFabMenuOpen = false}
              ></button>
            {/if}
            <div class="safe-fab-bottom pointer-events-none fixed inset-x-4 z-40 flex flex-col items-end gap-2 sm:hidden">
              {#if mobileFabMenuOpen}
                <div
                  role="menu"
                  data-testid="mobile-fab-menu"
                  class="pointer-events-auto flex min-w-44 flex-col gap-1 rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-primary)] p-1.5 shadow-overlay"
                >
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="mobile-fab-new-note"
                    class="flex h-10 w-full items-center gap-2 rounded-ui px-3 text-left text-sm font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-secondary)]"
                    on:click={() => { mobileFabMenuOpen = false; openNewNoteFlow({ detail: { category: $boardFolder } }); }}
                  >
                    <FilePlus size="16" strokeWidth="1.7" aria-hidden="true" />
                    <span>{$localizedText.app.board.newNoteShort}</span>
                  </button>
                  {#if caps.tree}
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="mobile-fab-new-folder"
                      class="flex h-10 w-full items-center gap-2 rounded-ui px-3 text-left text-sm font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-secondary)]"
                      on:click={() => { mobileFabMenuOpen = false; sidebarComponent?.openNewFolder?.($boardFolder || ''); }}
                    >
                      <FolderPlus size="16" strokeWidth="1.7" aria-hidden="true" />
                      <span>{$localizedText.app.board.newFolderShort}</span>
                    </button>
                  {/if}
                </div>
              {/if}
              <Button
                variant="primary"
                size="lg"
                type="button"
                data-testid="mobile-fab-create"
                aria-label={$locale === 'ru' ? 'Создать' : 'Create'}
                aria-expanded={caps.tree ? mobileFabMenuOpen : undefined}
                aria-haspopup={caps.tree ? 'menu' : undefined}
                class="monos-cta pointer-events-auto flex h-11 w-11 shrink-0 items-center justify-center rounded-full p-0 shadow-lg"
                on:click={() => {
                  if (caps.tree) mobileFabMenuOpen = !mobileFabMenuOpen;
                  else openNewNoteFlow({ detail: { category: $boardFolder } });
                }}
              >
                <Plus size="20" strokeWidth="1.7" class="transition-transform duration-150 {mobileFabMenuOpen ? 'rotate-45' : ''}" aria-hidden="true" />
              </Button>
            </div>
          {/if}
        {:else}
          <NotFound on:home={goHome} />
        {/if}
        {/if}
        {/if}
      </main>
      </div>
      </div>
    </div>
  </div>

  {#if showCreateNoteModal}
    <CreateNoteModal
      open={showCreateNoteModal}
      category={createNoteInitialCategory}
      onClose={() => showCreateNoteModal = false}
      onCreated={handleNoteCreated}
      onPickTemplate={handlePickTemplate}
    />
  {/if}

  {#if savedQuickNote}
    {#await import('./components/QuickNoteSavedModal.svelte') then quickNoteModule}
      <svelte:component
        this={quickNoteModule.default}
        note={savedQuickNote}
        on:close={() => savedQuickNote = null}
        on:open={handleOpenQuickNote}
      />
    {:catch err}
      {(() => { savedQuickNote = null; if (!(isChunkLoadError(err) && tryChunkReloadOnce())) showNotice($localizedText.cloud.errors.network); return ''; })()}
    {/await}
  {/if}

  {#if infoModal}
    {#await import('./components/InfoModal.svelte') then infoModule}
      <svelte:component
        this={infoModule.default}
        title={infoModal.title}
        message={infoModal.message}
        primaryLabel={$localizedText.sidebar.modals.understood}
        on:close={() => infoModal = null}
        on:primary={() => infoModal = null}
      />
    {:catch}
      {(() => { infoModal = null; return ''; })()}
    {/await}
  {/if}

  {#if savedSearchPanelOpen}
    {#await import('./components/SavedSearchesPanel.svelte') then savedSearchesModule}
      <svelte:component
        this={savedSearchesModule.default}
        bind:open={savedSearchPanelOpen}
        currentQuery={pendingSearchQuery}
        on:run={runSavedSearch}
        on:saved={() => { pendingSearchQuery = ''; }}
        on:close={() => { savedSearchPanelOpen = false; }}
      />
    {:catch err}
      {(() => { savedSearchPanelOpen = false; if (!(isChunkLoadError(err) && tryChunkReloadOnce())) showNotice($localizedText.cloud.errors.network); return ''; })()}
    {/await}
  {/if}

  {#if tagPanelOpen}
    {#await import('./components/TagPanel.svelte') then tagPanelModule}
      <svelte:component
        this={tagPanelModule.default}
        bind:open={tagPanelOpen}
        on:select={searchByTag}
        on:close={() => { tagPanelOpen = false; }}
        on:changed={() => { if (headerComponent?.loadTags) headerComponent.loadTags(); if (sidebarComponent?.loadTree) sidebarComponent.loadTree(); }}
      />
    {:catch err}
      {(() => { tagPanelOpen = false; if (!(isChunkLoadError(err) && tryChunkReloadOnce())) showNotice($localizedText.cloud.errors.network); return ''; })()}
    {/await}
  {/if}
  <!-- The notices stand at the bottom centre, a little above the foot of the page: in the corner they covered the
       sidebar's foot ("Other", "Settings") and, on a phone, the note's own foot. -->
  {#if $trashedNotice || undoTrashError || notice}
    <div class="safe-toast-bottom pointer-events-none fixed inset-x-4 sm:bottom-16 z-[200] flex flex-col items-center gap-2" data-testid="notices">
      {#if $trashedNotice || undoTrashError}
        <div
          class="pointer-events-auto w-full max-w-sm animate-toast-in"
          role="status"
          on:mouseenter={() => trashNoticeHeld = true}
          on:mouseleave={() => trashNoticeHeld = false}
          on:focusin={() => trashNoticeHeld = true}
          on:focusout={() => trashNoticeHeld = false}
        >
          <div class="flex items-center gap-4 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 py-3 text-sm shadow-2xl">
            {#if undoTrashError}
              <span class="min-w-0 flex-1 text-[var(--red-text)]">{undoTrashError}</span>
              <Button variant="text" size="sm" class="normal-case tracking-normal font-medium" on:click={() => undoTrashError = ''}>{$localizedText.app.dismiss}</Button>
            {:else}
              <span class="min-w-0 flex-1 truncate">{$localizedText.app.trashed($trashedNotice.notes.length === 1 ? $trashedNotice.notes[0].name : '', $trashedNotice.notes.length)}</span>
              <Button variant="text" size="sm" class="shrink-0 normal-case tracking-normal font-medium" on:click={undoLastTrash}>{$localizedText.app.undoTrash}</Button>
            {/if}
          </div>
        </div>
      {/if}
      {#if notice}
        <div class="pointer-events-auto max-w-sm animate-toast-in" role="status">
          <div class="flex items-center gap-3 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 py-3 text-sm shadow-2xl">
            <span class="min-w-0 flex-1">{notice}</span>
            {#if noticeAction}
              <Button variant="text" size="sm" data-testid="notice-action" class="shrink-0 normal-case tracking-normal font-medium" on:click={noticeAction.onClick}>{noticeAction.label}</Button>
            {/if}
          </div>
        </div>
      {/if}
    </div>
  {/if}

{#if folderShareModal}
  {#await import('./components/FolderShareModal.svelte') then folderShareModule}
    <svelte:component
      this={folderShareModule.default}
      folderPath={folderShareModal.folderPath}
      initialTab={folderShareModal.tab}
      onClose={() => { folderShareModal = null; }}
      on:changed={() => sidebarComponent?.refreshShares?.()}
    />
  {:catch err}
    {(() => { folderShareModal = null; if (!(isChunkLoadError(err) && tryChunkReloadOnce())) showNotice($localizedText.cloud.errors.network); return ''; })()}
  {/await}
{/if}

{#if copySharePrompt}
  <Portal>
    <Modal
      open={true}
      title={$locale === 'ru' ? 'Скопировать по ссылке' : 'Copy shared content'}
      closeLabel={$localizedText.modal.close}
      on:close={() => { copySharePrompt = null; }}
    >
      <form
        class="space-y-3"
        on:submit|preventDefault={() => {
          if (copySharePrompt.busy || !copySharePrompt.password) return;
          copySharePrompt = { ...copySharePrompt, busy: true, error: '' };
          void runDuplicateShare({ kind: copySharePrompt.kind, token: copySharePrompt.token, password: copySharePrompt.password });
        }}
      >
        <p class="text-xs text-[var(--text-secondary)]">
          {$locale === 'ru' ? 'Введите пароль для копирования этого материала в ваш Monos' : 'Enter the password to copy this content into your Monos'}
        </p>
        <FieldControl
          variant="boxed"
          size="md"
          type="password"
          bind:value={copySharePrompt.password}
          placeholder={$locale === 'ru' ? 'Пароль' : 'Password'}
          class="w-full"
        />
        {#if copySharePrompt.error}
          <p role="alert" class="text-xs text-[var(--red-text)]">{copySharePrompt.error}</p>
        {/if}
        <div class="flex justify-end gap-2">
          <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" on:click={() => { copySharePrompt = null; }}>{$locale === 'ru' ? 'Отмена' : 'Cancel'}</Button>
          <Button variant="primary" size="sm" type="submit" class="monos-cta normal-case tracking-normal font-semibold" disabled={copySharePrompt.busy || !copySharePrompt.password}>{$locale === 'ru' ? 'Скопировать' : 'Copy'}</Button>
        </div>
      </form>
    </Modal>
  </Portal>
{/if}
