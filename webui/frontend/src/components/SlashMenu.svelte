<script>
  import { pop } from '../lib/motion.js';
  import { createEventDispatcher } from 'svelte';
  import { Button } from '@monos/ui';
  import { localizedText } from '../lib/strings.js';

  /** The filtered commands to offer: { id, markdown } (the run action stays with the editor). */
  export let commands = [];
  /** Index of the highlighted option in `commands`. */
  export let activeIndex = 0;
  /** Where the menu stands inside the editor surface: { left, top, maxHeight? }. */
  export let position = { left: 0, top: 0 };
  /** The menu root element, measured by the editor when placing the menu. */
  export let el = null;

  const dispatch = createEventDispatcher();
</script>

<div in:pop out:pop
  bind:this={el}
  class="absolute z-20 w-64 overflow-y-auto overscroll-contain rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] shadow-2xl p-1"
  style="left: {position.left}px; top: {position.top}px;{position.maxHeight ? ` max-height: ${position.maxHeight}px` : ''}"
  id="slash-menu"
  role="listbox"
  aria-label={$localizedText.richEditor.slashMenuLabel}
>
  <div class="px-3 py-2 text-[length:var(--text-whisper)] uppercase text-[var(--text-secondary)] tracking-[0.12em]">{$localizedText.richEditor.slashHint}</div>
  {#each commands as slashCommand, index}
    <!-- The row is the app's own plate, so the kit's plate border is dropped: 2px a row made the list taller
         than the room under the line, and the menu was then pinned over the text it belongs to. The hover
         lives on the wrapper: the kit button forwards click/focus/blur/keydown only, so its mouseenter
         never fired — the highlight followed arrows and clicks, never the pointer. -->
    <!-- svelte-ignore a11y-mouse-events-have-key-events a11y-no-static-element-interactions -->
    <span class="block" on:mouseenter={() => dispatch('hover', index)} on:mousedown|preventDefault>
      <Button variant="quiet" size="sm"
        type="button"
        id="slash-option-{index}"
        tabindex="-1"
        role="option"
        aria-selected={activeIndex === index}
        class="flex w-full items-center justify-between gap-3 rounded-ui px-3 py-2 text-left text-sm normal-case !tracking-normal border-0 max-sm:min-h-11 hover:bg-[var(--bg-secondary)] {activeIndex === index ? 'ui-selected !border-transparent' : ''}"
        on:click={() => dispatch('pick', slashCommand)}
      >
        <span>{$localizedText.richEditor.slashCommands[slashCommand.id]}</span>
        {#if slashCommand.markdown}<kbd aria-hidden="true" class="shrink-0 font-mono text-xs text-[var(--text-tertiary)]">{slashCommand.markdown}</kbd>{/if}
      </Button>
    </span>
  {/each}
</div>
