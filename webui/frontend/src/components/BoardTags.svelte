<script>
  /**
   * Inline tag filter control for the single-row board toolbar.
   * Opens a searchable list of every tag with counts; when a tag is active on desktop,
   * an active removable chip sits right beside the button.
   */
  import { pop } from '../lib/motion.js';
  import { createEventDispatcher, tick } from 'svelte';
  import { Check, ChevronDown, Tag, X } from 'lucide-svelte';
  import { boardTag, homeTags } from '../lib/dashboard.js';
  import { filterTagStats } from '../lib/tags.js';
  import { localizedText } from '../lib/strings.js';
  import { Button, FilterChip, SearchField } from '@monos/ui';

  const dispatch = createEventDispatcher();

  let open = false;
  let filter = '';
  let inputEl = null;
  let root = null;
  let activeIndex = -1;
  let listEl = null;

  $: stats = $homeTags || [];
  $: visible = filterTagStats(stats, filter);
  $: if (!open) activeIndex = -1;
  $: if (activeIndex >= visible.length) activeIndex = visible.length - 1;

  function pick(tag) {
    close();
    dispatch('choose', tag);
  }

  function clearTag() {
    dispatch('choose', '');
  }

  async function toggle() {
    open = !open;
    filter = '';
    if (open) {
      await tick();
      inputEl?.focus();
    }
  }

  function close() {
    open = false;
  }

  function onWindowClick(event) {
    if (open && root && !root.contains(event.target)) close();
  }

  function onKeydown(event) {
    if (!open) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
      root?.querySelector('[data-testid="board-tags-more"]')?.focus();
    } else if (event.key === 'ArrowDown' && visible.length > 0) {
      event.preventDefault();
      activeIndex = (activeIndex + 1) % visible.length;
      listEl?.querySelectorAll('[data-testid="board-tag-option"]')[activeIndex]?.scrollIntoView?.({ block: 'nearest' });
    } else if (event.key === 'ArrowUp' && visible.length > 0) {
      event.preventDefault();
      activeIndex = activeIndex <= 0 ? visible.length - 1 : activeIndex - 1;
      listEl?.querySelectorAll('[data-testid="board-tag-option"]')[activeIndex]?.scrollIntoView?.({ block: 'nearest' });
    } else if (event.key === 'Enter' && activeIndex >= 0 && visible[activeIndex]) {
      event.preventDefault();
      const entry = visible[activeIndex];
      pick($boardTag === entry.tag ? '' : entry.tag);
    }
  }
</script>

<svelte:window on:click={onWindowClick} on:keydown={onKeydown} />

{#if stats.length > 0}
  <div class="flex min-w-0 items-center gap-1.5" role="group" aria-label={$localizedText.app.board.tagsLabel} data-testid="board-tags">
    <div class="sm:relative shrink-0" bind:this={root}>
      <FilterChip
        active={Boolean($boardTag) || open}
        data-testid="board-tags-more"
        aria-haspopup="dialog"
        aria-expanded={open}
        class="h-9 max-sm:h-11 max-w-36 shrink-0 px-2 font-medium normal-case tracking-normal sm:max-w-none {open ? '!border-transparent bg-[var(--bg-secondary)] text-[var(--text-primary)]' : '!border-transparent bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'} {$boardTag ? 'max-sm:monos-pill-active' : ''}"
        on:click={toggle}
      >
        <Tag size="14" strokeWidth="1.7" class="shrink-0" aria-hidden="true" />
        <span class="min-w-0 truncate sm:hidden">{$boardTag || $localizedText.app.board.tagsLabel}</span>
        <span class="hidden sm:inline">{$localizedText.app.board.tagsLabel}</span>
        <ChevronDown size="12" strokeWidth="1.7" class="shrink-0 transition-transform {open ? 'rotate-180' : ''}" aria-hidden="true" />
      </FilterChip>
      {#if open}
        <div
          in:pop out:pop
          class="absolute top-full z-40 mt-2 max-sm:inset-x-0 max-sm:w-auto sm:left-0 sm:right-auto sm:w-[min(18rem,calc(100vw-2rem))] rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-primary)] p-2 shadow-overlay"
          data-testid="board-tags-menu"
          role="dialog"
          aria-label={$localizedText.app.board.tagsLabel}
        >
          <SearchField
            data-testid="board-tags-filter"
            placeholder={$localizedText.tags.filter}
            label={$localizedText.tags.filter}
            clearLabel={$localizedText.header.closeSearch}
            class="monos-search-field"
            bind:value={filter}
            bind:inputEl
            on:input={() => { activeIndex = -1; }}
          />
          <ul bind:this={listEl} class="mt-2 max-h-72 overflow-y-auto">
            {#each visible as entry, index (entry.tag)}
              <li>
                <Button
                  variant="text"
                  size="sm"
                  data-testid="board-tag-option"
                  aria-pressed={$boardTag === entry.tag}
                  class="w-full justify-start max-sm:min-h-11 normal-case tracking-normal {$boardTag === entry.tag ? 'monos-pill-active font-semibold text-[var(--text-primary)]' : index === activeIndex ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'}"
                  on:click={() => pick($boardTag === entry.tag ? '' : entry.tag)}
                >
                  <span class="min-w-0 flex-1 truncate text-left">{entry.tag}</span>
                  {#if $boardTag === entry.tag}<Check size="12" strokeWidth="1.7" class="shrink-0 text-[var(--ui-accent-text)]" aria-hidden="true" />{/if}
                  <span class="tabular-nums text-[var(--text-tertiary)]">{entry.count}</span>
                </Button>
              </li>
            {:else}
              <li class="px-2 py-3 text-center text-xs text-[var(--text-tertiary)]">{$localizedText.tags.emptyFiltered}</li>
            {/each}
          </ul>
        </div>
      {/if}
    </div>
    {#if $boardTag}
      <FilterChip
        active={true}
        data-testid="board-tag-active"
        title={$localizedText.app.board.clearTag}
        class="hidden sm:inline-flex h-9 max-w-[12rem] shrink-0 monos-pill-active font-medium normal-case tracking-normal"
        on:click={clearTag}
      >
        <span class="min-w-0 truncate">{$boardTag}</span>
        <X size="12" strokeWidth="1.7" class="shrink-0" aria-hidden="true" />
      </FilterChip>
    {/if}
  </div>
{/if}
