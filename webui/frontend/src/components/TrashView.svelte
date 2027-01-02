<script>
  import { fade, listFlip } from '../lib/motion.js';
  import { createEventDispatcher, onMount } from 'svelte';
  import { Button } from '@monos/ui';
  import ConfirmModal from './ConfirmModal.svelte';
  import PageLoader from './PageLoader.svelte';
  import { deleteFilePermanentlyRequest, loadTrashNotesRequest, restoreNoteRequest } from '../lib/editor-api.js';
  import { displayFolderName, locale, localizedText } from '../lib/strings.js';
  import { interfaceDateTime } from '../lib/date-format.js';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { getViewCache, setViewCache } from '../lib/cloud/view-cache.js';
  // The trash folder exists only in the desktop app's Finder: the page cannot open a folder in a browser.
  let isCloud = false;
  try {
    isCloud = getVaultRuntime().mode === 'cloud';
  } catch {
    isCloud = false;
  }
  const canReveal = !isCloud && typeof window !== 'undefined' && Boolean(window.monosMenu?.reveal);

  export let initialNotes = null;

  const dispatch = createEventDispatcher();

  const keyOf = (note) => note?.id || note?.path || '';
  const cachedTrash = getViewCache('trash');
  let notes = Array.isArray(cachedTrash) ? cachedTrash : [];
  let isLoading = !Array.isArray(cachedTrash);
  let error = '';
  let actionError = '';
  let busyKey = '';
  let pendingDelete = null;
  let readyDispatched = false;
  let loadSeq = 0;

  function emitReady() {
    if (readyDispatched) return;
    readyDispatched = true;
    dispatch('ready');
  }

  $: if (Array.isArray(initialNotes) && isLoading) {
    notes = initialNotes;
    isLoading = false;
    emitReady();
  }

  // Where the note was, by folder: the file name only repeats the title above it.
  function pathLabel(note) {
    const parts = String(note?.path || '').replace(/^notes\/?/, '').split('/');
    parts.pop();
    return parts.map((part, index) => (index === 0 ? displayFolderName(part, $localizedText) : part)).join(' / ');
  }

  async function loadTrash() {
    const seq = ++loadSeq;
    try {
      if (notes.length === 0) isLoading = true;
      error = '';
      const loaded = await loadTrashNotesRequest();
      if (seq !== loadSeq) return;
      notes = loaded;
      setViewCache('trash', loaded);
    } catch (err) {
      if (seq === loadSeq) error = err.message || $localizedText.trash.loadFailed;
    } finally {
      if (seq === loadSeq) {
        isLoading = false;
        emitReady();
      }
    }
  }

  async function restore(note) {
    const key = keyOf(note);
    if (!key || busyKey) return;
    actionError = '';
    try {
      busyKey = key;
      const restored = await restoreNoteRequest(note.id ? note : note.path);
      notes = notes.filter((item) => keyOf(item) !== key);
      setViewCache('trash', notes);
      dispatch('restored', restored);
    } catch (err) {
      actionError = err.message || $localizedText.trash.restoreFailed;
    } finally {
      busyKey = '';
    }
  }

  function requestDeleteForever(note) {
    if (!keyOf(note) || busyKey) return;
    pendingDelete = note;
  }

  function cancelDeleteForever() {
    pendingDelete = null;
  }

  async function deleteForever(note) {
    const key = keyOf(note);
    if (!key) return;
    pendingDelete = null;
    actionError = '';
    try {
      busyKey = key;
      await deleteFilePermanentlyRequest(note.id ? note : note.path);
      notes = notes.filter((item) => keyOf(item) !== key);
      setViewCache('trash', notes);
      dispatch('deleted', note);
    } catch (err) {
      actionError = err.message || $localizedText.trash.deleteFailed;
    } finally {
      busyKey = '';
    }
  }

  onMount(() => {
    if (Array.isArray(initialNotes)) return;
    void loadTrash();
  });
</script>

