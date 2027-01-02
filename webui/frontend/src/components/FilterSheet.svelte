<script>
  import { BottomSheet, Button, Portal } from '@monos/ui';
  import { createEventDispatcher } from 'svelte';
  import { localizedText } from '../lib/strings.js';

  export let open = false;
  export let title = '';
  export let description = '';
  export let canReset = false;
  export let resetLabel = '';
  export let doneLabel = '';
  export let closeLabel = '';
  export let testId = 'filter-sheet';

  const dispatch = createEventDispatcher();
</script>

{#if open}
  <Portal>
    <BottomSheet
      bind:open
      {title}
      {description}
      closeLabel={closeLabel || $localizedText.modal.close}
      dismissDistance={88}
      class="max-h-[72dvh]"
      on:close={() => dispatch('close')}
    >
      <div class="space-y-4" data-testid={testId}>
        <slot />
      </div>
      <svelte:fragment slot="footer">
        {#if canReset}
          <Button
            variant="text"
            size="sm"
            type="button"
            data-testid={`${testId}-reset`}
            class="min-h-9 max-sm:min-h-11 font-medium normal-case tracking-normal text-[var(--text-secondary)]"
            on:click={() => dispatch('reset')}
          >{resetLabel || $localizedText.app.board.resetFilters}</Button>
        {/if}
        <Button
          variant="secondary"
          size="sm"
          type="button"
          data-testid={`${testId}-done`}
          class="min-h-9 max-sm:min-h-11 px-4 font-medium normal-case tracking-normal"
          on:click={() => { open = false; dispatch('close'); }}
        >{doneLabel || $localizedText.editor.mobileDone}</Button>
      </svelte:fragment>
    </BottomSheet>
  </Portal>
{/if}
