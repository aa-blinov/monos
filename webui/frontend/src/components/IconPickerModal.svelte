<script>
  import { createEventDispatcher } from 'svelte';
  import { Button, IconButton, Modal, Portal } from '@monos/ui';
  import { localizedText } from '../lib/strings.js';

  export let colorOptions = [];
  export let iconOptions = [];
  export let iconMap = {};
  export let selectedColor = '';
  export let noneLabel = '';

  const dispatch = createEventDispatcher();

  // An icon's slug ("graduation-cap") read aloud is noise; spoken as words it names the picture.
  const iconLabel = (icon) => icon.replace(/-/g, ' ');
</script>

<Portal><Modal open={true} closeLabel={$localizedText.modal.close}
  title={$localizedText.sidebar.modals.iconColor}
  widthClass="w-[28rem]"
  on:close={() => dispatch('close')}
>
  <div class="mb-6">
    <fieldset>
      <legend class="block text-xs uppercase text-[var(--text-secondary)] mb-2 tracking-[0.12em]">{$localizedText.sidebar.modals.color}</legend>
      <div class="flex gap-2 flex-wrap">
        {#each colorOptions as c}
          <IconButton
            bare
            on:click={() => dispatch('color', c)}
            class="w-7 h-7 rounded-ui border-2 transition-[border-color,transform] max-sm:w-11 max-sm:h-11 {selectedColor === c ? 'border-[var(--text-primary)] scale-110' : 'border-transparent hover:scale-105'}"
            style="background: {c}"
            label={$localizedText.app.board.applyColor(c)}
          />
        {/each}
      </div>
    </fieldset>
  </div>
  <div class="grid grid-cols-6 gap-3">
    <IconButton
      bare
      on:click={() => dispatch('icon', null)}
      class="rounded-ui w-full aspect-square flex items-center justify-center border border-[var(--border-subtle)] hover:bg-[var(--border-subtle)] transition text-[length:var(--text-whisper)] uppercase opacity-50 tracking-[0.12em]"
      label={noneLabel}
    >{noneLabel}</IconButton>
    {#each iconOptions as icon}
      <IconButton
        bare
        on:click={() => dispatch('icon', icon)}
        class="w-full aspect-square flex items-center justify-center hover:bg-[var(--border-subtle)] transition rounded-ui border border-transparent hover:border-[var(--border-subtle)]"
        label={iconLabel(icon)}
      >
        {#if iconMap[icon]}
          <svelte:component this={iconMap[icon]} size="20" aria-hidden="true" />
        {/if}
      </IconButton>
    {/each}
  </div>
  <div class="mt-8">
    <Button variant="text" size="sm" on:click={() => dispatch('close')} class="w-full text-sm font-medium uppercase hover:opacity-60 transition">{$localizedText.sidebar.modals.cancel}</Button>
  </div>
</Modal></Portal>
