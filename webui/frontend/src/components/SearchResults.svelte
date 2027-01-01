<script>
  import { createEventDispatcher } from 'svelte';
  import { Button } from '@monos/ui';
  import NoteBoard from './NoteBoard.svelte';
  import PageLoader from './PageLoader.svelte';
  import { locale, localizedText } from '../lib/strings.js';
  import { runSearch, searchMode } from '../lib/search-results.js';

  export let query = '';
  export let results = [];
  export let hasMore = false;
  export let total = 0;
  export let loadingMore = false;
  export let isSearching = false;
  export let error = '';
  export let mobile = false;

  const dispatch = createEventDispatcher();
  const MODES = [
    { id: 'hybrid', ru: 'Умный', en: 'Hybrid' },
    { id: 'semantic', ru: 'По смыслу', en: 'Semantic' },
    { id: 'exact', ru: 'Точный', en: 'Exact' },
  ];

  function pickMode(nextMode) {
    if ($searchMode === nextMode) return;
    searchMode.set(nextMode);
    if (query.trim()) void runSearch(query);
  }
</script>

<div class="safe-bottom-scroll h-full overflow-y-auto px-4 lg:px-12 py-6 lg:py-8" data-board-scroll>
  <div class="mx-auto mb-4 flex max-w-6xl justify-end">
    <div class="inline-flex items-center gap-1 rounded-ui border border-[var(--border-subtle)] p-0.5" role="group" aria-label={$locale === 'ru' ? 'Режим поиска' : 'Search mode'}>
      {#each MODES as m (m.id)}
        <button
          type="button"
          data-testid="search-mode-{m.id}"
          aria-pressed={$searchMode === m.id}
          class="rounded-ui px-2.5 py-1 text-xs transition max-sm:min-h-9 {$searchMode === m.id ? 'ui-selected font-semibold text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
          on:click={() => pickMode(m.id)}
        >{$locale === 'ru' ? m.ru : m.en}</button>
      {/each}
    </div>
  </div>
  {#if results.length > 0}
    <div class="mx-auto max-w-6xl">
      <div class="mb-6 flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <div class="text-[length:var(--text-whisper)] uppercase text-[var(--text-secondary)] tracking-[0.12em]">{$localizedText.searchResults.heading}</div>
          <div class="mt-1 text-sm text-[var(--text-secondary)]" role="status">{$localizedText.searchResults.matches(total || results.length, query)}</div>
        </div>
      </div>
      <div class="transition-opacity duration-150 {isSearching ? 'opacity-60' : 'opacity-100'}">
        <NoteBoard
          notes={results}
          {query}
          highlight={true}
          {mobile}
          on:openFull={(e) => dispatch('openResult', e.detail)}
          on:reveal={(e) => dispatch('reveal', e.detail)}
        />
      </div>
      {#if hasMore}
        <div class="mt-6 flex justify-center">
          <Button
            variant="secondary"
            size="md"
            type="button"
            disabled={loadingMore}
            data-testid="search-more"
            class="font-medium normal-case tracking-normal"
            on:click={() => dispatch('loadMore')}
          >{loadingMore ? $localizedText.searchResults.loadingMore : $localizedText.searchResults.loadMore(results.length, total || results.length)}</Button>
        </div>
      {/if}
    </div>
  {:else if isSearching}
    <PageLoader label={$localizedText.searchResults.searching} />
  {:else if error}
    <div class="flex min-h-32 py-8 flex-col items-center justify-center gap-3 px-4 text-center" role="alert" data-testid="search-error">
      <p class="max-w-md text-sm text-[var(--red-text)]">{error === 'search_failed' ? $localizedText.cloud.errors.network : error}</p>
      <div class="flex flex-wrap items-center justify-center gap-2">
        <Button variant="secondary" size="sm" type="button" class="normal-case tracking-normal font-medium" on:click={() => dispatch('retry')}>{$localizedText.cloud.retry}</Button>
        <Button variant="text" size="sm" type="button" class="normal-case tracking-normal font-medium" on:click={() => dispatch('clear')}>{$localizedText.searchResults.clear}</Button>
      </div>
    </div>
  {:else}
    <div class="flex min-h-32 py-8 flex-col items-center justify-center gap-3 px-4 text-center" role="status">
      <span class="text-xs uppercase opacity-70 tracking-[0.12em]">{$localizedText.searchResults.noResults}</span>
      <p class="max-w-md text-sm text-[var(--text-secondary)]">{$localizedText.searchResults.noResultsHint}</p>
      <Button variant="text" size="sm"
        type="button"
        class="inline-flex min-h-9 items-center text-xs font-medium normal-case tracking-normal text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
        on:click={() => dispatch('clear')}
      >{$localizedText.searchResults.clear}</Button>
    </div>
  {/if}
</div>
