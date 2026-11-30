<script>
  import { onDestroy, onMount, tick } from 'svelte';
import { get } from 'svelte/store';
  import { Router, Route, navigate } from 'svelte-routing';
  import { ChevronRight } from 'lucide-svelte';
  import { Button } from '@monos/ui';
  import Sidebar from './components/Sidebar.svelte';
  import Header from './components/Header.svelte';
  import NoteBoard from './components/NoteBoard.svelte';
  import NotePage from './components/NotePage.svelte';
  import Settings from './components/Settings.svelte';
  import SavedSearchesPanel from './components/SavedSearchesPanel.svelte';
  import TagPanel from './components/TagPanel.svelte';
  import TrashView from './components/TrashView.svelte';
  import SearchResults from './components/SearchResults.svelte';
  import CommandPalette from './components/CommandPalette.svelte';
  import ModalShell from './components/ModalShell.svelte';
  import CreateNoteModal from './components/CreateNoteModal.svelte';
  import ContinueWorkModal from './components/ContinueWorkModal.svelte';
  import InfoModal from './components/InfoModal.svelte';
  import QuickNoteSavedModal from './components/QuickNoteSavedModal.svelte';
  import TooltipIconButton from './components/TooltipIconButton.svelte';
  import { themes, nextThemeName } from './lib/themes.js';
  import { refreshGitState } from './lib/git-state.js';
  import { pathTail } from './lib/folder-path.js';
  import { fontOptions, fontSizeOptions, lineHeightOptions, contentWidthOptions, editorFontSizeOptions } from './lib/fonts.js';
  import { applyTheme, applyTypographyVars, detectDarkMode, normalizeNotePath } from './lib/app-shell.js';
  import { noteRoute } from './lib/note-url.js';
  import { documentTitle } from './lib/document-title.js';
  import TitleBar from './components/TitleBar.svelte';
  import { startPreferenceSync, flushPreferences } from './lib/stores/persisted.js';
  import { localizedText, locale } from './lib/strings.js';
  import { activeTheme, themeMode, fontFamily, fontSize, lineHeight, contentWidth, editorFontSize, noteView, searchQuery, searchResults, isSearching, editorState, noteSaveSignal, editorViewCommand, editorAction, menuState, updateMenuState } from './stores.js';
  import { pinnedNotes, pinsKnown } from './lib/sidebar-pinned.js';
  import { homeRecentNotes, homeRecentHasMore, homeRecentLoading, homeRecentError, loadHomeRecentNotes } from './lib/dashboard.js';
