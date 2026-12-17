<script>
  /**
   * The agent terminal: real shells of this device, opened in its notes folder, docked under the note.
   * Run an agent here (claude, codex…) and its edits show in the notes above as it makes them (the backend
   * watches the folder). Hiding the panel keeps the shells running, so an agent can go on working.
   *
   * Several tabs, each its own shell; ⌘F searches the visible one; a note path in the output opens the note.
   */
  import { onDestroy, onMount, tick } from 'svelte';
  import { Button, FieldControl } from '@monos/ui';
  import AgentIcon from './AgentIcon.svelte';
  import { Terminal } from '@xterm/xterm';
  import { FitAddon } from '@xterm/addon-fit';
  import { WebLinksAddon } from '@xterm/addon-web-links';
  import { SearchAddon } from '@xterm/addon-search';
  import '@xterm/xterm/css/xterm.css';
  import { ChevronDown, ChevronUp, MoreHorizontal, Plus, RotateCcw, Search, X } from 'lucide-svelte';
  import { IconButton, Menu, SearchField, Tabs } from '@monos/ui';
  import { activeTheme, menuState, themeMode } from '../stores.js';
  import { localizedText } from '../lib/strings.js';
  import { menuItemClass, menuPanelClass } from '../lib/menu-style.js';
  import { agentReview, agentReviewOpen, ensureAgentCheckpoint, refreshAgentReview } from '../lib/agent-review.js';
  import { findNoteLinks, notePathsOf } from '../lib/terminal-links.js';
  import { computeContextMenuPosition } from '../lib/context-menu-position.js';
  import { NOTES_PULLED_EVENT } from '../lib/note-refresh.js';
  import {
    agentCommand,
    agentLabel,
    detectInstalledAgents,
    installedAgents,
    installedCommands,
    loadAgentCommand,
    saveAgentCommand,
  } from '../lib/agents.js';
  import {
    agentRequest,
    clampTerminalHeight,
    storedTerminalHeight,
    noteLinkRequest,
    noteQuestion,
    shellInForeground,
    terminalBridge,
    terminalOpen,
    terminalTheme,
    launchAgent,
    noteFolder,
  } from '../lib/terminal.js';

  // The agent button starts the agent in the folder of the open note.
  $: launchFolder = noteFolder($menuState.notePath);

  const HEIGHT_KEY = 'monos.terminalHeight';
  const MAX_TABS = 6;

  /** @type {Array<{ key: number, sessionId: number|null, term: any, fit: any, search: any, host: HTMLElement|null, exited: boolean, starting: boolean, title: string, firstOutput: Promise<void>|null, resolveFirst: (() => void)|null }>} */
  let tabs = [];
  let activeKey = null;
  let panelEl;

  // The tab strip scrolls when the shells do not fit, so the shell that was just opened or picked is brought into view.
  function revealActiveTab() {
    panelEl?.querySelector('[role="tab"][aria-selected="true"]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }
  $: if (activeKey) void tick().then(revealActiveTab);
  $: terminalTabs = tabs.map((tab, index) => ({
    id: tab.key,
    label: tab.title || `${$localizedText.terminal.tab} ${index + 1}`,
    testid: 'terminal-tab',
    closeTestid: 'terminal-tab-close',
    class: tab.exited ? 'line-through opacity-60' : '',
  }));
  let nextKey = 1;
  let root = '';
  // Whether the notes folder has the files that tell an agent how to work in it (AGENTS.md, CLAUDE.md).
  let rulesMissing = false;
  let knownNotes = new Set();
  let searchOpen = false;
  let searchQuery = '';
  let searchInput;
  let height = clampTerminalHeight(readHeight(), typeof window === 'undefined' ? 900 : window.innerHeight);
  const unsubscribe = [];

  $: active = tabs.find((tab) => tab.key === activeKey) || null;

  function readHeight() {
    // Nothing stored is "no height", not 0: Number(null) is 0, which opened every new terminal at the minimum.
    try { return storedTerminalHeight(localStorage.getItem(HEIGHT_KEY)); } catch { return NaN; }
  }

  function themeNow() {
    const style = getComputedStyle(document.documentElement);
    return terminalTheme((name) => style.getPropertyValue(name));
  }

  function fitTab(tab) {
    if (!tab?.term || !tab.fit || !tab.host?.offsetWidth) return;
    try { tab.fit.fit(); } catch { /* hidden */ }
  }

  // Правый клик в терминале: своё меню, как в системном терминале. Меню браузера в приложении не появляется.
  let termMenu = { show: false, x: 0, y: 0, canCopy: false };
  let termMenuEl;
  let termMenuPos = { x: 0, y: 0 };

  function openTermMenu(event) {
    event.preventDefault();
    termMenu = { show: true, x: event.clientX, y: event.clientY, canCopy: Boolean(active?.term?.getSelection?.()) };
    void tick().then(() => {
      const rect = termMenuEl?.getBoundingClientRect();
      termMenuPos = computeContextMenuPosition({
        x: event.clientX,
        y: event.clientY,
        menuWidth: rect?.width || 0,
        menuHeight: rect?.height || 0,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      });
      // The menu takes the focus, so the arrows and Esc reach it.
      termMenuEl?.focus({ preventScroll: true });
    });
  }

  function closeTermMenu() {
    termMenu = { show: false, x: 0, y: 0, canCopy: false };
    // The caret goes back to the shell.
    active?.term?.focus?.();
  }

  function handleTermMenuKeys(event) {
    const items = [...(termMenuEl?.querySelectorAll('[role="menuitem"]') ?? [])].filter((item) => !item.disabled);
    if (!items.length) return;
    const index = items.indexOf(document.activeElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(index + 1) % items.length].focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length].focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeTermMenu();
    }
  }

  async function copySelection() {
    const text = active?.term?.getSelection?.() || '';
    closeTermMenu();
    if (!text) return;
    try { await navigator.clipboard.writeText(text); } catch { /* the clipboard may be closed */ }
  }

  async function pasteClipboard() {
    closeTermMenu();
    try {
      const text = await navigator.clipboard.readText();
      if (text) active?.term?.paste?.(text);
    } catch { /* the clipboard may be closed */ }
  }

  function selectAllOutput() {
    closeTermMenu();
    active?.term?.selectAll?.();
  }

  async function loadKnownNotes() {
    try { knownNotes = notePathsOf(await (await fetch('/api/tree')).json()); } catch { /* links stay as they were */ }
  }

  // Medeo Mono first; the icons of a shell prompt (git branch, powerline) come from the Symbols Nerd Font that ships
  // with the app, since Medeo has none of them; a Nerd Font the person installed still wins over the system's.
  const TERMINAL_FONT = '"Medeo Mono", "Symbols Nerd Font Mono", "MesloLGS NF", "JetBrainsMono Nerd Font", "Hack Nerd Font", ui-monospace, SFMono-Regular, Menlo, monospace';

  // xterm measures a cell once, from the face it finds when it opens. Medeo Mono is no longer the page's own face
  // (that is Medeo Sans), so nothing has asked for its file yet and the first measure used a fallback: the text
  // came out spaced for another font. The face is loaded first, and the cell is measured again if it arrives late.
  function remeasureWhenFontLoads(term, tab) {
    const done = () => {
      if (tab.term !== term) return;
      // The same value would not count as a change, so the cell would keep its old size.
      term.options.fontFamily = 'monospace';
      term.options.fontFamily = TERMINAL_FONT;
      fitTab(tab);
    };
    document.fonts?.load?.('13px "Medeo Mono"').then(done, () => {});
    // The icon face is loaded only when a glyph asks for it, and a prompt draws one before the first redraw.
    document.fonts?.load?.('13px "Symbols Nerd Font Mono"', '\ue0a0').then(done, () => {});
    document.fonts?.ready?.then(done, () => {});
  }

  // The xterm for a tab, created when its element is in the page.
  function mountTerm(host, tab) {
    tab.host = host;
    const term = new Terminal({
      fontFamily: TERMINAL_FONT,
      fontSize: 13,
      lineHeight: 1.2,
      cursorBlink: true,
      scrollback: 10000,
      allowProposedApi: true,
      theme: themeNow(),
    });
    tab.fit = new FitAddon();
    tab.search = new SearchAddon();
    term.loadAddon(tab.fit);
    term.loadAddon(tab.search);
    // Web links open in the system browser (the window refuses to navigate away).
    term.loadAddon(new WebLinksAddon((_event, url) => window.open(url, '_blank', 'noopener')));
    // Note paths open the note.
    term.registerLinkProvider({
      provideLinks(y, callback) {
        const line = term.buffer.active.getLine(y - 1)?.translateToString(true) || '';
        const links = findNoteLinks(line, knownNotes, root, tab.folder).map((link) => ({
          range: { start: { x: link.start + 1, y }, end: { x: link.end, y } },
          text: line.slice(link.start, link.end),
          decorations: { underline: true, pointerCursor: true },
          activate: () => noteLinkRequest.set({ path: link.path, at: Date.now() }),
        }));
        callback(links.length ? links : undefined);
      },
    });
    // ⌘F / Ctrl+F searches the terminal instead of reaching the shell.
    term.attachCustomKeyEventHandler((event) => {
      if (event.type === 'keydown' && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        void openSearch();
        return false;
      }
      return true;
    });
    term.open(host);
    term.onData((data) => {
      if (tab.sessionId !== null && !tab.exited) terminalBridge.write(tab.sessionId, data);
    });
    term.onResize(({ cols, rows }) => {
      if (tab.sessionId !== null && !tab.exited) terminalBridge.resize(tab.sessionId, cols, rows);
    });
    tab.term = term;
    remeasureWhenFontLoads(term, tab);
    const observer = new ResizeObserver(() => fitTab(tab));
    observer.observe(host);
    tick().then(() => {
      fitTab(tab);
      void startSession(tab);
      if (tab.key === activeKey) term.focus();
    });
    return { destroy: () => observer.disconnect() };
  }

  async function startSession(tab) {
    if (!tab.term || tab.starting) return;
    tab.starting = true;
    tab.exited = false;
    try {
      tab.firstOutput = new Promise((resolve) => { tab.resolveFirst = resolve; });
      // The baseline comes first, the shell second: a shell that starts before the checkpoint snapshot
      // can change files the review then compares against a baseline that already includes the change —
      // the edits become invisible to review. The panel is already on screen while this settles.
      await ensureAgentCheckpoint();
      // The tab may have been closed while the checkpoint ran: then no shell is started at all, and
      // one whose create lands after the close is killed at once instead of outliving its tab.
      if (!tabs.includes(tab)) return;
      const session = await terminalBridge.create({ cols: tab.term.cols, rows: tab.term.rows, folder: tab.folder });
      if (!tabs.includes(tab)) {
        terminalBridge.kill(session.id);
        return;
      }
      tab.sessionId = session.id;
      root = session.root || '';
      void refreshAgentReview();
    } catch (error) {
      if (!tabs.includes(tab)) return;
      tab.term.writeln(`\r\n${$localizedText.terminal.startFailed}: ${error?.message || error}`);
      tab.exited = true;
    } finally {
      tab.starting = false;
      tabs = tabs;
    }
  }

  // `folder` is where the shell starts, relative to the notes folder: '' for the notes folder, a folder's path for an
  // agent started from a note in it.
  function newTab(folder = '') {
    if (tabs.length >= MAX_TABS) return null;
    const tab = { key: nextKey++, folder, sessionId: null, term: null, fit: null, search: null, host: null, exited: false, starting: false, title: '', firstOutput: null, resolveFirst: null };
    tabs = [...tabs, tab];
    activeKey = tab.key;
    return tab;
  }

  async function activate(key) {
    activeKey = key;
    await tick();
    const tab = tabs.find((item) => item.key === key);
    fitTab(tab);
    tab?.term?.focus();
  }

  function closeTab(key) {
    const tab = tabs.find((item) => item.key === key);
    if (!tab) return;
    if (tab.sessionId !== null && !tab.exited) terminalBridge.kill(tab.sessionId);
    tab.term?.dispose();
    const index = tabs.indexOf(tab);
    tabs = tabs.filter((item) => item !== tab);
    if (activeKey === key) {
      const next = tabs[Math.min(index, tabs.length - 1)];
      if (next) void activate(next.key);
      else {
        activeKey = null;
        terminalOpen.set(false);
      }
    }
  }

  function restart() {
    const tab = active;
    if (!tab?.term) return;
    if (tab.sessionId !== null && !tab.exited) terminalBridge.kill(tab.sessionId);
    tab.sessionId = null;
    tab.title = '';
    tab.term.reset();
    void startSession(tab);
  }

  // The first time the panel opens there is no tab yet; opening it again shows the tabs that are running.
  $: if ($terminalOpen && terminalBridge) {
    if (!tabs.length) newTab();
    else tick().then(() => { fitTab(active); active?.term?.focus(); });
  }

  async function openSearch() {
    searchOpen = true;
    await tick();
    searchInput?.focus();
    searchInput?.select();
  }

  function closeSearch() {
    searchOpen = false;
    active?.search?.clearDecorations();
    active?.term?.focus();
  }

  const searchOptions = () => {
    const style = getComputedStyle(document.documentElement);
    const mark = style.getPropertyValue('--yellow').trim() || '#d79921';
    return { caseSensitive: false, decorations: { matchBackground: `${mark}55`, activeMatchBackground: `${mark}aa`, matchOverviewRuler: mark, activeMatchColorOverviewRuler: mark } };
  };

  function findNext(backwards = false) {
    if (!active?.search || !searchQuery) return;
    if (backwards) active.search.findPrevious(searchQuery, searchOptions());
    else active.search.findNext(searchQuery, searchOptions());
  }

  function searchKeydown(event) {
    // The kit dispatches the KeyboardEvent as the component event's detail.
    if (event.detail?.key === 'Enter') {
      event.detail.preventDefault();
      findNext(event.detail.shiftKey);
    } else if (event.detail?.key === 'Escape') {
      event.detail.preventDefault();
      closeSearch();
    }
  }

  async function loadAgentSettings() {
    await loadAgentCommand(true);
    try {
      const rules = await (await fetch('/api/agent/rules')).json();
      rulesMissing = !rules?.['AGENTS.md'] && !rules?.['CLAUDE.md'];
    } catch {
      rulesMissing = false;
    }
  }
  // Which known agents this computer has, asked when the panel opens (a few seconds at most: the shell is asked).
  let detecting = false;
  async function rescanAgents() {
    if (detecting) return;
    detecting = true;
    try { await detectInstalledAgents(); } finally { detecting = false; }
  }
  $: if ($terminalOpen) {
    if ($installedCommands === null) void rescanAgents();
    void loadAgentSettings();
    void loadKnownNotes();
  }

  // The agent menu: the agents found here, the one in use ticked, then a command of the person's own.
  $: agentMenuItems = [
    ...installedAgents($installedCommands).map((agent) => ({
      value: agent.command,
      label: agent.label,
      icon: AgentIcon,
      iconProps: { agent: agent.id },
      checked: agent.command === $agentCommand.trim(),
      testid: `agent-choice-${agent.id}`,
    })),
    ...(installedAgents($installedCommands).length
      ? []
      : [{ value: '__none', label: $installedCommands === null ? $localizedText.terminal.agentSearching : $localizedText.terminal.agentNone, disabled: true }]),
    { separator: true },
    { value: '__custom', label: $localizedText.terminal.agentCustom, testid: 'agent-choice-custom' },
    { value: '__rescan', label: $localizedText.terminal.agentRescan, testid: 'agent-rescan' },
  ];
  let customOpen = false;
  let customCommand = '';
  let customInput;

  async function chooseAgent(command) {
    await saveAgentCommand(command);
    launchAgent($menuState.notePath, command);
  }
  function pickAgentMenu(value) {
    if (value === '__custom') {
      customCommand = '';
      customOpen = true;
      void tick().then(() => customInput?.focus());
    } else if (value === '__rescan') void rescanAgents();
    else if (value && value !== '__none') void chooseAgent(value);
  }
  function runCustom() {
    const command = customCommand.trim();
    if (!command) return;
    customOpen = false;
    void chooseAgent(command);
  }
  function customKeydown(event) {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      runCustom();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      customOpen = false;
    }
  }

  async function createRules() {
    try {
      await fetch('/api/agent/rules', { method: 'POST' });
      rulesMissing = false;
    } catch { /* stays offered */ }
  }

  /**
   * "Start the agent" and "Ask the agent about this note", in the tab on screen. With the shell in front the
   * agent is started (with the question, the cursor left inside it); with the agent already running, the
   * words go into its input.
   */
  async function handleAgentRequest(request) {
    if (!request) return;
    agentRequest.set(null);
    terminalOpen.set(true);
    await tick();
    // One agent for each place it works in: the tab of this folder, else a new one, so an agent in Work and
    // another in Personal do not share a shell (and so a note's folder is never the folder of the last launch).
    const wanted = request.folder || '';
    let tab = tabs.find((item) => item.folder === wanted && !item.exited) || newTab(wanted) || active || tabs[0];
    if (!tab) return;
    activeKey = tab.key;
    await tick();
    // A brand-new tab mounts its xterm and starts its shell first.
    for (let i = 0; i < 50 && (!tab.term || tab.sessionId === null) && !tab.exited; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 60));
      tab = tabs.find((item) => item.key === tab.key) || tab;
    }
    if (tab.sessionId === null || tab.exited) return;
    // A fresh shell reads its profile first; what is typed before its prompt would be lost.
    await Promise.race([tab.firstOutput, new Promise((resolve) => setTimeout(resolve, 1500))]);
    await new Promise((resolve) => setTimeout(resolve, 150));
    await loadAgentSettings();
    // A launch from the agent menu names its command; any other launch starts the agent chosen in Settings.
    const command = request.command || $agentCommand;
    const inShell = shellInForeground(await terminalBridge.process(tab.sessionId));
    if (request.kind === 'launch') {
      if (inShell) terminalBridge.write(tab.sessionId, `${command}\r`);
    } else {
      const question = noteQuestion(request.notePath, $localizedText.terminal.aboutNote);
      // The cursor goes inside the quotes only when the agent took the question on its command line.
      if (inShell) terminalBridge.write(tab.sessionId, `${question.commandLine(command)}${question.takesQuestion(command) ? '\x1b[D' : ''}`);
      else terminalBridge.write(tab.sessionId, question.prompt);
    }
    if (inShell) {
      tab.title = tab.folder ? $localizedText.terminal.tabIn(agentLabel(command), tab.folder) : agentLabel(command);
      tabs = tabs;
    }
    tab.term.focus();
  }
  $: if ($agentRequest) void handleAgentRequest($agentRequest);

  onMount(() => {
    if (!terminalBridge) return;
    unsubscribe.push(terminalBridge.onData((id, data) => {
      const tab = tabs.find((item) => item.sessionId === id);
      if (!tab) return;
      tab.term.write(data);
      tab.resolveFirst?.();
      tab.resolveFirst = null;
    }));
    unsubscribe.push(terminalBridge.onExit((id, code) => {
      const tab = tabs.find((item) => item.sessionId === id);
      if (!tab) return;
      tab.exited = true;
      tab.term.writeln(`\r\n${$localizedText.terminal.exited(code)}`);
      tabs = tabs;
    }));
    // The theme sets its colours on the page; the terminals take them once they are there.
    const retheme = () => setTimeout(() => tabs.forEach((tab) => { if (tab.term) tab.term.options.theme = themeNow(); }), 0);
    unsubscribe.push(activeTheme.subscribe(retheme), themeMode.subscribe(retheme));
    // Notes created or renamed (by the agent, too) become clickable in the output.
    const reloadNotes = () => { void loadKnownNotes(); };
    window.addEventListener(NOTES_PULLED_EVENT, reloadNotes);
    unsubscribe.push(() => window.removeEventListener(NOTES_PULLED_EVENT, reloadNotes));
  });

  onDestroy(() => {
    unsubscribe.forEach((stop) => stop());
    tabs.forEach((tab) => {
      if (tab.sessionId !== null && !tab.exited) terminalBridge?.kill(tab.sessionId);
      tab.term?.dispose();
    });
  });

  // Dragging the top edge sets the height; double-click returns it to the default.
  function startResize(event) {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = height;
    const move = (e) => { height = clampTerminalHeight(startHeight + (startY - e.clientY), window.innerHeight); };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      try { localStorage.setItem(HEIGHT_KEY, String(height)); } catch { /* private window */ }
      fitTab(active);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  function resetHeight() {
    height = clampTerminalHeight(undefined, window.innerHeight);
    try { localStorage.removeItem(HEIGHT_KEY); } catch { /* private window */ }
  }

  const iconButton = 'h-7 w-7 rounded-ui text-[var(--text-secondary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]';
  $: terminalMenuItems = [
    { value: 'search', label: `${$localizedText.terminal.searchMenu}  ⌘F`, icon: Search, testid: 'terminal-menu-search' },
    { value: 'restart', label: $localizedText.terminal.restart, icon: RotateCcw, testid: 'terminal-menu-restart' },
    rulesMissing
      ? { value: 'rules', label: $localizedText.terminal.rulesCreate, testid: 'agent-rules-create' }
      : null,
  ].filter(Boolean);

  function pickTerminalMenu(value) {
    if (value === 'search') void openSearch();
    else if (value === 'restart') restart();
    else if (value === 'rules') void createRules();
  }
</script>

{#if terminalBridge}
  <section
    bind:this={panelEl}
    class="relative flex shrink-0 flex-col border-t border-[var(--border-subtle)] bg-[var(--bg-primary)]"
    class:hidden={!$terminalOpen}
    style="height: {height}px"
    data-testid="terminal-panel"
    aria-label={$localizedText.terminal.title}
  >
    <!-- svelte-ignore a11y-no-static-element-interactions -->
    <div
      class="absolute inset-x-0 -top-1 z-10 h-2 cursor-row-resize"
      on:pointerdown={startResize}
      on:dblclick={resetHeight}
      title={$localizedText.terminal.resize}
    ></div>
    <header class="flex h-8 shrink-0 items-center gap-2 px-3 text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">
      <span class="shrink-0 font-bold text-[var(--text-secondary)]">{$localizedText.terminal.title}</span>
      <!-- Tabs: each its own shell. They take the room that is left and scroll in it, so the buttons at the right
           stay where they are however many shells are open. -->
      <div class="flex min-w-0 flex-1 items-center gap-1 [&_[role=tablist]::-webkit-scrollbar]:hidden [&_[role=tablist]]:[scrollbar-width:none]">
        <Tabs
          class="min-w-0"
          items={terminalTabs}
          bind:value={activeKey}
          variant="bare"
          closable
          closeLabel={$localizedText.terminal.closeTab}
          on:change={(event) => activate(event.detail)}
          on:close={(event) => closeTab(event.detail)}
        />
        {#if tabs.length < MAX_TABS}
          <IconButton bare class="{iconButton} shrink-0" label={$localizedText.terminal.newTab} on:click={() => newTab()}>
            <Plus size="14" strokeWidth="1.7" aria-hidden="true" />
          </IconButton>
        {/if}
      </div>
      <!-- Search, restart and the agent's rules: needed now and then, so behind ⋯ (⌘F still searches). A dot on
           ⋯ says the rules are missing. -->
      <Menu
        items={terminalMenuItems}
        label={$localizedText.terminal.menu}
        placement="top"
        align="end"
        width="auto"
        menuTestid="terminal-menu-list"
        on:select={(event) => pickTerminalMenu(event.detail.value)}
      >
        <svelte:fragment slot="trigger" let:toggle let:triggerProps>
          <IconButton
            bare
            {...triggerProps}
            class="{iconButton} relative"
            label={$localizedText.terminal.menu}
            data-testid="terminal-menu"
            on:click={toggle}
          >
            <MoreHorizontal size="14" strokeWidth="1.7" aria-hidden="true" />
            {#if rulesMissing}<span class="absolute right-1 top-1 h-2 w-2 rounded-full bg-[var(--blue)]" aria-hidden="true"></span>{/if}
          </IconButton>
        </svelte:fragment>
      </Menu>
      <IconButton bare class="{iconButton} shrink-0" label={$localizedText.terminal.hide} on:click={() => terminalOpen.set(false)}>
        <X size="14" strokeWidth="1.7" aria-hidden="true" />
      </IconButton>
    </header>
    <!-- The agent's own row, under the tabs and flush right: it does not move when a shell is opened or closed. -->
    <div class="flex h-8 shrink-0 items-center justify-end gap-4 px-3" data-testid="terminal-agent-row">
      {#if $agentReview.changes?.length}
        <Button variant="text" size="sm" data-testid="agent-review-open" class="shrink-0 !px-0 text-[var(--blue)]" on:click={() => agentReviewOpen.set(true)}>{$localizedText.agentReview.button($agentReview.changes.length)}</Button>
      {/if}
      {#if customOpen}
        <!-- A command of the person's own: typed here, run in the folder of the open note. -->
        <div class="flex min-w-0 flex-1 items-center justify-end gap-2" data-testid="agent-custom-row">
          <FieldControl
            bind:inputEl={customInput}
            bind:value={customCommand}
            type="text"
            size="sm"
            aria-label={$localizedText.terminal.agentCustomField}
            placeholder={$localizedText.terminal.agentCustomPlaceholder}
            data-testid="agent-custom-input"
            class="min-w-0 max-w-sm flex-1 font-mono"
            on:keydown={customKeydown}
          />
          <Button variant="text" size="sm" data-testid="agent-custom-run" class="shrink-0 !px-0" disabled={!customCommand.trim()} on:click={runCustom}>{$localizedText.terminal.agentCustomRun}</Button>
          <Button variant="text" size="sm" class="shrink-0 !px-0 text-[var(--text-tertiary)]" on:click={() => { customOpen = false; }}>{$localizedText.terminal.agentCustomCancel}</Button>
        </div>
      {:else}
        <!-- One control in two parts: the agent in use starts at once, the arrow lists the others found here. -->
        <div class="flex shrink-0 items-center gap-1">
          <Button variant="text" size="sm" data-testid="agent-launch" class="shrink-0 !px-0" on:click={() => launchAgent($menuState.notePath)}>
            <AgentIcon agent={$agentCommand} size={16} slot="icon" />{launchFolder ? $localizedText.terminal.launchIn(agentLabel($agentCommand), launchFolder) : $localizedText.terminal.launch(agentLabel($agentCommand))}
          </Button>
          <Menu
            items={agentMenuItems}
            label={$localizedText.terminal.agentMenu}
            placement="top"
            align="end"
            width="auto"
            menuTestid="agent-menu-list"
            on:select={(event) => pickAgentMenu(event.detail.value)}
          >
            <svelte:fragment slot="trigger" let:toggle let:triggerProps>
              <IconButton
                bare
                {...triggerProps}
                class="{iconButton} shrink-0"
                label={$localizedText.terminal.agentMenu}
                data-testid="agent-menu"
                on:click={toggle}
              >
                <ChevronUp size="14" strokeWidth="1.7" aria-hidden="true" />
              </IconButton>
            </svelte:fragment>
          </Menu>
        </div>
      {/if}
    </div>
    {#if searchOpen}
      <!-- Search in the visible tab: Enter for the next match, Shift+Enter for the one before, Esc to close. -->
      <div class="absolute right-3 top-9 z-20 flex items-center gap-1 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-1 shadow-lg" data-testid="terminal-search">
        <SearchField
          bind:inputEl={searchInput}
          bind:value={searchQuery}
          label={$localizedText.terminal.search}
          placeholder={$localizedText.terminal.searchPlaceholder}
          size="sm"
          clearOnEscape={false}
          clearable={false}
          class="w-56 monos-search-field"
          on:input={() => findNext()}
          on:keydown={searchKeydown}
        />
        <IconButton bare tooltipText="" label={$localizedText.terminal.searchPrevious} on:click={() => findNext(true)} class="h-6 w-6">
          <ChevronUp size="14" strokeWidth="1.7" aria-hidden="true" />
        </IconButton>
        <IconButton bare tooltipText="" label={$localizedText.terminal.searchNext} on:click={() => findNext()} class="h-6 w-6">
          <ChevronDown size="14" strokeWidth="1.7" aria-hidden="true" />
        </IconButton>
        <IconButton bare tooltipText="" label={$localizedText.terminal.searchClose} on:click={closeSearch} class="h-6 w-6">
          <X size="14" strokeWidth="1.7" aria-hidden="true" />
        </IconButton>
      </div>
    {/if}
    <div class="relative min-h-0 flex-1" role="presentation" on:contextmenu={openTermMenu}>
      {#each tabs as tab (tab.key)}
        <div
          class="absolute inset-0 px-3 pb-2"
          class:invisible={tab.key !== activeKey}
          data-testid="terminal-host"
          data-active={tab.key === activeKey}
          use:mountTerm={tab}
        ></div>
      {/each}
    </div>
    {#if termMenu.show}
      <div
        bind:this={termMenuEl}
        role="menu"
        tabindex="-1"
        aria-label={$localizedText.terminal.title}
        on:click|stopPropagation
        on:keydown={handleTermMenuKeys}
        class="fixed z-[130] w-56 overflow-hidden {menuPanelClass}"
        style="left: {termMenuPos.x}px; top: {termMenuPos.y}px;"
      >
        <Button variant="quiet" size="md" role="menuitem" data-testid="terminal-copy" disabled={!termMenu.canCopy} class={menuItemClass} on:click={copySelection}>{$localizedText.terminal.copy}</Button>
        <Button variant="quiet" size="md" role="menuitem" data-testid="terminal-paste" class={menuItemClass} on:click={pasteClipboard}>{$localizedText.terminal.paste}</Button>
        <Button variant="quiet" size="md" role="menuitem" data-testid="terminal-select-all" class={menuItemClass} on:click={selectAllOutput}>{$localizedText.terminal.selectAll}</Button>
      </div>
    {/if}
  </section>
{/if}

<style>
  /* xterm's own scrollbar track would be a grey stripe on the theme's background. */
  :global([data-testid="terminal-host"] .xterm-viewport) { background-color: transparent !important; }
  :global([data-testid="terminal-host"] .xterm) { height: 100%; }
</style>
