<script>
  import { collapse } from '../lib/motion.js';
  import { ChevronRight } from 'lucide-svelte';

  export let open = false;
  export let title = '';
  export let hint = '';
  export let count = null;
  export let testid = '';
  export let bleed = false;
  export let titleClass = 'text-xs font-semibold text-ink';
  export let wrapperTestid = '';
</script>

<div class="border-t border-[var(--monos-hairline)] pt-2" data-testid={wrapperTestid || undefined}>
  <button
    type="button"
    data-testid={testid || undefined}
    aria-expanded={open}
    class="{bleed ? '-mx-2 w-[calc(100%+1rem)] px-2 hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)]' : 'w-full hover:bg-[color-mix(in_srgb,var(--bg-secondary)_45%,transparent)]'} flex items-center justify-between gap-3 rounded-ui py-2 text-left transition max-sm:min-h-11"
    on:click={() => { open = !open; }}
  >
    <div class="min-w-0">
      <div class="flex items-center gap-2">
        <span class={titleClass}>{title}</span>
        {#if count !== null && count > 0}
          <span class="rounded-ui bg-[color-mix(in_srgb,var(--bg-secondary)_90%,transparent)] px-1.5 py-0.5 text-[length:var(--text-whisper)] tabular-nums text-ink-soft">{count}</span>
        {/if}
        <slot name="badge" />
      </div>
      {#if hint}
        <p class="mt-0.5 text-xs text-ink-soft">{hint}</p>
      {/if}
    </div>
    <ChevronRight size="16" strokeWidth="1.7" class="shrink-0 text-ink-faint transition-transform {open ? 'rotate-90' : ''}" aria-hidden="true" />
  </button>
  {#if open}
    <div in:collapse out:collapse><slot /></div>
  {/if}
</div>
