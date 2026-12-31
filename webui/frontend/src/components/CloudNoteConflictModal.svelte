<script>
  import { createEventDispatcher } from 'svelte';
  import { Button, Card, Modal, Notice, Portal, TextArea } from '@monos/ui';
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
      <p class="text-sm leading-relaxed text-ink-soft">{$localizedText.editor.cloudConflict.hint}</p>
      {#if error}
        <div data-testid="cloud-conflict-error">
          <Notice tone="danger">{error}</Notice>
        </div>
      {/if}

      {#if view === 'choose'}
        <div class="space-y-3">
          <Card padding="sm" class="flex flex-wrap items-center justify-between gap-3">
            <p class="min-w-0 flex-1 text-xs leading-relaxed text-ink-faint">{$localizedText.editor.cloudConflict.reloadHint}</p>
            <Button variant="secondary" size="sm" class="shrink-0" disabled={busy} data-testid="conflict-reload" on:click={() => dispatch('reload')}>
              {$localizedText.editor.cloudConflict.reload}
            </Button>
          </Card>
          <Card padding="sm" class="flex flex-wrap items-center justify-between gap-3">
            <p class="min-w-0 flex-1 text-xs leading-relaxed text-ink-faint">{$localizedText.editor.cloudConflict.saveAsCopyHint}</p>
            <Button variant="secondary" size="sm" class="shrink-0" disabled={busy} data-testid="conflict-save-copy" on:click={() => dispatch('saveAsCopy')}>
              {$localizedText.editor.cloudConflict.saveAsCopy}
            </Button>
          </Card>
        </div>
      {:else}
        <div class="grid gap-3 lg:grid-cols-2">
          <div class="min-w-0">
            <p class="mb-1 text-whisper font-bold uppercase tracking-[0.2em] text-ink-faint">
              {$localizedText.editor.cloudConflict.latestLabel}
            </p>
            <pre class="max-h-64 overflow-auto whitespace-pre-wrap rounded-ui border border-line bg-surface p-2 font-mono text-xs leading-relaxed text-ink-soft" data-testid="conflict-latest">{latestContent}</pre>
          </div>
          <div class="min-w-0">
            <p class="mb-1 text-whisper font-bold uppercase tracking-[0.2em] text-ink-faint">
              {$localizedText.editor.cloudConflict.mergedLabel}
            </p>
            <TextArea
              variant="boxed"
              rows={8}
              class="font-mono"
              data-testid="conflict-merged-text"
              bind:value={mergedText}
            />
          </div>
        </div>
        <p class="text-xs leading-relaxed text-ink-faint">{$localizedText.editor.cloudConflict.mergeHint}</p>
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