import { pickAndImport } from './lib/backup.js';
import { focusNoteBody, settingsSection } from './stores.js';
import { DEFAULT_SYNC_MINUTES, backgroundEvent, normalizeSyncMinutes, setAutoSyncPolicy, setBusyCheck, startAutoSync, stopAutoSync } from './lib/git-sync.js';
  import { sidebarOpen, sidebarWidth, isResizingSidebar, toggleSidebar, setSidebarOpen, setSidebarWidth, saveSidebarWidth, clampSidebarWidth, defaultSidebarWidth, SIDEBAR_CONSTANTS } from './lib/sidebar.js';
  import { commandPaletteOpen, commandPaletteMode, openCommandPalette, closeCommandPalette } from './lib/command-palette.js';
  import { urlSearchQuery, searchUrlReady, restoredInitialUrlSearch, searchParamFromUrl, syncSearchUrl } from './lib/search-query.js';
  import { loadShellSettings } from './lib/shell-settings.js';
  import { runSearch } from './lib/search-results.js';
  import { createNoteRequest, renameItemRequest } from './lib/sidebar-api.js';
  import { announceNoteLinksUpdated, announceNotesPulled, flushOpenNote, NOTE_LINKS_UPDATED_EVENT } from './lib/note-refresh.js';
  import { loadTemplateSettings } from './lib/template-library.js';
  import { dismissTrashedNotice, trashedNotice, undoTrash, UNDO_TRASH_MS } from './lib/trash-undo.js';
  import { gitConnected, markUnsent, refreshConflicts, scheduleSyncRefresh } from './lib/git-conflicts.js';
  import FirstRunWelcome from './components/FirstRunWelcome.svelte';
  import NotFound from './components/NotFound.svelte';
  import { agentRequest, launchAgent, noteLinkRequest, terminalBridge, terminalOpen, toggleTerminal } from './lib/terminal.js';
  import { listenForNoteChanges } from './lib/notes-events.js';
  import { agentReviewOpen, refreshAgentReview, syncBlockedByReview } from './lib/agent-review.js';
  import AgentReviewModal from './components/AgentReviewModal.svelte';

  // An address the app does not know is shown as such (the Not found page), not silently swapped for another page.
  const initialRoutePath = typeof window !== 'undefined' ? window.location.pathname : '/';

  let tagPanelOpen = false;
  let savedSearchPanelOpen = false;
  let isDarkMode = false;
  let isMobile = typeof window !== 'undefined' ? window.innerWidth < 1024 : false;
  // A phone hides the board's own create button, so the header carries it; from the tablet width up the bar has room and
  // two buttons for one action would read as two different actions.
  let isPhone = typeof window !== 'undefined' ? window.innerWidth < 640 : false;
  let headerComponent;
  // Where the notes live, said on the board: the one thing a careful person wants to know before trusting an app with
  // their files. The route answers to this computer only, so a phone shows no line rather than a wrong one.
  let notesFolderPath = '';
  async function loadNotesFolderPath() {
    if (typeof window === 'undefined' || !window.monosMenu) return;
    try {
      const response = await fetch('/api/storage');
      if (!response.ok) return;
      const data = await response.json();
      const folder = String(data?.folder || data?.target || '');
      const home = folder.replace(/^\/Users\/[^/]+/, '~');
      notesFolderPath = home || folder;
    } catch {
      notesFolderPath = '';
    }
  }
  let sidebarComponent;
  // Подсказка в углу: она говорит, что произошло, и молчит через несколько секунд.
  let notice = '';
  let noticeTimer;

  function showNotice(text) {
    notice = text;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { notice = ''; }, 4000);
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
    window.addEventListener('pagehide', flushPreferences);
    return () => window.removeEventListener('pagehide', flushPreferences);
  });
  onMount(() => window.addEventListener(NOTE_LINKS_UPDATED_EVENT, showLinksNotice));
  onMount(() => { void loadNotesFolderPath(); });
  onDestroy(() => window.removeEventListener(NOTE_LINKS_UPDATED_EVENT, showLinksNotice));
  let systemThemeSignal = 0;
  let routePath = initialRoutePath;
  $: isDashboardRoute = routePath === '/';
  $: isNoteOpen = routePath.startsWith('/notes/');
  $: showHeaderBack = !isDashboardRoute;
  // Which place behind the sidebar's Library row the open screen is, and whether it is the settings screen. The foot
  // marks both: without a mark the row looked the same on the board and inside the trash, and the place one had just
  // opened could not be found again.
  const placeByRoute = {
    '/map': 'openMap',
    '/favorites': 'openFavorites',
    '/attachments': 'openAttachments',
    '/properties': 'openProperties',
    '/templates': 'openTemplatesManager',
    '/trash': 'openTrash',
  };
  $: currentPlace = placeByRoute[routePath]
    || (tagPanelOpen ? 'openTags' : savedSearchPanelOpen ? 'openSavedSearches' : '');
  $: settingsOpen = routePath === '/settings';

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
  if ($urlSearchQuery) $searchQuery = $urlSearchQuery;

  // Once asked for the terminal stays mounted, so hiding it keeps the shells running.
  let terminalWanted = false;
  $: if ($terminalOpen || $agentRequest) terminalWanted = true;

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
  // An emptied search field ends the search. The query from the URL only seeds the
  // field on first load (below); falling back to it here kept old results on screen.
  $: activeSearchQuery = isDashboardRoute ? $searchQuery.trim() : '';
  $: if (!$searchUrlReady && isDashboardRoute && $urlSearchQuery && !$restoredInitialUrlSearch) {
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
      || pathname === '/help'
      || pathname.startsWith('/notes/');
  }

  function setRoutePath(pathname) {
    routePath = pathname;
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

  function handleKeydown(e) {
    // Escape closes the narrow-window menu, unless the palette or a dialog already used it.
    if (e.key === 'Escape' && isMobile && $sidebarOpen && !e.defaultPrevented) {
      setSidebarOpen(false);
      return;
    }
    const key = e.key.toLowerCase();
    const target = e.target;
    const isTypingTarget = target
      && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);

    if ((e.metaKey || e.ctrlKey) && key === 'k') {
      e.preventDefault();
      openCommandPalette('commands');
      return;
    }
    // The terminal, as in code editors: ⌘J, or Ctrl+` (the key above Tab). Desktop app only.
    if (terminalBridge && (((e.metaKey || e.ctrlKey) && key === 'j') || (e.ctrlKey && (e.key === '`' || e.code === 'Backquote')))) {
      e.preventDefault();
      toggleTerminal();
      return;
    }
    // Help: ⌘/ is the desktop menu's accelerator; in a browser (no menu) the page answers the same key.
    if ((e.metaKey || e.ctrlKey) && key === '/' && !e.altKey) {
      e.preventDefault();
      openHelp();
      return;
    }
    // «?» — шпаргалка клавиш, как в редакторах: тот, кто ищет клавиши, не должен читать всю справку.
    if (e.key === '?' && !isTypingTarget && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      helpRequest += 1;
      openHelp('settings/shortcuts');
      return;
    }
    if ((e.metaKey || e.ctrlKey) && key === 'o') {
      e.preventDefault();
      openCommandPalette('notes');
      return;
    }
    // In text ⌘B is bold; the sidebar toggles only when the caret is not in a field or the note.
    if ((e.metaKey || e.ctrlKey) && key === 'b' && !isTypingTarget) {
      e.preventDefault();
      toggleSidebar();
      return;
    }
    // ⌘⇧S — синхронизация: коммит, затем получить и отправить. Рядом с ⌘S, потому что это
    // то же «сохранить», только для всего хранилища и в обе стороны.
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && key === 's' && !e.altKey) {
      e.preventDefault();
      sidebarComponent?.startSync?.();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && key === 'n' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      openNewNoteFlow();
      return;
    }
    if (isDashboardRoute && (((e.metaKey || e.ctrlKey) && e.shiftKey && key === 'f') || (!isTypingTarget && key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey))) {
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
    const fullScreenKey = e.metaKey && e.ctrlKey;
    if ((e.metaKey || e.ctrlKey) && key === 'f' && !e.shiftKey && !fullScreenKey && !inTerminal && $menuState.hasNote) {
      e.preventDefault();
      editorAction.set('find');
    }
  }

  // The native menu bar of the desktop app: the shell sends a command, the page does the work.
  const menuBridge = typeof window !== 'undefined' ? window.monosMenu : null;
  // The menu speaks the interface language.
  $: menuBridge?.setLocale($locale);
  // The document speaks it too: a screen reader reads the page with the right voice.
  $: document.documentElement.lang = $locale;
  let windowTitle = '';
  // The tab names the page: "Trash — Monos", "CV — Monos" for a note.
  $: windowTitle = (documentTitle({ route: routePath, noteTitle: $menuState.noteTitle, texts: $localizedText }));
  $: document.title = windowTitle;
  // The menu also shows what the window shows: the checkmarks and the items that need a note.
  $: updateMenuState({ sidebar: $sidebarOpen, terminal: $terminalOpen });
  $: menuBridge?.setState($menuState);
  // The Help takes its topic from the address when it opens; asking for a topic while it is open
  // remounts it, so the topic is applied.
  let helpRequest = 0;

  function runMenuCommand(command, payload) {
    if (command === 'new-note') openNewNoteFlow();
    else if (command === 'open-note') openCommandPalette('notes');
    else if (command === 'palette') openCommandPalette('commands');
    else if (command === 'terminal') toggleTerminal();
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
   */
  async function loadMenuRecentNotes() {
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
  let stopNoteLinks = () => {};
  let stopMenuCommands = () => {};
  onDestroy(() => {
    stopAutoSync();
    stopNoteChanges();
    stopNoteLinks();
    stopMenuCommands();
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

  onMount(() => {
    setSidebarOpen(true);
    updateMobileState();
    setRoutePath(window.location.pathname);
    if (routePath === '/') $noteView = 'board';
    // A link to a note opens that note, also in a fresh window or from another device, where the
    // remembered view is still the board.
    if (routePath.startsWith('/notes/')) $noteView = 'list';
    void loadHomeRecentNotes();
    void loadMenuRecentNotes();
    void refreshConflicts();
    // Files changed outside Monos (an agent in the terminal): the board and the tree follow; the open note
    // reads its file again by itself (lib/notes-events.js).
    if (terminalBridge) void refreshAgentReview();
    // A note path clicked in the terminal opens the note.
    stopNoteLinks = noteLinkRequest.subscribe((request) => {
      if (!request?.path) return;
      noteLinkRequest.set(null);
      handleNavigate({ detail: { path: request.path, name: request.path.split('/').pop(), isDir: false } });
    });
    stopNoteChanges = listenForNoteChanges({
      onReview: () => { void refreshAgentReview(); },
      onFiles: () => {
        void loadHomeRecentNotes();
        void sidebarComponent?.loadTree?.();
        void refreshConflicts();
      },
    });
    stopMenuCommands = menuBridge?.onCommand?.(runMenuCommand) || (() => {});
    void applyShellSettings();
    void loadTemplateSettings();
    // Pull on launch and every few minutes. Uploads stay manual; a stale device
    // is the main source of conflicts on a second machine.
    // Whether a repository is connected comes from refreshConflicts() above, which reads the git status.
    setBusyCheck(() => {
      const state = get(editorState);
      return Boolean(state?.saving || state?.dirty);
    });
    void startAutoSyncWithSavedChoices();
    restoreSearchFromUrl();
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
      window.removeEventListener('popstate', handlePopState);
      systemThemeQuery?.removeEventListener?.('change', handleSystemThemeChange);
      systemThemeQuery?.removeListener?.(handleSystemThemeChange);
    };
  });

  $: if ($searchUrlReady && isDashboardRoute) syncSearchUrl($searchQuery);

  // keepalive: the last choice before the window closes still gets there.
  function sendPreferences(payload) {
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
    applyTheme($activeTheme, isDarkMode);
  }

  function clearSearch() {
    urlSearchQuery.set('');
    $searchQuery = '';
    $searchResults = [];
    $isSearching = false;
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
      if (sidebarComponent) await sidebarComponent.loadTree();
      void loadHomeRecentNotes();
      if (restored.length === 1) openCreatedNote(restored[0], restored[0].name);
    } catch (error) {
      console.error('Failed to restore the note:', error);
      undoTrashError = $localizedText.app.trashUndoFailed;
    }
  }

  function openCreatedNote(data, fallbackTitle) {
    if (!data?.path) return;
    handleNavigate({
      detail: {
        path: data.path,
        name: data.name || fallbackTitle,
        isDir: false,
      },
    });
  }

  async function handleNoteCreated(data, title) {
    if (data?.path) focusNoteBody.set(data.path);
    if (isMobile) setSidebarOpen(false);
    if (sidebarComponent) await sidebarComponent.loadTree();
    await loadHomeRecentNotes();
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
    if (!note?.path) return;
    continueWorkOpen = false;
    $noteView = 'list';
    handleNavigate({
      detail: {
        path: note.path,
        name: note.name || note.path.split('/').pop(),
        isDir: false,
      },
    });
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
  $: if ($pinsKnown) syncBoardPins($pinnedNotes, $homeRecentNotes);

  function promoteRecentNote(note) {
    if (!note?.path) return;
    homeRecentNotes.update((current) => {
      const hasNote = current.some((item) => item.path === note.path);
      return hasNote
        ? current.map((item) => item.path === note.path ? { ...item, ...note } : item)
        : [note, ...current];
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
        importStatus = $localizedText.settings.importComplete(data);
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


  function showDashboard({ refreshTree = false, replace = false, closeSidebar = true } = {}) {
    const shouldRestoreBoardScroll = isNoteOpen && !refreshTree;
    $noteView = 'board';
    // The tree stays where the user left it on a wide screen; only the narrow menu closes here.
    if (closeSidebar && isMobile) setSidebarOpen(false);
    setRoutePath('/');
    navigate('/', { replace });
    clearSearch();
    if (shouldRestoreBoardScroll) {
      enterDashboardFromNote();
    } else {
      void loadHomeRecentNotes();
    }
    if (refreshTree && sidebarComponent) sidebarComponent.loadTree();
  }
  function goHome() { showDashboard({ closeSidebar: false }); }
  function openSettings() {
    setRoutePath('/settings');
    clearSearch();
    navigate('/settings');
  }
  // From the first-run screen: Settings, opened at the part that does what the person chose.
  function openSettingsAt(section) {
    settingsSection.set(section);
    openSettings();
  }
  function openHelp(topic = '') {
    // The address of a topic, when one is asked for; as an event handler it gets the event, not a topic.
    const wanted = typeof topic === 'string' ? topic : '';
    setRoutePath('/help');
    clearSearch();
    navigate(wanted ? `/help?topic=${wanted}` : '/help');
  }
  function openTrash() {
    setRoutePath('/trash');
    clearSearch();
    navigate('/trash');
  }
  function openTemplatesManager() {
    setRoutePath('/templates');
    clearSearch();
    navigate('/templates');
  }

  function openPropertiesView() {
    setRoutePath('/properties');
    clearSearch();
    navigate('/properties');
  }

  function openFavorites() {
    setRoutePath('/favorites');
    clearSearch();
    navigate('/favorites');
  }

  function openAttachments() {
    setRoutePath('/attachments');
    clearSearch();
    navigate('/attachments');
  }

  // The map of notes; `focus` is a note to centre on ("Show on the map" in a note's Related panel).
  function openMap(focus = '') {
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

  function handleNavigate(event) {
    if (isDashboardRoute) rememberBoardScrollPosition();
    $noteView = 'list';
    const nextPath = noteRoute(event.detail.path);
    setRoutePath(nextPath);
    navigate(nextPath);
    if (event.detail.path && sidebarComponent) sidebarComponent.setSelected(event.detail.path);
    if (isMobile && !event.detail.isDir) setSidebarOpen(false);
    clearSearch();
    // The note just opened: the menu's «Недавние заметки» follows.
    void loadMenuRecentNotes();
  }

  async function handleOpenQuickNote(event) {
    const { note, renameTo } = event.detail;
    savedQuickNote = null;
    let nextPath = note.path;
    if (renameTo && renameTo !== note.name) {
      try {
        await flushOpenNote();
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
    const nextPath = noteRoute(note.path);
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
    dashboardNeedsRefresh = true;
    // The note's own sync line: unsent at once, confirmed by the status a moment later.
    if (detail.path) markUnsent(detail.path);
    // Записанная заметка меняет ответ git: сколько правок ещё не ушло.
    void refreshGitState();
    scheduleSyncRefresh();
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
    if (event.detail === 'openTerminal') toggleTerminal();
    if (event.detail === 'launchAgent') launchAgent();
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

<Router>
  <div class="h-screen flex flex-col bg-[var(--bg-primary)] text-[var(--text-primary)] font-sans antialiased overflow-hidden"
    role="presentation"
    on:dragover={handleDragOver}
    on:drop={handleDrop}
  >
    <TitleBar title={windowTitle} />
    <!-- The first Tab stop: past the sidebar straight to the content. -->
    <a
      href="#main-content"
      class="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-[400] focus:rounded-ui focus:border focus:border-[var(--border-subtle)] focus:bg-[var(--bg-primary)] focus:px-3 focus:py-2 focus:text-sm focus:text-[var(--text-primary)]"
      on:click|preventDefault={() => document.getElementById('main-content')?.focus()}
    >{$localizedText.app.skipToContent}</a>

    <CommandPalette
      open={$commandPaletteOpen}
      mode={$commandPaletteMode}
      on:close={closeCommandPalette}
      on:command={handlePaletteCommand}
      on:openNote={(e) => handleNavigate({ detail: e.detail })}
    />

    {#if continueWorkOpen}
      <ContinueWorkModal
        open={continueWorkOpen}
        notes={$homeRecentNotes}
        onClose={() => continueWorkOpen = false}
        onOpenNote={openRecentNote}
        onOpenAll={openAllRecentNotes}
      />
    {/if}

    <div class="flex flex-1 overflow-hidden relative">
      {#if isMobile && $sidebarOpen}
        <button
          class="fixed inset-0 top-[var(--titlebar-offset,0px)] bg-black/40 backdrop-blur-sm z-40 transition-opacity"
          on:click={toggleSidebar}
          aria-label={$localizedText.app.closeMenu}
        ></button>
      {/if}

      <nav
        aria-label={$localizedText.app.sidebarLabel}
        class="{isMobile ? 'fixed inset-y-0 left-0 top-[var(--titlebar-offset,0px)] z-50 w-full flex flex-col' : 'relative shrink-0 flex flex-col'}
               {!$sidebarOpen ? (isMobile ? '-translate-x-full' : 'w-0') : ''}
               overflow-hidden"
        data-testid="sidebar-shell"
        inert={!$sidebarOpen}
        style={!isMobile && $sidebarOpen ? `width: ${$sidebarWidth}px;` : ''}
      >
        <Sidebar
          bind:this={sidebarComponent}
          on:navigate={handleNavigate}
          on:itemsDeleted={(event) => dropFromBoard(event.detail)}
          on:fileDeleted={() => showDashboard({ replace: true, closeSidebar: false })}
          on:openSettings={openSettings}
          on:openTrash={openTrash}
          on:openTerminal={toggleTerminal}
          on:openTags={openTagPanel}
          on:openProperties={openPropertiesView}
          on:openMap={() => openMap()}
          on:openAttachments={openAttachments}
          on:openFavorites={openFavorites}
          on:openSavedSearches={openSavedSearchPanel}
          on:openTemplatesManager={openTemplatesManager}
          on:openQuickSwitcher={() => openCommandPalette('notes')}
          on:toggleSidebar={toggleSidebar}
          on:openCreateNote={openNewNoteFlow}
          on:quickNoteSaved={(e) => { savedQuickNote = e.detail; promoteRecentNote(e.detail); if (isMobile) setSidebarOpen(false); }}
          on:quickNoteIssue={(e) => { quickNoteIssue = e.detail; if (isMobile) setSidebarOpen(false); }}
          on:syncError={(e) => { syncError = e.detail; if (isMobile) setSidebarOpen(false); }}
          on:syncOk={() => { autoPullState = { ...autoPullState, error: null }; }}
          mobile={isMobile}
          autoPullState={autoPullState}
          gitConfigured={$gitConnected}
          {currentPlace}
          {settingsOpen}
        />
        {#if !isMobile && $sidebarOpen}
          <span class="pointer-events-none absolute inset-y-0 right-0 z-10 w-px bg-[var(--border-subtle)]"></span>
          <TooltipIconButton
            type="button"
            label={$localizedText.app.resizeSidebar}
            tooltip={$localizedText.app.resizeSidebar}
            class="absolute inset-y-0 right-0 z-20 w-3 cursor-col-resize touch-none border-0 bg-transparent p-0 outline-none group"
            on:pointerdown={startSidebarResize}
            on:mousedown={startSidebarResize}
            on:dblclick={resetSidebarWidth}
            on:keydown={handleSidebarResizeKeydown}
          >
            <span class="absolute inset-y-0 right-0 w-px bg-transparent transition group-hover:bg-[color-mix(in_srgb,var(--text-secondary)_30%,transparent)] group-focus:bg-[color-mix(in_srgb,var(--text-secondary)_40%,transparent)] group-focus-visible:w-0.5 group-focus-visible:bg-[var(--text-primary)]"></span>
          </TooltipIconButton>
        {/if}
      </nav>

      <!-- The sidebar runs the full height on every page; the bar above the content belongs to the content
           column, so opening a note (which brings its own header) does not shift the tree. -->
      <div class="flex min-w-0 flex-1 flex-col overflow-hidden">
        <!-- A note brings its own header (back, sidebar, trash beside the folder path); the app bar is for the rest. -->
        {#if !isNoteOpen}
        <Header
          bind:this={headerComponent}
          on:toggleSidebar={toggleSidebar}
          on:goHome={goHome}
          on:createQuickNote={createQuickNoteFromHeader}
          showBack={showHeaderBack}
          showSearch={isDashboardRoute}
          sidebarOpen={$sidebarOpen}
          newNoteInHeader={isDashboardRoute && isPhone}
          on:newNote={openNewNoteFlow}
          on:saveSearch={openSavedSearchPanel}
        />
        {/if}
      <main id="main-content" tabindex="-1" class="flex-1 overflow-hidden relative outline-none">
        {#if activeSearchQuery}
          <SearchResults
            query={activeSearchQuery}
            results={$searchResults}
            isSearching={$isSearching}
            mobile={isMobile}
            on:openResult={(e) => handleNavigate({ detail: { path: e.detail.path, name: e.detail.name, isDir: false } })}
            on:reveal={revealInTree}
            on:clear={clearSearch}
          />
        {:else}
        <Route path="/notes/*" let:params>
          <NotePage path={params['*']} editorCommand={$editorViewCommand} on:navigate={handleNavigate} on:goHome={goHome} on:renamed={handleNoteRenamed} on:openSettings={openSettings} on:fileDeleted={() => showDashboard({ refreshTree: true, replace: true, closeSidebar: false })} on:fileOpened={(e) => { if (sidebarComponent) sidebarComponent.setSelected(e.detail); }} on:fileSaved={handleNoteSaved} on:noteColorChanged={handleNoteColorChanged} on:revealInTree={revealInTree} on:showOnMap={(e) => openMap(e.detail.path)} />
        </Route>
        <Route path="/settings">
          <Settings on:openAttachments={openAttachments} on:archivePickerOpened={rememberSettingsRoute} on:navigate={handleNavigate} on:notesImported={handleNotesImported} on:openHelp={openHelp} />
        </Route>
        <Route path="/help">
          <!-- Loaded when opened: a long text no other page needs. -->
          {#key helpRequest}
            {#await import('./components/HelpView.svelte') then helpModule}
              <svelte:component this={helpModule.default} />
            {/await}
          {/key}
        </Route>
        <Route path="/trash">
          <TrashView on:restored={handleTrashRestored} on:deleted={refreshAfterTrashChange} />
        </Route>
        <Route path="/templates">
          <!-- Редкий экран: его код грузится, только когда пользователь туда пришёл. -->
          {#await import('./components/TemplateManager.svelte') then templateManager}
            <svelte:component this={templateManager.default} />
          {/await}
        </Route>
        <Route path="/properties">
          {#await import('./components/PropertiesView.svelte') then propertiesView}
            <svelte:component this={propertiesView.default} on:navigate={handleNavigate} />
          {/await}
        </Route>
        <Route path="/favorites">
          {#await import('./components/FavoritesView.svelte') then favoritesView}
            <svelte:component this={favoritesView.default} on:navigate={handleNavigate} />
          {/await}
        </Route>
        <Route path="/attachments">
          {#await import('./components/AttachmentsView.svelte') then attachmentsView}
            <svelte:component this={attachmentsView.default} on:navigate={handleNavigate} />
          {/await}
        </Route>
        <Route path="/map">
          <!-- Fetched when the map is first opened: it carries the layout engine, which nothing else needs. -->
          {#await import('./components/NoteMap.svelte') then noteMap}
            <svelte:component
              this={noteMap.default}
              on:open={(event) => handleNavigate({ detail: { path: event.detail, isDir: false } })}
              on:clearFocus={() => navigate('/map', { replace: true })}
            />
          {/await}
        </Route>
        <Route path="/">
          <div bind:this={boardScrollContainer} class="h-full overflow-y-auto px-4 py-4 sm:py-6 lg:px-12 lg:py-8" data-board-scroll on:scroll={handleBoardScroll}>
            <div class="mx-auto max-w-6xl">
              {#if $homeRecentNotes.length === 0}
                {#if $homeRecentError}
                  <div class="flex min-h-[60vh] flex-col items-center justify-center text-center">
                    <h1 class="text-3xl font-bold tracking-tight text-[var(--text-primary)]">
                      {$localizedText.app.board.loadFailed}
                    </h1>
                    <p class="mt-3 max-w-sm text-sm leading-relaxed text-[var(--text-secondary)]">
                      {$localizedText.app.board.loadFailedHint}
                    </p>
                    <Button variant="primary" class="mt-8" on:click={() => loadHomeRecentNotes()}>
                      {$localizedText.app.board.retry}
                    </Button>
                  </div>
                {:else if $homeRecentLoading}
                  <div class="py-16 text-center text-xs uppercase text-[var(--text-secondary)] tracking-[0.12em]">
                    {$localizedText.searchResults.searching}
                  </div>
                {:else}
                  <FirstRunWelcome
                    mobile={isMobile}
                    thisComputer={onThisComputer}
                    terminal={Boolean(terminalBridge)}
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
                  showCreateCard={true}
                  on:createNote={openNewNoteFlow}
                  on:openFull={(e) => openRecentNote(e.detail)}
                  on:reveal={revealInTree}
                  on:noteTouched={(e) => promoteRecentNote(e.detail)}
                >
                  <svelte:fragment slot="above-grid">
                  {#if notesFolderPath}
                    <!-- Said on the board, not only in Settings → Data: a person deciding whether to trust an app with
                         their notes asks this first, and the answer belongs where they already are. Under the filters
                         and above the cards, because at the foot of a long board nobody reached it.
                         It is a sentence about a place, not a path dump: the folder's last steps in the interface's own
                         letter, the whole path in the tooltip and one tap away in Settings → Data, and Finder beside it.
                         Caps, letter-spacing and a monospace line read as a diagnostic printout — the same words in a
                         sentence are a place, and a place is what the person came to check. -->
                    {#if isPhone}
                      <p class="mb-3 flex items-center justify-start gap-x-2 text-xs text-[var(--text-tertiary)]" data-testid="board-storage">
                        <span>{$localizedText.app.board.storageWhere}</span>
                        <!-- The arrow is the whole point of the line on a phone: underlined grey text read as a caption,
                             and five of six readers of a review said they would never have tapped it. -->
                        <button
                          type="button"
                          class="inline-flex min-w-0 items-center gap-1 truncate font-sans text-[var(--text-secondary)] underline decoration-[var(--border)] underline-offset-4 hover:decoration-current"
                          title={notesFolderPath}
                          on:click={() => openSettingsAt('storage')}
                        >
                          <span class="truncate">{pathTail(notesFolderPath)}</span>
                          <ChevronRight size="12" strokeWidth="1.7" aria-hidden="true" class="shrink-0 text-[var(--text-tertiary)]" />
                        </button>
                      </p>
                    {:else}
                      <p class="mb-4 flex flex-wrap items-center justify-start gap-x-3 gap-y-2 text-xs text-[var(--text-tertiary)]" data-testid="board-storage">
                        <span>{$localizedText.app.board.storageWhere}</span>
                        <button
                          type="button"
                          class="inline-flex max-w-full min-w-0 items-center gap-1 truncate font-sans text-sm text-[var(--text-primary)] underline decoration-[var(--border)] underline-offset-4 hover:decoration-current"
                          title={notesFolderPath}
                          data-testid="board-storage-path"
                          on:click={() => openSettingsAt('storage')}
                        >
                          <span class="truncate">{pathTail(notesFolderPath)}</span>
                          <ChevronRight size="12" strokeWidth="1.7" aria-hidden="true" class="shrink-0 text-[var(--text-tertiary)]" />
                        </button>
                        <span class="flex items-center gap-3">
                          <Button variant="text" size="sm" class="normal-case" on:click={() => sidebarComponent?.openNewFolder?.()}>{$localizedText.app.board.newFolder}</Button>
                          <Button variant="text" size="sm" class="normal-case" on:click={() => window.monosMenu?.reveal?.('notes')}>{$localizedText.sidebar.context.showInFinder}</Button>
                        </span>
                      </p>
                    {/if}
                  {/if}
                  </svelte:fragment>
                </NoteBoard>
                {#if $homeRecentLoading}
                  <div class="py-8 text-center text-xs uppercase text-[var(--text-secondary)] tracking-[0.12em]">
                    {$localizedText.searchResults.searching}
                  </div>
                {/if}
              {/if}
            </div>
          </div>
        </Route>
        <Route path="*">
          <NotFound on:home={goHome} />
        </Route>
        {/if}
      </main>
      <!-- The agent terminal docks under the content, in the same column as the note: the notes, the agent and its
           edits in one window. Desktop app only (see lib/terminal.js). -->
      {#if terminalBridge && terminalWanted}
        <!-- Loaded only when the terminal is first asked for: xterm is a large module, and most launches never open it. -->
        {#await import('./components/TerminalPanel.svelte') then terminalModule}
          <svelte:component this={terminalModule.default} />
        {/await}
      {/if}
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
    <QuickNoteSavedModal
      note={savedQuickNote}
      on:close={() => savedQuickNote = null}
      on:open={handleOpenQuickNote}
    />
  {/if}

  {#if quickNoteIssue}
    <InfoModal
      title={$localizedText.sidebar.modals.quickNoteNotCreated}
      message={quickNoteIssue}
      primaryLabel={$localizedText.sidebar.modals.understood}
      on:close={() => quickNoteIssue = ''}
      on:primary={() => quickNoteIssue = ''}
    />
  {/if}

  {#if syncError}
    <InfoModal
      title={$localizedText.sidebar.errors.syncFailed}
      message={syncError}
      primaryLabel={$localizedText.sidebar.modals.understood}
      on:close={() => syncError = ''}
      on:primary={() => syncError = ''}
    />
  {/if}

  <SavedSearchesPanel
    open={savedSearchPanelOpen}
    currentQuery={pendingSearchQuery}
    on:run={runSavedSearch}
    on:saved={() => { pendingSearchQuery = ''; }}
  />

  <TagPanel
    open={tagPanelOpen}
    on:select={searchByTag}
    on:changed={() => { if (headerComponent?.loadTags) headerComponent.loadTags(); if (sidebarComponent?.loadTree) sidebarComponent.loadTree(); }}
  />
  <!-- The notices stand at the bottom centre, a little above the foot of the page: in the corner they covered the
       sidebar's foot ("Other", "Settings") and, on a phone, the note's own foot. -->
  {#if $trashedNotice || undoTrashError || notice}
    <div class="pointer-events-none fixed inset-x-4 bottom-16 z-[200] flex flex-col items-center gap-2" data-testid="notices">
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
              <Button variant="text" size="sm" on:click={() => undoTrashError = ''}>{$localizedText.app.dismiss}</Button>
            {:else}
              <span class="min-w-0 flex-1 truncate">{$localizedText.app.trashed($trashedNotice.notes.length === 1 ? $trashedNotice.notes[0].name : '', $trashedNotice.notes.length)}</span>
              <Button variant="text" size="sm" class="shrink-0" on:click={undoLastTrash}>{$localizedText.app.undoTrash}</Button>
            {/if}
          </div>
        </div>
      {/if}
      {#if notice}
        <div class="pointer-events-auto max-w-xs animate-toast-in" role="status">
          <div class="rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 py-3 text-sm shadow-2xl">{notice}</div>
        </div>
      {/if}
    </div>
  {/if}
</Router>

{#if $agentReviewOpen}
  <AgentReviewModal
    on:close={() => agentReviewOpen.set(false)}
    on:open={(event) => { agentReviewOpen.set(false); handleNavigate({ detail: { path: event.detail, name: event.detail.split('/').pop(), isDir: false } }); }}
  />
{/if}
