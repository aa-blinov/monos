<script>
  import { createEventDispatcher, tick } from 'svelte';
  import { Button, FieldControl, IconButton, SearchField, Modal, Portal } from '@monos/ui';
  import ConfirmModal from './ConfirmModal.svelte';
  import { localizedText } from '../lib/strings.js';
  import { deleteTag, filterTagStats, loadTagStats, renameTag } from '../lib/tags.js';
  import { Hash, Pencil, Trash2 } from 'lucide-svelte';

  export let open = false;

  const dispatch = createEventDispatcher();

  let stats = [];
  let filter = '';
  let loading = true;
  let error = '';
  let editing = null;
  let editValue = '';
  let renameInputEl = null;
  let busy = false;
  // A tag removal rewrites every note that carries it, so it waits for confirmation.
  let pendingRemoval = null;

  function close() {
    open = false;
    editing = null;
    editValue = '';
    pendingRemoval = null;
    dispatch('close');
  }

  $: visible = filterTagStats(stats, filter);

  let refreshSeq = 0;

  async function refresh() {
    const seq = ++refreshSeq;
    if (stats.length === 0) loading = true;
    error = '';
    try {
      const loaded = await loadTagStats();
      if (seq === refreshSeq) stats = loaded;
    } catch (loadError) {
      if (seq === refreshSeq) error = loadError?.message || String(loadError);
    } finally {
      if (seq === refreshSeq) loading = false;
    }
  }

  // Панель открывают из боковой панели, и к этому моменту список уже мог
  // устареть: перечитываем при каждом открытии, а не один раз при загрузке.
  $: if (open) {
    filter = '';
    editing = null;
    editValue = '';
    pendingRemoval = null;
    refresh();
  }

  async function startRename(tag) {
    editing = tag;
    editValue = tag;
    error = '';
    await tick();
    renameInputEl?.focus?.();
  }

  async function confirmRename() {
    if (busy) return;
    const from = editing;
    const to = editValue.trim();
    if (!from || !to || to === from) {
      editing = null;
      return;
    }
    busy = true;
    error = '';
    try {
      const result = await renameTag(from, to);
      editing = null;
      await refresh();
      dispatch('changed', { kind: 'rename', from, to, changed: result?.changed?.length ?? 0 });
    } catch (renameError) {
      error = renameError?.message || String(renameError);
    } finally {
      busy = false;
    }
  }

  async function remove(tag) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      const result = await deleteTag(tag);
      await refresh();
      dispatch('changed', { kind: 'delete', tag, changed: result?.changed?.length ?? 0 });
    } catch (deleteError) {
      error = deleteError?.message || String(deleteError);
    } finally {
      busy = false;
    }
  }

  function askRemove(entry) {
    pendingRemoval = entry;
  }

  async function confirmRemoval() {
    const tag = pendingRemoval?.tag;
    pendingRemoval = null;
    if (tag) await remove(tag);
  }

  function openTag(tag) {
    dispatch('select', { tag });
    close();
  }
</script>

{#if open}
  <Portal><Modal open={true} closeLabel={$localizedText.modal.close}
    title={$localizedText.tags.title}
    widthClass="w-[min(94vw,34rem)]"
    closeOnEscape={true}
    on:close={close}
  >
    <div class="space-y-3">
      <SearchField data-testid="tag-filter" placeholder={$localizedText.tags.filter} label={$localizedText.tags.filter} clearLabel={$localizedText.header.closeSearch} class="monos-search-field" bind:value={filter} />

      {#if error}
        <p class="text-sm text-[var(--red-text)]">{error}</p>
      {/if}

      {#if loading}
        <p class="py-6 text-center text-[length:var(--text-whisper-lg)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">
          {$localizedText.tags.loading}
        </p>
      {:else if visible.length === 0}
        <p class="py-6 text-center text-sm text-[var(--text-tertiary)]">
          {filter ? $localizedText.tags.emptyFiltered : $localizedText.tags.empty}
        </p>
      {:else}
        <ul class="max-h-[26rem] divide-y divide-[var(--border-subtle)] overflow-y-auto">
          {#each visible as entry (entry.tag)}
            <li class="flex flex-wrap items-center gap-2 py-1.5">
              {#if editing === entry.tag}
                <div class="min-w-0 w-full sm:w-auto sm:flex-1">
                  <FieldControl
                    data-testid="tag-rename-input"
                    type="text"
                    class="min-w-0"
                    bind:inputEl={renameInputEl}
                    bind:value={editValue}
                    aria-label={$localizedText.tags.rename(entry.tag)}
                    on:keydown={(e) => { if (e.key === 'Enter') confirmRename(); if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); editing = null; } }}
                  />
                </div>
                <div class="ml-auto flex items-center gap-2">
                  <Button variant="secondary" size="sm" class="shrink-0 normal-case tracking-normal font-medium" on:click={() => editing = null}>{$localizedText.tags.cancel}</Button>
                  <Button variant="primary" size="sm" class="shrink-0 normal-case tracking-normal font-semibold" data-testid="tag-rename-save" disabled={busy} on:click={confirmRename}>{$localizedText.tags.save}</Button>
                </div>
              {:else}
                <Button variant="text" size="sm" class="min-w-0 flex-1 justify-start gap-2 !px-2 normal-case" on:click={() => openTag(entry.tag)}>
                  <Hash size="12" strokeWidth="1.7" class="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
                  <span class="truncate text-sm text-[var(--text-primary)]">{entry.tag}</span>
                </Button>
                <span class="shrink-0 tabular-nums text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">{entry.count}</span>
                <IconButton bare tooltipText="" data-testid="tag-rename" label={$localizedText.tags.rename(entry.tag)} class="inline-flex h-7 w-7 max-sm:h-11 max-sm:w-11 shrink-0 items-center justify-center rounded-ui text-ink-soft hover:bg-[var(--bg-secondary)] hover:text-ink" on:click={() => startRename(entry.tag)}>
                  <Pencil size="14" strokeWidth="1.7" aria-hidden="true" />
                </IconButton>
                <IconButton bare tooltipText="" data-testid="tag-delete" label={$localizedText.tags.drop(entry.tag)} class="inline-flex h-7 w-7 max-sm:h-11 max-sm:w-11 shrink-0 items-center justify-center rounded-ui text-danger-text hover:bg-[var(--bg-secondary)]" on:click={() => askRemove(entry)}>
                  <Trash2 size="14" strokeWidth="1.7" aria-hidden="true" />
                </IconButton>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </div>
    {#if pendingRemoval}
      <ConfirmModal
        danger={true}
        title={$localizedText.tags.dropConfirmTitle}
        message={$localizedText.tags.dropConfirm(pendingRemoval.tag, pendingRemoval.count)}
        confirmLabel={$localizedText.tags.dropConfirmAction}
        on:confirm={confirmRemoval}
        on:cancel={() => { pendingRemoval = null; }}
      />
    {/if}
  </Modal></Portal>
{/if}
