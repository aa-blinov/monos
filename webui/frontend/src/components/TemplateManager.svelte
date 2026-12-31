<script>
  import { onMount } from 'svelte';
  import { EyeOff, Eye, Pencil, Plus, Trash2 } from 'lucide-svelte';
  import ConfirmModal from './ConfirmModal.svelte';
  import {
    customNoteTemplates,
    deleteCustomTemplate,
    getLibraryTemplatesForManagement,
    hiddenLibraryTemplateIds,
    hideLibraryTemplate,
    loadTemplateSettings,
    saveCustomTemplate,
    showLibraryTemplate,
  } from '../lib/template-library.js';
  import { locale, localizedText } from '../lib/strings.js';
  import { Button, FieldControl, IconButton, SearchField, Modal, Portal } from '@monos/ui';
  import { templateRequest } from '../stores.js';

  let pendingDelete = null;

  const emptyForm = {
    id: '',
    title: '',
    description: '',
    category: '',
    tags: '',
    content: '# {{title}}\n\n',
  };

  let form = { ...emptyForm };
  let query = '';
  let showFormModal = false;

  $: libraryTemplates = getLibraryTemplatesForManagement($locale, $hiddenLibraryTemplateIds);
  $: normalizedQuery = query.trim().toLowerCase();
  $: filteredLibraryTemplates = filterTemplates(libraryTemplates, normalizedQuery);
  $: filteredCustomTemplates = filterTemplates($customNoteTemplates, normalizedQuery);
  // The library opens with what a person writes, not with what a system of planning demands: the first screen used to
  // be daily note, weekly review, OKR, the Eisenhower matrix and GTD, and a writer looking for a chapter turned away.
  const APPROACH_ORDER = ['knowledge', 'work', 'planning', 'life', 'household', 'system'];
  const approachRank = (key) => {
    const index = APPROACH_ORDER.indexOf(key);
    return index === -1 ? APPROACH_ORDER.length : index;
  };
  // Inside the first group the plain sheets come first: a chapter and a lecture note are what a person who writes asks
  // for, and a topic map or an atomic note is a technique they reach later.
  const FIRST_SHEETS = ['chapter-draft', 'lecture-notes', 'book-notes', 'research-note'];
  const sheetRank = (template) => {
    const index = FIRST_SHEETS.indexOf(template.id);
    return index === -1 ? FIRST_SHEETS.length : index;
  };
  $: libraryGroups = groupTemplates(filteredLibraryTemplates, (template) => template.approach || 'system')
    .sort((a, b) => approachRank(a.key) - approachRank(b.key))
    .map((group) => ({ ...group, templates: [...group.templates].sort((a, b) => sheetRank(a) - sheetRank(b)) }));
  function filterTemplates(templates, searchQuery) {
    if (!searchQuery) return templates;
    return templates.filter((template) => [
      template.title,
      template.description,
      template.approachTitle,
      template.approachDescription,
      template.category,
      ...(template.tags || []),
    ].join(' ').toLowerCase().includes(searchQuery));
  }

  function groupTemplates(templates, keyFn) {
    return Array.from(new Set(templates.map(keyFn))).map((key) => {
      const groupTemplates = templates.filter((template) => keyFn(template) === key);
      const firstTemplate = groupTemplates[0];
      return {
        key,
        title: firstTemplate?.approachTitle || firstTemplate?.group || key,
        description: firstTemplate?.approachDescription || '',
        templates: groupTemplates,
      };
    });
  }

  function editTemplate(template) {
    form = {
      id: template.id,
      title: template.title,
      description: template.description || '',
      category: template.category || '',
      tags: (template.tags || []).join(', '),
      content: template.content || '',
    };
    showFormModal = true;
  }

  function openNewTemplate() {
    form = { ...emptyForm };
    showFormModal = true;
  }

  function closeForm() {
    showFormModal = false;
    form = { ...emptyForm };
  }

  async function submitTemplate() {
    const saved = await saveCustomTemplate(form);
    if (!saved) return;
    closeForm();
  }

  function requestRemoveCustomTemplate(template) {
    if (!template?.id) return;
    pendingDelete = template;
  }

  function cancelRemoveCustomTemplate() {
    pendingDelete = null;
  }

  async function removeCustomTemplate(template) {
    if (!template?.id) return;
    pendingDelete = null;
    await deleteCustomTemplate(template.id);
    if (form.id === template.id) closeForm();
  }

  async function toggleLibraryTemplate(template) {
    if (!template?.id) return;
    if (template.hidden) await showLibraryTemplate(template.id);
    else await hideLibraryTemplate(template.id);
  }

  let isPhone = false;
  onMount(() => {
    const mq = typeof window !== 'undefined' ? window.matchMedia?.('(max-width: 639px)') : null;
    const syncPhone = () => { isPhone = Boolean(mq?.matches); };
    syncPhone();
    mq?.addEventListener?.('change', syncPhone);
    void loadTemplateSettings();
    return () => { mq?.removeEventListener?.('change', syncPhone); };
  });
</script>

