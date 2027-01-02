<script>
  import { panelSide, pop } from '../lib/motion.js';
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

<div in:pop={{ side: panelSide(panelClass) }} out:pop={{ side: panelSide(panelClass) }} use:focusAction role="group" aria-label={$localizedText.editor.noteColor} data-testid="property-panel" data-panel="color" class="{panelClass} sm:left-auto sm:right-0">
  <div class="mb-2 flex items-center justify-between gap-2">
    <p class="{labelClass} !mb-0">{$localizedText.editor.noteColor}</p>
    <Button
      variant={value === '' ? 'secondary' : 'quiet'}
      size="sm"
      aria-pressed={value === ''}
      disabled={saving}
      class="h-6 px-2 text-xs font-medium normal-case tracking-normal {value === '' ? 'ui-selected' : ''}"
      on:click={() => dispatch('pick', '')}
    >{$localizedText.editor.noColor}</Button>
  </div>
  <div class="grid grid-cols-5 gap-1.5">
    {#each options as color}
      <IconButton
        bare
        tooltipText=""
        class="h-7 w-7 shrink-0 rounded-ui border-2 transition hover:scale-105 max-sm:h-11 max-sm:w-11 {value === color ? 'border-accent-text' : 'border-transparent'}"
        style="background: {color};"
        disabled={saving}
        label={$localizedText.app.board.applyColor(color)}
        aria-pressed={value === color}
        on:click={() => dispatch('pick', color)}
      ></IconButton>
    {/each}
  </div>
</div>
