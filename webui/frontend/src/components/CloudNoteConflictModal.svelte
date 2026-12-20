<script>
  import { createEventDispatcher } from 'svelte';
  import { Button, FieldControl, Modal, Portal } from '@monos/ui';
  import { localizedText } from '../lib/strings.js';

  // The Cloud stale-write boundary. A 409 note_changed never merges silently:
  // this modal offers exactly three explicit actions — reload the latest
  // version, save the local text as a copy, or merge by hand — and stays open
  // until one of them settles. No automatic retry, merge or autosave runs
  // while it is open, and no conflict marker text is ever written to the note.
  export let open = false;
  export let busy = false;
  /** A localized failure to show (the latest fetch failed, a copy could not be saved). */
  export let error = '';
  /** The latest server text, read-only in the merge view. */
  export let latestContent = '';
  /** The person's unsaved text; the merged text starts from it. */
  export let localText = '';

  const dispatch = createEventDispatcher();

  // 'choose' offers the three actions; 'merge' shows the latest read-only
  // beside the editable merged text. The view resets each time the modal opens.
  let view = 'choose';
  let mergedText = '';
  let wasOpen = false;
  $: if (open && !wasOpen) {
    wasOpen = true;
    view = 'choose';
    mergedText = localText;
  }
  $: if (!open && wasOpen) wasOpen = false;

  function startMerge() {
    mergedText = localText;
    view = 'merge';
  }
</script>

<Portal>
  <Modal
    {open}
    title={$localizedText.editor.cloudConflict.title}
    showClose={false}
    closeOnEscape={false}
    closeOnBackdrop={false}
    widthClass="w-[90%] lg:w-[36rem]"
  >
    <div class="space-y-4" data-testid="cloud-conflict-modal">
      <p class="text-sm leading-relaxed text-[var(--text-secondary)]">{$localizedText.editor.cloudConflict.hint}</p>
      {#if error}
        <p role="alert" class="text-sm leading-relaxed text-[var(--red-text)]" data-testid="cloud-conflict-error">{error}</p>
      {/if}

      {#if view === 'choose'}
        <div class="space-y-3">
          <div>
            <Button variant="secondary" size="sm" disabled={busy} data-testid="conflict-reload" on:click={() => dispatch('reload')}>
              {$localizedText.editor.cloudConflict.reload}
            </Button>
            <p class="mt-1 text-xs leading-relaxed text-[var(--text-tertiary)]">{$localizedText.editor.cloudConflict.reloadHint}</p>
          </div>
          <div>
            <Button variant="secondary" size="sm" disabled={busy} data-testid="conflict-save-copy" on:click={() => dispatch('saveAsCopy')}>
              {$localizedText.editor.cloudConflict.saveAsCopy}
            </Button>
            <p class="mt-1 text-xs leading-relaxed text-[var(--text-tertiary)]">{$localizedText.editor.cloudConflict.saveAsCopyHint}</p>
          </div>
        </div>
      {:else}
        <div class="grid gap-3 lg:grid-cols-2">
          <div>
            <p class="mb-1 text-[length:var(--text-whisper)] font-bold uppercase tracking-[0.2em] text-[var(--text-tertiary)]">
              {$localizedText.editor.cloudConflict.latestLabel}
            </p>
            <pre class="max-h-64 overflow-auto whitespace-pre-wrap rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-2 text-xs leading-relaxed text-[var(--text-secondary)]" data-testid="conflict-latest">{latestContent}</pre>
          </div>
          <div>
            <p class="mb-1 text-[length:var(--text-whisper)] font-bold uppercase tracking-[0.2em] text-[var(--text-tertiary)]">
              {$localizedText.editor.cloudConflict.mergedLabel}
            </p>
            <FieldControl
              bare
              as="textarea"
              rows="8"
              class="w-full resize-y rounded-ui border border-[var(--border-subtle)] bg-transparent p-2 font-mono text-xs leading-relaxed text-[var(--text-primary)] outline-none"
              data-testid="conflict-merged-text"
              bind:value={mergedText}
            />
          </div>
        </div>
        <p class="text-xs leading-relaxed text-[var(--text-tertiary)]">{$localizedText.editor.cloudConflict.mergeHint}</p>
      {/if}
    </div>

    <svelte:fragment slot="footer">
      {#if view === 'choose'}
        <Button variant="primary" size="sm" disabled={busy} data-testid="conflict-merge" on:click={startMerge}>
          {$localizedText.editor.cloudConflict.merge}
        </Button>
      {:else}
        <Button variant="secondary" size="sm" disabled={busy} data-testid="conflict-back" on:click={() => { view = 'choose'; }}>
          {$localizedText.editor.cancel}
        </Button>
        <Button variant="primary" size="sm" disabled={busy} data-testid="conflict-submit-merge" on:click={() => dispatch('merge', { content: mergedText })}>
          {$localizedText.editor.cloudConflict.submitMerge}
        </Button>
      {/if}
    </svelte:fragment>
  </Modal>
</Portal>
