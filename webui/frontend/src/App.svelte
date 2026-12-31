<script context="module">
  import { localNoteRef } from './lib/vault/contract.js';

  // The navigation identity rule, exported for the workspace tests. A ref
  // routes by its identity — the UUID in Cloud, the notes/… path in Local. A
  // legacy path-only event stays compatible only in Local, where the path IS
  // the identity; in Cloud it carries no identity and fails closed
  // (note_ref_required) before any transport.
  export function toNavRef(detail, localMode) {
    if (!detail || typeof detail !== 'object') return null;
    if (detail.id) return detail;
    // isDir rides along: the mobile sidebar stays open for a folder, as before.
    if (detail.path && localMode) return localNoteRef(detail.path, { name: detail.name, isDir: detail.isDir });
    return null;
  }
</script>

<script>
  import { onDestroy, onMount, tick } from 'svelte';
  import { fade } from 'svelte/transition';
  import { Plus } from 'lucide-svelte';
import { get } from 'svelte/store';
  import { location as routerLocation, navigate, noteRouteParam, syncLocation } from './lib/router.js';
  import { Button, FieldControl, IconButton, Modal, Portal, Spinner } from '@monos/ui';
  import PageLoader from './components/PageLoader.svelte';
  import Sidebar from './components/Sidebar.svelte';
  import Header from './components/Header.svelte';
  import NoteBoard from './components/NoteBoard.svelte';
  import { themes, nextThemeName } from './lib/themes.js';
  import { refreshGitState } from './lib/git-state.js';
  import { fontOptions, fontSizeOptions, lineHeightOptions, contentWidthOptions, editorFontSizeOptions } from './lib/fonts.js';
  import { applyTheme, applyTypographyVars, detectDarkMode, normalizeNotePath } from './lib/app-shell.js';
  import { noteRoute } from './lib/note-url.js';
  import { documentTitle } from './lib/document-title.js';
  import { capturePrintAppearance } from './lib/print.js';
  import TitleBar from './components/TitleBar.svelte';
  import { startPreferenceSync, flushPreferences } from './lib/stores/persisted.js';
  import { isSupportedLocale, localizedText, locale } from './lib/strings.js';
  import { activeTheme, themeMode, fontFamily, fontSize, lineHeight, contentWidth, editorFontSize, noteView, searchQuery, searchResults, searchHasMore, searchTotal, searchLoadingMore, searchError, isSearching, editorState, noteSaveSignal, editorViewCommand, editorAction, menuState, updateMenuState } from './stores.js';
  import { pinnedNotes, pinsKnown } from './lib/sidebar-pinned.js';
  import { homeRecentNotes, homeRecentHasMore, homeRecentLoading, homeRecentAppending, homeRecentLoaded, homeRecentError, boardTag, loadHomeRecentNotes, loadHomeTags, noteKey } from './lib/dashboard.js';
  import { invalidateViewCache } from './lib/cloud/view-cache.js';
  import { getCloudClientId } from './lib/vault/cloud-adapter.js';
  import { isChunkLoadError, tryChunkReloadOnce } from './lib/chunk-reload.js';
