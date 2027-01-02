<script>
  import { panelSide, pop } from '../lib/motion.js';
  import { TagInput as KitTagInput } from '@monos/ui';
  import { localizedText } from '../lib/strings.js';

  /** The note's tags, two-way: the editor binds its editable copy and saves on `change`. */
  export let tags = [];
  /** Every tag already used in the vault, offered as suggestions. */
  export let suggestions = [];
  export let panelClass = '';
  export let labelClass = '';
  /** The footer's focus-first-control action, passed in so every property panel focuses the same way. */
  export let focusAction;
</script>

<div in:pop={{ side: panelSide(panelClass) }} out:pop={{ side: panelSide(panelClass) }} use:focusAction role="dialog" aria-label={$localizedText.editor.propertyTags} data-testid="property-panel" data-panel="tags" class="{panelClass} sm:left-auto sm:right-0">
  <p class={labelClass}>{$localizedText.editor.propertyTags}</p>
  <KitTagInput
    bind:tags
    {suggestions}
    label=""
    ariaLabel={$localizedText.editor.propertyTags}
    prefix="#"
    removeLabel={(tag) => $localizedText.editor.tagRemove(tag)}
    testid="property-tags"
    suggestionsTestid="tag-suggestions"
    commitOnBlur
    placeholder={tags.length ? $localizedText.editor.propertyTagsMore : $localizedText.editor.propertyTagsEmpty}
    on:change
  />
</div>

<style>
  :global([data-panel="tags"] label:empty) {
    display: none;
  }
  @media (min-width: 640px) {
    :global([data-panel="tags"] [role="group"]) {
      min-height: 2rem;
    }
  }
  @media (max-width: 639px) {
    :global([data-panel="tags"] [role="group"] button) {
      min-width: 2.25rem;
      min-height: 2.25rem;
    }
    :global([data-panel="tags"] [data-testid="property-tags"]) {
      min-height: 2.25rem;
    }
    :global([data-panel="tags"] [data-testid="tag-suggestions"] button) {
      display: flex;
      min-height: 2.75rem;
      align-items: center;
    }
  }
</style>
