<script>
  import { panelSide, pop } from '../lib/motion.js';
  import { createEventDispatcher } from 'svelte';
  import { Button } from '@monos/ui';
  import { localizedText } from '../lib/strings.js';

  /** Export choices as the editor builds them: { id, label, extension }. */
  export let formats = [];
  /** An export is running: every choice is disabled until it lands. */
  export let exporting = false;
  /** The last export failure, shown in the panel itself. */
  export let error = '';
  export let panelClass = '';
  export let labelClass = '';
  /** The footer's focus-first-control action, passed in so every property panel focuses the same way. */
  export let focusAction;

  const dispatch = createEventDispatcher();
</script>

<div in:pop={{ side: panelSide(panelClass) }} out:pop={{ side: panelSide(panelClass) }} use:focusAction role="dialog" aria-label={$localizedText.editor.exportLabel} data-testid="property-panel" data-panel="export" class="{panelClass} sm:left-auto sm:right-0">
  <p class={labelClass}>{$localizedText.editor.exportLabel}</p>
  <ul class="flex flex-col">
    {#each formats as format (format.id)}
      <li>
        <Button
          variant="text"
          size="sm"
          data-testid="export-{format.id}"
          disabled={exporting}
          class="w-full justify-between normal-case"
          on:click={() => dispatch('pick', format.id)}
        >
          <span class="text-[var(--text-primary)]">{format.label}</span>
          <span class="text-[length:var(--text-whisper-lg)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">.{format.extension}</span>
        </Button>
      </li>
    {/each}
  </ul>
  {#if error}
    <p role="alert" class="mt-2 text-[length:var(--text-whisper-lg)] leading-relaxed text-[var(--red-text)]">{error}</p>
  {/if}
</div>
