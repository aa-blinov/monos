<script>
  import { pop } from '../lib/motion.js';
  import { createEventDispatcher } from 'svelte';
  import { Button } from '@monos/ui';
  import { localizedText } from '../lib/strings.js';

  /** Matching notes as the editor fetched them: { name, path, duplicate? }. */
  export let suggestions = [];
  /** Index of the highlighted suggestion in `suggestions`. */
  export let activeIndex = 0;
  /** Where the menu stands inside the editor surface: { left, top }. */
  export let position = { left: 16, top: 56 };
  /** The menu root element, measured by the editor when placing the menu. */
  export let el = null;

  const dispatch = createEventDispatcher();
</script>

<div in:pop out:pop
  id="wiki-suggestions-menu"
  bind:this={el}
  class="absolute z-20 max-h-56 w-[min(28rem,calc(100%-1rem))] overflow-y-auto rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-1 text-left shadow-overlay"
  style="left: {position.left}px; top: {position.top}px{position.maxHeight ? `; max-height: ${position.maxHeight}px` : ''}"
  role="listbox"
  aria-label={$localizedText.sourceEditor.wikiSuggestions}
  tabindex="-1"
  on:mousedown|preventDefault
>
  <div class="px-2.5 py-1.5 text-[length:var(--text-whisper)] font-bold uppercase text-[var(--text-tertiary)] tracking-[0.2em]">
    {$localizedText.sourceEditor.wikiSuggestions}
  </div>
  {#each suggestions as suggestion, index}
    <!-- Hover on the wrapper: the kit button forwards click/focus/blur/keydown only, so its
         mouseenter never fired and the highlight followed arrows but never the pointer. -->
    <!-- svelte-ignore a11y-mouse-events-have-key-events a11y-no-static-element-interactions -->
    <span class="block" on:mouseenter={() => dispatch('hover', index)}>
      <Button variant="quiet" size="sm"
        id={`wiki-option-${index}`}
        type="button"
        role="option"
        aria-selected={activeIndex === index}
        class="flex sm:!min-h-0 max-sm:min-h-11 w-full flex-col !items-start !justify-start gap-0.5 rounded-ui px-2.5 py-1.5 text-left normal-case !tracking-normal transition hover:bg-[var(--bg-secondary)] {activeIndex === index ? 'ui-selected !border-transparent' : ''}"
        on:click={() => dispatch('pick', suggestion)}
      >
        <span class="flex w-full min-w-0 flex-col items-start gap-0.5">
          <span class="flex w-full items-center gap-1.5">
            <span class="max-w-full truncate text-xs font-medium leading-tight">{suggestion.name}</span>
            {#if suggestion.duplicate}
              <span
                class="shrink-0 text-[length:var(--text-whisper)] font-bold uppercase text-[var(--red-text)] tracking-[0.12em]"
                title={$localizedText.sourceEditor.duplicateName}
              >{$localizedText.sourceEditor.duplicateNameShort}</span>
            {/if}
          </span>
          <span class="max-w-full truncate text-[length:var(--text-whisper)] leading-tight text-[var(--text-tertiary)]">{suggestion.path?.startsWith('notes/') ? suggestion.path.slice(6) : suggestion.path}</span>
        </span>
      </Button>
    </span>
  {/each}
</div>
