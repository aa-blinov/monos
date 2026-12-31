<script>
  import { createEventDispatcher } from 'svelte';

  /** @type {Array<{ id: string, label: string, count?: number | null, testid?: string }>} */
  export let tabs = [];
  export let active = '';
  export let ariaLabel = '';
  export let testid = '';
  export let fullWidth = false;

  const dispatch = createEventDispatcher();

  function selectTab(id) {
    if (id === active) return;
    active = id;
    dispatch('change', id);
  }

  function handleKeydown(event, idx) {
    if (!tabs.length) return;
    let nextIdx = -1;
    if (event.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = tabs.length - 1;
    if (nextIdx === -1) return;
    event.preventDefault();
    const target = tabs[nextIdx];
    selectTab(target.id);
    const parent = event.currentTarget?.parentElement;
    parent?.querySelectorAll('[role="tab"]')?.[nextIdx]?.focus?.();
  }
</script>

<div
  class="inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_55%,transparent)] p-1 {fullWidth ? 'grid w-full grid-flow-col auto-cols-fr gap-1' : ''}"
  role="tablist"
  aria-label={ariaLabel}
  data-testid={testid || undefined}
>
  {#each tabs as tab, idx (tab.id)}
    <button
      type="button"
      role="tab"
      aria-selected={active === tab.id}
      tabindex={active === tab.id ? 0 : -1}
      data-testid={tab.testid || undefined}
      class="inline-flex h-7 max-sm:min-h-10 items-center justify-center gap-1 rounded-ui px-2 text-xs font-medium normal-case tracking-normal whitespace-nowrap transition {active === tab.id ? 'bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
      on:click={() => selectTab(tab.id)}
      on:keydown={(e) => handleKeydown(e, idx)}
    >
      <slot name="icon" {tab} />
      <span class="truncate">{tab.label}</span>
      {#if tab.count !== undefined && tab.count !== null}
        <span class="tabular-nums opacity-85">({tab.count})</span>
      {/if}
    </button>
  {/each}
</div>
