<script>
  import { createEventDispatcher } from 'svelte';
  import { marked } from 'marked';
  import { Button, Card, FieldControl, Modal, Portal, SearchField } from '@monos/ui';
  import { getTemplateContext } from '../lib/note-templates.js';
  import {
    buildRuntimeTemplateContent,
    customNoteTemplates,
    filterTemplates,
    getTemplateCatalog,
    getTemplateCatalogById,
    groupTemplates,
    hiddenLibraryTemplateIds,
  } from '../lib/template-library.js';
  import { createNoteRequest } from '../lib/sidebar-api.js';
  import { extractTemplateMetadata, normalizeEmptyListItems } from '../lib/template-preview.js';
  import { sanitizePreviewHtml } from '../lib/preview-html.js';
  import { fileNameProblem } from '../lib/file-name.js';
  import { locale, localizedText } from '../lib/strings.js';

  export let initialTemplateId = '';
  export let directoryList = [''];

  const dispatch = createEventDispatcher();

  let selectedTemplateId = initialTemplateId;
  let templateQuery = '';
  let templateTitle = '';
  let templateError = '';
  let templateDuplicatePath = '';
  let templateCategory = '';
  let templateLocale = '';
  let isCreating = false;
  let lastInitId = null;

  $: localizedTemplates = getTemplateCatalog($locale, $hiddenLibraryTemplateIds, $customNoteTemplates);
  $: selectedTemplate = getTemplateCatalogById(selectedTemplateId, $locale, $hiddenLibraryTemplateIds, $customNoteTemplates);
  $: filteredTemplates = filterTemplates(localizedTemplates, templateQuery);
  $: templateGroups = groupTemplates(filteredTemplates, (template) => template.approach);
  $: templateDirectoryList = Array.from(new Set([
    templateCategory,
    selectedTemplate?.category || '',
    ...directoryList,
  ].filter((dir) => dir !== undefined)));
  $: templatePreview = selectedTemplate
    ? buildRuntimeTemplateContent(selectedTemplate, templateTitle || selectedTemplate.title, new Date(), $locale)
    : '';
  $: templatePreviewParts = extractTemplateMetadata(templatePreview);
  $: templateTitleProblem = fileNameProblem(templateTitle);
  $: templatePreviewBodyHtml = sanitizePreviewHtml(marked.parse(normalizeEmptyListItems(templatePreviewParts.rest)));
  $: templatePreviewGridCols = templatePreviewParts.metadata.length >= 3 ? 3 : templatePreviewParts.metadata.length || 1;

  function applyTemplateDefaults(template = selectedTemplate) {
    if (!template) return;
    const ctx = getTemplateContext('', new Date(), $locale);
    templateTitle = template.suggestedTitle?.(ctx) || template.title;
    templateCategory = template.category || '';
  }

  $: if (initialTemplateId !== lastInitId) {
    lastInitId = initialTemplateId;
    templateQuery = '';
    templateError = '';
    templateDuplicatePath = '';
    templateLocale = $locale;
    const template = getTemplateCatalogById(initialTemplateId, $locale, $hiddenLibraryTemplateIds, $customNoteTemplates);
    selectedTemplateId = template?.id || '';
    applyTemplateDefaults(template);
  }

  $: if (templateLocale && templateLocale !== $locale) {
    templateLocale = $locale;
    applyTemplateDefaults(getTemplateCatalogById(selectedTemplateId, $locale, $hiddenLibraryTemplateIds, $customNoteTemplates));
  }

  function selectTemplate(template) {
    selectedTemplateId = template.id;
    applyTemplateDefaults(template);
  }

  async function finishTemplateCreate(data, title) {
    templateTitle = '';
    templateQuery = '';
    dispatch('created', { path: data.path, name: title, isDir: false });
  }

  async function createWithTitle(title) {
    const data = await createNoteRequest({
      title,
      category: templateCategory,
      tags: selectedTemplate.tags || [],
      content: buildRuntimeTemplateContent(selectedTemplate, title, new Date(), $locale),
    });
    await finishTemplateCreate(data, title);
  }

  async function createNoteFromTemplate() {
    if (!selectedTemplate || !templateTitle.trim() || templateTitleProblem) return;
    try {
      isCreating = true;
      templateError = '';
      templateDuplicatePath = '';
      await createWithTitle(templateTitle.trim());
    } catch (err) {
      templateDuplicatePath = err.status === 409 && err.body?.path ? err.body.path : '';
      templateError = err.status === 409
        ? $localizedText.sidebar.errors.duplicateNote
        : $localizedText.sidebar.errors.createNote(err.message);
    } finally {
      isCreating = false;
    }
  }

  async function openExistingTemplateNote() {
    const path = templateDuplicatePath;
    const title = templateTitle.trim();
    templateError = '';
    templateDuplicatePath = '';
    await finishTemplateCreate({ path }, title);
  }

  async function createTemplateNumberedCopy() {
    if (isCreating || !selectedTemplate) return;
    const base = templateTitle.trim();
    try {
      isCreating = true;
      templateError = '';
      for (let n = 2; n <= 20; n += 1) {
        try {
          await createWithTitle(`${base} ${n}`);
          return;
        } catch (err) {
          if (err.status !== 409) throw err;
        }
      }
      templateError = $localizedText.sidebar.errors.duplicateNote;
    } catch (err) {
      templateError = $localizedText.sidebar.errors.createNote(err.message);
    } finally {
      isCreating = false;
    }
  }
