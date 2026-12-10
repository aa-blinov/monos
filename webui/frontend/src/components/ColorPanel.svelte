<script>
  import { createEventDispatcher } from 'svelte';
  import { Button, IconButton } from '@monos/ui';
  import { localizedText } from '../lib/strings.js';

  /** The note's current colour ('' for none), as the editor holds it. */
  export let value = '';
  /** Swatch colours for the active theme, in picker order. */
  export let options = [];
  /** A save is in flight: every choice is disabled until it lands. */
  export let saving = false;
  export let panelClass = '';
  export let labelClass = '';
  /** The footer's focus-first-control action, passed in so every property panel focuses the same way. */
  export let focusAction;

  const dispatch = createEventDispatcher();
</script>

<div use:focusAction role="group" aria-label={$localizedText.editor.noteColor} data-testid="property-panel" data-panel="color" class="{panelClass} sm:left-auto sm:right-0">
  <p class={labelClass}>{$localizedText.editor.noteColor}</p>
  <div class="flex flex-wrap items-center gap-2">
    <Button
      variant={value === '' ? 'secondary' : 'text'}
      size="sm"
      aria-pressed={value === ''}
      disabled={saving}
      class="{value === '' ? 'ui-selected' : ''}"
      on:click={() => dispatch('pick', '')}
    >{$localizedText.editor.noColor}</Button>
    {#each options as color}
      <IconButton
        bare
        tooltipText=""
        class="h-8 w-8 shrink-0 rounded-ui border-2 transition hover:scale-105 max-sm:h-11 max-sm:w-11 {value === color ? 'border-accent-text' : 'border-transparent'}"
        style="background: {color};"
        disabled={saving}
        label={$localizedText.app.board.applyColor(color)}
        aria-pressed={value === color}
        on:click={() => dispatch('pick', color)}
      ></IconButton>
    {/each}
  </div>
</div>
