<script>
  // The formatting panel over the text: everyday tools in a scrolling row, the rarer ones by name in
  // "More tools", table/code tools while the caret is in such a block, and the view of the text at the
  // right edge. The editor owns the document and the commands; this panel owns fitting the row to the room.
  import { pop } from '../lib/motion.js';
  import { onMount, tick } from 'svelte';
  import { Button, FieldControl, IconButton } from '@monos/ui';
  import { menuItemClass, menuPanelClass } from '../lib/menu-style.js';
  import { fitMenuHeight } from '../lib/context-menu-position.js';
  import { shortcutLabel } from '../lib/shortcut-label.js';
  import { localizedText } from '../lib/strings.js';
  import { contentWidth, lineHeight, editorFontSize, fontFamily } from '../stores.js';
  import { applyWritingPreset } from '../lib/writing-preset.js';
  import { contentWidthOptions, lineHeightOptions, editorFontSizeOptions } from '../lib/fonts.js';
  import {
    Undo2, Redo2, Bold, Italic, Strikethrough, Code,
    Heading1, Heading2, Heading3, Heading4,
    List, ListOrdered, Quote, Code2, Minus, Link, Table2, CheckSquare,
    Highlighter, Subscript, Superscript,
    MoreHorizontal, Paperclip,
    Maximize2, WrapText, ALargeSmall, Check, Feather,
  } from 'lucide-svelte';

  /** Marks and block state at the caret, as the editor computes them. */
  export let active;
  export let canUndo = false;
  export let canRedo = false;
  export let focused = true;
  /** The code-copy button's transient "Copied" label state, owned (and timed) by the editor. */
  export let codeCopied = false;
  /** Runs a formatting command by name: (method, attrs) => void, the editor's `cmd` invoked. */
  export let run;
  /** Table edits for the block tools: ('addRowAfter' | 'deleteTable' | ...). */
  export let tableCommand;
  /** Sets the code block's language from the block tools select. */
  export let setLanguage;
  /** Copies the current code block's text. */
  export let copyCode;

  // Everyday formatting stays in the toolbar. The rarer tools (`extraTools`) join it while the row has room for
  // them and move into "More tools" as it narrows, so nothing is hidden that would have fitted.
  let moreOpen = false;
  // The view of the text — its width and the line spacing — sits in the panel itself, at its right edge.
  // It lived in the "…" menu, and the menu is only there when the row overflows: a setting that is only in
  // Settings is a setting that is lost. Settings keeps them too.
  let viewPanel = null;
  let toolbarEl;
  let extrasEl;
  let visibleExtras = 0;
  const EXTRA_BUTTON_WIDTH = 30;
  const EXTRA_GROUP_GAP = 15;
  function fitExtras() {
    if (!toolbarEl) return;
    // The row without the extras: the span its buttons cover now (scrollWidth would read as the whole row
    // while there is room), less the extras' own width and their divider.
    const first = toolbarEl.firstElementChild;
    const last = toolbarEl.lastElementChild;
    if (!first || !last) return;
    const span = last.getBoundingClientRect().right - first.getBoundingClientRect().left;
    const base = span - (extrasEl ? extrasEl.offsetWidth + EXTRA_GROUP_GAP : 0);
    const room = toolbarEl.clientWidth - base - EXTRA_GROUP_GAP;
    const next = Math.max(0, Math.min(MAX_VISIBLE_EXTRAS, extraTools.length, Math.floor(room / EXTRA_BUTTON_WIDTH)));
    if (next !== visibleExtras) visibleExtras = next;
  }
  // Four at most, however wide the window: seventeen glyphs of equal weight was a panel of knobs, and the person who
  // wanted to write closed it. The rest are in the menu by name, which is also the only place they are explained.
  const MAX_VISIBLE_EXTRAS = 4;
  // The menu holds what the row had no room for. Nothing hidden, no button: the text settings it used to
  // carry live in Settings now, so a dots-only menu on a wide window was a button that opened four choices.
  $: hiddenTools = extraTools.length - visibleExtras;
  // A row that runs past the edge of a phone says so: the edge it runs past fades, and the fade goes away at its end.
  // Seven buttons in view of twenty-five looked like the whole toolbar, and the ones further along were never found.
  let toolbarRunsPast = false;
  function measureToolbar() {
    if (!toolbarEl) return;
    const past = toolbarEl.scrollWidth - toolbarEl.clientWidth - toolbarEl.scrollLeft > 4;
    if (past !== toolbarRunsPast) toolbarRunsPast = past;
  }
  // The trigger stays whatever the room: it is the list of the tools by name, not only what did not fit.
  onMount(() => {
    if (typeof ResizeObserver === 'undefined' || !toolbarEl) return undefined;
    const observer = new ResizeObserver(() => { fitExtras(); measureToolbar(); });
    observer.observe(toolbarEl);
    fitExtras();
    measureToolbar();
    return () => observer.disconnect();
  });
  // The block tools (table, code) take room too: fit again when they come and go.
  $: blockToolsShown = active.table || active.codeBlock;
  $: if (toolbarEl) { blockToolsShown; tick().then(fitExtras); }
  // Choosing from a menu unmounts the focused item: without this, keyboard focus falls to the body
  // and the next Tab starts from the top of the page instead of the toolbar. Hand it back to the
  // trigger that opened the menu, as the kit Menu does.
  function focusToolbarTrigger(selector) {
    tick().then(() => {
      // A menu item may have opened a modal (Link opens the URL prompt): focus must stay with it, not
      // return to the trigger behind the dialog — the kit traps Tab only from inside the panel, so focus
      // outside it would walk the page straight through the open modal.
      if (document.querySelector('[aria-modal="true"]')) return;
      document.querySelector(selector)?.focus();
    });
  }
  function runMore(action) {
    action();
    moreOpen = false;
    focusToolbarTrigger('[data-testid="toolbar-more"]');
  }
  function pickViewOption(control, option) {
    control.store.set(option.value);
    viewPanel = null;
    focusToolbarTrigger(`[data-view-panel="${control.id}"] button`);
  }
  function handleMenuKeydown(event, closeFn, triggerSelector) {
    const items = [...(event.currentTarget.querySelectorAll('[role="menuitem"], [role="menuitemradio"]') ?? [])].filter((el) => !el.disabled);
    if (!items.length) return;
    const index = items.indexOf(document.activeElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(index + 1) % items.length].focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length].focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0].focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1].focus();
    } else if (event.key === 'Tab') {
      closeFn();
      if (triggerSelector) focusToolbarTrigger(triggerSelector);
    }
  }
  function closeMoreOnOutsideClick(event) {
    if (moreOpen && !event.target.closest?.('[data-more-tools]')) moreOpen = false;
    if (viewPanel && !event.target.closest?.('[data-view-panel]')) viewPanel = null;
  }
  function closeMoreOnEscape(event) {
    if (event.key !== 'Escape') return;
    if (moreOpen) {
      moreOpen = false;
      focusToolbarTrigger('[data-testid="toolbar-more"]');
    } else if (viewPanel) {
      const panel = viewPanel;
      viewPanel = null;
      focusToolbarTrigger(`[data-view-panel="${panel}"] button`);
    }
  }

  // The toolbar reads by meaning: what the text looks like, what it is called, what shape it has, and
  // what is inserted. The rare tools follow the everyday ones and go into "More tools" as the row narrows.
  $: extraTools = [
    { id: 'link', icon: Link, label: $localizedText.richEditor.addLink, run: () => run('link'), on: false },
    { id: 'attachFile', icon: Paperclip, label: $localizedText.editor.attachFile, run: () => run('attachFile'), on: false },
    { id: 'quote', icon: Quote, label: $localizedText.richEditor.blockquote, run: () => run('toggleBlockquote'), on: active.quote },
    { id: 'codeblock', icon: Code2, label: $localizedText.richEditor.codeBlock, run: () => run('toggleCodeBlock'), on: active.codeBlock },
    { id: 'hr', icon: Minus, label: $localizedText.richEditor.horizontalRule, run: () => run('hr'), on: false },
    { id: 'code', icon: Code, label: shortcutLabel($localizedText.richEditor.inlineCode), run: () => run('toggleCode'), on: active.code },
    { id: 'highlight', icon: Highlighter, label: $localizedText.richEditor.highlight, run: () => run('toggleHighlight'), on: active.highlight },
    { id: 'subscript', icon: Subscript, label: $localizedText.richEditor.subscript, run: () => run('toggleSubscript'), on: active.subscript },
    { id: 'superscript', icon: Superscript, label: $localizedText.richEditor.superscript, run: () => run('toggleSuperscript'), on: active.superscript },
    { id: 'table', icon: Table2, label: $localizedText.richEditor.insertTable, run: () => run('table'), on: active.table },
    { id: 'heading3', icon: Heading3, label: $localizedText.richEditor.heading3, run: () => run('toggleHeading', { level: 3 }), on: active.heading === 3 },
    { id: 'heading4', icon: Heading4, label: $localizedText.richEditor.heading4, run: () => run('toggleHeading', { level: 4 }), on: active.heading === 4 },
    { id: 'strike', icon: Strikethrough, label: $localizedText.richEditor.strikethrough, run: () => run('toggleStrike'), on: active.strike },
  ];

  // The menu names every tool, including the two the phone hides from the row: nothing is lost by narrowing the window.
  $: undoRedoMenuTools = [
    { id: 'undo', icon: Undo2, label: shortcutLabel($localizedText.richEditor.undo), run: () => run('undo'), on: false },
    { id: 'redo', icon: Redo2, label: shortcutLabel($localizedText.richEditor.redo), run: () => run('redo'), on: false },
  ];
  $: menuTools = narrowToolbar ? [...extraTools, ...undoRedoMenuTools] : extraTools;

  // What a phone cannot fit in the row: the blocks it is made of, and the three settings of the view. The window is a
  // phone below `sm` (640px), the same line the styles use.
  const PHONE_QUERY = '(max-width: 639px)';
  let narrowToolbar = typeof window !== 'undefined' && Boolean(window.matchMedia?.(PHONE_QUERY)?.matches);
  const trackNarrow = (event) => { narrowToolbar = event.matches; };
  onMount(() => {
    const query = window.matchMedia?.(PHONE_QUERY);
    if (!query) return;
    narrowToolbar = query.matches;
    query.addEventListener?.('change', trackNarrow);
    return () => query.removeEventListener?.('change', trackNarrow);
  });

  $: localizedWidthOptions = contentWidthOptions.map((option) => ({ ...option, label: $localizedText.optionLabels.contentWidth[option.value] || option.name }));
  $: localizedSpacingOptions = lineHeightOptions.map((option) => ({ ...option, label: $localizedText.optionLabels.lineHeight[option.value] || option.name }));
  $: localizedFontSizeOptions = editorFontSizeOptions.map((option) => ({ ...option, label: $localizedText.optionLabels.fontSize[option.value] || option.name }));
  $: viewControls = [
    { id: 'fontSize', icon: ALargeSmall, label: $localizedText.richEditor.fontSize, value: $editorFontSize, store: editorFontSize, options: localizedFontSizeOptions },
    { id: 'width', icon: Maximize2, label: $localizedText.richEditor.contentWidth, value: $contentWidth, store: contentWidth, options: localizedWidthOptions },
    { id: 'spacing', icon: WrapText, label: $localizedText.richEditor.lineHeight, value: $lineHeight, store: lineHeight, options: localizedSpacingOptions },
  ];

  const CODE_LANGUAGES = ['', 'javascript', 'typescript', 'python', 'bash', 'json', 'html', 'css', 'sql', 'go', 'rust', 'java', 'swift', 'kotlin', 'c', 'cpp', 'csharp', 'php', 'ruby', 'xml', 'diff', 'yaml', 'markdown'];
  $: codeLanguages = active.codeLanguage && !CODE_LANGUAGES.includes(active.codeLanguage)
    ? [...CODE_LANGUAGES, active.codeLanguage]
    : CODE_LANGUAGES;
