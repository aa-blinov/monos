<script>
  import { createEventDispatcher } from 'svelte';
  import { Button, IconButton, Modal, Portal } from '@monos/ui';
  import { ChevronRight, X } from 'lucide-svelte';
  import ViewTabs from './ViewTabs.svelte';
  import { emojiOptions as defaultEmojiOptions, isEmojiIcon, normalizeEmojiIcon } from '../lib/icons.js';
  import { localizedText } from '../lib/strings.js';

  export let colorOptions = [];
  export let iconOptions = [];
  export let iconMap = {};
  export let selectedColor = '';
  export let selectedIcon = null;
  export let targetName = '';
  export let emojiOptions = defaultEmojiOptions;
  export let showIcons = true;

  const dispatch = createEventDispatcher();

  let activeTab = showIcons && isEmojiIcon(selectedIcon) ? 'emoji' : 'icons';
  let customEmojiInput = isEmojiIcon(selectedIcon) && !emojiOptions.includes(selectedIcon) ? selectedIcon : '';

  $: normalizedCustomEmoji = normalizeEmojiIcon(customEmojiInput);
  $: hasInvalidEmojiInput = Boolean(customEmojiInput.trim()) && !normalizedCustomEmoji;
  $: previewIcon = activeTab === 'emoji' && normalizedCustomEmoji ? normalizedCustomEmoji : selectedIcon;
  $: modalTitle = showIcons ? $localizedText.sidebar.modals.iconColor : $localizedText.sidebar.modals.color;
  $: pickerTabs = [
    { id: 'icons', label: $localizedText.sidebar.modals.iconsTab, testid: 'icon-picker-tab-icons' },
    { id: 'emoji', label: $localizedText.sidebar.modals.emojiTab, testid: 'icon-picker-tab-emoji' },
  ];

  // An icon's slug ("graduation-cap") read aloud is noise; spoken as words it names the picture.
  const iconLabel = (icon) => icon.replace(/-/g, ' ');

  function applyCustomEmoji() {
    if (!normalizedCustomEmoji) return;
    dispatch('icon', normalizedCustomEmoji);
  }
</script>

<Portal><Modal open={true} closeLabel={$localizedText.modal.close}
  title={modalTitle}
  widthClass="w-[min(92vw,24rem)]"
  on:close={() => dispatch('close')}