import { pickAndImport } from './lib/backup.js';
import { focusNoteBody, settingsSection } from './stores.js';
import { DEFAULT_SYNC_MINUTES, backgroundEvent, normalizeSyncMinutes, setAutoSyncPolicy, setBusyCheck, startAutoSync, stopAutoSync } from './lib/git-sync.js';
  import { sidebarOpen, sidebarWidth, isResizingSidebar, toggleSidebar, setSidebarOpen, setSidebarWidth, saveSidebarWidth, clampSidebarWidth, defaultSidebarWidth, SIDEBAR_CONSTANTS } from './lib/sidebar.js';
  import { commandPaletteOpen, commandPaletteMode, openCommandPalette, closeCommandPalette } from './lib/command-palette.js';
  import { urlSearchQuery, searchUrlReady, restoredInitialUrlSearch, searchParamFromUrl, syncSearchUrl } from './lib/search-query.js';
  import { loadShellSettings } from './lib/shell-settings.js';
  import { runSearch, loadMoreSearch, clearSearchResults } from './lib/search-results.js';
  import { renameItemRequest } from './lib/sidebar-api.js';
  import { getVaultRuntime } from './lib/vault/runtime.js';
  import { announceNoteLinksUpdated, announceNotesPulled, flushOpenNote, NOTE_LINKS_UPDATED_EVENT } from './lib/note-refresh.js';
  import { loadTemplateSettings } from './lib/template-library.js';
  import { dismissTrashedNotice, trashedNotice, undoTrash, UNDO_TRASH_MS } from './lib/trash-undo.js';
  import { gitConnected, markUnsent, refreshConflicts, scheduleSyncRefresh } from './lib/git-conflicts.js';
  import FirstRunWelcome from './components/FirstRunWelcome.svelte';
  import NotFound from './components/NotFound.svelte';
  import { agentRequest, launchAgent, noteLinkRequest, terminalBridge, terminalOpen, toggleTerminal } from './lib/terminal.js';
  import { listenForCloudEvents, listenForNoteChanges } from './lib/notes-events.js';
  import { refreshCloudNotifications } from './lib/cloud/notifications.js';
  import { agentReviewOpen, refreshAgentReview, syncBlockedByReview } from './lib/agent-review.js';
  import AgentReviewModal from './components/AgentReviewModal.svelte';
  import NoteTabBar from './components/NoteTabBar.svelte';
  import { applyUserCss, userCss } from './lib/user-css.js';
  import { closeTab, openTab, openTabs, renameTab, updateTabTitle } from './lib/open-tabs.js';
  import { attachEdgeSwipeOpen, attachSwipeDismiss } from './lib/mobile-gestures.js';

  // Task 4: the Cloud entry mounts App under its own account bar. The embedded
  // layout drops the desktop title bar and fills the host's remaining height
  // instead of the whole viewport. The Local default (embedded = false) keeps
  // the exact current layout; Task 5 builds on this prop.
  export let embedded = false;

  // The vault runtime is installed before App mounts (main.js, or the Cloud
  // session after verification) and changes only across a full document
  // reload, so one capability snapshot per mount is the truth. Cloud holds only
  // the four note capabilities plus cloud.session: everything Local-only below
  // starts only with its capability (or in Local mode, for Local-product
  // surfaces that have no capability name), so a Cloud startup loads nothing
  // but the note list, routing, locale/theme and responsive state.
  const vault = getVaultRuntime();
  const localMode = vault.mode === 'local';
  const can = (name) => vault.capabilities.includes(name);
  const caps = {
    tree: can('tree.read'),
    search: can('search'),
    tags: can('tags.list'),
    create: can('notes.create'),
    templates: can('templates'),
    trash: can('trash'),
    settings: can('settings.sync') || (!localMode && can('export')),
    map: can('map'),
    attachments: can('attachments'),
    favorites: can('favorites'),
    pins: can('notes.pins'),
    properties: can('notes.properties'),
    savedSearches: can('savedSearches'),
    tasks: !localMode && can('notes.read'),
    inbox: !localMode && can('notes.read'),
    shared: !localMode && can('notes.read'),
    git: can('localGit'),
    terminal: can('terminal'),
    palette: can('commandPalette'),
    help: can('help'),
  };

  // Local drop/shell handlers attach only in Local mode; in Cloud the root
  // div keeps the browser's default drop behavior and no shell handler runs.
  const noop = () => {};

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
  if (!localMode && typeof localStorage !== 'undefined') {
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
  onDestroy(() => window.removeEventListener(NOTE_LINKS_UPDATED_EVENT, showLinksNotice));
  let systemThemeSignal = 0;
  let routePath = initialRoutePath;
  $: isDashboardRoute = routePath === '/';
  $: isNoteOpen = routePath.startsWith('/notes/');
  $: isSharedNoteOpen = /^\/shared\/(?:note\/[^/]+|[^/]+\/[^/]+)\/?$/.test(routePath.split(/[?#]/)[0]);
  $: showHeaderBack = !isDashboardRoute && (localMode || isMobile || !$sidebarOpen || routePath.startsWith('/shared/'));
  $: headerSectionTitle = (() => {
    if (localMode || isDashboardRoute) return '';
    if (routePath === '/tasks') return $localizedText.sidebar?.tasks || '';
    if (routePath === '/inbox') return $localizedText.sidebar?.inbox || '';
    if (routePath === '/shared' || routePath.startsWith('/shared/')) return $localizedText.sidebar?.shared || '';
    if (routePath === '/settings') return $localizedText.sidebar?.settings || '';
    if (routePath === '/help') return $localizedText.help?.title || '';
    if (routePath === '/map') return $localizedText.map?.title || '';
    if (routePath === '/favorites') return $localizedText.favorites?.title || '';
    if (routePath === '/attachments') return $localizedText.attachments?.title || '';
    if (routePath === '/properties') return $localizedText.properties?.tableTitle || $localizedText.properties?.title || '';
    if (routePath === '/templates') return $localizedText.sidebar?.templates || '';
    if (routePath === '/trash') return $localizedText.sidebar?.trash || '';
    return '';
  })();
  $: sidebarShowsAccountMenu = !localMode && caps.tree && !isMobile && $sidebarOpen;
  // Which place behind the sidebar's Library row the open screen is, and whether it is the settings screen. The foot
  // marks both: without a mark the row looked the same on the board and inside the trash, and the place one had just
  // opened could not be found again.
  const placeByRoute = {
    '/map': 'openMap',
    '/favorites': 'openFavorites',
    '/attachments': 'openAttachments',
    '/properties': 'openProperties',
    '/templates': 'openTemplatesManager',
    '/tasks': 'openTasks',
    '/inbox': 'openInbox',
    '/shared': 'openShared',
    '/trash': 'openTrash',
  };
  // Cleared on the settings route: the foot marks one place at a time, and a tags/saved-searches panel
  // left open while Settings opens must not leave the Library row filled beside the Settings row.
  $: currentPlace = routePath === '/settings' ? ''
    : placeByRoute[routePath]
      || (routePath.startsWith('/shared/') ? 'openShared' : '')
      || (tagPanelOpen ? 'openTags' : savedSearchPanelOpen ? 'openSavedSearches' : '');
  $: settingsOpen = routePath === '/settings';

  // A known screen the current vault does not carry shows a truthful
  // unavailable state instead of mounting a Local screen that would issue
  // Local requests on mount.
  const routeCapabilities = {
    '/settings': 'settings',
    '/help': 'help',
    '/trash': 'trash',
    '/templates': 'templates',
    '/properties': 'properties',
    '/favorites': 'favorites',
    '/attachments': 'attachments',
    '/map': 'map',
    '/tasks': 'tasks',
    '/inbox': 'inbox',
    '/shared': 'shared',
  };
  $: requiredRouteCap = routeCapabilities[routePath] || (routePath.startsWith('/shared/') ? 'shared' : null);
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
  let createNoteInitialCategory = '';
  let savedQuickNote = null;
  let quickNoteIssue = '';
  let syncError = '';
  if (!$urlSearchQuery) urlSearchQuery.set(searchParamFromUrl().trim());
  if (caps.search && $urlSearchQuery) $searchQuery = $urlSearchQuery;

  // Once asked for the terminal stays mounted, so hiding it keeps the shells running.
  let terminalWanted = false;
  $: if ($terminalOpen || $agentRequest) terminalWanted = true;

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
  // The Local hint claims the files are on disk; Cloud answers no Local claim.
  $: boardLoadFailedHint = localMode ? $localizedText.app.board.loadFailedHint : $localizedText.app.board.loadFailedHintCloud;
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
      || pathname === '/settings'
      || pathname === '/trash'
      || pathname === '/templates'
      || pathname === '/properties'
      || pathname === '/map'
      || pathname === '/attachments'
      || pathname === '/favorites'
      || pathname === '/tasks'
      || pathname === '/shared'
      || pathname.startsWith('/shared/')
      || pathname === '/help'
      || pathname.startsWith('/notes/');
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

    if (!localMode && !isTypingTarget && !e.metaKey && !e.ctrlKey && !e.altKey) {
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

    if (caps.palette && (e.metaKey || e.ctrlKey) && key === 'k') {
      e.preventDefault();
      openCommandPalette('commands');
      return;
    }
    // The terminal, as in code editors: ⌘J, or Ctrl+` (the key above Tab). Desktop app only.
    if (terminalEnabled && (((e.metaKey || e.ctrlKey) && key === 'j') || (e.ctrlKey && (e.key === '`' || e.code === 'Backquote')))) {
      e.preventDefault();
      toggleTerminal();
      return;
    }
    // Help: ⌘/ is the desktop menu's accelerator; in a browser (no menu) the page answers the same key.
    if (caps.help && (e.metaKey || e.ctrlKey) && key === '/' && !e.altKey) {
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
    if (caps.palette && (e.metaKey || e.ctrlKey) && key === 'o') {
      e.preventDefault();
      openCommandPalette('notes');
      return;
    }
    // In text ⌘B is bold; the sidebar toggles only when the caret is not in a field or the note.
    if (caps.tree && (e.metaKey || e.ctrlKey) && key === 'b' && !isTypingTarget) {
      e.preventDefault();
      toggleSidebar();
      return;
    }
    // ⌘⇧S — синхронизация: коммит, затем получить и отправить. Рядом с ⌘S, потому что это
    // то же «сохранить», только для всего хранилища и в обе стороны.
    if (caps.git && (e.metaKey || e.ctrlKey) && e.shiftKey && key === 's' && !e.altKey) {
      e.preventDefault();
      sidebarComponent?.startSync?.();
      return;
    }
    if (caps.create && (e.metaKey || e.ctrlKey) && key === 'n' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      openNewNoteFlow();
      return;
    }
    if (caps.settings && (e.metaKey || e.ctrlKey) && key === ',' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      void openSettings();
      return;
    }
    if (caps.search && isDashboardRoute && (((e.metaKey || e.ctrlKey) && e.shiftKey && key === 'f') || (!isTypingTarget && key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey))) {
      e.preventDefault();
      headerComponent?.openSearch?.();
    }
    // ⌘⇧F на доске ищет, в заметке — оставляет только текст: одна клавиша на то и на другое, где бы ты ни был.
    // На телефоне клавиши нет; там тот же переключатель стоит в «…» заметки.
    if (!isDashboardRoute && $menuState.hasNote && (e.metaKey || e.ctrlKey) && e.shiftKey && key === 'f') {
      e.preventDefault();
      editorViewCommand.set({ kind: 'focus', id: Date.now() });
    }
    // ⌘F ищет по тексту заметки; в терминале та же клавиша ищет по выводу.
    // ⌃⌘F — полный экран: системная клавиша macOS, ищет страница в этом случае нет.
    const inTerminal = Boolean(target?.closest?.('[data-testid="terminal-panel"]'));
    const inRawSource = Boolean(typeof document !== 'undefined' && document.querySelector('[data-testid="raw-source"]'));
    const fullScreenKey = e.metaKey && e.ctrlKey;
    if ((e.metaKey || e.ctrlKey) && key === 'f' && !e.shiftKey && !fullScreenKey && !inTerminal && !inRawSource && $menuState.hasNote) {
      e.preventDefault();
      editorAction.set('find');
    }
  }

  // The native menu bar of the desktop app: the shell sends a command, the page does the work.
  // Every bridge call requires Local mode AND a bridge that is actually present, so a Cloud
  // runtime never touches the shell even if a bridge object were present. The presence is
  // checked live here, not from the runtime's capability snapshot: the shell attaches the
  // bridge when the window opens, which can be after the runtime was configured.
  const menuBridge = typeof window !== 'undefined' ? window.monosMenu : null;
  const menuEnabled = localMode && Boolean(menuBridge);
  // Desktop Cloud client exposes a strictly isolated bridge (no shell, terminal, or Local menu IPC).
  const desktopCloudBridge = !localMode && typeof window !== 'undefined' && window.monosDesktop?.mode === 'cloud'
    ? window.monosDesktop
    : null;
  // The agent terminal bridge, same threat model as the menu: a shell object may
  // exist while the runtime is Cloud, and nothing Local may run because of it.
  const terminalEnabled = localMode && Boolean(terminalBridge);

  // Shell surfaces ask for the terminal through events; the mode gate lives here
  // so no caller can open it under a Cloud runtime even with a bridge present.
  function openTerminalFromShell() {
    if (terminalEnabled) toggleTerminal();
  }
  // The menu speaks the interface language.
  $: if (menuEnabled) menuBridge?.setLocale($locale);
  else if (desktopCloudBridge) desktopCloudBridge.setMenuLocale?.($locale);
  // The document speaks it too: a screen reader reads the page with the right voice.
  $: document.documentElement.lang = $locale;
  let windowTitle = '';
  // The tab names the page: "Trash — Monos", "CV — Monos" for a note.
  $: windowTitle = (documentTitle({ route: routePath, noteTitle: $menuState.noteTitle, texts: $localizedText }));
  $: document.title = windowTitle;
  // The menu also shows what the window shows: the checkmarks and the items that need a note.
  $: updateMenuState({ sidebar: $sidebarOpen, terminal: $terminalOpen, printAppearance });
  $: if (menuEnabled) menuBridge?.setState($menuState);
  else if (desktopCloudBridge) desktopCloudBridge.setMenuState?.($menuState);
  // The Help takes its topic from the address when it opens; asking for a topic while it is open
  // remounts it, so the topic is applied.
  let helpRequest = 0;

  function runMenuCommand(command, payload) {
    if (command === 'new-note') openNewNoteFlow();
    else if (command === 'open-note') openCommandPalette('notes');
    else if (command === 'palette') openCommandPalette('commands');
    else if (command === 'terminal' && terminalEnabled) toggleTerminal();
    else if (command === 'toggle-sidebar') toggleSidebar();
    else if (command === 'focus') editorViewCommand.set({ kind: 'focus', id: Date.now() });
    else if (command === 'outline') editorViewCommand.set({ kind: 'outline', id: Date.now() });
    else if (command === 'settings') openSettings();
    else if (command === 'save') editorAction.set('save');
    else if (command === 'find' && $menuState.hasNote) editorAction.set('find');
    // Команды форматирования из родного меню «Формат» уходят в редактор.
    else if (command?.startsWith('format-') && $menuState.hasNote) editorAction.set(command);
    // «Выделить всё» выделяет то, где стоит каретка: текст поля или текст заметки.
    else if (command === 'select-all') selectAllInFocus();
    // «Удалить» удаляет выделенное там же: в редакторе нативная роль не работает.
    else if (command === 'delete-selection') deleteSelectionInFocus();
    // ⌘W closes the note, not the window: the app stays on the board. With no note the shell closes the window.
    else if (command === 'close-note') showDashboard();
    // A click on the notification about the notes that arrived shows the board with them.
    else if (command === 'open-board') showDashboard();
    else if (command === 'open-recent' && payload?.path) {
      handleNavigate({ detail: { path: payload.path, name: payload.name || payload.path.split('/').pop(), isDir: false } });
    }
    else if (command === 'help') openHelp();
    else if (command === 'shortcuts') { helpRequest += 1; openHelp('settings/shortcuts'); }
  }

  /**
   * A file dropped into the window opens the note, if it is one of the notes folder.
   * The editor and the tree handle their own drops and mark them handled.
   */
  async function handleDrop(event) {
    // The flag is read before the default is prevented: a descendant that already took the drop
    // has set it.
    const taken = event.defaultPrevented;
    event.preventDefault();
    if (taken) return;
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    const filePath = menuBridge?.pathForFile?.(file);
    if (!filePath) return;
    const result = await menuBridge?.openDroppedNote?.(filePath);
    if (result?.ok) {
      handleNavigate({ detail: { path: result.path, name: result.path.split('/').pop(), isDir: false } });
      return;
    }
    if (result?.code === 'outside-notes') showNotice($localizedText.app.droppedOutsideNotes);
  }

  // Only a file from the system: drags inside the app keep their own behaviour.
  function handleDragOver(event) {
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }

  /**
   * «Выделить всё» из меню «Правка»: как ⌘A — то, где стоит каретка. В терминале своё выделение (⌘A),
   * а в полях — текст поля, в заметке — весь текст.
   */
  function selectAllInFocus() {
    const active = document.activeElement;
    if (active?.closest?.('[data-testid="terminal-panel"]')) return;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA') && typeof active.select === 'function') {
      active.select();
      return;
    }
    editorAction.set('select-all');
  }

  /**
   * «Удалить» из меню «Правка»: удаляет выделенное там, где стоит каретка. В терминале своё удаление,
   * а в полях и в заметке — своё.
   */
  function deleteSelectionInFocus() {
    const active = document.activeElement;
    if (active?.closest?.('[data-testid="terminal-panel"]')) return;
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

  /**
   * The menu's «Недавние заметки»: the notes opened last, as in any desktop app.
   * A Local shell surface: in Cloud it never runs and never requests.
   */
  async function loadMenuRecentNotes() {
    if (!localMode) return;
    try {
      const response = await fetch('/api/notes/recent?limit=5&sort=opened');
      const list = response.ok ? await response.json() : [];
      const recent = (Array.isArray(list) ? list : [])
        .filter((note) => note?.path)
        .map((note) => {
          const label = note.title || note.name || note.path.split('/').pop();
          return { path: note.path, name: label, label };
        });
      updateMenuState({ recent });
    } catch {
      updateMenuState({ recent: [] });
    }
  }

  /**
   * A background pull must never steal focus or interrupt typing, so it only
   * refreshes the board and raises a badge. Conflicts are surfaced where the
   * user already goes to resolve them, not as a modal out of nowhere.
   */
  let stopNoteChanges = () => {};
  let stopUserCss = () => {};
  let stopNoteLinks = () => {};
  let stopMenuCommands = () => {};
  let stopDesktopMenuCommands = () => {};
  onDestroy(() => {
    stopAutoSync();
    stopNoteChanges();
    stopUserCss();
    stopNoteLinks();
    stopMenuCommands();
    stopDesktopMenuCommands();
  });

  /**
   * The automatic sync runs from launch with the choices the person made in Settings. A round while Git is not
   * connected is answered 400 and skipped, so nothing has to be checked first.
   */
  async function startAutoSyncWithSavedChoices() {
    try {
      const response = await fetch('/api/settings');
      const saved = response.ok ? await response.json() : {};
      setAutoSyncPolicy({
        minutes: normalizeSyncMinutes(saved.git_auto_sync_minutes ?? DEFAULT_SYNC_MINUTES),
        // Off unless it was turned on: connecting a repository is not the same as agreeing to publish every note.
        upload: saved.git_auto_upload === true,
      });
    } catch {
      // offline: the defaults apply
    }
    startAutoSync({ onResult: handleAutoPullResult });
  }

  // Whether this window is the computer that keeps the notes (the app, or a browser on it) rather than a phone
  // opening them over Wi-Fi: the notes folder and GitHub can only be set up from the computer.
  const onThisComputer = typeof window !== 'undefined'
    && (/Electron\//.test(navigator.userAgent) || ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname));

  function handleAutoPullResult(result) {
    if (!result) return;
    const event = backgroundEvent(result, autoPullState);
    if (event) {
      const text = $localizedText.app.notifications[event.kind];
      // A click on the notification shows what it is about: the board with the notes that arrived.
      const action = event.kind === 'notes-pulled' ? 'board' : '';
      menuBridge?.notify?.(text.title, typeof text.body === 'function' ? text.body(event.count) : text.body, action);
    }
    if (result.reviewBlocked) {
      syncBlockedByReview.set(result.reviewBlocked);
      void refreshAgentReview();
      return;
    }
    if (result.ok === false) {
      // A background round that failed: the sidebar row says so. No window over the text being written.
      autoPullState = { conflicts: false, received: 0, error: { reason: result.reason || '', code: result.code || '', detail: result.detail || '' } };
      return;
    }
    syncBlockedByReview.set([]);
    autoPullState = { conflicts: Boolean(result.conflicts), received: result.received || 0, error: null };
    void refreshConflicts();
    if (result.received > 0) {
      void loadHomeRecentNotes();
      announceNotesPulled();
    }
  }

  const VIEW_LOADERS = {
    searchResults: () => import('./components/SearchResults.svelte'),
    notePage: () => import('./components/NotePage.svelte'),
    settings: () => import('./components/Settings.svelte'),
    cloudSettings: () => import('./components/CloudSettings.svelte'),
    help: () => import('./components/HelpView.svelte'),
    tasks: () => import('./components/TasksView.svelte'),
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
    'notePage', 'tasks', 'inbox', 'shared', 'trash', 'properties', 'favorites', 'attachments', 'map',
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
    if (!key || localMode) return;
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
    if (localMode || idlePrefetchScheduled || typeof window === 'undefined') return;
    if (typeof navigator !== 'undefined' && (navigator.onLine === false || navigator.connection?.saveData)) return;
    idlePrefetchScheduled = true;
    const run = () => {
      for (const key of ['notePage', 'tasks', 'inbox', 'shared', 'cloudSettings', 'searchResults']) {
        prefetchView(key);
      }
    };
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(run, { timeout: 2500 });
    } else {
      setTimeout(run, 1200);
    }
  }

  $: activeViewKey = activeSearchQuery
    ? 'searchResults'
    : unavailableRoute
      ? null
      : noteRouteParam(routePath) !== null
        ? 'notePage'
        : routePath === '/settings'
          ? (localMode ? 'settings' : 'cloudSettings')
          : routePath === '/help'
            ? 'help'
            : routePath === '/tasks'
              ? 'tasks'
              : routePath === '/inbox'
                ? 'inbox'
                : (routePath === '/shared' || routePath.startsWith('/shared/'))
                  ? 'shared'
                  : routePath === '/trash'
                    ? 'trash'
                    : routePath === '/templates'
                      ? 'templates'
                      : routePath === '/properties'
                        ? 'properties'
                        : routePath === '/favorites'
                          ? 'favorites'
                          : routePath === '/attachments'
                            ? 'attachments'
                            : routePath === '/map'
                              ? 'map'
                              : null;

  $: if (activeViewKey) ensureView(activeViewKey);

  let bootCurtainActive = embedded;
  let bootRouteReady = false;
  let bootSidebarReady = !caps.tree || localMode;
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
        : true) && (localMode || !caps.tree || bootSidebarReady);
  $: if (bootCurtainActive && initialReady) {
    bootCurtainActive = false;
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
    void loadHomeRecentNotes();
    if (caps.tags && routePath === '/') void loadHomeTags();
    // Everything below is a Local-product surface: each starts only with its capability (or in
    // Local mode), so a Cloud startup loads nothing but the list, routing, locale/theme and
    // responsive state — no menu-recent fetch, Git/conflict refresh, server preference sync,
    // SSE, template settings, agent review, auto-sync or local drop/shell handlers.
    if (localMode) void loadMenuRecentNotes();
    if (caps.git) void refreshConflicts();
    // Files changed outside Monos (an agent in the terminal): the board and the tree follow; the open note
    // reads its file again by itself (lib/notes-events.js).
    if (terminalEnabled) void refreshAgentReview();
    // A note path clicked in the terminal opens the note.
    if (terminalEnabled) {
      stopNoteLinks = noteLinkRequest.subscribe((request) => {
        if (!request?.path) return;
        noteLinkRequest.set(null);
        handleNavigate({ detail: { path: request.path, name: request.path.split('/').pop(), isDir: false } });
      });
    }
    if (localMode) {
      stopNoteChanges = listenForNoteChanges({
        onReview: () => { void refreshAgentReview(); },
        onFiles: () => {
          void loadHomeRecentNotes();
          void sidebarComponent?.loadTree?.();
          if (caps.git) void refreshConflicts();
        },
      });
    } else {
      void refreshCloudNotifications();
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
          void loadHomeRecentNotes({ queueIfBusy: true });
          void sidebarComponent?.loadTree?.();
        },
      });
    }
    stopUserCss = userCss.subscribe((css) => {
      applyUserCss(css);
    });
    stopMenuCommands = menuEnabled ? (menuBridge?.onCommand?.(runMenuCommand) || (() => {})) : (() => {});
    stopDesktopMenuCommands = desktopCloudBridge ? (desktopCloudBridge.onMenuCommand?.(runMenuCommand) || (() => {})) : (() => {});
    if (caps.settings) void applyShellSettings();
    if (caps.templates) void loadTemplateSettings();
    // Pull on launch and every few minutes. Uploads stay manual; a stale device
    // is the main source of conflicts on a second machine.
    // Whether a repository is connected comes from refreshConflicts() above, which reads the git status.
    if (caps.git) {
      setBusyCheck(() => {
        const state = get(editorState);
        return Boolean(state?.saving || state?.dirty);
      });
      // Git belongs to the computer that holds the vault. A phone may read and edit notes, but it
      // must not make the desktop commit, pull or push on its behalf.
      if (onThisComputer) void startAutoSyncWithSavedChoices();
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
        $noteView = 'board';
        enterDashboardFromNote();
      }
      if (routePath !== '/') clearSearch();
    };
    window.addEventListener('popstate', handlePopState);
    const systemThemeQuery = window.matchMedia?.('(prefers-color-scheme: dark)');
    const handleSystemThemeChange = () => { systemThemeSignal += 1; };
    systemThemeQuery?.addEventListener?.('change', handleSystemThemeChange);
    systemThemeQuery?.addListener?.(handleSystemThemeChange);
    return () => {
      if (bootCurtainTimer) {
        clearTimeout(bootCurtainTimer);
        bootCurtainTimer = null;
      }
      window.removeEventListener('popstate', handlePopState);
      systemThemeQuery?.removeEventListener?.('change', handleSystemThemeChange);
      systemThemeQuery?.removeListener?.(handleSystemThemeChange);
    };
  });

  $: if (caps.search && $searchUrlReady && isDashboardRoute) syncSearchUrl($searchQuery);

  // keepalive: the last choice before the window closes still gets there.
  function sendPreferences(payload) {
    if (!localMode) {
      return vault.adapter.cloudPut('/api/cloud/preferences', payload, { keepalive: true });
    }
    return fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true,
    });
  }

  async function applyShellSettings() {
    const settings = await loadShellSettings(themes);
    // The ordinary preferences come from the server's copy: the packaged app opens on a new port every launch, and
    // the browser's localStorage belongs to the origin. Offline there is nothing to take, and nothing is synced.
    if (settings) startPreferenceSync(settings.all, sendPreferences);
    if (settings?.theme) $activeTheme = settings.theme;
    if (settings?.themeMode) $themeMode = settings.themeMode;
    if (!localMode && settings?.locale && isSupportedLocale(settings.locale) && get(locale) !== settings.locale) {
      locale.set(settings.locale);
    }
    if (!localMode && caps.settings) {
      try {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (tz && settings?.all?.timeZone !== tz) void sendPreferences({ timeZone: tz });
      } catch { /* ignore */ }
    }
    applyTheme($activeTheme, isDarkMode);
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
    createNoteInitialCategory = event?.detail?.category || '';
    showCreateNoteModal = true;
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
    homeRecentNotes.update((current) => (current.some((note) => gone(note.path)) ? current.filter((note) => !gone(note.path)) : current));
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
    const resolved = data && !data.id && !localMode && data.path
      ? { ...data, id: vault.adapter.resolveNoteId?.(data.path) }
      : data;
    const ref = toNavRef(resolved ? { ...resolved, name: resolved.name || fallbackTitle } : null, localMode);
    if (!ref) return;
    handleNavigate({ detail: ref });
  }

  async function handleNoteCreated(data, title) {
    if (data?.path) focusNoteBody.set(data.path);
    if (isMobile) setSidebarOpen(false);
    await Promise.all([
      sidebarComponent ? sidebarComponent.loadTree() : Promise.resolve(),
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

  async function maybeFillBoardViewport() {
    if ($noteView !== 'board' || !homeRecentHasMore || homeRecentLoading) return;
    await tick();
    const container = document.querySelector('[data-board-scroll]');
    if (container && container.scrollHeight - container.clientHeight < 640) {
      void loadHomeRecentNotes({ append: true });
    }
  }

  function openRecentNote(note) {
    const ref = toNavRef(note, localMode);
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
  $: if ((localMode || caps.pins) && $pinsKnown) syncBoardPins($pinnedNotes, $homeRecentNotes);

  function promoteRecentNote(note) {
    // Identity keyed by the ref id; a Local path-only event (quick note)
    // becomes a path-identified ref, and a Cloud path-only event is refused.
    const ref = toNavRef(note, localMode);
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
        importStatus = localMode
          ? $localizedText.settings.importComplete(data)
          : $localizedText.cloud.settings.importDone(Number(data?.imported ?? 0));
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

  async function showDashboard({ refreshTree = false, replace = false, closeSidebar = true, skipFlush = false } = {}) {
    const leave = canLeaveNote({ skipFlush });
    if (leave !== true && !(await leave)) return;
    const wasDashboard = isDashboardRoute;
    const shouldRestoreBoardScroll = !wasDashboard && !refreshTree;
    $noteView = 'board';
    // The tree stays where the user left it on a wide screen; only the narrow menu closes here.
    if (closeSidebar && isMobile) setSidebarOpen(false);
    setRoutePath('/');
    navigate('/', { replace });
    clearSearch();
    if (shouldRestoreBoardScroll) {
      enterDashboardFromNote();
    } else {
      void loadHomeRecentNotes({ queueIfBusy: true });
    }
    if (refreshTree && sidebarComponent) sidebarComponent.loadTree();
  }
  function goHome() { void showDashboard({ closeSidebar: false }); }
  async function openSettings() {
    const leave = canLeaveNote();
    if (leave !== true && !(await leave)) return;
    if (isDashboardRoute) rememberBoardScrollPosition();
    setRoutePath('/settings');
    clearSearch();
    navigate('/settings');
  }
  // From the first-run screen: Settings, opened at the part that does what the person chose.
  function openSettingsAt(section) {
    settingsSection.set(section);
    openSettings();
  }
  async function openHelp(topic = '') {
    // The address of a topic, when one is asked for; as an event handler it gets the event, not a topic.
    const wanted = typeof topic === 'string' ? topic : '';
    const leave = canLeaveNote();
    if (leave !== true && !(await leave)) return;
    if (isDashboardRoute) rememberBoardScrollPosition();
    setRoutePath('/help');
    clearSearch();
    navigate(wanted ? `/help?topic=${wanted}` : '/help');
  }
  async function openTrash() {
    const leave = canLeaveNote();
    if (leave !== true && !(await leave)) return;
    if (isDashboardRoute) rememberBoardScrollPosition();
    setRoutePath('/trash');
    clearSearch();
    navigate('/trash');
  }
  async function openTasks() {
    const leave = canLeaveNote();
    if (leave !== true && !(await leave)) return;
    if (isDashboardRoute) rememberBoardScrollPosition();
    setRoutePath('/tasks');
    clearSearch();
    navigate('/tasks');
  }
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
    if (localMode || typeof window === 'undefined') return;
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

  async function openInbox() {
    const leave = canLeaveNote();
    if (leave !== true && !(await leave)) return;
    if (isDashboardRoute) rememberBoardScrollPosition();
    setRoutePath('/inbox');
    clearSearch();
    navigate('/inbox');
  }

  async function openShared(event = null) {
    const leave = canLeaveNote();
    if (leave !== true && !(await leave)) return;
    if (isDashboardRoute) rememberBoardScrollPosition();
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
    setRoutePath(target.split('?')[0]);
    clearSearch();
    navigate(target);
  }
  function handleTabSelect(event) {
    const tab = event.detail;
    if (!tab) return;
    handleNavigate({ detail: localMode ? { path: tab.path, name: tab.title, isDir: false } : { id: tab.id, path: tab.path, name: tab.title, isDir: false } });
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
  async function openTemplatesManager() {
    const leave = canLeaveNote();
    if (leave !== true && !(await leave)) return;
    if (isDashboardRoute) rememberBoardScrollPosition();
    setRoutePath('/templates');
    clearSearch();
    navigate('/templates');
  }

  async function openPropertiesView() {
    const leave = canLeaveNote();
    if (leave !== true && !(await leave)) return;
    if (isDashboardRoute) rememberBoardScrollPosition();
    setRoutePath('/properties');
    clearSearch();
    navigate('/properties');
  }

  async function openFavorites() {
    const leave = canLeaveNote();
    if (leave !== true && !(await leave)) return;
    if (isDashboardRoute) rememberBoardScrollPosition();
    setRoutePath('/favorites');
    clearSearch();
    navigate('/favorites');
  }

  async function openAttachments() {
    const leave = canLeaveNote();
    if (leave !== true && !(await leave)) return;
    if (isDashboardRoute) rememberBoardScrollPosition();
    setRoutePath('/attachments');
    clearSearch();
    navigate('/attachments');
  }

  // The map of notes; `focus` is a note to centre on ("Show on the map" in a note's Related panel).
  async function openMap(focus = '') {
    const leave = canLeaveNote();
    if (leave !== true && !(await leave)) return;
    if (isDashboardRoute) rememberBoardScrollPosition();
    setRoutePath('/map');
    clearSearch();
    navigate(focus ? `/map?focus=${encodeURIComponent(focus)}` : '/map');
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

  function applySidebarWidth(width) {
    setSidebarWidth(width);
    saveSidebarWidth($sidebarWidth);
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
      const id = !localMode ? vault.adapter?.resolveNoteId?.(detail) : null;
      return id ? { id, path: detail, isDir: false } : { path: detail, isDir: false };
    }
    if (!localMode && !detail.id && detail.path) {
      const id = vault.adapter?.resolveNoteId?.(detail.path);
      if (id) return { ...detail, id };
    }
    return detail;
  }

  function handleNavigate(event) {
    // Navigation carries the whole ref: noteRoute reads its identity. A legacy
    // path-only event stays compatible in Local; in Cloud it carries no
    // identity and fails closed before any transport unless a UUID was
    // registered for that display path.
    const ref = toNavRef(resolveNavDetail(event?.detail), localMode);
    if (!ref) return;
    let nextPath;
    try {
      nextPath = noteRoute(ref);
    } catch (err) {
      // note_ref_required: a ref without an identity never becomes a route.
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
    // The note just opened: the menu's «Недавние заметки» follows (Local shell only).
    if (localMode) void loadMenuRecentNotes();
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
    const nextPath = noteRoute(localMode ? note.path : note);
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
    if (!localMode) invalidateViewCache();
    if (caps.git) {
      // The note's own sync line: unsent at once, confirmed by the status a moment later.
      if (detail.path) markUnsent(detail.path);
      // Записанная заметка меняет ответ git: сколько правок ещё не ушло.
      void refreshGitState();
      scheduleSyncRefresh();
    }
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
    if (event.detail === 'openTerminal' && terminalEnabled) toggleTerminal();
    if (event.detail === 'launchAgent' && terminalEnabled) launchAgent();
    if (event.detail === 'openSavedSearches') openSavedSearchPanel();
    if (event.detail === 'openProperties') openPropertiesView();
    if (event.detail === 'openMap') openMap();
    if (event.detail === 'openAttachments') openAttachments();
    if (event.detail === 'openFavorites') openFavorites();
    // Синхронизация из палитры и по ⌘⇧S идёт тем же путём, что и строка в боковой панели:
    // она знает про незаписанную заметку и про правки агента, ждущие проверки.
    if (event.detail === 'syncNow') sidebarComponent?.startSync?.();
    if (event.detail === 'toggleTheme') $themeMode = isDarkMode ? 'light' : 'dark';
    // Шесть палитр листаются по кругу: настройку вида не нужно открывать, чтобы сменить цвета.
    if (event.detail === 'cycleTheme') $activeTheme = nextThemeName($activeTheme);
    if (event.detail === 'shortcuts') { helpRequest += 1; openHelp('settings/shortcuts'); }
    if (event.detail === 'revealFolder') window.monosMenu?.reveal?.('notes');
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
    on:dragover={localMode ? handleDragOver : noop}
    on:drop={localMode ? handleDrop : noop}
  >
    {#if !embedded}
      <TitleBar title={windowTitle} />
    {/if}
    {#if bootCurtainActive}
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

    <div class="flex flex-1 overflow-hidden relative {!localMode ? 'lg:bg-[var(--monos-substrate-bg)]' : ''}" class:invisible={bootCurtainActive}>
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
          on:openSettings={openSettings}
          on:openTrash={openTrash}
          on:openTerminal={openTerminalFromShell}
          on:openTags={openTagPanel}
          on:openProperties={openPropertiesView}
          on:openMap={() => openMap()}
          on:openAttachments={openAttachments}
          on:openFavorites={openFavorites}
          on:openSavedSearches={openSavedSearchPanel}
          on:openTemplatesManager={openTemplatesManager}
          on:openTasks={openTasks}
          on:openInbox={openInbox}
          on:openShared={openShared}
          on:openFolderShare={openFolderShareModal}
          on:openQuickSwitcher={() => openCommandPalette('notes')}
          on:toggleSidebar={toggleSidebar}
          on:openCreateNote={openNewNoteFlow}
          on:goHome={goHome}
          on:quickNoteSaved={(e) => { savedQuickNote = e.detail; promoteRecentNote(e.detail); if (isMobile) setSidebarOpen(false); }}
          on:quickNoteIssue={(e) => { quickNoteIssue = e.detail; if (isMobile) setSidebarOpen(false); }}
          on:syncError={(e) => { syncError = e.detail; if (isMobile) setSidebarOpen(false); }}
          on:syncOk={() => { autoPullState = { ...autoPullState, error: null }; }}
          mobile={isMobile}
          autoPullState={autoPullState}
          gitConfigured={$gitConnected}
          {currentPlace}
          {settingsOpen}
          showAccountMenu={sidebarShowsAccountMenu}
          isDark={isDarkMode}
          isDashboard={isDashboardRoute}
        />
        {#if !isMobile && $sidebarOpen}
          {#if localMode}
            <span class="pointer-events-none absolute inset-y-0 right-0 z-10 w-px bg-[var(--monos-hairline)]"></span>
          {/if}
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
      <div class="flex min-w-0 flex-1 flex-col overflow-hidden {!localMode ? ($sidebarOpen ? 'lg:py-2 lg:pr-2 lg:pl-0' : 'lg:p-2') : ''}">
      <div class="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-primary)] {!localMode ? 'lg:rounded-ui lg:border lg:border-[var(--monos-hairline)] lg:[box-shadow:var(--monos-sheet-shadow)]' : ''}" data-testid={!localMode ? 'cloud-inset-sheet' : undefined}>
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
          onOpenQuickSearch={!isDashboardRoute && !localMode && caps.search ? () => openCommandPalette('notes') : null}
          sidebarOpen={$sidebarOpen}
          showCloudAccount={!sidebarShowsAccountMenu}
          newFolderInHeader={isDashboardRoute && isPhone && caps.tree && localMode}
          newNoteInHeader={isDashboardRoute && isPhone && caps.create && $homeRecentLoaded && $homeRecentNotes.length === 0}
          on:newFolder={() => sidebarComponent?.openNewFolder?.()}
          on:newNote={openNewNoteFlow}
          on:saveSearch={openSavedSearchPanel}
          on:openSettings={openSettings}
          on:openInbox={openInbox}
        />
        {/if}
      <main id="main-content" tabindex="-1" class="flex flex-1 flex-col overflow-hidden relative outline-none" data-has-tabs={!activeSearchQuery && noteRouteParam(routePath) !== null && $openTabs.length >= 2 && !$menuState.focus ? 'true' : undefined}>
        {#if !activeSearchQuery && noteRouteParam(routePath) !== null && $openTabs.length >= 2 && !$menuState.focus}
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
                    const resolvedId = localMode
                      ? detail
                      : (routeId || vault.adapter.resolveNoteId?.(detail) || detail);
                    openTab({ id: resolvedId, path: detail });
                  } else {
                    openTab({
                      id: detail.id || (localMode ? detail.path : (routeId || vault.adapter.resolveNoteId?.(detail.path) || detail.path)),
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
          {#if localMode}
            {#if loadedViews.settings}
              <svelte:component this={loadedViews.settings} on:openAttachments={openAttachments} on:archivePickerOpened={rememberSettingsRoute} on:navigate={handleNavigate} on:notesImported={handleNotesImported} on:openHelp={openHelp} />
            {:else}
              <PageLoader />
            {/if}
          {:else}
            {#if loadedViews.cloudSettings}
              <svelte:component this={loadedViews.cloudSettings} on:notesImported={handleNotesImported} />
            {:else}
              <PageLoader />
            {/if}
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
              on:openNote={(event) => handleNavigate({ detail: localMode ? { path: event.detail.path, name: event.detail.name, isDir: false } : { id: event.detail.id, path: event.detail.path, name: event.detail.name, isDir: false } })}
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
          <div bind:this={boardScrollContainer} class="safe-bottom-scroll {$homeRecentNotes.length > 0 && isMobile && caps.create ? 'safe-bottom-scroll-fab' : ''} h-full overflow-y-auto px-4 py-4 sm:py-6 lg:px-12 lg:py-8" data-board-scroll on:scroll={handleBoardScroll}>
            <div class="mx-auto max-w-6xl">
              {#if $homeRecentNotes.length === 0}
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
                    on:createFolder={() => sidebarComponent?.openNewFolder?.()}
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
                  <FirstRunWelcome
                    mobile={isMobile}
                    thisComputer={onThisComputer}
                    terminal={terminalEnabled}
                    {importStatus}
                    {importError}
                    on:newNote={openNewNoteFlow}
                    on:importArchive={startArchiveImport}
                    on:chooseFolder={() => openSettingsAt('storage')}
                    on:connectSync={() => openSettingsAt('sync')}
                    on:openHelp={openHelp}
                  />
                {/if}
              {:else}
                <h1 class="sr-only">{$localizedText.app.board.homeHeading}</h1>
                <NoteBoard
                  notes={$homeRecentNotes}
                  mobile={isMobile}
                  showCreateCard={false}
                  on:createFolder={() => sidebarComponent?.openNewFolder?.()}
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
          {#if $homeRecentNotes.length > 0 && isMobile && caps.create}
            <div class="safe-fab-bottom pointer-events-none fixed inset-x-4 z-30 flex justify-end sm:hidden">
              <Button
                variant="primary"
                size="lg"
                type="button"
                data-testid="mobile-fab-new-note"
                class="monos-cta pointer-events-auto h-11 shrink-0 items-center gap-1.5 px-4 font-semibold normal-case tracking-normal shadow-lg"
                on:click={openNewNoteFlow}
              >
                <Plus size="16" strokeWidth="1.7" aria-hidden="true" />
                <span>{$localizedText.app.board.newNoteShort}</span>
              </Button>
            </div>
          {/if}
        {:else}
          <NotFound on:home={goHome} />
        {/if}
        {/if}
        {/if}
      </main>
      <!-- The agent terminal docks under the content, in the same column as the note: the notes, the agent and its
           edits in one window. Desktop app only (see lib/terminal.js). -->
      {#if terminalEnabled && terminalWanted}
        <!-- Loaded only when the terminal is first asked for: xterm is a large module, and most launches never open it. -->
        {#await import('./components/TerminalPanel.svelte') then terminalModule}
          <svelte:component this={terminalModule.default} />
        {:catch err}
          {(() => { terminalWanted = false; if (!(isChunkLoadError(err) && tryChunkReloadOnce())) showNotice($localizedText.cloud.errors.network); return ''; })()}
        {/await}
      {/if}
      </div>
      </div>
    </div>
  </div>

  {#if showCreateNoteModal}
    {#await import('./components/CreateNoteModal.svelte') then createNoteModule}
      <svelte:component
        this={createNoteModule.default}
        open={showCreateNoteModal}
        category={createNoteInitialCategory}
        onClose={() => showCreateNoteModal = false}
        onCreated={handleNoteCreated}
        onPickTemplate={handlePickTemplate}
      />
    {:catch err}
      {(() => { showCreateNoteModal = false; if (!(isChunkLoadError(err) && tryChunkReloadOnce())) showNotice($localizedText.cloud.errors.network); return ''; })()}
    {/await}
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

  {#if quickNoteIssue}
    {#await import('./components/InfoModal.svelte') then infoModule}
      <svelte:component
        this={infoModule.default}
        title={$localizedText.sidebar.modals.quickNoteNotCreated}
        message={quickNoteIssue}
        primaryLabel={$localizedText.sidebar.modals.understood}
        on:close={() => quickNoteIssue = ''}
        on:primary={() => quickNoteIssue = ''}
      />
    {:catch}
      {(() => { quickNoteIssue = ''; return ''; })()}
    {/await}
  {/if}

  {#if syncError}
    {#await import('./components/InfoModal.svelte') then infoModule}
      <svelte:component
        this={infoModule.default}
        title={$localizedText.sidebar.errors.syncFailed}
        message={syncError}
        primaryLabel={$localizedText.sidebar.modals.understood}
        on:close={() => syncError = ''}
        on:primary={() => syncError = ''}
      />
    {:catch}
      {(() => { syncError = ''; return ''; })()}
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

{#if $agentReviewOpen && localMode}
  <!-- Local only: the review reads Local agent state. The mode gate (not the bridge
       gate) keeps the Local browser flow, where NoteFooter opens the review without
       a terminal bridge, while Cloud never mounts it even if a bridge object exists. -->
  <AgentReviewModal
    on:close={() => agentReviewOpen.set(false)}
    on:open={(event) => { agentReviewOpen.set(false); handleNavigate({ detail: { path: event.detail, name: event.detail.split('/').pop(), isDir: false } }); }}
  />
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