</script>

<svelte:window on:click={closeMoreOnOutsideClick} on:keydown={closeMoreOnEscape} />
<div class="relative flex items-center gap-1 px-4 py-1.5 short:py-0.5 lg:py-2 border-b border-[var(--note-page-border,var(--monos-hairline))] bg-[var(--note-page-panel,var(--bg-primary))] transition-opacity {focused || moreOpen || viewPanel ? 'opacity-100' : 'opacity-75 hover:opacity-100 focus-within:opacity-100'}" role="presentation" on:mousedown|preventDefault data-more-tools>
  <div class="relative min-w-0 flex-1">
  {#if toolbarRunsPast}
    <span class="pointer-events-none absolute inset-y-0 right-0 z-10 w-6 bg-gradient-to-l from-[var(--note-page-panel,var(--bg-primary))] to-transparent lg:hidden" aria-hidden="true" data-testid="toolbar-more-hint"></span>
  {/if}
  <div class="flex min-w-0 flex-nowrap items-center gap-0 sm:gap-0.5 overflow-x-auto max-sm:pr-6 py-1 -my-1 toolbar-scroll" role="toolbar" aria-label={$localizedText.richEditor.toolbar} tabindex="0" bind:this={toolbarEl} on:scroll={measureToolbar}>
  <!-- Undo/Redo -->
  <!-- Undo and redo are keyboard actions, and on a phone the row opens with what a thumb reaches for: bold and
       italic. The pair waits in «…» there, so nothing is lost. -->
  <span class="contents max-sm:hidden">
    <IconButton bare on:click={() => run('undo')} disabled={!canUndo} class="p-1.5 rounded-ui text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] transition disabled:opacity-20" label={shortcutLabel($localizedText.richEditor.undo)}><Undo2 size="16" strokeWidth="1.7" aria-hidden="true" /></IconButton>
    <IconButton bare on:click={() => run('redo')} disabled={!canRedo} class="p-1.5 rounded-ui text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] transition disabled:opacity-20" label={shortcutLabel($localizedText.richEditor.redo)}><Redo2 size="16" strokeWidth="1.7" aria-hidden="true" /></IconButton>
    <span class="w-px h-4 bg-[var(--monos-hairline)] mx-1 sm:mx-1.5"></span>
  </span>

  <IconButton bare on:click={() => run('toggleBold')} class="p-1.5 rounded-ui hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] transition {active.bold ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}" label={shortcutLabel($localizedText.richEditor.bold)}><Bold size="16" strokeWidth="1.7" aria-hidden="true" /></IconButton>
  <IconButton bare on:click={() => run('toggleItalic')} class="p-1.5 rounded-ui hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] transition {active.italic ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}" label={shortcutLabel($localizedText.richEditor.italic)}><Italic size="16" strokeWidth="1.7" aria-hidden="true" /></IconButton>
  <span class="w-px h-4 bg-[var(--monos-hairline)] mx-1 sm:mx-1.5"></span>

  <IconButton bare on:click={() => run('toggleHeading', { level: 1 })} class="p-1.5 rounded-ui hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] transition {active.heading === 1 ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}" label={$localizedText.richEditor.heading1}><Heading1 size="16" strokeWidth="1.7" aria-hidden="true" /></IconButton>
  <IconButton bare on:click={() => run('toggleHeading', { level: 2 })} class="p-1.5 rounded-ui hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] transition {active.heading === 2 ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}" label={$localizedText.richEditor.heading2}><Heading2 size="16" strokeWidth="1.7" aria-hidden="true" /></IconButton>
  <span class="w-px h-4 bg-[var(--monos-hairline)] mx-1 sm:mx-1.5"></span>

  <IconButton bare on:click={() => run('toggleBulletList')} class="p-1.5 rounded-ui hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] transition {active.bullet ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}" label={$localizedText.richEditor.bulletList}><List size="16" strokeWidth="1.7" aria-hidden="true" /></IconButton>
  <IconButton bare on:click={() => run('toggleOrderedList')} class="p-1.5 rounded-ui hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] transition {active.ordered ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}" label={$localizedText.richEditor.numberedList}><ListOrdered size="16" strokeWidth="1.7" aria-hidden="true" /></IconButton>
  <IconButton bare on:click={() => run('toggleTaskList')} class="p-1.5 rounded-ui hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] transition {active.task ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}" label={$localizedText.richEditor.checklist}><CheckSquare size="16" strokeWidth="1.7" aria-hidden="true" /></IconButton>
  {#if visibleExtras > 0}
    <span class="w-px h-4 bg-[var(--monos-hairline)] mx-1.5"></span>
    <div class="flex shrink-0 items-center gap-0.5" bind:this={extrasEl} data-testid="toolbar-extras">
      {#each extraTools.slice(0, visibleExtras) as tool (tool.id)}
        <IconButton bare on:click={tool.run} class="p-1.5 rounded-ui hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] transition {tool.on ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}" label={tool.label}><svelte:component this={tool.icon} size="16" strokeWidth="1.7" aria-hidden="true" /></IconButton>
      {/each}
    </div>
  {/if}
  {#if active.table || active.codeBlock}
    <!-- Tools for the block the caret is in sit in the same row, so the text never jumps when they appear. -->
    <span class="w-px h-4 bg-[var(--monos-hairline)] mx-1.5"></span>
    <div class="flex shrink-0 items-center gap-1 text-xs" role="group" aria-label={active.table ? $localizedText.richEditor.blockTools.table : $localizedText.richEditor.blockTools.code} data-testid="block-tools">
    <span class="mr-1 text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">{active.table ? $localizedText.richEditor.blockTools.table : $localizedText.richEditor.blockTools.code}</span>
    {#if active.table}
      {#each [['addRowAfter', 'addRow'], ['addColumnAfter', 'addColumn'], ['deleteRow', 'deleteRow'], ['deleteColumn', 'deleteColumn']] as [command, label]}
        <span role="presentation" on:mousedown|preventDefault><Button variant="text" size="sm" class="normal-case" on:click={() => tableCommand(command)}>{$localizedText.richEditor.blockTools[label]}</Button></span>
      {/each}
      <span role="presentation" on:mousedown|preventDefault><Button variant="text" size="sm" class="normal-case text-danger-text" on:click={() => tableCommand('deleteTable')}>{$localizedText.richEditor.blockTools.deleteTable}</Button></span>
    {:else}
      <span role="presentation" on:mousedown|stopPropagation on:pointerdown|stopPropagation>
        <FieldControl
          as="select"
          aria-label={$localizedText.richEditor.blockTools.language}
          value={active.codeLanguage}
          on:change={(event) => setLanguage((event.detail ?? event).target.value)}
          class="appearance-none cursor-pointer select-chevron sm:!h-7 max-sm:h-10 !w-auto"
          options={codeLanguages.map((language) => ({ value: language, label: language || $localizedText.richEditor.blockTools.plainText }))}
        />
      </span>
      <span role="presentation" on:mousedown|preventDefault><Button variant="text" size="sm" class="normal-case" on:click={copyCode}>{codeCopied ? $localizedText.richEditor.blockTools.copied : $localizedText.richEditor.blockTools.copy}</Button></span>
    {/if}
    </div>
  {/if}
  </div>
  </div>

  <!-- The view of the text: its width and the line spacing. Pinned at the right, so they are always at hand — except
       on a phone, where these four icons pushed the headings and the checklist past the edge, and they wait in «…»
       with their names instead. -->
  <span class="w-px h-4 max-sm:hidden bg-[var(--monos-hairline)] mx-1.5 shrink-0"></span>
  <!-- The preset is one press, not four panels: prose wants its own face, measure and leading, and the person
       who writes prose should not hunt for three settings before the first paragraph. -->
  <IconButton bare
    on:click={() => applyWritingPreset({ fontFamily, editorFontSize, contentWidth, lineHeight })}
    class="p-1.5 rounded-ui text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] transition max-sm:hidden"
    data-testid="writing-preset-button"
    label={$localizedText.settings.presetWriting}
    tooltipText={$localizedText.settings.presetWritingHint}
  >
    <Feather size="16" strokeWidth="1.7" aria-hidden="true" />
  </IconButton>
  {#each viewControls as control (control.id)}
    <div class="relative max-sm:hidden shrink-0" data-view-panel={control.id}>
      <IconButton bare
        on:click={() => { viewPanel = viewPanel === control.id ? null : control.id; moreOpen = false; }}
        class="p-1.5 rounded-ui hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] transition {viewPanel === control.id ? 'ui-selected' : 'text-[var(--text-secondary)]'}"
        label={control.label}
        tooltipText="{control.label}: {control.options.find((option) => option.value === control.value)?.label || ''}"
      >
        <svelte:component this={control.icon} size="16" strokeWidth="1.7" aria-hidden="true" />
      </IconButton>
      {#if viewPanel === control.id}
        <div in:pop out:pop use:fitMenuHeight class="absolute right-0 top-full z-30 mt-1 w-56 {menuPanelClass}" role="menu" aria-label={control.label} tabindex="-1" on:keydown={(e) => handleMenuKeydown(e, () => { viewPanel = null; }, `[data-view-panel="${control.id}"] button`)}>
          {#each control.options as option (option.value)}
            <Button
              variant="quiet"
              size="md"
              role="menuitemradio"
              aria-checked={control.value === option.value}
              class="{menuItemClass} {control.value === option.value ? 'ui-selected' : ''}"
              on:click={() => pickViewOption(control, option)}
            >
              <span class="w-3.5 shrink-0">{#if control.value === option.value}<Check size="14" strokeWidth="1.7" aria-hidden="true" />{/if}</span>
              {option.label}
            </Button>
          {/each}
        </div>
      {/if}
    </div>
  {/each}

  <!-- The door to the tools by name, there whether or not the row ran out of room: a row of twenty glyphs
       names nothing, and the person who has never seen the icon has no way to ask what it does. The menu
       lists every rare tool with its name, so the toolbar can be read instead of guessed. -->
  <IconButton
    bare
    data-testid="toolbar-more"
    class="h-7 w-7 shrink-0 {moreOpen ? 'ui-selected' : 'text-ink-soft'}"
    label={hiddenTools > 0 ? $localizedText.richEditor.more : $localizedText.richEditor.allTools}
    aria-haspopup="menu"
    aria-expanded={moreOpen}
    on:click={() => moreOpen = !moreOpen}
  >
    <MoreHorizontal size="16" strokeWidth="1.7" aria-hidden="true" />
  </IconButton>

  {#if moreOpen}
    <div in:pop out:pop use:fitMenuHeight class="absolute right-2 top-full z-30 mt-1 w-72 {menuPanelClass}" role="menu" aria-label={$localizedText.richEditor.allTools} tabindex="-1" on:keydown={(e) => handleMenuKeydown(e, () => { moreOpen = false; }, '[data-testid="toolbar-more"]')}>
      {#each menuTools as tool (tool.id)}
        <Button variant="quiet" size="md" role="menuitem" class="{menuItemClass} {tool.on ? 'ui-selected' : ''}" on:click={() => runMore(tool.run)}>
          <svelte:component this={tool.icon} size="16" strokeWidth="1.7" aria-hidden="true" />{tool.label}
        </Button>
      {/each}
      <!-- A phone has no room in the row for the type size, the measure and the leading, and a setting that lives only in
           Settings never reaches the editor. Here the three are named, with the value in force. -->
      {#if narrowToolbar}
      <div data-testid="more-view-settings">
        <span class="my-1 block h-px bg-[var(--border-subtle)]"></span>
        <!-- The block a note is made of that did not fit the row, by name. A quote gets no second entry here:
             it already stands in the tools above, and listing it twice on a phone read as two different tools. -->
        <Button variant="quiet" size="md" role="menuitem" data-testid="menu-checklist" class="{menuItemClass} {active.task ? 'ui-selected' : ''}" on:click={() => runMore(() => run('toggleTaskList'))}>
          <CheckSquare size="16" strokeWidth="1.7" aria-hidden="true" />{$localizedText.richEditor.checklist}
        </Button>
        {#each viewControls as control (control.id)}
          <span class="flex items-center gap-2 px-3 pb-0.5 pt-2 text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">
            <svelte:component this={control.icon} size="12" strokeWidth="1.7" aria-hidden="true" />
            {control.label}
          </span>
          {#each control.options as option (option.value)}
            <Button
              variant="quiet"
              size="sm"
              role="menuitemradio"
              aria-checked={control.value === option.value}
              class="{menuItemClass} {control.value === option.value ? 'ui-selected' : ''}"
              on:click={() => { control.store.set(option.value); moreOpen = false; focusToolbarTrigger('[data-testid="toolbar-more"]'); }}
            >
              <span class="w-3.5 shrink-0">{#if control.value === option.value}<Check size="14" strokeWidth="1.7" aria-hidden="true" />{/if}</span>
              {option.label}
            </Button>
          {/each}
        {/each}
      </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  /* Toolbar buttons are square icons; the items of the menus here are rows and keep their own layout. */
  /* The toolbar's buttons are kit IconButtons, children of this component, so a plain selector never reached
     them and they stayed 28px on a phone. On a phone they are 44px, the size of a finger (the strip scrolls sideways, so a larger
     button costs tools on screen: 44 shows six of them); with a pointer they tighten to 28px. */
  [data-more-tools] :global(button:not([role='menuitem']):not([role='menuitemradio']):not([role='option'])) { display: inline-flex; align-items: center; justify-content: center; min-width: 44px; min-height: 44px; }
  @media (min-width: 640px) { [data-more-tools] :global(button:not([role='menuitem']):not([role='menuitemradio']):not([role='option'])) { min-width: 28px; min-height: 28px; } }

  .toolbar-scroll::-webkit-scrollbar { height: 3px; }
  .toolbar-scroll::-webkit-scrollbar-thumb { background: var(--border-subtle); border-radius: var(--radius); }
  .toolbar-scroll { scrollbar-width: thin; scrollbar-color: var(--border-subtle) transparent; }
</style>
