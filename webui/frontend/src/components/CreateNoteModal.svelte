<script>
  import { displayFolderName, localizedText } from '../lib/strings.js';
  import { isoDate } from '../lib/date-format.js';
  import { fileNameProblem } from '../lib/file-name.js';
  import { createNoteRequest } from '../lib/sidebar-api.js';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { Button, FieldControl, Modal, Portal } from '@monos/ui';
  import { CalendarDays, LayoutTemplate } from 'lucide-svelte';

  export let open = false;
  export let category = '';
  export let directoryList = [''];
  export let onClose = () => {};
  export let onCreated = () => {};
  export let onPickTemplate = () => {};

  // The runtime is installed before the app mounts and changes only across a
  // full document reload. Templates are a capability.
  const vault = getVaultRuntime();
  const can = (name) => vault.capabilities.includes(name);
  const caps = { templates: can('templates') };

  let newNoteTitle = '';
  let newNoteCategory = category;
  let isCreating = false;
  let createError = '';
  // The typed name belongs to another note: it can be opened, or this one takes a number.
  let nameTaken = false;
  let titleInput;
  let didFocus = false;
  $: if (titleInput) {
    titleInput.onkeydown = (event) => {
      if (event.key === 'Enter' && !blockedName) submitCreateNote();
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    // Focus after Portal attaches the node to document.body (appendChild blurs focused descendants).
    if (open && !didFocus) {
      didFocus = true;
      queueMicrotask(() => {
        if (open && titleInput?.isConnected && document.activeElement !== titleInput) {
          titleInput.focus({ preventScroll: true });
        }
      });
    }
  }

  $: if (open) {
    newNoteCategory = category;
  } else {
    didFocus = false;
    newNoteTitle = '';
    newNoteCategory = '';
    isCreating = false;
    createError = '';
    nameTaken = false;
  }

  // A taken name is refused by the backend (409). Today's note opens the one that
  // already exists; any other name stays in the field with the reason shown.
  function createFailureText(err) {
    return err.status === 409 ? $localizedText.sidebar.errors.duplicateNote : $localizedText.sidebar.errors.createNote(err.message);
  }

  async function createToday() {
    if (isCreating) return;
    const title = formatTodayNoteTitle();
    try {
      isCreating = true;
      createError = '';
      const data = await createNoteRequest({ title, category: 'Daily', tags: [], content: '', openIfExists: true });
      onClose();
      onCreated(data, title);
    } catch (err) {
      createError = createFailureText(err);
    } finally {
      isCreating = false;
    }
  }

  // A note without a name is called "Untitled", then "Untitled 2", and so on, until a free name is found.
  async function createUntitledNote(base, category) {
    for (let n = 1; n <= 20; n += 1) {
      const title = n === 1 ? base : `${base} ${n}`;
      try {
        return { data: await createNoteRequest({ title, category, tags: [], content: '' }), title };
      } catch (err) {
        if (err.status !== 409) throw err;
      }
    }
    throw Object.assign(new Error('No free name'), { status: 409 });
  }

  async function submitCreateNote({ openIfExists = false } = {}) {
    if (isCreating || blockedName) return;
    const typed = newNoteTitle.trim();
    try {
      isCreating = true;
      createError = '';
      if (typed) {
        const data = await createNoteRequest({ title: typed, category: newNoteCategory, tags: [], content: '', ...(openIfExists && { openIfExists }) });
        onClose();
        onCreated(data, typed);
        return;
      }
      const { data, title } = await createUntitledNote($localizedText.sidebar.untitledNote, newNoteCategory);
      onClose();
      onCreated(data, title);
    } catch (err) {
      createError = createFailureText(err);
      nameTaken = Boolean(typed) && err.status === 409;
    } finally {
      isCreating = false;
    }
  }

  async function createNumberedCopy() {
    if (isCreating) return;
    const base = newNoteTitle.trim();
    try {
      isCreating = true;
      createError = '';
      for (let n = 2; n <= 20; n += 1) {
        const title = `${base} ${n}`;
        try {
          const data = await createNoteRequest({ title, category: newNoteCategory, tags: [], content: '' });
          onClose();
          onCreated(data, title);
          return;
        } catch (err) {
          if (err.status !== 409) throw err;
        }
      }
      createError = $localizedText.sidebar.errors.duplicateNote;
    } catch (err) {
      createError = createFailureText(err);
    } finally {
      isCreating = false;
    }
  }

  function pickTemplate() {
    onClose();
    onPickTemplate();
  }

  $: folderChoices = Array.from(new Set(['', newNoteCategory || '', ...(directoryList || [])]))
    .map((dir) => ({
      value: dir,
      label: dir
        ? dir.split('/').map((seg, idx) => (idx === 0 ? displayFolderName(seg, $localizedText) : seg)).join(' / ')
        : $localizedText.sidebar.modals.root,
    }));
  $: titleProblem = fileNameProblem(newNoteTitle);
  // An empty name is fine (the note becomes "Untitled"); only an unusable name blocks Create.
  $: blockedName = Boolean(titleProblem) && titleProblem !== 'empty';

  function formatTodayNoteTitle(date = new Date()) {
    // Date only: a second click on the same day opens today's note instead of making another one.
    return isoDate(date);
  }
</script>

{#if open}
  <Portal><Modal open={true} closeLabel={$localizedText.modal.close}
    title={$localizedText.sidebar.modals.newNote}
    widthClass="w-[min(92vw,28rem)]"
    closeOnEscape={true}
    on:close={onClose}
  >
    <div>
      <label for="create-note-title" class="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">{$localizedText.sidebar.modals.title}</label>
      <FieldControl
        id="create-note-title"
        variant="boxed"
        size="md"
        bind:inputEl={titleInput}
        type="text"
        bind:value={newNoteTitle}
        on:input={() => { createError = ''; nameTaken = false; }}
        placeholder={$localizedText.sidebar.modals.noteTitlePlaceholder}
      />
      <p class="mt-2 text-xs leading-relaxed text-[var(--text-tertiary)]">{$localizedText.sidebar.modals.titleHint}</p>
      {#if folderChoices.length > 1}
        <div class="mt-3">
          <label for="create-note-folder" class="mb-1 block text-xs font-medium text-[var(--text-secondary)]">{$localizedText.sidebar.templateFolder}</label>
          <FieldControl
            as="select"
            id="create-note-folder"
            size="sm"
            bind:value={newNoteCategory}
            class="appearance-none cursor-pointer select-chevron max-sm:min-h-11"
            options={folderChoices}
          />
        </div>
      {/if}
      {#if titleProblem && titleProblem !== 'empty'}
        <p role="alert" class="mt-2 text-xs leading-relaxed text-[var(--red-text)]">{$localizedText.sidebar.nameProblem(titleProblem)}</p>
      {/if}
      {#if createError}
        <p role="alert" class="mt-2 text-xs leading-relaxed text-[var(--red-text)]">{createError}</p>
        {#if nameTaken}
          <div class="mt-2 flex flex-wrap justify-end gap-2">
            <Button variant="secondary" size="sm" class="h-7 px-2.5 text-xs font-medium normal-case tracking-normal" disabled={isCreating} on:click={() => submitCreateNote({ openIfExists: true })}>{$localizedText.sidebar.modals.openExisting}</Button>
            <Button variant="secondary" size="sm" class="h-7 px-2.5 text-xs font-medium normal-case tracking-normal" disabled={isCreating} on:click={createNumberedCopy}>{$localizedText.sidebar.modals.createNumbered(`${newNoteTitle.trim()} 2`)}</Button>
          </div>
        {/if}
      {/if}
      <div class="mt-3 flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          class="h-7 px-2.5 text-xs font-medium normal-case tracking-normal max-sm:min-h-11"
          on:click={createToday}
          disabled={isCreating}
        >
          <CalendarDays size="14" strokeWidth="1.7" aria-hidden="true" />
          <span>{$localizedText.sidebar.modals.todayNote}</span>
        </Button>
        {#if caps.templates}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            class="h-7 px-2.5 text-xs font-medium normal-case tracking-normal max-sm:min-h-11"
            on:click={pickTemplate}
          >
            <LayoutTemplate size="14" strokeWidth="1.7" aria-hidden="true" />
            <span>{$localizedText.sidebar.modals.fromTemplate}</span>
          </Button>
        {/if}
      </div>
    </div>
    <div class="mt-6 flex items-center justify-end gap-2">
      <Button variant="secondary" size="sm" class="h-8 px-3 text-xs font-medium normal-case tracking-normal max-sm:min-h-11" on:click={onClose}>{$localizedText.sidebar.modals.cancel}</Button>
      <Button
        variant="primary"
        size="sm"
        class="h-8 px-3 text-xs font-semibold normal-case tracking-normal max-sm:min-h-11"
        on:click={() => submitCreateNote()}
        disabled={isCreating || blockedName}
      >
        {isCreating ? $localizedText.sidebar.modals.creating : $localizedText.sidebar.modals.create}
      </Button>
    </div>
  </Modal></Portal>
{/if}