>
  {#if showIcons && targetName}
    <div
      class="mb-4 flex items-center gap-2 rounded-ui border border-[var(--monos-hairline)] bg-[color-mix(in_srgb,var(--bg-secondary)_45%,transparent)] px-3 py-2 text-sm text-[var(--text-primary)]"
      data-testid="icon-picker-preview"
    >
      <span class="flex h-4 w-4 shrink-0 items-center justify-center" style="color: {selectedColor || ''}">
        <ChevronRight size="14" strokeWidth="1.7" aria-hidden="true" />
      </span>
      {#if isEmojiIcon(previewIcon)}
        <span class="monos-emoji flex h-4 w-4 shrink-0 items-center justify-center text-sm leading-none" aria-hidden="true">{previewIcon}</span>
      {:else if previewIcon && iconMap[previewIcon]}
        <span class="flex h-4 w-4 shrink-0 items-center justify-center" style="color: {selectedColor || ''}">
          <svelte:component this={iconMap[previewIcon]} size="16" strokeWidth="1.7" aria-hidden="true" />
        </span>
      {/if}
      <span class="min-w-0 flex-1 truncate font-medium">{targetName}</span>
    </div>
  {/if}

  {#if showIcons}
    <div class="mb-4">
      <ViewTabs
        tabs={pickerTabs}
        bind:active={activeTab}
        ariaLabel={modalTitle}
        testid="icon-picker-tabs"
        fullWidth={true}
      />
    </div>
  {/if}

  {#if !showIcons || activeTab === 'icons'}
    <div class="mb-4">
      <fieldset>
        <legend class="mb-2 block text-xs font-medium text-[var(--text-secondary)]">{$localizedText.sidebar.modals.color}</legend>
        <div class="grid grid-cols-8 gap-1.5 max-sm:grid-cols-4">
          <IconButton
            bare
            on:click={() => dispatch('color', null)}
            aria-pressed={!selectedColor}
            data-testid="icon-picker-color-default"
            class="flex aspect-square w-full items-center justify-center rounded-ui border transition max-sm:min-h-11 {!selectedColor ? 'border-[var(--text-primary)] bg-[color-mix(in_srgb,var(--bg-secondary)_70%,transparent)] text-[var(--text-primary)]' : 'border-[var(--border-subtle)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'}"
            label={$localizedText.sidebar.modals.defaultColor}
          >
            <X size="14" strokeWidth="1.7" aria-hidden="true" />
          </IconButton>
          {#each colorOptions as c}
            <IconButton
              bare
              on:click={() => dispatch('color', c)}
              aria-pressed={selectedColor === c}
              class="aspect-square w-full rounded-ui border-2 transition-[border-color,transform] max-sm:min-h-11 {selectedColor === c ? 'border-[var(--text-primary)] scale-105' : 'border-transparent hover:scale-105'}"
              style="background: {c}"
              label={$localizedText.app.board.applyColor(c)}
            />
          {/each}
        </div>
      </fieldset>
    </div>
  {/if}

  {#if showIcons && activeTab === 'icons'}
    <div class="grid grid-cols-6 gap-1.5">
      {#each iconOptions as icon}
        <IconButton
          bare
          aria-pressed={selectedIcon === icon}
          on:click={() => dispatch('icon', icon)}
          class="flex aspect-square w-full items-center justify-center rounded-ui border transition {selectedIcon === icon ? 'border-[color-mix(in_srgb,var(--ui-accent)_45%,transparent)] bg-[color-mix(in_srgb,var(--ui-accent)_12%,transparent)] text-[var(--text-primary)]' : 'border-transparent text-[var(--text-secondary)] hover:border-[var(--border-subtle)] hover:bg-[color-mix(in_srgb,var(--bg-secondary)_70%,transparent)] hover:text-[var(--text-primary)]'}"
          style={selectedIcon === icon && selectedColor ? `color: ${selectedColor}` : ''}
          label={iconLabel(icon)}
        >
          {#if iconMap[icon]}
            <svelte:component this={iconMap[icon]} size="16" strokeWidth="1.7" aria-hidden="true" />
          {/if}
        </IconButton>
      {/each}
    </div>
  {:else if showIcons && activeTab === 'emoji'}
    <form class="mb-3 flex items-center gap-2" on:submit|preventDefault={applyCustomEmoji}>
      <input
        type="text"
        bind:value={customEmojiInput}
        placeholder={$localizedText.sidebar.modals.customEmojiPlaceholder}
        aria-label={$localizedText.sidebar.modals.customEmojiPlaceholder}
        data-testid="icon-picker-emoji-input"
        class="monos-emoji h-8 min-w-0 flex-1 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2.5 text-sm text-[var(--text-primary)] outline-none transition focus:border-[var(--ui-accent)]"
      />
      <Button
        type="submit"
        variant="secondary"
        size="sm"
        disabled={!normalizedCustomEmoji}
        data-testid="icon-picker-emoji-apply"
        class="h-8 shrink-0 px-3 text-xs font-medium normal-case tracking-normal"
      >{$localizedText.sidebar.modals.apply}</Button>
    </form>
    {#if hasInvalidEmojiInput}
      <p class="mb-3 text-[length:var(--text-whisper)] text-[var(--text-tertiary)]" data-testid="icon-picker-emoji-hint">
        {$localizedText.sidebar.modals.customEmojiHint}
      </p>
    {/if}
    <div class="grid grid-cols-6 gap-1.5">
      {#each emojiOptions as emoji}
        <IconButton
          bare
          aria-pressed={selectedIcon === emoji}
          on:click={() => dispatch('icon', emoji)}
          data-testid="icon-picker-emoji-option"
          class="monos-emoji flex aspect-square w-full items-center justify-center rounded-ui border text-lg leading-none transition {selectedIcon === emoji ? 'border-[color-mix(in_srgb,var(--ui-accent)_45%,transparent)] bg-[color-mix(in_srgb,var(--ui-accent)_12%,transparent)]' : 'border-transparent hover:border-[var(--border-subtle)] hover:bg-[color-mix(in_srgb,var(--bg-secondary)_70%,transparent)]'}"
          label={emoji}
        >{emoji}</IconButton>
      {/each}
    </div>
  {/if}

  <div class="mt-4 flex items-center justify-end gap-2">
    {#if selectedIcon || selectedColor}
      <Button
        variant="quiet"
        size="sm"
        data-testid="icon-picker-reset"
        on:click={() => dispatch('reset')}
        class="h-8 px-3 text-xs font-medium normal-case tracking-normal text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
      >{$localizedText.sidebar.modals.reset}</Button>
    {/if}
    <Button variant="secondary" size="sm" on:click={() => dispatch('close')} class="h-8 px-3 text-xs font-medium normal-case tracking-normal">{$localizedText.sidebar.modals.cancel}</Button>
  </div>
</Modal></Portal>
