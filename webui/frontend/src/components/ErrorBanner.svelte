<script>
  import { collapse } from '../lib/motion.js';
  import { Button } from '@monos/ui';

  export let message = '';
  export let retryLabel = '';
  export let onRetry = null;
  export let testid = '';
  export let compact = false;
</script>

{#if message}
  <div
    in:collapse out:collapse
    class="flex items-center justify-between gap-3 rounded-ui border border-[color-mix(in_srgb,var(--red)_45%,var(--border-subtle))] bg-[color-mix(in_srgb,var(--red)_10%,var(--bg-primary))] text-[var(--red-text)] {compact ? 'px-2.5 py-2 text-xs' : 'px-3 py-2.5 text-sm'} leading-relaxed"
    role="alert"
    data-testid={testid || undefined}
  >
    <div class="min-w-0 flex-1 break-words space-y-2">
      <p>{message}</p>
      <slot />
    </div>
    {#if retryLabel && onRetry}
      <Button variant="secondary" size="sm" class="shrink-0 font-medium normal-case tracking-normal" on:click={onRetry}>{retryLabel}</Button>
    {/if}
  </div>
{/if}
