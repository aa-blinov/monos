<script>
  import { createEventDispatcher } from 'svelte';
  import { Button, IconButton, SearchField } from '@monos/ui';
  import { searchQuery, searchResults, searchHasMore, searchTotal, searchError, isSearching } from '../stores.js';
  import { runSearch, clearSearchResults } from '../lib/search-results.js';
  import { pop } from '@monos/ui';
  import { loadTagsRequest } from '../lib/sidebar-api.js';
  import { localizedText } from '../lib/strings.js';
  import { isMacPlatform } from '../lib/shortcut-label.js';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { cloudSession } from '../lib/cloud/session.js';
  import CloudSessionBar from './CloudSessionBar.svelte';
  import { Bookmark, Clipboard, ArrowLeft, FolderPlus, Menu, PanelLeft, Plus, Search } from 'lucide-svelte';

  const dispatch = createEventDispatcher();

  // The runtime is installed before the app mounts and changes only across a
  // full document reload, so one capability snapshot per mount is the truth.
  const vault = getVaultRuntime();
  const isCloud = vault.mode === 'cloud';
  const navButtonClass = isCloud
    ? 'inline-flex h-11 w-11 lg:h-8 lg:w-8 shrink-0 items-center justify-center rounded-ui text-[var(--text-secondary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)]'
    : 'inline-flex h-11 w-11 lg:h-10 lg:w-10 shrink-0 items-center justify-center rounded-ui text-[var(--text-secondary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)]';
  const topIconClass = isCloud ? 'h-5 w-5 lg:h-4 lg:w-4' : 'h-5 w-5';
  const can = (name) => vault.capabilities.includes(name);
  const caps = { search: can('search'), tags: can('tags.list'), tree: can('tree.read'), create: can('notes.create') };

  export let showBack = false;
  export let showSearch = true;
  export let title = '';
  export let onOpenQuickSearch = null;
  export let sidebarOpen = false;
  export let showCloudAccount = true;
  // The way to write, in the one bar a phone always shows: a floating button over the cards covered what it was
  // supposed to help with.
  export let newFolderInHeader = false;
  export let newNoteInHeader = false;

  let searchTimer;
  let searchInputEl;
  let allTags = [];
  let tagsRequestId = 0;
  let tagSuggestionsDismissed = false;
  let activeTagIndex = -1;
  let tagSuggestionEl = null;

  async function loadTags() {
    // Tag suggestions need tags.list; without the capability no request is made.
    if (!caps.tags) return;
    const reqId = ++tagsRequestId;
    try {
      const list = await loadTagsRequest();
      if (reqId === tagsRequestId) allTags = Array.isArray(list) ? list : [];
    } catch {}
  }

  $: tagFilter = $searchQuery.startsWith('#') ? $searchQuery.slice(1) : '';
  $: filteredTags = allTags.filter(t => t.toLowerCase().includes(tagFilter.toLowerCase()));
  $: showTagSuggestions = $searchQuery.startsWith('#') && filteredTags.length > 0 && !tagSuggestionsDismissed;
  $: if (!showTagSuggestions) activeTagIndex = -1;
  $: if (activeTagIndex >= filteredTags.length) activeTagIndex = filteredTags.length - 1;

  function pickTagSuggestion(tag) {
    clearTimeout(searchTimer);
    tagSuggestionsDismissed = true;
    activeTagIndex = -1;
    $searchQuery = `#${tag} `;
    doSearch();
  }

  function handleSearchKeydown(event) {
    const key = event.detail?.key;
    if (showTagSuggestions && key === 'ArrowDown') {
      event.detail.preventDefault();
      activeTagIndex = (activeTagIndex + 1) % filteredTags.length;
      tagSuggestionEl?.querySelectorAll('button')[activeTagIndex]?.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    if (showTagSuggestions && key === 'ArrowUp') {
      event.detail.preventDefault();
      activeTagIndex = activeTagIndex <= 0 ? filteredTags.length - 1 : activeTagIndex - 1;
      tagSuggestionEl?.querySelectorAll('button')[activeTagIndex]?.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    if (showTagSuggestions && key === 'Enter' && activeTagIndex >= 0 && filteredTags[activeTagIndex]) {
      event.detail.preventDefault();
      pickTagSuggestion(filteredTags[activeTagIndex]);
      return;
    }
    if (key !== 'Escape') return;
    if (showTagSuggestions) {
      event.detail.preventDefault();
      tagSuggestionsDismissed = true;
      activeTagIndex = -1;
      return;
    }
    if ($searchQuery) {
      event.detail.preventDefault();
      clearSearch();
    } else {
      clearSearch();
    }
  }

  async function doSearch() {
    if (!caps.search) return;
    await runSearch($searchQuery);
  }

  function handleSearchInput() {
    clearTimeout(searchTimer);
    tagSuggestionsDismissed = false;
    activeTagIndex = -1;

    if (!$searchQuery.trim()) {
      clearSearchResults();
      return;
    }

    searchTimer = setTimeout(doSearch, 300);
  }

  function clearSearch() {
    clearTimeout(searchTimer);
    $searchQuery = '';
    clearSearchResults();
    // The kit's clear button leaves the DOM with the query, taking focus with it; hand it back to the field.
    searchInputEl?.focus();
  }

  function toggleSidebar() { dispatch('toggleSidebar'); }
  function goHome() { dispatch('goHome'); }
  function createQuickNote() { dispatch('createQuickNote'); }
  function newFolder() { dispatch('newFolder'); }
  function newNote() { dispatch('newNote'); }
  $: sidebarToggleLabel = sidebarOpen ? $localizedText.header.closeSidebar : $localizedText.header.openSidebar;
  $: isCenteredSearch = showSearch && caps.search;
  const searchShortcut = isMacPlatform() ? '⌘K' : 'Ctrl K';
  export function openSearch() {
    if (!showSearch || !caps.search) return;
    searchInputEl?.focus();
  }
</script>

<!-- The top row is one height with the note's own top row and the sidebar's heading: 56px, a 40px control
     with 8px above and below. The back arrow and the sidebar toggle are the same button in the same place, so
     they must not step down by four pixels when the screen changes. -->
<header
  class="window-drag-bar window-top-row window-content-bar relative min-h-14 items-center gap-1 border-b border-[var(--monos-hairline)] bg-[var(--bg-primary)] sm:gap-2 {isCenteredSearch ? 'flex sm:grid sm:grid-cols-[minmax(auto,1fr)_minmax(0,36rem)_minmax(auto,1fr)]' : 'flex'}"
  data-sidebar-open={sidebarOpen ? 'true' : 'false'}
>
  <div class="flex shrink-0 items-center gap-1 sm:gap-2 {isCenteredSearch ? 'sm:justify-self-start' : ''}">
    {#if showBack}
      <IconButton
        bare
        on:click={goHome}
        class={navButtonClass}
        label={$localizedText.header.back}
      >
        <ArrowLeft class={topIconClass} strokeWidth="1.7" aria-hidden="true" />
      </IconButton>
      {#if caps.tree}
      <IconButton
        bare
        on:click={toggleSidebar}
        class={navButtonClass}
        label={sidebarToggleLabel}
      >
        <!-- Three lines: the toggle is navigation, and a panel with a fold read as a picture of two panes. -->
        {#if isCloud}
          <PanelLeft class="hidden h-4 w-4 lg:block" strokeWidth="1.7" aria-hidden="true" />
          <Menu class="h-5 w-5 lg:hidden" strokeWidth="1.7" aria-hidden="true" />
        {:else}
          <Menu class={topIconClass} strokeWidth="1.7" aria-hidden="true" />
        {/if}
      </IconButton>
      {/if}
    {:else}
      {#if caps.tree}
      <IconButton
        bare
        on:click={toggleSidebar}
        class={navButtonClass}
        label={sidebarToggleLabel}
      >
        <!-- Three lines: the toggle is navigation, and a panel with a fold read as a picture of two panes. -->
        {#if isCloud}
          <PanelLeft class="hidden h-4 w-4 lg:block" strokeWidth="1.7" aria-hidden="true" />
          <Menu class="h-5 w-5 lg:hidden" strokeWidth="1.7" aria-hidden="true" />
        {:else}
          <Menu class={topIconClass} strokeWidth="1.7" aria-hidden="true" />
        {/if}
      </IconButton>
      {/if}
    {/if}
  </div>

  {#if showSearch}
  {#if caps.search}
  <div class="flex min-w-0 flex-1 items-center justify-center sm:w-full sm:justify-self-center">
  <div class="window-search-wrap relative mx-auto flex min-w-0 flex-1 max-w-xl">
    <SearchField
      bind:value={$searchQuery}
      bind:inputEl={searchInputEl}
      placeholder={$localizedText.header.search}
      label={$localizedText.header.search}
      title={$localizedText.header.searchHint}
      class="flex-1 monos-search-field"
      clearLabel={$localizedText.header.closeSearch}
      clearOnEscape={false}
      on:input={handleSearchInput}
      on:clear={clearSearch}
      on:keydown={handleSearchKeydown}
      on:focus={() => { tagSuggestionsDismissed = false; loadTags(); }}
    >
      <svelte:fragment slot="trailing">
        {#if $searchQuery}
          {#if can('savedSearches')}
            <IconButton bare
              type="button"
              data-testid="save-current-search"
              on:click={() => dispatch('saveSearch', $searchQuery)}
              class="inline-flex h-6 w-6 items-center justify-center rounded-ui text-[var(--text-secondary)] transition hover:bg-[color-mix(in_srgb,var(--bg-tertiary)_35%,transparent)] hover:text-[var(--text-primary)] max-sm:h-9 max-sm:w-9"
              label={$localizedText.savedSearches.save}
            >
              <Bookmark size="12" strokeWidth="1.7" aria-hidden="true" />
            </IconButton>
          {/if}
        {:else}
          <span class="hidden sm:inline-flex pointer-events-none select-none translate-x-6 items-center rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-primary)] px-1.5 py-0.5 font-mono text-[length:var(--text-whisper)] leading-none text-[var(--text-tertiary)]" aria-hidden="true">{searchShortcut}</span>
        {/if}
      </svelte:fragment>
    </SearchField>
    {#if showTagSuggestions}
      <!-- A labelled group of buttons, not a listbox: there is no activedescendant here (focus stays
           in the field and the tags are tabbed to), so option roles would promise a pattern the
           interaction does not implement. -->
      <div bind:this={tagSuggestionEl} in:pop out:pop id="header-tag-suggestions" role="group" aria-label={$localizedText.tags.title} class="absolute top-full left-0 mt-2 bg-[var(--bg-primary)] border border-[var(--border-subtle)] shadow-overlay z-50 max-h-48 overflow-y-auto w-full rounded-ui">
        <div class="px-3 pb-1 pt-2.5 text-[length:var(--text-whisper-lg)] font-bold uppercase text-[var(--text-tertiary)] tracking-[0.2em]">{$localizedText.tags.title}</div>
        {#each filteredTags as tag, index}
          <Button variant="text" size="sm"
            on:click={() => pickTagSuggestion(tag)}
            class="flex w-full items-center justify-start text-left px-3 py-2.5 text-sm normal-case tracking-normal hover:bg-[var(--bg-secondary)] transition {index === activeTagIndex ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]' : ''}"
          >#{tag}</Button>
        {/each}
      </div>
    {/if}
  </div>
  </div>
  {:else}
  <div class="flex-1"></div>
  {/if}
{:else if isCloud && title}
  <span class="ml-1 min-w-0 flex-1 truncate text-sm font-medium text-[var(--text-secondary)]" data-testid="header-section-title">{title}</span>
  {#if caps.search && onOpenQuickSearch}
    <button
      type="button"
      data-testid="header-quick-search"
      on:click={onOpenQuickSearch}
      class="hidden h-8 shrink-0 items-center gap-2 rounded-ui border border-[var(--monos-hairline)] bg-[color-mix(in_srgb,var(--bg-secondary)_45%,transparent)] px-2.5 text-xs text-[var(--text-tertiary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] md:inline-flex"
    >
      <Search size="14" strokeWidth="1.7" aria-hidden="true" />
      <span>{$localizedText.header.search}</span>
      <span class="rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-primary)] px-1.5 py-0.5 font-mono text-[length:var(--text-whisper)] leading-none text-[var(--text-tertiary)]">{searchShortcut}</span>
    </button>
  {/if}
{:else}
  <div class="flex-1"></div>
{/if}
  <div class="flex shrink-0 items-center justify-end gap-1 sm:gap-2 {isCenteredSearch ? 'sm:justify-self-end' : ''}">
    {#if newFolderInHeader && caps.tree}
      <Button
        variant="text"
        size="sm"
        type="button"
        data-testid="header-new-folder"
        title={$localizedText.app.board.newFolderAria}
        aria-label={$localizedText.app.board.newFolderAria}
        class="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-ui !border-0 bg-transparent !p-0 hover:bg-transparent active:bg-transparent max-sm:min-h-11"
        on:click={newFolder}
      >
        <span class="inline-flex h-9 w-9 items-center justify-center rounded-ui border border-[var(--monos-hairline)] text-[var(--text-secondary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]">
          <FolderPlus size="16" strokeWidth="1.7" aria-hidden="true" />
        </span>
        <span class="sr-only">{$localizedText.app.board.newFolderAria}</span>
      </Button>
    {/if}
    {#if newNoteInHeader && caps.create}
      <!-- A 44px tap target holding a 36px visual mark so it aligns optically with the 36px Avatar on phones. -->
      <Button
        variant="text"
        size="sm"
        type="button"
        data-testid="header-new-note"
        title={$localizedText.app.board.newNoteAria}
        aria-label={$localizedText.app.board.newNoteAria}
        class="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-ui !border-0 bg-transparent !p-0 hover:bg-transparent active:bg-transparent max-sm:min-h-11"
        on:click={newNote}
      >
        <span class="monos-cta inline-flex h-9 w-9 items-center justify-center rounded-ui border transition">
          <Plus size="16" strokeWidth="1.7" aria-hidden="true" />
        </span>
        <span class="sr-only">{$localizedText.app.board.newNoteAria}</span>
      </Button>
    {/if}
    {#if showSearch && caps.tree && !isCloud}
    <IconButton
      bare
      data-testid="header-quick-note"
      on:click={createQuickNote}
      class="inline-flex h-11 w-11 lg:h-10 lg:w-10 shrink-0 items-center justify-center rounded-ui text-[var(--text-tertiary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)]"
      label={$localizedText.sidebar.quickNoteFromClipboard}
    >
      <Clipboard class="h-5 w-5" strokeWidth="1.7" aria-hidden="true" />
    </IconButton>
    {/if}
    {#if isCloud && showCloudAccount && $cloudSession.user}
      <CloudSessionBar
        user={$cloudSession.user}
        verified={$cloudSession.status === 'verified'}
        on:openSettings={() => dispatch('openSettings')}
        on:openInbox={() => dispatch('openInbox')}
      />
    {/if}
  </div>
</header>
