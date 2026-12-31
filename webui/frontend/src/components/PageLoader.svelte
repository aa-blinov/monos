<script>
  import { Spinner } from '@monos/ui';

  export let label = '';
  export let size = 'lg';
  export let full = false;
  export let overlay = false;
  export let immediate = false;
  export let testid = '';
</script>

<div
  class="{overlay ? 'absolute inset-0' : full ? 'flex-1' : 'min-h-[12rem] flex-1'} flex flex-col items-center justify-center px-4 py-8 text-[var(--text-tertiary)] {immediate ? '' : 'monos-loader-fade'}"
  role="status"
  aria-live="polite"
  data-testid={testid || undefined}
>
  <Spinner {size} />
  {#if label}
    <span class="sr-only">{label}</span>
  {/if}
</div>
