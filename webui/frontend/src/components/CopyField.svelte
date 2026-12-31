<script>
  import { createEventDispatcher } from 'svelte';
  import { Button, FieldControl } from '@monos/ui';

  export let label = '';
  export let value = '';
  export let ariaLabel = '';
  export let copyLabel = '';
  export let copiedLabel = '';
  export let copied = false;
  export let hint = '';
  export let inputTestid = '';
  export let boxed = false;
  export let labelClass = 'text-xs text-[var(--text-secondary)]';
  export let hintClass = 'text-xs text-[var(--text-tertiary)]';
  export let buttonClass = 'shrink-0';

  const dispatch = createEventDispatcher();
</script>

<div class="space-y-1">
  {#if label}
    <div class={labelClass}>{label}</div>
  {/if}
  <div class="flex gap-2">
    <FieldControl
      variant={boxed ? 'boxed' : undefined}
      size={boxed ? 'sm' : undefined}
      type="text"
      readonly
      {value}
      aria-label={ariaLabel || label}
      data-testid={inputTestid || undefined}
      class="font-mono text-xs"
    />
    <Button variant="text" size={boxed ? 'sm' : 'md'} class={buttonClass} on:click={() => dispatch('copy', value)}>
      {copied ? copiedLabel : copyLabel}
    </Button>
  </div>
  {#if hint}
    <p class={hintClass}>{hint}</p>
  {/if}
</div>