<div class="flex h-full flex-col">
  <div class="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:py-6 lg:px-12 lg:py-8">
    <div class="mx-auto max-w-5xl">
      <div class="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div class="min-w-[14rem] flex-1">
          <h1 class="truncate font-serif text-3xl tracking-tight">{$localizedText.templates.title}</h1>
          <p class="mt-2 max-w-xl text-sm leading-relaxed text-[var(--text-secondary)]">
            {$localizedText.templates.hint}
          </p>
        </div>
        {#if !isPhone}
          <Button variant="primary" size="md" class="monos-cta ml-auto shrink-0 font-semibold normal-case tracking-normal" on:click={openNewTemplate}>
            <Plus size="16" strokeWidth="1.7" aria-hidden="true" />
            <span>{$localizedText.templates.newTemplate}</span>
          </Button>
        {/if}
      </div>

    <div class="mb-6">
      <SearchField bind:value={query} placeholder={$localizedText.templates.searchPlaceholder} label={$localizedText.templates.searchPlaceholder} clearLabel={$localizedText.header.closeSearch} class="monos-search-field" />
    </div>

    <div class="grid gap-4">
      <section>
        <div class="mb-4">
          <h2 class="text-sm font-semibold normal-case tracking-normal text-[var(--text-primary)]">{$localizedText.templates.libraryTitle}</h2>
        </div>

        <div class="space-y-6">
          {#each libraryGroups as group (group.key)}
            <section>
              <div class="mb-3">
                <div class="flex items-center gap-3">
                  <h3 class="shrink-0 text-xs font-semibold normal-case tracking-normal text-[var(--text-secondary)]">{group.title}</h3>
                  <span class="h-px flex-1 bg-[var(--monos-hairline)]"></span>
                </div>
              </div>
              <div class="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
                {#each group.templates as template (template.id)}
                  <article class="rounded-ui border border-[var(--monos-card-border)] bg-[var(--monos-card-bg)] p-4 [box-shadow:var(--monos-card-shadow)] opacity-100 {template.hidden ? 'opacity-55' : ''}">
                    <div class="flex items-start justify-between gap-3">
                      <div class="min-w-0">
                        <h4 class="break-words font-serif text-lg tracking-tight">{template.title}</h4>
                      </div>
                    </div>
                    <div class="mt-3 flex flex-wrap gap-1.5">
                      {#each template.tags as tag}
                        <span class="rounded-ui border border-transparent bg-[color-mix(in_srgb,var(--ui-accent)_10%,transparent)] px-2 py-0.5 text-[length:var(--text-whisper)] font-medium text-[var(--ui-accent-text)]">#{tag}</span>
                      {/each}
                    </div>
                    <!-- The card is for making a note: creation is the first, bold word; hiding waits after it as a quiet
                         word. Six framed create buttons made the library shout, so the page keeps one filled action —
                         «Новый шаблон» above — and the cards stay words. -->
                    <div class="mt-4 flex flex-wrap items-center justify-end gap-2">
                      <Button variant="quiet" size="sm" on:click={() => toggleLibraryTemplate(template)}>
                        {#if template.hidden}
                          <EyeOff size="14" strokeWidth="1.7" aria-hidden="true" />
                          <span>{$localizedText.templates.show}</span>
                        {:else}
                          <Eye size="14" strokeWidth="1.7" aria-hidden="true" />
                          <span>{$localizedText.templates.hide}</span>
                        {/if}
                      </Button>
                      {#if !template.hidden}
                        <Button variant="text" size="sm" class="font-semibold normal-case tracking-normal" on:click={() => templateRequest.set(template.id)}>{$localizedText.templates.createNote}</Button>
                      {/if}
                    </div>
                  </article>
                {/each}
              </div>
            </section>
          {/each}
        </div>
      </section>

      <section>
        <div class="mb-4">
          <h2 class="text-sm font-semibold normal-case tracking-normal text-[var(--text-primary)]">{$localizedText.templates.myTemplates}</h2>
        </div>

        {#if filteredCustomTemplates.length === 0}
          <div class="rounded-ui border border-dashed border-[var(--monos-hairline)] px-6 py-8 text-center text-sm text-[var(--text-secondary)]">
            {$localizedText.templates.noCustomTemplates}
          </div>
        {:else}
          <div class="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
            {#each filteredCustomTemplates as template (template.id)}
              <article class="rounded-ui border border-[var(--monos-card-border)] bg-[var(--monos-card-bg)] p-4 [box-shadow:var(--monos-card-shadow)]">
                <div class="flex items-start justify-between gap-3">
                  <div class="min-w-0">
                    <h3 class="break-words font-serif text-lg tracking-tight">{template.title}</h3>
                    {#if template.description}
                      <p class="mt-1 line-clamp-1 text-xs text-[var(--text-secondary)]">{template.description}</p>
                    {/if}
                  </div>
                  <div class="flex shrink-0 items-center gap-1">
                    <IconButton bare type="button" class="h-9 w-9 max-sm:h-11 max-sm:w-11 rounded-ui text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]" label={$localizedText.templates.edit} on:click={() => editTemplate(template)}>
                      <Pencil size="16" strokeWidth="1.7" aria-hidden="true" />
                    </IconButton>
                    <IconButton bare type="button" class="h-9 w-9 max-sm:h-11 max-sm:w-11 rounded-ui text-[var(--red-text)] hover:bg-[color-mix(in_srgb,var(--red)_12%,transparent)]" label={$localizedText.templates.delete} on:click={() => requestRemoveCustomTemplate(template)}>
                      <Trash2 size="16" strokeWidth="1.7" aria-hidden="true" />
                    </IconButton>
                  </div>
                </div>
                <div class="mt-3 flex flex-wrap gap-1.5">
                  {#each template.tags as tag}
                    <span class="rounded-ui border border-transparent bg-[color-mix(in_srgb,var(--ui-accent)_10%,transparent)] px-2 py-0.5 text-[length:var(--text-whisper)] font-medium text-[var(--ui-accent-text)]">#{tag}</span>
                  {/each}
                </div>
                <div class="mt-4 flex justify-end">
                  <Button variant="text" size="sm" class="font-semibold normal-case tracking-normal" on:click={() => templateRequest.set(template.id)}>{$localizedText.templates.createNote}</Button>
                </div>
              </article>
            {/each}
          </div>
        {/if}
      </section>
    </div>
  </div>
  </div>
  {#if isPhone}
    <div class="safe-bottom-bar shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 pt-3">
      <div class="flex justify-end">
        <Button variant="primary" size="lg" class="monos-cta w-full font-semibold normal-case tracking-normal" on:click={openNewTemplate}>
          <Plus size="16" strokeWidth="1.7" aria-hidden="true" />
          <span>{$localizedText.templates.newTemplate}</span>
        </Button>
      </div>
    </div>
  {/if}
</div>

{#if showFormModal}
  <Portal><Modal open={true} closeLabel={$localizedText.modal.close} title={form.id ? $localizedText.templates.edit : $localizedText.templates.newTemplate} widthClass="w-[min(94vw,52rem)] max-h-[88vh] !overflow-hidden flex flex-col [&>.mt-4]:flex [&>.mt-4]:min-h-0 [&>.mt-4]:flex-1 [&>.mt-4]:flex-col" closeOnEscape={true} on:close={closeForm}>
    <div class="min-h-0 overflow-y-auto pr-1">
      <div class="grid gap-4">
      <div>
        <label for="template-manager-title" class="mb-1.5 block text-xs text-[var(--text-secondary)]">{$localizedText.templates.templateTitle}</label>
        <FieldControl id="template-manager-title" variant="boxed" bind:value={form.title} />
      </div>
      <div>
        <label for="template-manager-description" class="mb-1.5 block text-xs text-[var(--text-secondary)]">{$localizedText.templates.description}</label>
        <FieldControl id="template-manager-description" variant="boxed" bind:value={form.description} />
      </div>
      <div class="grid gap-4 sm:grid-cols-2">
        <div>
          <label for="template-manager-category" class="mb-1.5 block text-xs text-[var(--text-secondary)]">{$localizedText.templates.folder}</label>
          <FieldControl id="template-manager-category" variant="boxed" bind:value={form.category} />
        </div>
        <div>
          <label for="template-manager-tags" class="mb-1.5 block text-xs text-[var(--text-secondary)]">{$localizedText.templates.tags}</label>
          <FieldControl id="template-manager-tags" variant="boxed" bind:value={form.tags} placeholder={$localizedText.templates.tagsPlaceholder} />
        </div>
      </div>
      <div>
        <label for="template-manager-content" class="mb-1.5 block text-xs text-[var(--text-secondary)]">{$localizedText.templates.content}</label>
        <FieldControl
          bare
          as="textarea"
          id="template-manager-content"
          bind:value={form.content}
          rows="12"
          class="w-full resize-y rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_30%,transparent)] p-3 font-mono text-xs leading-relaxed outline-none"
        />
        <p class="mt-2 text-[length:var(--text-whisper-lg)] text-[var(--text-tertiary)]">{$localizedText.templates.placeholders}</p>
      </div>

      </div>
    </div>

    <div class="mt-6 flex shrink-0 justify-end gap-3">
      <Button variant="secondary" size="md" on:click={closeForm}>
        {$localizedText.sidebar.modals.cancel}
      </Button>
      <Button variant="primary" size="md" on:click={submitTemplate} disabled={!form.title.trim()} title={form.title.trim() ? undefined : $localizedText.templates.createTemplateHint}>
        {form.id ? $localizedText.templates.saveChanges : $localizedText.templates.createTemplate}
      </Button>
    </div>
  </Modal></Portal>
{/if}

{#if pendingDelete}
  <ConfirmModal
    danger={true}
    title={$localizedText.templates.delete}
    message={$localizedText.templates.deleteConfirm(pendingDelete.title)}
    confirmLabel={$localizedText.templates.delete}
    on:confirm={() => removeCustomTemplate(pendingDelete)}
    on:cancel={cancelRemoveCustomTemplate}
  />
{/if}
