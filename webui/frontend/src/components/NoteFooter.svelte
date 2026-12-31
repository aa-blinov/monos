<script>
  // The note's bottom bar: property triggers (folder, tags, due, links), the save line, pin, and the
  // right-hand state buttons (git, agent, terminal) with the "…" menu. The property panels themselves
  // are slots passed by the editor, which owns their state; this row owns only their triggers and layout.
  import { Button, IconButton, Menu } from '@monos/ui';
  import AgentIcon from './AgentIcon.svelte';
  import { Folder, Tag, CalendarDays, Link2, Pin, GitBranch, TerminalSquare, MoreHorizontal } from 'lucide-svelte';
  import { localizedText } from '../lib/strings.js';
  import { terminalBridge, terminalOpen, toggleTerminal } from '../lib/terminal.js';
  import { agentCommand } from '../lib/agents.js';
  import { agentReviewOpen } from '../lib/agent-review.js';

  export let loading = false;
  export let inConflict = false;
  /** Shared trigger elements by panel name: the editor refocuses them when a panel closes. */
  export let triggers = {};
  /** Which property panel is currently open (null = none); this row renders its slot. */
  export let openPanel = null;
  export let togglePanel;
  export let folderLabel = '';
  export let filePath = '';
  export let tagsLabel = '';
  export let tagsCount = 0;
  export let dueLabel = '';
  export let dueStatus = 'none';
  export let relatedCount = 0;
  export let saveLine = '';
  export let saveFailed = false;
  export let saveError = false;
  export let onRetrySave;
  export let pinnedNow = false;
  export let onTogglePin;
  export let gitKind = '';
  export let gitTone = '';
  export let gitLine = '';
  export let onGitSync;
  export let agentChanged = false;
  export let menuItems = [];
  /** Two-way with the editor, which closes the menu from several places (Escape, panel toggles). */
  export let moreOpen = false;
  export let onMenuPick;
  /** The terminal button is a Local shell surface; the editor hides it without the capability. */
  export let terminalAvailable = true;
  /** The folder trigger moves the note between folders — a Local surface (notes.move). */
  export let folderAvailable = true;

  // Below sm a footer action is a 44px column: its glyph over one short word, because a phone has no tooltip to
  // name it and eight bare icons are eight guesses. min-w-0 lets truncate shrink the word instead of letting
  // it spill over the button's edge onto its neighbour («Folder» over the tag icon).
  $: showSaveStripOnShort = Boolean(saveFailed || saveError);
  const footerWord = 'hidden max-sm:block w-full min-w-0 truncate text-center text-[length:var(--text-whisper)] leading-none tracking-normal normal-case';
</script>

