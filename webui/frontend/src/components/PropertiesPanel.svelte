<script>
  import NoteProperties from './NoteProperties.svelte';
  import { localizedText } from '../lib/strings.js';

  /** The open note's path, as the editor holds it. */
  export let filePath = '';
  /** The note's own fields (due and favourite already filtered out by the editor). */
  export let properties = [];
  export let panelClass = '';
  export let labelClass = '';
  /** The footer's focus-first-control action, passed in so every property panel focuses the same way. */
  export let focusAction;
</script>

<div use:focusAction role="dialog" aria-label={$localizedText.properties.title} data-testid="property-panel" data-panel="properties" class="{panelClass} sm:left-auto sm:right-0 sm:!w-96 max-h-[70vh] overflow-y-auto">
  <p class={labelClass}>{$localizedText.properties.title}</p>
  <p class="mb-2 max-w-[16rem] text-[length:var(--text-whisper)] leading-relaxed text-[var(--text-tertiary)]">{$localizedText.properties.hint}</p>
  <NoteProperties {filePath} {properties} on:changed />
</div>
