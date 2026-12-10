<script>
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

<div use:focusAction role="dialog" aria-label={$localizedText.editor.propertyTags} data-testid="property-panel" data-panel="tags" class="{panelClass} sm:left-auto sm:right-0">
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
