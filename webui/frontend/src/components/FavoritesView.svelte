<script>
  import { fade, listFlip } from '../lib/motion.js';
  import { createEventDispatcher, onMount } from 'svelte';
  import { Button } from '@monos/ui';
  import { Star } from 'lucide-svelte';
  import { displayFolderName, localizedText, locale } from '../lib/strings.js';
  import { relativeDay } from '../lib/date-format.js';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { loadFavoriteNotes, setFavoriteRequest } from '../lib/favorites.js';
  import { getViewCache, setViewCache } from '../lib/cloud/view-cache.js';
  import EmptyState from './EmptyState.svelte';
  import PageLoader from './PageLoader.svelte';

  // The notes marked as favorites, apart from the pinned ones. A click opens a note; the star takes it off the list.
  const dispatch = createEventDispatcher();

  const cachedFavorites = getViewCache('favorites');
  const isCloud = (() => { try { return getVaultRuntime().mode === 'cloud'; } catch { return false; } })();
  let rows = Array.isArray(cachedFavorites) ? cachedFavorites : [];
  let status = Array.isArray(cachedFavorites) ? 'ready' : 'loading';
  let actionError = '';
  let loadSeq = 0;
  let readyDispatched = false;

  function emitReady() {
    if (readyDispatched) return;
    readyDispatched = true;
    dispatch('ready');
  }

  async function load() {
    const seq = ++loadSeq;
    try {
      const loaded = await loadFavoriteNotes();
      if (seq !== loadSeq) return;
      rows = loaded;
      setViewCache('favorites', loaded);
      status = 'ready';
    } catch (error) {
      if (seq !== loadSeq) return;
      console.error('Failed to load favorites:', error);
      if (rows.length === 0) status = 'error';
      else actionError = $localizedText.favorites.loadFailed;
    } finally {
      if (seq === loadSeq) emitReady();
    }
  }
  onMount(load);

  async function remove(row) {
    const prev = rows;
    actionError = '';
    rows = rows.filter((item) => item.path !== row.path);
    try {
      await setFavoriteRequest(row.id ? row : row.path, false);
      setViewCache('favorites', rows);
    } catch (error) {
      console.error('Failed to remove the favourite:', error);
      rows = prev;
      actionError = $localizedText.favorites.removeFailed;
    }
  }

  const open = (row) => dispatch('navigate', { ...(row.id ? { id: row.id } : {}), path: row.path, name: row.title, isDir: false });
</script>

<section class="h-full overflow-y-auto px-4 py-4 sm:py-6 lg:px-12 lg:py-8" data-testid="favorites-view">
  <div class="mx-auto max-w-5xl space-y-6">
    <div class="mb-6">
      <h1 class="truncate font-serif text-3xl tracking-tight">{$localizedText.favorites.title}</h1>
      <p class="mt-2 max-w-xl text-sm leading-relaxed text-[var(--text-secondary)]">{$localizedText.favorites.hint}</p>
    </div>

    {#if actionError}
      <div role="alert" class="flex flex-wrap items-center justify-between gap-2 rounded-ui border border-[color-mix(in_srgb,var(--red)_35%,transparent)] bg-[color-mix(in_srgb,var(--red)_10%,transparent)] px-3 py-2 text-xs text-[var(--red-text)]">
        <span>{actionError}</span>
        <Button variant="text" size="sm" type="button" class="normal-case tracking-normal font-medium" on:click={() => { actionError = ''; }}>{$localizedText.modal.close}</Button>
      </div>
    {/if}

    {#if status === 'loading'}
      <PageLoader label={$localizedText.favorites.loading} />
    {:else if status === 'error'}
      <div role="alert" class="flex flex-wrap items-center justify-between gap-2 rounded-ui border border-[color-mix(in_srgb,var(--red)_35%,transparent)] bg-[color-mix(in_srgb,var(--red)_10%,transparent)] px-3 py-2 text-xs text-[var(--red-text)]">
        <span>{$localizedText.favorites.loadFailed}</span>
        <Button variant="secondary" size="sm" type="button" class="normal-case tracking-normal font-medium" on:click={() => { status = 'loading'; void load(); }}>{$localizedText.cloud.retry}</Button>
      </div>
    {:else if rows.length === 0}
      <EmptyState title={$localizedText.favorites.emptyTitle} hint={isCloud ? $localizedText.favorites.cloudEmpty : $localizedText.favorites.empty} />
    {:else}
      <ul in:fade class="rounded-ui divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)]" data-testid="favorites-list">
        {#each rows as row (row.path)}
          {@const folderLabel = row.category ? displayFolderName(row.category, $localizedText) : ''}
          {@const dayLabel = row.modified ? relativeDay(row.modified, $locale, { today: $localizedText.app.board.today, yesterday: $localizedText.app.board.yesterday }) : ''}
          <li animate:listFlip in:fade out:fade class="flex items-center gap-1" data-testid="favorite-row">
            <Button variant="text" size="md"
              type="button"
              class="min-h-11 min-w-0 flex-1 justify-start border-0 bg-transparent px-4 py-2 text-left normal-case tracking-normal transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_50%,transparent)]"
              on:click={() => open(row)}
            >
              <span class="min-w-0 text-left">
                <span class="block truncate text-sm font-bold text-[var(--text-primary)]">{row.title}</span>
                <span class="block truncate text-[length:var(--text-whisper)] font-normal text-[var(--text-tertiary)]">
                  {folderLabel}{folderLabel && dayLabel ? ', ' : ''}{dayLabel}
                </span>
              </span>
            </Button>
            <Button variant="text" size="sm"
              type="button"
              aria-label={`${$localizedText.favorites.remove}: ${row.title}`}
              title={$localizedText.favorites.remove}
              data-testid="favorite-remove"
              class="mr-2 inline-flex h-11 w-11 shrink-0 items-center justify-center border-0 bg-transparent text-[var(--text-primary)] transition hover:opacity-60"
              on:click={() => remove(row)}
            >
              <Star size="16" strokeWidth="1.7" fill="currentColor" aria-hidden="true" />
            </Button>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</section>
