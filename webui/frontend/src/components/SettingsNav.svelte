<script>
  /**
   * (The strip reaches up over the page's own padding, or text would show in the gap above it.)
   * The way round a long Settings page: one button per part, the part in view marked. On a narrow window the buttons
   * wrap into as many rows as they need — every part is in sight at once, and nothing hides past the right edge,
   * where a row that scrolls sideways says nothing about what it holds. On a wide window they are one column beside
   * the page. Both stay in sight while the page scrolls.
   */
  import { createIndicator } from '../lib/motion.js';
  import { createEventDispatcher, onMount } from 'svelte';
  import { localizedText } from '../lib/strings.js';

  /** @type {Array<{ id: string, label: string }>} */
  export let items = [];
  export let active = '';

  const dispatch = createEventDispatcher();
  const { send, receive } = createIndicator();

  // The strip is taller on a narrow window, where its buttons take two or three rows: the page reads its height from
  // this variable, so a part opened from the strip lands below the strip and not under it.
  let navEl;
  function reportHeight() {
    if (!navEl || typeof document === 'undefined') return;
    document.documentElement.style.setProperty('--settings-nav-h', `${navEl.getBoundingClientRect().height}px`);
  }
  onMount(() => {
    reportHeight();
    if (typeof ResizeObserver === 'undefined' || !navEl) return undefined;
    const observer = new ResizeObserver(reportHeight);
    observer.observe(navEl);
    return () => observer.disconnect();
  });
</script>

<nav
  aria-label={$localizedText.settings.navLabel}
  data-testid="settings-nav"
  bind:this={navEl}
  class="sticky -top-4 z-10 -mx-4 mb-6 flex flex-wrap gap-1 border-b border-[var(--monos-hairline)] bg-[var(--bg-primary)] px-4 pb-2 pt-6 sm:-top-6 sm:pt-8 lg:top-6 lg:mx-0 lg:mb-0 lg:flex-col lg:flex-nowrap lg:self-start lg:border-0 lg:bg-transparent lg:p-0"
>
  {#each items as item (item.id)}
    <button
      type="button"
      aria-current={active === item.id ? 'true' : undefined}
      data-nav-id={item.id}
      on:click={() => dispatch('go', item.id)}
      class="relative isolate inline-flex shrink-0 items-center justify-start rounded-ui border-0 px-2.5 py-1.5 text-left text-xs font-medium normal-case tracking-normal transition max-sm:min-h-11 sm:px-3 sm:py-2 sm:text-sm {active === item.id
        ? 'font-semibold text-[var(--text-primary)]'
        : 'text-[var(--text-secondary)] hover:bg-[color-mix(in_srgb,var(--bg-secondary)_70%,transparent)] hover:text-[var(--text-primary)]'}"
    >{#if active === item.id}<span in:receive={{ key: 'part' }} out:send={{ key: 'part' }} class="absolute inset-0 -z-10 rounded-ui bg-[color-mix(in_srgb,var(--ui-accent)_14%,transparent)]" aria-hidden="true"></span>{/if}{item.label}</button>
  {/each}
</nav>
