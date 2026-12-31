<script>
  /**
   * One device deleted the note and the other changed it. Git has no text to merge then — nothing in the
   * note carries markers — so without this the note looked ordinary while the sync stayed blocked on it.
   * The choice is the whole note: keep it (with the changes) or let the deletion stand. Either way the
   * changed text stays in the history and the conflict archive.
   */
  import { createEventDispatcher } from 'svelte';
  import { Button } from '@monos/ui';
  import { renderMarkdownPreview } from '../lib/preview-html.js';
  import { splitFrontmatter } from '../lib/frontmatter.js';
  import { localizedText } from '../lib/strings.js';

  export let content = '';
  /** True when this device deleted the note (the text shown came from the other device). */
  export let deletedHere = false;
  /** The other device's name, when known. */
  export let otherDevice = '';
  export let busy = false;

  const dispatch = createEventDispatcher();
  $: text = $localizedText.editor;
  $: keepSide = deletedHere ? 'theirs' : 'ours';
  $: deleteSide = deletedHere ? 'ours' : 'theirs';
</script>

<div class="space-y-4" data-testid="conflict-deleted">
  <div class="rounded-ui border border-[color-mix(in_srgb,var(--red)_35%,transparent)] bg-[color-mix(in_srgb,var(--red)_10%,transparent)] px-4 py-3">
    <p class="text-sm font-bold text-[var(--red-text)]">
      {deletedHere ? text.conflictDeletedHereTitle(otherDevice) : text.conflictDeletedThereTitle(otherDevice)}
    </p>
    <p class="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">{text.conflictDeletedHint}</p>
    <div class="mt-3 flex flex-wrap items-center justify-end gap-x-6 gap-y-2">
      <Button variant="text" size="sm"
        type="button"
        data-testid="conflict-delete-note"
        disabled={busy}
        on:click={() => dispatch('keep', { side: deleteSide })}
        class="text-xs font-bold uppercase !text-[var(--red-text)] transition enabled:hover:opacity-70 disabled:opacity-30"
      >
        {text.conflictDeleteNote}
      </Button>
      <Button variant="text" size="sm"
        type="button"
        data-testid="conflict-keep-note"
        disabled={busy}
        on:click={() => dispatch('keep', { side: keepSide })}
        class="text-xs font-bold uppercase text-[var(--text-primary)] transition enabled:hover:opacity-70 disabled:opacity-30"
      >
        {deletedHere ? text.conflictRestoreNote : text.conflictKeepNote}
      </Button>
    </div>
  </div>
  <p class="text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">
    {deletedHere ? text.conflictDeletedHereText(otherDevice) : text.conflictDeletedThereText}
  </p>
  <div class="prose-plain">{@html renderMarkdownPreview(splitFrontmatter(content).body)}</div>
</div>