<div class="h-full overflow-y-auto px-4 py-4 sm:py-6 lg:px-12 lg:py-8">
  <div class="mx-auto max-w-5xl">
    <div class="mb-6 flex items-start justify-between gap-4">
      <div class="min-w-0">
        <h1 class="truncate font-serif text-3xl tracking-tight">{$localizedText.trash.title}</h1>
        <p class="mt-2 max-w-xl text-sm leading-relaxed text-[var(--text-secondary)]">
          {$localizedText.trash.hint}
        </p>
        <!-- Where the files are and whether anything expires: the two questions a person asks before pressing
             "Delete forever", and neither was answered anywhere. -->
        <p class="mt-2 max-w-xl text-sm leading-relaxed text-[var(--text-tertiary)]" data-testid="trash-where">
          {isCloud ? $localizedText.trash.whereCloud : $localizedText.trash.where}
        </p>
        {#if canReveal}
          <Button variant="text" size="sm" class="mt-1 justify-start px-0 text-xs normal-case" data-testid="trash-reveal" on:click={() => window.monosMenu.reveal('notes/.trash')}>{$localizedText.trash.showTrashInFinder}</Button>
        {/if}
      </div>
    </div>

    {#if actionError}
      <div role="alert" class="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-ui border border-[color-mix(in_srgb,var(--red)_35%,transparent)] bg-[color-mix(in_srgb,var(--red)_12%,transparent)] px-4 py-3 text-sm text-[var(--red-text)]">
        <span>{actionError}</span>
        <Button variant="text" size="sm" type="button" on:click={() => { actionError = ''; }}>{$localizedText.modal.close}</Button>
      </div>
    {/if}

    {#if error && notes.length > 0}
      <div role="alert" class="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-ui border border-[color-mix(in_srgb,var(--red)_35%,transparent)] bg-[color-mix(in_srgb,var(--red)_12%,transparent)] px-4 py-3 text-sm text-[var(--red-text)]">
        <span>{error}</span>
        <Button variant="secondary" size="sm" type="button" class="normal-case tracking-normal font-medium" on:click={() => void loadTrash()}>{$localizedText.cloud.retry}</Button>
      </div>
    {/if}

    {#if isLoading}
      <PageLoader label={$localizedText.trash.loading} />
    {:else if error && notes.length === 0}
      <div role="alert" class="flex flex-wrap items-center justify-between gap-2 rounded-ui border border-[color-mix(in_srgb,var(--red)_35%,transparent)] bg-[color-mix(in_srgb,var(--red)_12%,transparent)] px-4 py-3 text-sm text-[var(--red-text)]">
        <span>{error}</span>
        <Button variant="secondary" size="sm" type="button" class="normal-case tracking-normal font-medium" on:click={() => void loadTrash()}>{$localizedText.cloud.retry}</Button>
      </div>
    {:else if notes.length === 0}
      <div in:fade class="rounded-ui border border-dashed border-[var(--border-subtle)] px-6 py-16 text-center">
        <div class="font-serif text-xl tracking-tight">{$localizedText.trash.emptyTitle}</div>
        <p class="mx-auto mt-2 max-w-md text-sm leading-relaxed text-[var(--text-secondary)]">
          {$localizedText.trash.emptyHint}
        </p>
      </div>
    {:else}
      <div in:fade class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {#each notes as note (keyOf(note))}
          <article animate:listFlip in:fade out:fade class="group flex min-h-48 flex-col overflow-hidden rounded-ui border border-[var(--monos-card-border)] bg-[var(--monos-card-bg)] p-4 [box-shadow:var(--monos-card-shadow)]">
            <div class="min-w-0">
              <h2 class="truncate font-serif text-lg font-medium tracking-tight sm:text-xl">{note.name}</h2>
              {#if pathLabel(note)}
                <div class="mt-1 truncate text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">
                  {pathLabel(note)}
                </div>
              {/if}
            </div>

            <p class="mt-4 line-clamp-3 text-sm leading-relaxed text-[var(--text-secondary)]">
              {note.excerpt || $localizedText.app.board.emptyNote}
            </p>

            <div class="mt-auto pt-6 text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">
              {note.trashedAt ? $localizedText.trash.deletedOn(interfaceDateTime(new Date(note.trashedAt), $locale)) : ''}
            </div>
            <div class="mt-3 flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
              <!-- Spelled out: two bare icons on a card were a guess, and one of them deletes for good. -->
              <Button variant="text" size="sm"
                type="button"
                class="whitespace-nowrap text-xs font-medium normal-case tracking-normal !text-[var(--red-text)] transition enabled:hover:opacity-70 disabled:opacity-30 max-sm:min-h-11"
                disabled={busyKey === keyOf(note)}
                on:click={() => requestDeleteForever(note)}
              >{$localizedText.trash.deleteForever}</Button>
              <Button variant="text" size="sm"
                type="button"
                class="whitespace-nowrap text-xs font-semibold normal-case tracking-normal text-[var(--text-primary)] transition enabled:hover:opacity-70 disabled:opacity-30 max-sm:min-h-11"
                disabled={busyKey === keyOf(note)}
                on:click={() => restore(note)}
              >{$localizedText.trash.restore}</Button>
            </div>
          </article>
        {/each}
      </div>
    {/if}
  </div>
</div>

{#if pendingDelete}
  <ConfirmModal
    danger={true}
    title={$localizedText.trash.deleteForever}
    message={$localizedText.trash.deleteForeverConfirm(pendingDelete.name || pendingDelete.path)}
    on:confirm={() => deleteForever(pendingDelete)}
    on:cancel={cancelDeleteForever}
  />
{/if}