</script>

<Portal><Modal open={true} closeLabel={$localizedText.modal.close} title={$localizedText.sidebar.templateLibrary} description={$localizedText.sidebar.templateLibrarySubtitle} widthClass="w-[min(94vw,68rem)] max-h-[88vh] lg:h-[88vh] lg:!overflow-hidden flex flex-col [&>.mt-4]:flex [&>.mt-4]:min-h-0 [&>.mt-4]:flex-1 [&>.mt-4]:flex-col" closeOnEscape={true} on:close={() => dispatch('close')}>
  <div class="grid min-h-0 flex-1 gap-4 overflow-hidden lg:grid-cols-[minmax(0,1.05fr)_minmax(20rem,0.95fr)]">
    <div class="min-h-0 flex flex-col overflow-hidden">
      <div class="mb-3">
        <label for="template-search" class="block text-[length:var(--text-whisper)] uppercase font-bold text-[var(--text-tertiary)] mb-1.5 tracking-[0.12em]">{$localizedText.sidebar.templateSearch}</label>
        <SearchField id="template-search" bind:value={templateQuery} placeholder={$localizedText.sidebar.templateSearchPlaceholder} label={$localizedText.sidebar.templateSearchPlaceholder} clearLabel={$localizedText.header.closeSearch} class="monos-search-field" />
      </div>

      <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1 space-y-4" data-testid="template-list-scroll">
        {#if templateGroups.length === 0}
          <div class="py-16 text-center text-sm text-[var(--text-secondary)]">{$localizedText.sidebar.noTemplates}</div>
        {/if}

        {#each templateGroups as group}
          <section class="pt-4 first:pt-0">
            <div class="mb-2">
              <div class="flex items-center gap-3">
                <h3 class="shrink-0 text-[length:var(--text-whisper)] uppercase font-bold text-[var(--text-tertiary)] tracking-[0.2em]">{group.title}</h3>
                <span class="h-px flex-1 bg-[var(--border-subtle)]"></span>
              </div>
              <p class="mt-1 max-w-xl text-xs leading-relaxed text-[var(--text-tertiary)] line-clamp-2">{group.description}</p>
            </div>
            <div class="grid gap-1.5">
              {#each group.templates as template}
                <Card
                  as="button"
                  type="button"
                  interactive
                  selected={selectedTemplateId === template.id}
                  padding="none"
                  on:click={() => selectTemplate(template)}
                  class="w-full flex flex-col items-start justify-start gap-0 p-2.5 text-left normal-case"
                >
                  <div class="flex items-start justify-between gap-3">
                    <div class="min-w-0 flex-1">
                      <div class="font-serif text-lg leading-snug">{template.title}</div>
                      <p class="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)] line-clamp-2">{template.description}</p>
                    </div>
                  </div>
                  <div class="mt-2 flex flex-wrap gap-1">
                    {#each template.tags as tag}
                      <span class="rounded-ui bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] px-1.5 py-0.5 text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">#{tag}</span>
                    {/each}
                  </div>
                </Card>
              {/each}
            </div>
          </section>
        {/each}
      </div>
    </div>

    <div class="min-h-0 flex flex-col overflow-hidden border-t border-[var(--border-subtle)] pt-4 lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
      <div class="grid gap-3 sm:grid-cols-2">
        <div>
          <label for="template-title" class="block text-[length:var(--text-whisper)] uppercase font-bold text-[var(--text-tertiary)] mb-1.5 tracking-[0.12em]">{$localizedText.sidebar.modals.title}</label>
          <FieldControl
            id="template-title"
            type="text"
            bind:value={templateTitle}
            on:input={() => { templateError = ''; templateDuplicatePath = ''; }}
          />
          {#if templateTitleProblem && templateTitleProblem !== 'empty'}
            <p role="alert" class="mt-2 text-xs leading-relaxed text-[var(--red-text)]">{$localizedText.sidebar.nameProblem(templateTitleProblem)}</p>
          {/if}
        </div>
        <div>
          <label for="template-category" class="block text-[length:var(--text-whisper)] uppercase font-bold text-[var(--text-tertiary)] mb-1.5 tracking-[0.12em]">{$localizedText.sidebar.templateFolder}</label>
          <FieldControl
            as="select"
            id="template-category"
            bind:value={templateCategory}
            class="appearance-none cursor-pointer select-chevron"
            options={templateDirectoryList.map((dir) => ({ value: dir, label: dir || $localizedText.sidebar.modals.root }))}
          />
          {#if templateCategory && !directoryList.includes(templateCategory)}
            <p class="mt-1.5 text-[length:var(--text-whisper-lg)] leading-relaxed text-[var(--text-tertiary)]">{$localizedText.sidebar.templateNewFolder(templateCategory)}</p>
          {/if}
        </div>
      </div>

      <div class="mt-4 min-h-0 flex flex-1 flex-col overflow-hidden">
        <h3 class="mb-2 text-[length:var(--text-whisper)] uppercase font-bold text-[var(--text-tertiary)] tracking-[0.2em]">{$localizedText.sidebar.templatePreview}</h3>
        <div
          style:--template-empty-label={`"${$localizedText.templates.emptyItem}"`}
          class="template-preview min-h-0 flex-1 overflow-auto overscroll-contain rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_40%,transparent)] p-4 text-[var(--text-secondary)]"
          data-testid="template-preview-scroll"
        >
          {#if selectedTemplate}
            {#if templatePreviewParts.metadata.length > 0}
              <div
                class="mb-4 grid gap-3 border-b border-[var(--border-subtle)] pb-4"
                style="grid-template-columns: repeat({templatePreviewGridCols}, minmax(0, 1fr));"
              >
                {#each templatePreviewParts.metadata as field}
                  <div class="min-w-0">
                    <div class="text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">{field.label}</div>
                    <div class="mt-1 truncate text-sm text-[var(--text-primary)]" title={field.value}>{field.value || $localizedText.app.emptyValue}</div>
                  </div>
                {/each}
              </div>
            {/if}
            {@html templatePreviewBodyHtml}
          {:else}
            <div class="flex h-full items-center justify-center text-center">
              <div>
                <div class="text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">{$localizedText.sidebar.templatePreviewEmpty}</div>
                <p class="mt-2 max-w-xs text-xs leading-relaxed text-[var(--text-tertiary)]">{$localizedText.sidebar.templatePreviewEmptyHint}</p>
              </div>
            </div>
          {/if}
        </div>
      </div>

      {#if templateError}
        <div role="alert" class="rounded-ui mt-6 border border-[color-mix(in_srgb,var(--red)_35%,transparent)] bg-[color-mix(in_srgb,var(--red)_10%,transparent)] px-4 py-3">
          <p class="text-sm leading-relaxed text-[var(--red-text)]">{templateError}</p>
          {#if templateDuplicatePath}
            <div class="mt-3 flex flex-wrap justify-end gap-3">
              <Button variant="secondary" size="md" on:click={openExistingTemplateNote}>{$localizedText.sidebar.modals.openExisting}</Button>
              <Button variant="secondary" size="md" disabled={isCreating} on:click={createTemplateNumberedCopy}>{$localizedText.sidebar.modals.createNumbered(`${templateTitle.trim()} 2`)}</Button>
            </div>
          {/if}
        </div>
      {/if}
      <div class="mt-6 flex items-center justify-end gap-2">
        <Button variant="secondary" size="md" on:click={() => dispatch('close')}>{$localizedText.sidebar.modals.cancel}</Button>
        <Button
          variant="primary"
          size="md"
          on:click={createNoteFromTemplate}
          style="white-space: nowrap;"
          disabled={isCreating || !templateTitle.trim() || Boolean(templateTitleProblem)}
        >
          {isCreating ? $localizedText.sidebar.modals.creating : $localizedText.sidebar.useTemplate}
        </Button>
      </div>
    </div>
  </div>
</Modal></Portal>

<style>
  :global(.template-preview) {
    font-family: var(--font-family, 'Golos Text', system-ui, -apple-system, 'Segoe UI', sans-serif);
    line-height: 1.55;
    font-size: 0.8125rem;
  }

  :global(.template-preview h1) {
    margin-bottom: var(--ui-space-comfortable);
    color: var(--text-primary);
    font-family: var(--font-heading, 'Manrope', 'Golos Text', system-ui, -apple-system, 'Segoe UI', sans-serif);
    font-size: 1.25rem;
    font-weight: 600;
    line-height: 1.25;
  }

  :global(.template-preview h2) {
    margin-top: var(--ui-space-comfortable);
    margin-bottom: var(--ui-space-field);
    color: var(--text-primary);
    font-size: 0.7rem;
    font-weight: 700;
    letter-spacing: 0.14em;
    text-transform: uppercase;
  }

  :global(.template-preview h2:first-child) {
    margin-top: 0;
  }

  :global(.template-preview h3) {
    margin-top: var(--ui-space-snug);
    margin-bottom: var(--ui-space-tight);
    color: var(--text-secondary);
    font-size: 0.7rem;
    font-weight: 600;
    letter-spacing: 0.05em;
  }

  :global(.template-preview p) {
    margin: 0 0 var(--ui-space-snug);
  }

  :global(.template-preview p:last-child) {
    margin-bottom: 0;
  }

  :global(.template-preview ul),
  :global(.template-preview ol) {
    margin: var(--ui-space-hair) 0 var(--ui-space-snug) var(--ui-space-comfortable);
    padding: 0;
  }

  :global(.template-preview ul) {
    list-style: disc;
  }

  :global(.template-preview ol) {
    list-style: decimal;
  }

  :global(.template-preview li) {
    margin-bottom: var(--ui-space-hair);
    line-height: 1.4;
  }

  :global(.template-preview ul > li:empty),
  :global(.template-preview ul > li > p:only-child:empty) {
    list-style: none;
    margin-left: calc(var(--ui-space-comfortable) * -1);
    color: var(--text-secondary);
    opacity: 0.5;
    font-style: italic;
  }

  :global(.template-preview ul > li:empty::before) {
    content: var(--template-empty-label, "");
    font-size: 0.7rem;
  }

  :global(.template-preview li:has(> input[type='checkbox'])) {
    list-style: none;
    margin-left: calc(var(--ui-space-comfortable) * -1);
  }

  :global(.template-preview table) {
    width: 100%;
    border-collapse: collapse;
    margin: var(--ui-space-base) 0 var(--ui-space-comfortable);
    font-size: 0.75rem;
  }

  :global(.template-preview th),
  :global(.template-preview td) {
    border-bottom: 1px solid var(--border-subtle);
    padding: var(--ui-space-field) var(--ui-space-snug);
    text-align: left;
    vertical-align: top;
  }

  :global(.template-preview th) {
    color: var(--text-primary);
    font-size: 0.68rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  :global(.template-preview input[type='checkbox']) {
    margin-right: var(--ui-space-field);
    vertical-align: middle;
  }
</style>
