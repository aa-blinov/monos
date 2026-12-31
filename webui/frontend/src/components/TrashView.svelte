<script>
  import { createEventDispatcher, onMount } from 'svelte';
  import { Button } from '@monos/ui';
  import ConfirmModal from './ConfirmModal.svelte';
  import PageLoader from './PageLoader.svelte';
  import { deleteFilePermanentlyRequest, loadTrashNotesRequest, restoreNoteRequest } from '../lib/editor-api.js';
  import { displayFolderName, locale, localizedText } from '../lib/strings.js';
  import { interfaceDateTime } from '../lib/date-format.js';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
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

  let notes = [];
  let isLoading = true;
  let error = '';
  let busyPath = '';
  let pendingDelete = null;
  let readyDispatched = false;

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
    try {
      isLoading = true;
      error = '';
      notes = await loadTrashNotesRequest();
    } catch (err) {
      error = err.message || $localizedText.trash.loadFailed;
    } finally {
      isLoading = false;
      emitReady();
    }
  }

  async function restore(note) {
    if (!note?.path || busyPath) return;
    try {
      busyPath = note.path;
      const restored = await restoreNoteRequest(note.id ? note : note.path);
      notes = notes.filter((item) => item.path !== note.path);
      dispatch('restored', restored);
    } catch (err) {
      error = err.message || $localizedText.trash.restoreFailed;
    } finally {
      busyPath = '';
    }
  }

  function requestDeleteForever(note) {
    if (!note?.path || busyPath) return;
    pendingDelete = note;
  }

  function cancelDeleteForever() {
    pendingDelete = null;
  }

  async function deleteForever(note) {
    if (!note?.path) return;
    pendingDelete = null;
    try {
      busyPath = note.path;
      await deleteFilePermanentlyRequest(note.id ? note : note.path);
      notes = notes.filter((item) => item.path !== note.path);
      dispatch('deleted', note);
    } catch (err) {
      error = err.message || $localizedText.trash.deleteFailed;
    } finally {
      busyPath = '';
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

    {#if isLoading}
      <PageLoader label={$localizedText.trash.loading} />
    {:else if error}
      <div class="rounded-ui border border-[color-mix(in_srgb,var(--red)_35%,transparent)] bg-[color-mix(in_srgb,var(--red)_12%,transparent)] px-4 py-3 text-sm text-[var(--red-text)]">
        {error}
      </div>
    {:else if notes.length === 0}
      <div class="rounded-ui border border-dashed border-[var(--border-subtle)] px-6 py-16 text-center">
        <div class="font-serif text-xl tracking-tight">{$localizedText.trash.emptyTitle}</div>
        <p class="mx-auto mt-2 max-w-md text-sm leading-relaxed text-[var(--text-secondary)]">
          {$localizedText.trash.emptyHint}
        </p>
      </div>
    {:else}
      <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {#each notes as note (note.path)}
          <article class="group flex min-h-48 flex-col overflow-hidden rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-4 shadow-sm shadow-black/[0.03]">
            <div class="min-w-0">
              <h2 class="truncate font-serif text-lg font-medium tracking-tight sm:text-xl">{note.name}</h2>
              {#if pathLabel(note)}
                <div class="mt-1 truncate text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">
                  {pathLabel(note)}
                </div>
              {/if}
            </div>

            <p class="mt-4 line-clamp-3 text-sm leading-relaxed text-[var(--text-secondary)]">
              {note.excerpt || $localizedText.app.board.emptyNote}
            </p>

            <div class="mt-auto pt-6 text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">
              {note.trashedAt ? $localizedText.trash.deletedOn(interfaceDateTime(new Date(note.trashedAt), $locale)) : ''}
            </div>
            <div class="mt-3 flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
              <!-- Spelled out: two bare icons on a card were a guess, and one of them deletes for good. -->
              <Button variant="text" size="sm"
                type="button"
                class="whitespace-nowrap text-xs font-medium normal-case tracking-normal !text-[var(--red-text)] transition enabled:hover:opacity-70 disabled:opacity-30"
                disabled={busyPath === note.path}
                on:click={() => requestDeleteForever(note)}
              >{$localizedText.trash.deleteForever}</Button>
              <Button variant="text" size="sm"
                type="button"
                class="whitespace-nowrap text-xs font-semibold normal-case tracking-normal text-[var(--text-primary)] transition enabled:hover:opacity-70 disabled:opacity-30"
                disabled={busyPath === note.path}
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
