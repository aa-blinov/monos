<script>
  import { fade, rise } from '../lib/motion.js';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { Button, SearchField } from '@monos/ui';
  import { createEventDispatcher, onDestroy, tick } from 'svelte';
  import { customNoteTemplates, getTemplateCatalog, hiddenLibraryTemplateIds } from '../lib/template-library.js';
  import { loadRecentNotesRequest, loadTreeData } from '../lib/sidebar-api.js';
  import { pinnedNotes } from '../lib/sidebar-pinned.js';
  import { matchesNoteFilters, parseQuickSwitcherQuery, rankQuickSwitcherResults } from '../lib/quick-switcher.js';
  import { locale, localizedText } from '../lib/strings.js';
  import { keywordsFor, searchText } from '../lib/palette-keywords.js';
  import { shortcutLabel } from '../lib/shortcut-label.js';

  export let open = false;
  export let mode = 'commands';
  export let hasOpenNote = false;

  const dispatch = createEventDispatcher();

  let inputEl;
  let query = '';
  let notes = [];
  let recentItems = [];
  let pinnedItems = [];
  let isLoading = false;
  let error = '';
  let lastOpen = false;
  let lastMode = mode;
  let activeIndex = 0;
  let wiredInput = null;

  // The kit SearchField forwards a component event, not the native key; the palette needs the native key.
  $: if (inputEl !== wiredInput) {
    wiredInput?.removeEventListener('keydown', handleKeydown);
    wiredInput = inputEl;
    wiredInput?.addEventListener('keydown', handleKeydown);
  }

  onDestroy(() => wiredInput?.removeEventListener('keydown', handleKeydown));

  function displayPath(itemPath) {
    const relative = itemPath?.startsWith('notes/') ? itemPath.slice(6) : itemPath;
    return relative?.replace(/\.md$/i, '');
  }

  function noteTitle(node) {
    return node.metadata?.title || node.name?.replace(/\.md$/, '') || node.name;
  }

  function collectNotes(node, result = []) {
    if (!node) return result;
    if (!node.is_dir) {
      result.push({
        id: node.path,
        ...(node.id ? { noteId: node.id } : {}),
        type: 'note',
        section: 'notes',
        label: noteTitle(node),
        detail: displayPath(node.path),
        path: node.path,
        name: node.name,
        // Carried from the tree metadata so tag:/category:/created: filters can
        // actually match. They used to be dropped here, which made every such
        // filter a silent no-op.
        tags: node.metadata?.tags ?? [],
        metadata: node.metadata ?? null,
      });
    }
    for (const child of node.children || []) collectNotes(child, result);
    return result;
  }

  let notesLoadSeq = 0;
  let recentLoadSeq = 0;

  async function loadNotes() {
    const seq = ++notesLoadSeq;
    if (notes.length === 0) isLoading = true;
    error = '';
    try {
      const loaded = collectNotes(await loadTreeData()).sort((a, b) => a.label.localeCompare(b.label));
      if (seq === notesLoadSeq) notes = loaded;
    } catch (err) {
      if (seq === notesLoadSeq && notes.length === 0) error = $localizedText.commandPalette.loadFailed(err.message);
    } finally {
      if (seq === notesLoadSeq) isLoading = false;
    }
  }

  async function loadRecentItems() {
    const seq = ++recentLoadSeq;
    try {
      const recent = await loadRecentNotesRequest();
      if (seq !== recentLoadSeq) return;
      recentItems = recent.map((note) => ({
        id: note.path,
        ...(note.id ? { noteId: note.id } : {}),
        type: 'recent',
        section: 'recent',
        label: note.name?.replace(/\.md$/i, '') || note.path?.split('/').at(-1)?.replace(/\.md$/i, '') || '',
        detail: displayPath(note.path),
        path: note.path,
        name: note.name,
        tags: Array.isArray(note.tags) ? note.tags : [],
        metadata: note.metadata || { category: note.category || '', date: note.date || note.created || '' },
      }));
    } catch {
      if (seq === recentLoadSeq && recentItems.length === 0) recentItems = [];
    }
  }

  /**
   * Закрепления приходят из того же стора, что и в сайдбаре, — то есть из
   * шапки заметок. Раньше палитра читала их из localStorage, и после переноса
   * закреплений в файлы список здесь просто опустел бы.
   */
  function loadPinnedItems() {
    let current = [];
    pinnedNotes.subscribe((value) => { current = value; })();
    pinnedItems = current.map((note) => ({
      id: note.path,
      ...(note.id ? { noteId: note.id } : {}),
      type: 'pinned',
      section: 'pinned',
      label: note.name?.replace(/\.md$/i, '') || note.path.split('/').at(-1)?.replace(/\.md$/i, '') || '',
      detail: displayPath(note.path),
      path: note.path,
      name: note.name,
    }));
  }

  function templateItems() {
    return getTemplateCatalog($locale, $hiddenLibraryTemplateIds, $customNoteTemplates).map((template) => ({
      id: template.id,
      type: 'template',
      section: 'templates',
      label: template.title,
      detail: template.approachTitle || template.group || '',
      templateId: template.id,
    }));
  }

  /**
   * Команды палитры. Порядок — по тому, что нажимают чаще: новая заметка,
   * переход к заметке, а дальше экраны и вид. Раньше здесь стоял список из одних экранов,
   * и человек, набравший «граф», получал только заметки: слова для поиска теперь лежат
   * рядом с командой (lib/palette-keywords.js), а не выводятся из её подписи.
   */
  function commands() {
    const { commands: names, commandDetails: details } = $localizedText.commandPalette;
    const runtime = getVaultRuntime();
    const can = (name) => runtime.capabilities.includes(name);
    const list = [
      { id: 'newNote', shortcut: shortcutLabel('Ctrl+N'), when: can('notes.create') },
      { id: 'quickOpen', shortcut: shortcutLabel('Ctrl+O') },
      { id: 'continueWork' },
      { id: 'findInNote', shortcut: shortcutLabel('Ctrl+F'), when: hasOpenNote },
      { id: 'openBoard' },
      { id: 'openInbox', when: can('notes.read') },
      { id: 'openTasks', when: can('notes.read') },
      { id: 'openShared', when: can('notes.read') },
      { id: 'openTags', when: can('tags.list') },
      { id: 'openProperties', when: can('notes.properties') },
      { id: 'openMap', when: can('map') },
      { id: 'openCalendar', when: can('notes.read') },
      { id: 'openFavorites', when: can('favorites') },
      { id: 'openAttachments', when: can('attachments') },
      { id: 'openTemplates', when: can('templates') },
      { id: 'openSavedSearches', when: can('savedSearches') },
      { id: 'openTrash', when: can('trash') },
      { id: 'openSettings', shortcut: shortcutLabel('Ctrl+,'), when: can('export') },
      { id: 'toggleSidebar', shortcut: shortcutLabel('Ctrl+B') },
      { id: 'toggleTheme' },
      { id: 'cycleTheme' },
      { id: 'shortcuts', shortcut: shortcutLabel('Ctrl+/'), when: can('help') },
      { id: 'openHelp' },
    ];
    return list
      .filter((entry) => entry.when !== false)
      .map(({ id, shortcut }) => ({
        id,
        type: 'command',
        section: 'commands',
        label: names[id] ?? '',
        detail: details[id] ?? '',
        keywords: keywordsFor(id),
        shortcut: shortcut ?? '',
      }));
  }

  /**
   * Commands are matched by whole words, not by letters scattered through the row.
   *
   * Letters-anywhere made «глав» match «Горячие клавиши» (г, л, а, в inside «кЛАВиши»), so a person looking for a
   * note called «Глава 2» got a keyboard cheat sheet at the top of the list and the note in the third section.
   */
  function matchesAWord(item, needle) {
    const words = searchText(item).split(/[^\p{L}\p{N}+]+/u).filter(Boolean);
    // Every word of the query has to begin a word of the row: «notes table» is two words, and both must land.
    return needle.split(/\s+/).filter(Boolean).every((part) => words.some((word) => word.startsWith(part)));
  }

  function fuzzyMatch(item, value) {
    const needle = value.trim().toLowerCase();
    if (!needle) return true;
    if (item.type === 'command') return matchesAWord(item, needle);
    const haystack = searchText(item);
    let position = 0;
    for (const char of needle) {
      position = haystack.indexOf(char, position);
      if (position === -1) return false;
      position += 1;
    }
    return true;
  }

  function matchScore(item, value) {
    const needle = value.trim().toLowerCase();
    if (!needle) return 0;
    const label = String(item.label || '').toLowerCase();
    const detail = searchText(item);
    if (label === needle) return 0;
    if (label.startsWith(needle)) return 1;
    if (label.includes(needle)) return 2;
    if (detail.includes(needle)) return 3;
    return 4;
  }

  function filterItems(items, value, limit = 12) {
    return items
      .filter((item) => fuzzyMatch(item, value))
      .sort((a, b) => matchScore(a, value) - matchScore(b, value))
      .slice(0, limit);
  }

  function isFeaturedPath(path) {
    return [...pinnedItems, ...recentItems].some((item) => item.path === path);
  }

  function close() {
    dispatch('close');
    // Escape and a click outside hand focus back to where the user was; without it
    // focus fell to the page body and a keyboard user lost their place.
    const target = returnFocusEl;
    const ownDialog = dialogEl;
    returnFocusEl = null;
    tick().then(() => {
      if (!target?.focus || !target.isConnected) return;
      const otherModalOpen = typeof document !== 'undefined'
        && [...document.querySelectorAll('[aria-modal="true"]')].some((el) => el !== ownDialog);
      if (!otherModalOpen) target.focus();
    });
  }

  function selectItem(item) {
    if (!item) return;
    if (item.type === 'note' || item.type === 'pinned' || item.type === 'recent') {
      dispatch('openNote', { ...(item.noteId ? { id: item.noteId } : {}), path: item.path, name: item.name || item.label, isDir: false });
      close();
      return;
    }
    if (item.type === 'template') {
      dispatch('command', { id: 'openTemplate', templateId: item.templateId });
      close();
      return;
    }
    dispatch('command', item.id);
  }

  function scrollActiveOption(index) {
    tick().then(() => document.getElementById(`command-palette-option-${index}`)?.scrollIntoView?.({ block: 'nearest' }));
  }

  function handleKeydown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      activeIndex = filteredItems.length ? (activeIndex + 1) % filteredItems.length : 0;
      scrollActiveOption(activeIndex);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      activeIndex = filteredItems.length ? (activeIndex - 1 + filteredItems.length) % filteredItems.length : 0;
      scrollActiveOption(activeIndex);
      return;
    }
    if (event.key === 'Home' && filteredItems.length) {
      event.preventDefault();
      activeIndex = 0;
      scrollActiveOption(0);
      return;
    }
    if (event.key === 'End' && filteredItems.length) {
      event.preventDefault();
      activeIndex = filteredItems.length - 1;
      scrollActiveOption(activeIndex);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      selectItem(filteredItems[activeIndex]);
    }
  }

  let returnFocusEl = null;
  let dialogEl = null;

  function keepFocusInDialog(event) {
    if (event.key !== 'Tab') return;
    event.preventDefault();
    inputEl?.focus();
  }

  // Escape works wherever focus is: in the field, on a result, or nowhere in particular after a click on the
  // dialog's own text (focus then falls to the page, and a handler on the dialog never hears the key).
  function handleWindowKeydown(event) {
    if (!open || event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    close();
  }

  async function activatePalette() {
    if (!lastOpen) {
      returnFocusEl = typeof document !== 'undefined' ? document.activeElement : null;
    }
    lastOpen = true;
    lastMode = mode;
    query = '';
    activeIndex = 0;
    loadPinnedItems();
    await tick();
    inputEl?.focus();
    loadNotes();
    loadRecentItems();
  }

  $: if (open && (!lastOpen || mode !== lastMode)) activatePalette();
  $: if (!open && lastOpen) lastOpen = false;
  // Operators are stripped once, then the leftover term drives the fuzzy match.
  // Filtering the featured sections on the raw query made `folder:` match the
  // literal characters "folder:" instead of the folder, so Pinned and Recent
  // ignored operators that the Notes list honoured.
  $: parsedQuery = parseQuickSwitcherQuery(query);
  $: freeTerm = parsedQuery.term;

  /**
   * Filter a featured section: drop anything failing the operators, then fuzzy
   * match the remaining free term. Recent items are described by their backend
   * payload (tags, category, date), pinned ones by the tree.
   *
   * The query arrives as arguments, not through the closure: Svelte re-runs a `$:`
   * statement only for the variables it names. Reading parsedQuery inside this
   * function left Pinned and Recent unfiltered whenever their lists had loaded
   * before the user typed.
   */
  function filterFeatured(items, limit, parsed, term) {
    return items
      .filter((item) => matchesNoteFilters(parsed, {
        name: item.label,
        path: item.path,
        tags: item.tags ?? [],
        metadata: item.metadata ?? null,
      }))
      .filter((item) => !term || fuzzyMatch(item, term))
      .sort((a, b) => matchScore(a, term) - matchScore(b, term))
      .slice(0, limit);
  }

  const PRIMARY_COMMAND_IDS = new Set(['newNote', 'quickOpen', 'openSettings', 'toggleSidebar', 'toggleTheme', 'continueWork']);
  $: hasActiveFilters = Object.keys(parsedQuery.filters || {}).length > 0;
  $: notesByPath = new Map(notes.map((n) => [n.path, n]));
  $: enrichedPinnedItems = pinnedItems.map((item) => {
    const match = notesByPath.get(item.path);
    if (!match) return item;
    return { ...item, tags: item.tags?.length ? item.tags : (match.tags || []), metadata: item.metadata || match.metadata || null };
  });
  $: commandItems = mode === 'notes' || hasActiveFilters
    ? []
    : freeTerm
      ? filterItems(commands(), freeTerm, 24)
      : commands().filter((item) => PRIMARY_COMMAND_IDS.has(item.id)).slice(0, 6);
  $: visiblePinnedItems = filterFeatured(enrichedPinnedItems, 4, parsedQuery, freeTerm);
  $: visibleRecentItems = filterFeatured(
    recentItems.filter((item) => !pinnedItems.some((pinned) => pinned.path === item.path)),
    4,
    parsedQuery,
    freeTerm,
  );
  $: visibleTemplateItems = hasActiveFilters ? [] : filterItems(templateItems(), freeTerm).slice(0, mode === 'notes' ? 4 : 3);
  $: noteItems = mode === 'notes'
    ? rankQuickSwitcher(query, notes.filter((item) => !isFeaturedPath(item.path)))
    : filterItems(
        notes
          .filter((item) => !isFeaturedPath(item.path))
          .filter((item) => matchesNoteFilters(parsedQuery, {
            name: item.label,
            path: item.path,
            tags: item.tags ?? [],
            metadata: item.metadata ?? null,
          })),
        freeTerm,
      );

  /**
   * Notes-mode ranking: использует rankQuickSwitcherResults для
   * поддержки `tag:`/`path:` фильтров и более точного скоринга.
   */
  function rankQuickSwitcher(queryText, items) {
    const ranked = rankQuickSwitcherResults(
      queryText,
      items.map((it) => ({ name: it.label, path: it.path, tags: it.tags ?? [], metadata: it.metadata ?? null })),
    );
    const byPath = new Map(items.map((it) => [it.path, it]));
    return ranked
      .map(({ item }) => byPath.get(item.path))
      .filter(Boolean);
  }
  // A query that matches no command answers with the three commands a person reaches for first, in the order the
  // palette already keeps them: four rounds of readers took an empty «Commands» section for «this app has none».
  $: suggestedCommands = mode !== 'notes' && freeTerm && !commandItems.length ? commands().slice(0, 3) : [];
  $: filteredItems = mode === 'notes'
    ? [...visiblePinnedItems, ...visibleRecentItems, ...noteItems.slice(0, 10)]
    : [...suggestedCommands, ...commandItems, ...visiblePinnedItems, ...visibleRecentItems, ...visibleTemplateItems, ...noteItems.slice(0, Math.max(0, 10 - commandItems.length))];
  $: if (activeIndex >= filteredItems.length) activeIndex = 0;
</script>

<svelte:window on:keydown={handleWindowKeydown} />

{#if open}
  <div class="fixed inset-0 z-[300] flex items-start justify-center px-4 pt-[12vh]" role="presentation">
    <div in:fade|global out:fade|global class="absolute inset-0 bg-scrim backdrop-blur-sm" aria-hidden="true"></div>
    <Button variant="text" size="sm" class="absolute inset-0 cursor-default" tabindex="-1" aria-label={$localizedText.commandPalette.close} on:click={close}></Button>

    <!-- The field is the dialog's only tab stop (the results are chosen with the arrows, by aria-activedescendant), so
         Tab stays on it; Esc is heard wherever focus is (the window handler above). -->
    <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
    <div
      in:rise|global out:rise|global
      bind:this={dialogEl}
      class="relative w-full max-w-xl overflow-hidden rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] shadow-2xl"
      role="dialog"
      tabindex="-1"
      aria-modal="true"
      aria-label={mode === 'notes' ? $localizedText.commandPalette.quickSwitcher : $localizedText.commandPalette.title}
      on:keydown={keepFocusInDialog}
    >
      <div class="border-b border-[var(--border-subtle)] px-2.5 py-2.5">
        <!-- The kit search field, so the palette and the board read the same. -->
        <SearchField
          bind:value={query}
          bind:inputEl
          label={mode === 'notes' ? $localizedText.commandPalette.quickSwitcherPlaceholder : $localizedText.commandPalette.placeholder}
          placeholder={mode === 'notes' ? $localizedText.commandPalette.quickSwitcherPlaceholder : $localizedText.commandPalette.placeholder}
          size="md"
          clearOnEscape={false}
          clearLabel={$localizedText.header.closeSearch}
          class="monos-search-field"
          role="combobox"
          aria-expanded="true"
          aria-controls="command-palette-results"
          aria-activedescendant={filteredItems.length ? `command-palette-option-${activeIndex}` : undefined}
          aria-autocomplete="list"
          autocomplete="off"
          spellcheck="false"
        />
      </div>

      <div id="command-palette-results" role="listbox" tabindex="-1" class="max-h-[55vh] overflow-y-auto px-1.5 py-1.5">
        {#if isLoading && !filteredItems.length}
          <div class="px-2.5 py-8 text-center text-xs uppercase text-[var(--text-secondary)] tracking-[0.12em]">{$localizedText.commandPalette.loading}</div>
        {:else if filteredItems.length}
          {#if suggestedCommands.length}
            <!-- The absence is said first, then the heading stands on its own rows: the heading «Commands» over three
                 rows read as the answer to the query, and three readers of a review called the palette contradictory. -->
            <div class="px-2.5 pb-1 pt-2 text-xs normal-case text-[var(--text-tertiary)]" data-testid="palette-no-commands">
              {$localizedText.commandPalette.noCommands(freeTerm)}
            </div>
            <div class="px-2.5 pb-1 pt-2 text-[length:var(--text-whisper)] font-medium uppercase text-[var(--text-tertiary)] tracking-[0.12em]" data-testid="palette-no-commands-section">
              {$localizedText.commandPalette.suggested}
            </div>
          {/if}
          {#each filteredItems as item, index (item.type + item.id)}
            {#if (index === 0 && !suggestedCommands.length) || (index > 0 && filteredItems[index - 1].section !== item.section)}
              <div class="px-2.5 pb-1 pt-2 text-[length:var(--text-whisper)] font-medium uppercase text-[var(--text-tertiary)] tracking-[0.12em]">
                {$localizedText.commandPalette.sections[item.section]}
              </div>
            {/if}
            <!-- Hover on the wrapper: the kit button forwards click/focus/blur/keydown only, so its
                 mouseenter never fired and the highlight followed arrows but never the pointer. -->
            <!-- svelte-ignore a11y-mouse-events-have-key-events a11y-no-static-element-interactions -->
            <span class="block" on:mouseenter={() => activeIndex = index}>
              <Button variant="quiet" size="sm"
                id="command-palette-option-{index}"
                tabindex="-1"
                class="flex h-9 w-full items-center justify-between gap-3 px-2.5 text-left font-normal normal-case !tracking-normal transition max-sm:min-h-11 {activeIndex === index ? 'ui-selected !border-transparent' : 'hover:bg-[color-mix(in_srgb,var(--bg-secondary)_70%,transparent)]'}"
                role="option"
                aria-selected={activeIndex === index}
                on:click={() => selectItem(item)}
              >
                <span class="flex min-w-0 items-baseline gap-2 tracking-normal">
                  <span class="min-w-0 truncate text-sm font-medium tracking-normal text-[var(--text-primary)]">{item.label}</span>
                  {#if item.detail}
                    <span class="max-sm:hidden truncate text-xs font-normal tracking-normal text-[var(--text-tertiary)]">{item.detail}</span>
                  {/if}
                </span>
                <!-- A key combination is a promise a phone cannot keep: below sm the palette lists names and nothing else. -->
                {#if item.shortcut}
                  <span class="max-sm:hidden shrink-0 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_55%,transparent)] px-1.5 py-0.5 font-mono text-[length:var(--text-whisper)] leading-none tracking-normal text-[var(--text-tertiary)]">{item.shortcut}</span>
                {/if}
              </Button>
            </span>
          {/each}
          {#if isLoading}
            <div class="px-2.5 py-2 text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">{$localizedText.commandPalette.loading}</div>
          {/if}
        {:else if error}
          <div class="px-2.5 py-8 text-sm text-[var(--red-text)]">{error}</div>
        {:else}
          <div class="px-2.5 py-8 text-center text-xs uppercase text-[var(--text-secondary)] tracking-[0.12em]">
            {$localizedText.commandPalette.noResults}
          </div>
        {/if}
      </div>

      <div class="flex items-center justify-between border-t border-[var(--border-subtle)] px-2.5 py-2 text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">
        <span>{mode === 'notes' ? $localizedText.commandPalette.quickSwitcher : $localizedText.commandPalette.title}</span>
        <div class="hidden items-center gap-1.5 normal-case tracking-normal sm:flex">
          <span class="rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_55%,transparent)] px-1.5 py-0.5 font-mono leading-none">↑↓</span>
          <span class="rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_55%,transparent)] px-1.5 py-0.5 font-mono leading-none">Enter</span>
          <span class="rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_55%,transparent)] px-1.5 py-0.5 font-mono leading-none">Esc</span>
        </div>
      </div>
    </div>
  </div>
{/if}
