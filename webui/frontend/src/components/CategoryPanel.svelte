<script>
  import CategoryInput from './CategoryInput.svelte';
  import { localizedText } from '../lib/strings.js';

  /** The folder the note currently sits in, shown as the field value. */
  export let value = '';
  /** Existing folders offered while typing. */
  export let suggestions = [];
  export let panelClass = '';
  export let labelClass = '';
  /** The footer's focus-first-control action, passed in so every property panel focuses the same way. */
  export let focusAction;
</script>

<div use:focusAction role="dialog" aria-label={$localizedText.editor.propertyCategory} data-testid="property-panel" data-panel="category" class={panelClass}>
  <p class={labelClass}>{$localizedText.editor.propertyCategory}</p>
  <CategoryInput
    {value}
    {suggestions}
    placeholder={$localizedText.editor.folderPlaceholder}
    label={$localizedText.editor.propertyCategory}
    listLabel={$localizedText.editor.folderSuggestions}
    testid="property-category"
    on:open
    on:commit
  />
  <p class="mt-2 max-w-[16rem] text-[length:var(--text-whisper)] leading-relaxed text-[var(--text-tertiary)]">{$localizedText.editor.folderHint}</p>
</div>
