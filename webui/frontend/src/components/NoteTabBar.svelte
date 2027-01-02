<script>
  import { createIndicator, fade, listFlip } from '../lib/motion.js';
  import { createEventDispatcher } from 'svelte';
  import { X } from 'lucide-svelte';
  import { openTabs } from '../lib/open-tabs.js';
  import { locale } from '../lib/strings.js';

  export let activeId = '';
  export let activePath = '';

  const dispatch = createEventDispatcher();
  const { send, receive } = createIndicator();

  function normPath(p) {
    return String(p || '').replace(/^notes\/?/, '').trim();
  }

  // Both come as arguments: the template reads a call's arguments, not what the function looks at inside.
  function isActive(tab, id, path) {
    if (id && tab.id && tab.id === id) return true;
    const ap = normPath(path);
    const tp = normPath(tab.path);
    return Boolean(ap && tp && tp === ap);
  }

  function handleKeydown(event) {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const codeMatch = /^Digit([1-9])$/.exec(String(event.code || ''));
    const digit = codeMatch ? Number(codeMatch[1]) : Number(event.key);
    if (!Number.isInteger(digit) || digit < 1 || digit > 9) return;
    const tab = $openTabs[digit - 1];
    if (!tab) return;
    event.preventDefault();
    dispatch('select', tab);
  }

  function handleAuxClick(event, tab) {
    if (event.button === 1) {
      event.preventDefault();
      dispatch('close', tab);
    }
  }
</script>

<svelte:window on:keydown={handleKeydown} />

{#if $openTabs.length >= 2}
  <div
    role="tablist"
    aria-label={$locale === 'ru' ? 'Открытые заметки' : 'Open notes'}
    data-testid="note-tab-bar"
    class="flex h-8 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_50%,transparent)] px-2 max-sm:h-auto max-sm:min-h-[calc(2.75rem+var(--safe-top))] max-sm:pt-[var(--safe-top)]"
  >
    {#each $openTabs as tab (tab.id || tab.path)}
      {@const active = isActive(tab, activeId, activePath)}
      <div
        animate:listFlip in:fade out:fade
        class="group relative flex h-7 max-w-[13rem] shrink-0 items-center border-b-2 border-transparent px-2 text-xs transition max-sm:h-10 {active ? 'bg-[var(--bg-primary)] font-medium text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[color-mix(in_srgb,var(--bg-primary)_50%,transparent)] hover:text-[var(--text-primary)]'}"
        on:auxclick={(e) => handleAuxClick(e, tab)}
      >
        {#if active}
          <span in:receive={{ key: 'tab' }} out:send={{ key: 'tab' }} class="absolute inset-x-0 -bottom-0.5 h-0.5 bg-[var(--monos-cta)]" aria-hidden="true"></span>
        {/if}
        <button
          type="button"
          role="tab"
          aria-selected={active}
          class="min-w-0 flex-1 truncate text-left"
          title={tab.title}
          on:click={() => dispatch('select', tab)}
        >
          {tab.title}
        </button>
        <button
          type="button"
          class="ml-1.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-ui text-[var(--text-tertiary)] opacity-70 hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] hover:opacity-100 max-sm:h-9 max-sm:w-9"
          aria-label={$locale === 'ru' ? `Закрыть ${tab.title}` : `Close ${tab.title}`}
          on:click|stopPropagation={() => dispatch('close', tab)}
        >
          <X size="12" strokeWidth="1.7" aria-hidden="true" />
        </button>
      </div>
    {/each}
  </div>
{/if}