<div class="safe-footer-bar relative flex h-11 shrink-0 items-center gap-2 {saveLine ? (showSaveStripOnShort ? 'max-sm:h-auto max-sm:pt-6' : 'max-sm:h-auto max-sm:pt-6 short:max-sm:h-11 short:max-sm:pt-0') : 'max-sm:h-12 short:max-sm:h-11'} max-sm:gap-1 border-t border-[var(--note-page-border,var(--monos-hairline))] bg-[var(--note-page-panel)] px-2 sm:px-4" data-testid="editor-footer" inert={loading}>
  <!-- In a conflict the properties are part of what is being resolved: they wait, dimmed, until it is.
       On a phone each property wrapper takes an equal share (flex-1 basis-0, as the «…» wrapper below
       already did): shrink-to-content left the folder cell 44px wide, and its word ran over the tag icon. -->
  <div class="flex min-w-0 flex-1 items-center gap-2 transition-opacity max-sm:gap-1" class:opacity-40={inConflict} data-testid="note-properties" inert={loading || inConflict} title={inConflict ? $localizedText.editor.conflictPropertiesLocked : undefined}>
    <div class="relative min-w-0 max-sm:flex max-sm:basis-0 max-sm:flex-1 max-sm:min-w-11 sm:flex-1" data-panel-anchor="category" class:hidden={!folderAvailable}>
      <Button
        variant="text"
        size="sm"
        bind:buttonEl={triggers.category}
        data-testid="property-category-button"
        aria-haspopup="dialog"
        aria-expanded={openPanel === 'category'}
        aria-label={`${$localizedText.editor.propertyCategory}: ${folderLabel}`}
        title={filePath ? `notes/${filePath.replace(/^notes\//, '')}` : undefined}
        class="min-w-0 max-w-full justify-start gap-1.5 px-2 font-normal normal-case sm:min-w-20 lg:min-w-28 max-sm:!h-12 max-sm:!min-h-12 max-sm:!w-full max-sm:flex-1 max-sm:!min-w-11 max-sm:flex-col max-sm:justify-center max-sm:gap-0.5 max-sm:px-0 {openPanel === 'category' ? 'ui-selected' : ''}"
        on:click={() => togglePanel('category')}
      >
        <span class="inline-flex min-w-0 max-w-full items-center gap-1.5 max-sm:flex-col max-sm:gap-0.5">
          <Folder size="14" strokeWidth="1.7" aria-hidden="true" class="shrink-0" />
          <span class={footerWord}>{$localizedText.editor.footer.folder}</span>
          <span class="hidden min-w-0 truncate sm:inline">{folderLabel}</span>
        </span>
      </Button>
      {#if openPanel === 'category'}
        <slot name="category" />
      {/if}
    </div>

    <!-- Надпись о сохранении стоит слева от иконок, а не между ними: она длинная и в ряд с кнопками
         раздвигала их. Пока надписи нет, она не занимает место: пустой элемент в ряду с отступами
         раздвигает иконки вдвое. На телефоне места в ряду нет вовсе — там надпись ложится полосой
         над нижней панелью, как окошки свойств. -->
    <p role="status" aria-live="polite" data-testid="save-line" class="flex items-center gap-2 whitespace-nowrap text-xs {saveLine ? (showSaveStripOnShort ? 'max-sm:flex max-sm:h-6 max-sm:items-center max-sm:truncate max-sm:border-b max-sm:border-[var(--note-page-border)]' : 'max-sm:flex max-sm:h-6 max-sm:items-center max-sm:truncate max-sm:border-b max-sm:border-[var(--note-page-border)] short:max-sm:sr-only') : 'sr-only'} {saveError ? 'text-[var(--red-text)]' : 'text-[var(--text-tertiary)]'} max-sm:absolute max-sm:inset-x-0 max-sm:top-0 max-sm:justify-start max-sm:bg-[var(--note-page-panel)] max-sm:px-3">{saveLine}{#if saveFailed}<Button variant="text" size="sm" type="button" class="underline underline-offset-2 hover:opacity-70" on:click={onRetrySave}>{$localizedText.editor.retry}</Button>{/if}</p>

    <div class="relative max-sm:flex max-sm:basis-0 max-sm:flex-1 max-sm:min-w-11" data-panel-anchor="tags">
      <IconButton
        bare
        type="button"
        data-testid="property-tags-button"
        aria-haspopup="dialog"
        aria-expanded={openPanel === 'tags'}
        label={tagsLabel}
        on:click={() => togglePanel('tags')}
        class="relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-ui transition lg:w-auto lg:gap-1.5 lg:px-2 max-sm:h-12 max-sm:flex-col max-sm:gap-0.5 max-sm:w-auto max-sm:flex-1 max-sm:basis-0 max-sm:min-w-11 max-sm:min-w-11 hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] {openPanel === 'tags' ? 'ui-selected' : ''}"
      >
        <Tag size="14" strokeWidth="1.7" aria-hidden="true" />
        <span class={footerWord}>{$localizedText.editor.footer.tags}{tagsCount ? ` ${tagsCount}` : ''}</span>
        <span class="hidden max-w-[12rem] truncate text-xs normal-case tracking-normal lg:inline">{$localizedText.editor.footer.tags}{tagsCount ? ` ${tagsCount}` : ''}</span>
      </IconButton>
      {#if openPanel === 'tags'}
        <slot name="tags" />
      {/if}
    </div>

    <div class="relative max-sm:flex max-sm:basis-0 max-sm:flex-1 max-sm:min-w-11" data-panel-anchor="due">
      <IconButton
        bare
        type="button"
        data-testid="property-due-button"
        aria-haspopup="dialog"
        aria-expanded={openPanel === 'due'}
        label={dueLabel}
        on:click={() => togglePanel('due')}
        class="relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-ui transition lg:w-auto lg:gap-1.5 lg:px-2 max-sm:h-12 max-sm:flex-col max-sm:gap-0.5 max-sm:w-auto max-sm:flex-1 max-sm:basis-0 max-sm:min-w-11 max-sm:min-w-11 hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] {openPanel === 'due' ? 'ui-selected-surface' : ''} {dueStatus === 'overdue' ? 'text-[var(--red-text)]' : dueStatus === 'today' ? 'text-[var(--yellow-text)]' : 'text-[var(--text-secondary)]'}"
      >
        <CalendarDays size="14" strokeWidth="1.7" aria-hidden="true" />
        <span class={footerWord}>{$localizedText.editor.footer.due}</span>
        <span class="hidden max-w-[12rem] truncate text-xs normal-case tracking-normal lg:inline">{dueLabel}</span>
      </IconButton>
      {#if openPanel === 'due'}
        <slot name="due" />
      {/if}
    </div>

    {#if relatedCount > 0}
      <div class="relative max-sm:flex max-sm:basis-0 max-sm:flex-1 max-sm:min-w-11" data-panel-anchor="related">
        <Button
          type="button"
          bind:buttonEl={triggers.related}
          variant="text"
          size="sm"
          data-testid="property-related-button"
          aria-haspopup="dialog"
          aria-expanded={openPanel === 'related'}
          aria-label={`${$localizedText.editor.localNavigation}: ${relatedCount}`}
          class="relative font-normal normal-case max-sm:!h-12 max-sm:!min-h-12 max-sm:!w-auto max-sm:flex-1 max-sm:basis-0 max-sm:min-w-11 max-sm:!min-w-11 max-sm:flex-col max-sm:justify-center max-sm:gap-0.5 max-sm:px-0 {openPanel === 'related' ? 'ui-selected' : ''}"
          on:click={() => togglePanel('related')}
        >
          <span class="inline-flex min-w-0 max-w-full items-center gap-1.5 max-sm:flex-col max-sm:gap-0.5">
            <Link2 size="14" strokeWidth="1.7" aria-hidden="true" class="shrink-0" />
            <span class={footerWord}>{$localizedText.editor.footer.links}{relatedCount ? ` ${relatedCount}` : ''}</span>
            <span class="hidden lg:inline">{$localizedText.editor.localNavigation}</span>
            <span class="tabular-nums max-sm:hidden">{relatedCount}</span>
          </span>
        </Button>
        {#if openPanel === 'related'}
          <slot name="related" />
        {/if}
      </div>
    {/if}

    <IconButton
      bare
      type="button"
      data-testid="property-pin"
      pressed={pinnedNow}
      label={$localizedText.editor.pinDo}
      on:click={onTogglePin}
      class="max-sm:!hidden inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-ui transition lg:w-auto lg:gap-1.5 lg:px-2 hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] {pinnedNow ? 'font-medium text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}"
    >
      <Pin size="14" strokeWidth="1.7" fill={pinnedNow ? 'currentColor' : 'none'} class={pinnedNow ? 'text-[var(--monos-cta)]' : ''} aria-hidden="true" />
      <span class="hidden max-w-[12rem] truncate text-xs normal-case tracking-normal lg:inline">{$localizedText.editor.pinDo}</span>
    </IconButton>
  </div>

  <div class="ml-auto flex shrink-0 items-center gap-2 max-sm:gap-1">
    {#if openPanel === 'color'}
      <div class="relative" data-panel-anchor="color">
        <slot name="color" />
      </div>
    {/if}

    <!-- What happened to the note's changes in the repository: said where the note is read, not behind Settings.
         Quiet when there is no repository yet — then there is nothing to confirm, and the Settings screen says so. -->
    {#if gitKind === 'clean' || gitKind === 'dirty' || gitKind === 'conflict'}
      <IconButton
        bare
        type="button"
        data-testid="footer-git-state"
        data-git-kind={gitKind}
        on:click={onGitSync}
        class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-ui transition max-sm:!hidden {gitTone} hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)]"
        label={gitLine}
      >
        <GitBranch size="14" strokeWidth="1.7" aria-hidden="true" />
      </IconButton>
    {/if}

    <!-- What the agent changed in this note and the person has not reviewed yet: said in the bar where the note's own
         properties are, and one press from the review. Shown only while there is something to review. -->
    {#if agentChanged && !inConflict}
      <IconButton
        bare
        type="button"
        data-testid="footer-agent-changes"
        on:click={() => agentReviewOpen.set(true)}
        class="relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-ui text-[var(--blue)] transition max-sm:h-11 max-sm:w-11 hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)]"
        label={$localizedText.agentReview.badge}
        tooltipText={$localizedText.agentReview.footerHint}
      >
        <AgentIcon agent={$agentCommand} size={16} />
        <span class="absolute right-1 top-1 h-2 w-2 rounded-full bg-[var(--blue)]" aria-hidden="true"></span>
      </IconButton>
    {/if}

    <!-- The terminal next to the note it works on (⌘J does the same). Desktop app only. -->
    {#if terminalAvailable && terminalBridge}
      <IconButton
        bare
        type="button"
        data-testid="footer-terminal"
        pressed={$terminalOpen}
        on:click={toggleTerminal}
        class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-ui transition max-sm:hidden hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] {$terminalOpen ? 'ui-selected' : ''}"
        label={$localizedText.terminal.open}
        tooltipText={$localizedText.terminal.toggleHint}
      >
        <TerminalSquare size="14" strokeWidth="1.7" aria-hidden="true" />
      </IconButton>
    {/if}
    <!-- The ⋯ button also anchors the password panel: locking a note is an action on the note, not one of its fields. -->
    <div class="relative max-sm:flex max-sm:basis-0 max-sm:flex-1 max-sm:min-w-11" data-footer-more data-panel-anchor="lock">
      <Menu
        bind:open={moreOpen}
        items={menuItems}
        label={$localizedText.editor.moreActions}
        placement="top"
        align="end"
        width="auto"
        menuTestid="editor-more-menu"
        on:select={(event) => onMenuPick(event.detail.value)}
      >
        <svelte:fragment slot="trigger" let:open let:toggle let:triggerProps>
          <IconButton
            bare
            {...triggerProps}
            type="button"
            data-testid="editor-more"
            class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-ui text-[var(--text-primary)] max-sm:h-12 max-sm:flex-col max-sm:gap-0.5 max-sm:!w-full max-sm:flex-1 max-sm:basis-0 max-sm:min-w-11 transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] focus-visible:outline-none {open ? 'ui-selected' : ''}"
            label={$localizedText.editor.moreActions}
            on:click={toggle}
          >
            <MoreHorizontal class="h-4 w-4" strokeWidth="1.7" aria-hidden="true" />
        <span class={footerWord}>{$localizedText.editor.footer.more}</span>
          </IconButton>
        </svelte:fragment>
      </Menu>
      {#if openPanel === 'lock'}
        <slot name="lock" />
      {/if}
      {#if openPanel === 'share'}
        <slot name="share" />
      {/if}
      <!-- The note's own fields wait here with the lock and the colour: the row carries what changes the note, and a
           row of eleven icons of one weight named nothing. -->
      {#if openPanel === 'properties'}
        <slot name="properties" />
      {/if}
      {#if openPanel === 'export'}
        <slot name="export" />
      {/if}
    </div>
  </div>
</div>
