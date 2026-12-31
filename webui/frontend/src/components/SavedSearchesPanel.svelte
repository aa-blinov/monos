<script>
  import { createEventDispatcher, tick } from 'svelte';
  import { Button, FieldControl, IconButton, Modal, Portal } from '@monos/ui';
  import { localizedText } from '../lib/strings.js';
  import {
    addSavedSearch,
    loadSavedSearches,
    removeSavedSearch,
    renameSavedSearch,
    savedSearches,
  } from '../lib/saved-searches.js';
  import { Bookmark, Pencil, Trash2 } from 'lucide-svelte';

  export let open = false;
  export let currentQuery = '';

  const dispatch = createEventDispatcher();

  let name = '';
  let editing = null;
  let editValue = '';
  let renameInputEl = null;
  let busy = false;
  let error = '';

  function close() {
    open = false;
    editing = null;
    error = '';
    dispatch('close');
  }

  $: if (open) loadSavedSearches();
  $: trimmedQuery = String(currentQuery || '').trim();
  /** Повторное сохранение того же запроса меняет только название. */
  $: alreadySaved = $savedSearches.some((entry) => entry.query === trimmedQuery);

  async function save() {
    if (busy) return;
    if (!trimmedQuery) {
      error = $localizedText.savedSearches.nothingToSave;
      return;
    }
    busy = true;
    error = '';
    try {
      const saved = await addSavedSearch(name, trimmedQuery);
      name = '';
      if (saved) dispatch('saved', saved);
    } catch (saveError) {
      error = saveError?.message || String(saveError);
    } finally {
      busy = false;
    }
  }

  async function startRename(entry) {
    editing = entry.id;
    editValue = entry.name;
    error = '';
    await tick();
    renameInputEl?.focus?.();
  }

  async function confirmRename() {
    if (busy || !editing) return;
    const id = editing;
    editing = null;
    busy = true;
    error = '';
    try {
      await renameSavedSearch(id, editValue);
    } catch (renameError) {
      error = renameError?.message || String(renameError);
    } finally {
      busy = false;
    }
  }

  async function remove(entry) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      await removeSavedSearch(entry.id);
    } catch (removeError) {
      error = removeError?.message || String(removeError);
    } finally {
      busy = false;
    }
  }
</script>

{#if open}
  <Portal><Modal open={true} closeLabel={$localizedText.modal.close}
    title={$localizedText.savedSearches.title}
    widthClass="w-[min(94vw,34rem)]"
    closeOnEscape={true}
    on:close={close}
  >
    <div class="space-y-3">
      <!--
        Управление повторяет панель тегов: полноширинная пилюля сверху, а
        под ней — тихий контекст и действие. Узкое поле между двумя надписями
        читалось как третье поле рядом с двумя другими.
      -->
      <!-- Opened to run a search, the panel shows the list first: the form to save one only appears once there
           is a query to save. -->
      {#if trimmedQuery}
      <FieldControl
        data-testid="saved-search-name"
        type="text"
        placeholder={$localizedText.savedSearches.namePlaceholder}
        bind:value={name}
        on:keydown={(e) => { if (e.key === 'Enter') save(); }}
      />

      <!--
        Запрос и действие разделены пробелом, а не стоят вплотную: моноширинное
        значение и прописная надпись, слипшиеся в одну строку, читаются как одно
        предложение. Действие уходит вправо — как кластер ИСТОРИЯ/ПЕЧАТЬ
        в шапке, но без flex-1 из базового класса, иначе кнопка растянется.

        Строка совмещается с рамкой поля по обоим краям: запрос начинается там
        же, где рамка, и действие кончается там же, где она. Собственный отступ
        строки свёл бы их к разным вертикальным линиям.
      -->
      <div class="flex items-baseline gap-4">
        <p class="min-w-0 truncate font-mono text-sm text-[var(--text-secondary)]">
          {trimmedQuery}
        </p>
        <Button variant="primary" size="sm" data-testid="saved-search-save" disabled={busy || !trimmedQuery} class="ml-auto" on:click={save}>
          {alreadySaved
            ? $localizedText.savedSearches.renameHint
            : $localizedText.savedSearches.save}
        </Button>
      </div>
      {:else}
        <p class="text-xs leading-relaxed text-[var(--text-tertiary)]" data-testid="saved-search-howto">{$localizedText.savedSearches.howToSave}</p>
      {/if}

      {#if error}
        <p class="text-sm text-[var(--red-text)]">{error}</p>
      {/if}

      {#if $savedSearches.length === 0}
        <p class="py-6 text-center text-[length:var(--text-whisper-lg)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">
          {$localizedText.savedSearches.empty}
        </p>
      {:else}
        <ul class="max-h-[26rem] divide-y divide-[var(--border-subtle)] overflow-y-auto">
          {#each $savedSearches as entry (entry.id)}
            <li class="flex flex-wrap items-center gap-2 py-1.5">
              {#if editing === entry.id}
                <div class="min-w-0 w-full sm:w-auto sm:flex-1">
                  <FieldControl
                    data-testid="saved-search-rename-input"
                    type="text"
                    class="min-w-0"
                    bind:inputEl={renameInputEl}
                    bind:value={editValue}
                    aria-label={$localizedText.savedSearches.rename(entry.name)}
                    on:keydown={(e) => { if (e.key === 'Enter') confirmRename(); if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); editing = null; } }}
                  />
                </div>
                <div class="ml-auto flex items-center gap-2">
                  <Button variant="secondary" size="sm" class="shrink-0 normal-case tracking-normal font-medium" on:click={() => editing = null}>{$localizedText.tags.cancel}</Button>
                  <Button variant="primary" size="sm" class="shrink-0 normal-case tracking-normal font-semibold" data-testid="saved-search-rename-save" disabled={busy} on:click={confirmRename}>{$localizedText.savedSearches.save}</Button>
                </div>
              {:else}
                <Button
                  variant="text"
                  size="sm"
                  data-testid="saved-search-run"
                  class="min-w-0 flex-1 justify-start gap-2 px-2 normal-case"
                  on:click={() => { dispatch('run', entry); close(); }}
                >
                  <Bookmark size="12" strokeWidth="1.7" class="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
                  <span class="min-w-0 flex-1 text-left">
                    <span class="block truncate text-sm text-[var(--text-primary)]">{entry.name}</span>
                    <span class="block truncate font-mono text-[length:var(--text-whisper-lg)] text-[var(--text-secondary)]">{entry.query}</span>
                  </span>
                </Button>
                <IconButton bare tooltipText="" data-testid="saved-search-rename" label={$localizedText.savedSearches.rename(entry.name)} class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-ui text-ink-soft hover:bg-[var(--bg-secondary)] hover:text-ink max-sm:h-11 max-sm:w-11" on:click={() => startRename(entry)}>
                  <Pencil size="12" strokeWidth="1.7" aria-hidden="true" />
                </IconButton>
                <IconButton bare tooltipText="" data-testid="saved-search-delete" label={$localizedText.savedSearches.remove(entry.name)} class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-ui text-danger-text hover:bg-[var(--bg-secondary)] max-sm:h-11 max-sm:w-11" on:click={() => remove(entry)}>
                  <Trash2 size="12" strokeWidth="1.7" aria-hidden="true" />
                </IconButton>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </Modal></Portal>
{/if}
