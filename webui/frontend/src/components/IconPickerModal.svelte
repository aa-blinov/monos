<script>
  import { createEventDispatcher } from 'svelte';
  import { Button, IconButton, Modal, Portal } from '@monos/ui';
  import { localizedText } from '../lib/strings.js';

  export let colorOptions = [];
  export let iconOptions = [];
  export let iconMap = {};
  export let selectedColor = '';
  export let noneLabel = '';
  export let showIcons = true;

  const dispatch = createEventDispatcher();

  // An icon's slug ("graduation-cap") read aloud is noise; spoken as words it names the picture.
  const iconLabel = (icon) => icon.replace(/-/g, ' ');
</script>

<Portal><Modal open={true} closeLabel={$localizedText.modal.close}
  title={$localizedText.sidebar.modals.iconColor}
  widthClass="w-[min(92vw,24rem)]"
  on:close={() => dispatch('close')}
>
  <div class="mb-4">
    <fieldset>
      <legend class="mb-2 block text-xs font-medium text-[var(--text-secondary)]">{$localizedText.sidebar.modals.color}</legend>
      <div class="flex flex-wrap gap-1.5">
        {#each colorOptions as c}
          <IconButton
            bare
            on:click={() => dispatch('color', c)}
            class="h-7 w-7 rounded-ui border-2 transition-[border-color,transform] max-sm:h-11 max-sm:w-11 {selectedColor === c ? 'border-[var(--text-primary)] scale-110' : 'border-transparent hover:scale-105'}"
            style="background: {c}"
            label={$localizedText.app.board.applyColor(c)}
          />
        {/each}
      </div>
    </fieldset>
  </div>
  {#if showIcons}
  <div class="grid grid-cols-6 gap-1.5">
    <IconButton
      bare
      on:click={() => dispatch('icon', null)}
      class="flex aspect-square w-full items-center justify-center rounded-ui border border-[var(--border-subtle)] text-[length:var(--text-whisper)] text-[var(--text-tertiary)] transition hover:bg-[var(--border-subtle)] hover:text-[var(--text-primary)]"
      label={noneLabel}
    >{noneLabel}</IconButton>
    {#each iconOptions as icon}
      <IconButton
        bare
        on:click={() => dispatch('icon', icon)}
        class="flex aspect-square w-full items-center justify-center rounded-ui border border-transparent transition hover:border-[var(--border-subtle)] hover:bg-[var(--border-subtle)]"
        label={iconLabel(icon)}
      >
        {#if iconMap[icon]}
          <svelte:component this={iconMap[icon]} size="16" strokeWidth="1.7" aria-hidden="true" />
        {/if}
      </IconButton>
    {/each}
  </div>
  {/if}
  <div class="mt-4 flex justify-end">
    <Button variant="secondary" size="sm" on:click={() => dispatch('close')} class="h-8 px-3 text-xs font-medium normal-case tracking-normal">{$localizedText.sidebar.modals.cancel}</Button>
  </div>
</Modal></Portal>
