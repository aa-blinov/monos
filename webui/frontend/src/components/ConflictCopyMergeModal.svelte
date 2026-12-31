<script>
  import { createEventDispatcher, onMount } from 'svelte';
  import { Button, Modal, Portal } from '@monos/ui';
  import ConflictNoteView from './ConflictNoteView.svelte';
  import { renderMarkdownPreview } from '../lib/preview-html.js';
  import { resolveRegion } from '../lib/conflict-markers.js';
  import { applyConflictCopyMerge, loadConflictCopyPreview } from '../lib/editor-api.js';
  import { localizedText } from '../lib/strings.js';

  export let item = null;

  const dispatch = createEventDispatcher();
  let preview = null;
  let loading = true;
  let applying = false;
  let error = '';

  const noteName = (path) => String(path || '').split('/').pop().replace(/\.md$/i, '');

  async function load() {
    loading = true;
    error = '';
    try {
      preview = await loadConflictCopyPreview(item.path);
    } catch (cause) {
      error = cause?.message || String(cause);
    } finally {
      loading = false;
    }
  }

  async function apply(content) {
    if (!preview || applying) return;
    applying = true;
    error = '';
    try {
      const result = await applyConflictCopyMerge(item.path, content, preview.originalVersion, preview.copyVersion);
      dispatch('applied', result);
    } catch (cause) {
      error = cause?.message || String(cause);
      applying = false;
    }
  }

  function resolveChoices(event) {
    if (!preview) return;
    let next = preview.text;
    const choices = Object.entries(event.detail?.choices || {})
      .map(([index, choice]) => [Number(index), choice])
      .sort((a, b) => b[0] - a[0]);
    for (const [index, choice] of choices) next = resolveRegion(next, index, choice);
    void apply(next);
  }

  onMount(load);
</script>

<Portal><Modal open={true} closeLabel={$localizedText.modal.close}
  title={$localizedText.settings.conflictMergeTitle}
  description={$localizedText.settings.conflictMergeHint}
  widthClass="w-[min(95vw,72rem)]"
  fill={true}
  closeOnEscape={!applying}
  on:close={() => { if (!applying) dispatch('close'); }}
>
  <div class="mb-4 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)]" data-testid="conflict-merge-modal">
    <span>{$localizedText.settings.conflictMergeOriginal}: <strong class="text-[var(--text-primary)]">{noteName(item?.original)}</strong></span>
    <span>{$localizedText.settings.conflictMergeCopy}: <strong class="text-[var(--text-primary)]">{noteName(item?.path)}</strong></span>
  </div>

  {#if loading}
    <p class="py-8 text-center text-sm text-[var(--text-secondary)]" data-testid="conflict-merge-loading">{$localizedText.settings.conflictMergeLoading}</p>
  {:else if !preview}
    <div class="space-y-4 py-6 text-center" data-testid="conflict-merge-error">
      <p class="text-sm text-[var(--red-text)]">{error || $localizedText.settings.conflictMergeFailed}</p>
      <Button variant="secondary" size="sm" on:click={load}>{$localizedText.editor.retry}</Button>
    </div>
  {:else}
    {#if preview.conflicts > 0}
      <p class="mb-3 text-xs text-[var(--text-secondary)]" data-testid="conflict-merge-count">{$localizedText.settings.conflictMergeConflicts(preview.conflicts)}</p>
      <ConflictNoteView
        content={preview.text}
        sides={{ ours: { device: noteName(item.original) }, theirs: { device: noteName(item.path) } }}
        requireAll={true}
        on:resolve={resolveChoices}
      />
    {:else}
      <div class="min-h-0 flex-1 overflow-y-auto rounded-ui border border-[var(--border-subtle)] p-4" data-testid="conflict-merge-preview">
        <p class="mb-3 text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">{$localizedText.settings.conflictMergePreview}</p>
        <div class="prose-plain">{@html renderMarkdownPreview(preview.text)}</div>
      </div>
      <div class="mt-4 flex items-center justify-end gap-3">
        <Button variant="secondary" size="lg" disabled={applying} on:click={() => dispatch('close')}>{$localizedText.modal.cancel}</Button>
        <Button variant="primary" size="lg" disabled={applying} data-testid="conflict-merge-apply" on:click={() => apply(preview.text)}>
          {applying ? $localizedText.settings.conflictMergeApplying : $localizedText.settings.conflictMergeApply}
        </Button>
      </div>
    {/if}
    {#if error}
      <p class="mt-3 text-sm text-[var(--red-text)]" role="alert">{error}</p>
    {/if}
  {/if}
</Modal></Portal>
