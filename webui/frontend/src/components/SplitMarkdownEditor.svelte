<script>
  import { createEventDispatcher, onDestroy, tick } from 'svelte';
  import { IconButton } from '@monos/ui';
  import {
    Bold, CheckSquare, Code, Code2, Heading1, Heading2, Heading3,
    Italic, Link, List, ListOrdered, Minus, Quote, Strikethrough, Table2,
  } from 'lucide-svelte';
  import SplitMarkdownPreview from './SplitMarkdownPreview.svelte';
  import VoiceRecorderButton from './VoiceRecorderButton.svelte';
  import {
    continueListOnEnter,
    indentLines,
    insertBlock,
    insertLink,
    toggleLinePrefix,
    wrapSelection,
  } from '../lib/markdown-edit.js';
  import { hasPrimaryMod, matchesCodeOrKey } from '../lib/keyboard-shortcuts.js';
  import { locale, localizedText } from '../lib/strings.js';
  import {
    applyInlineDictation,
    createInlineDictationRange,
    extractDictationContext,
    mergeInsertedDictation,
    revertInlineDictation,
  } from '../lib/tinyasr-transcript.js';

  export let body = '';
  export let readonly = false;
  export let placeholder = '';
  export let resolveImageSrc = (src) => src;
  export let canRecordVoice = false;
  export let voiceKey = '';

  const dispatch = createEventDispatcher();

  let containerEl = null;
  let textareaEl = null;
  let previewEl = null;
  let previewComp = null;
  let splitPercent = 50;
  let narrowTab = 'edit';
  let scrollLock = null;
  let scrollRaf = null;
  let dragging = false;
  let dictationRange = null;

  $: mobileTabs = [
    { id: 'edit', label: 'Markdown', testid: 'split-tab-edit' },
    { id: 'preview', label: $localizedText.editor.splitPreview, testid: 'split-tab-preview' },
  ];

  $: toolbarGroups = [
    [
      { id: 'bold', icon: Bold, label: $localizedText.richEditor.bold, run: () => applyTransform((t, s, e) => wrapSelection(t, s, e, '**')) },
      { id: 'italic', icon: Italic, label: $localizedText.richEditor.italic, run: () => applyTransform((t, s, e) => wrapSelection(t, s, e, '*')) },
      { id: 'strike', icon: Strikethrough, label: $localizedText.richEditor.strikethrough, run: () => applyTransform((t, s, e) => wrapSelection(t, s, e, '~~')) },
      { id: 'code', icon: Code, label: $localizedText.richEditor.inlineCode, run: () => applyTransform((t, s, e) => wrapSelection(t, s, e, '`')) },
    ],
    [
      { id: 'h1', icon: Heading1, label: $localizedText.richEditor.heading1, run: () => applyTransform((t, s, e) => toggleLinePrefix(t, s, e, '# ', { replaceHeading: true })) },
      { id: 'h2', icon: Heading2, label: $localizedText.richEditor.heading2, run: () => applyTransform((t, s, e) => toggleLinePrefix(t, s, e, '## ', { replaceHeading: true })) },
      { id: 'h3', icon: Heading3, label: $localizedText.richEditor.heading3, run: () => applyTransform((t, s, e) => toggleLinePrefix(t, s, e, '### ', { replaceHeading: true })) },
    ],
    [
      { id: 'bullet', icon: List, label: $localizedText.richEditor.bulletList, run: () => applyTransform((t, s, e) => toggleLinePrefix(t, s, e, '- ')) },
      { id: 'ordered', icon: ListOrdered, label: $localizedText.richEditor.numberedList, run: () => applyTransform((t, s, e) => toggleLinePrefix(t, s, e, '', { numbered: true })) },
      { id: 'task', icon: CheckSquare, label: $localizedText.richEditor.checklist, run: () => applyTransform((t, s, e) => toggleLinePrefix(t, s, e, '- [ ] ')) },
      { id: 'quote', icon: Quote, label: $localizedText.richEditor.blockquote, run: () => applyTransform((t, s, e) => toggleLinePrefix(t, s, e, '> ')) },
      { id: 'codeBlock', icon: Code2, label: $localizedText.richEditor.codeBlock, run: () => applyTransform((t, s, e) => insertBlock(t, s, e, 'codeBlock')) },
      { id: 'link', icon: Link, label: $localizedText.richEditor.addLink, run: () => applyTransform((t, s, e) => insertLink(t, s, e, $locale === 'ru' ? 'текст' : 'text')) },
      { id: 'table', icon: Table2, label: $localizedText.richEditor.insertTable, run: () => applyTransform((t, s, e) => insertBlock(t, s, e, 'table', $locale === 'ru' ? { col1: 'Заголовок 1', col2: 'Заголовок 2' } : { col1: 'Column 1', col2: 'Column 2' })) },
      { id: 'hr', icon: Minus, label: $localizedText.richEditor.horizontalRule, run: () => applyTransform((t, s, e) => insertBlock(t, s, e, 'hr')) },
    ],
  ];

  function releaseScrollLock() {
    if (scrollRaf) cancelAnimationFrame(scrollRaf);
    scrollRaf = requestAnimationFrame(() => {
      scrollLock = null;
      scrollRaf = null;
    });
  }

  function handleEditorScroll() {
    if (!textareaEl || !previewEl || scrollLock === 'preview') return;
    scrollLock = 'editor';
    const maxSrc = textareaEl.scrollHeight - textareaEl.clientHeight;
    const ratio = maxSrc > 0 ? textareaEl.scrollTop / maxSrc : 0;
    previewEl.scrollTop = ratio * Math.max(0, previewEl.scrollHeight - previewEl.clientHeight);
    releaseScrollLock();
  }

  function handlePreviewScroll() {
    if (!textareaEl || !previewEl || scrollLock === 'editor') return;
    scrollLock = 'preview';
    const maxSrc = previewEl.scrollHeight - previewEl.clientHeight;
    const ratio = maxSrc > 0 ? previewEl.scrollTop / maxSrc : 0;
    textareaEl.scrollTop = ratio * Math.max(0, textareaEl.scrollHeight - textareaEl.clientHeight);
    releaseScrollLock();
  }

  async function applyTransform(transform) {
    if (readonly || !textareaEl) return;
    const current = textareaEl.value;
    const start = textareaEl.selectionStart ?? current.length;
    const end = textareaEl.selectionEnd ?? start;
    const next = transform(current, start, end);
    if (!next || next.value === current) return;

    if (typeof textareaEl.setRangeText === 'function') {
      textareaEl.setRangeText(next.value, 0, current.length, 'preserve');
    } else {
      textareaEl.value = next.value;
    }
    dispatch('change', next.value);
    await tick();
    if (textareaEl) {
      textareaEl.focus();
      textareaEl.setSelectionRange(next.selectionStart, next.selectionEnd);
    }
  }

  function handleInput(event) {
    dispatch('change', event.currentTarget.value);
  }

  function handleKeydown(event) {
    if (readonly) return;
    const mod = hasPrimaryMod(event);
    if (mod && !event.shiftKey) {
      if (matchesCodeOrKey(event, 'KeyB', 'b')) { event.preventDefault(); applyTransform((t, s, e) => wrapSelection(t, s, e, '**')); return; }
      if (matchesCodeOrKey(event, 'KeyI', 'i')) { event.preventDefault(); applyTransform((t, s, e) => wrapSelection(t, s, e, '*')); return; }
      if (matchesCodeOrKey(event, 'KeyE', 'e')) { event.preventDefault(); applyTransform((t, s, e) => wrapSelection(t, s, e, '`')); return; }
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      applyTransform((t, s, e) => indentLines(t, s, e, { outdent: event.shiftKey }));
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !mod && !event.altKey) {
      const start = textareaEl?.selectionStart ?? 0;
      const end = textareaEl?.selectionEnd ?? 0;
      const next = continueListOnEnter(textareaEl?.value ?? body, start, end);
      if (next) {
        event.preventDefault();
        applyTransform(() => next);
      }
    }
  }

  function clampPercent(value) {
    return Math.min(70, Math.max(30, value));
  }

  function handlePointerMove(event) {
    if (!dragging || !containerEl) return;
    const rect = containerEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    splitPercent = clampPercent(((event.clientX - rect.left) / rect.width) * 100);
  }

  function stopDrag() {
    if (!dragging) return;
    dragging = false;
    window.removeEventListener('pointermove', handlePointerMove);
    window.removeEventListener('pointerup', stopDrag);
    window.removeEventListener('pointercancel', stopDrag);
  }

  function startDrag(event) {
    event.preventDefault();
    dragging = true;
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopDrag);
    window.addEventListener('pointercancel', stopDrag);
  }

  function handleResizerKeydown(event) {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      splitPercent = clampPercent(splitPercent - 5);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      splitPercent = clampPercent(splitPercent + 5);
    } else if (event.key === 'Home') {
      event.preventDefault();
      splitPercent = 50;
    }
  }

  export function focus() {
    textareaEl?.focus?.();
  }

  export function getDictationContext() {
    const current = textareaEl?.value ?? body;
    const start = textareaEl?.selectionStart ?? current.length;
    return extractDictationContext(current, start);
  }

  export function beginDictation() {
    const current = textareaEl?.value ?? body;
    const start = textareaEl?.selectionStart ?? current.length;
    const end = textareaEl?.selectionEnd ?? start;
    dictationRange = createInlineDictationRange(current, start, end);
    textareaEl?.focus?.();
    return true;
  }

  export async function updateDictation(text) {
    if (!dictationRange) return false;
    const current = textareaEl?.value ?? body;
    const next = applyInlineDictation(current, dictationRange, text);
    dictationRange = next.nextRange;
    if (next.value === current) return true;
    body = next.value;
    dispatch('change', next.value);
    await tick();
    if (textareaEl) {
      textareaEl.setSelectionRange(next.cursor, next.cursor);
    }
    return true;
  }

  export async function commitDictation(finalText) {
    if (dictationRange) {
      if (typeof finalText === 'string') {
        await updateDictation(finalText);
      }
      dictationRange = null;
      return true;
    }
    return insertText(finalText);
  }

  export async function cancelDictation() {
    if (!dictationRange) return false;
    const current = textareaEl?.value ?? body;
    const next = revertInlineDictation(current, dictationRange);
    dictationRange = null;
    body = next.value;
    dispatch('change', next.value);
    await tick();
    if (textareaEl) {
      textareaEl.focus();
      textareaEl.setSelectionRange(next.cursor, next.cursor);
    }
    return true;
  }

  export async function insertText(text) {
    const current = textareaEl?.value ?? body;
    const start = textareaEl?.selectionStart ?? current.length;
    const end = textareaEl?.selectionEnd ?? start;
    const next = mergeInsertedDictation(current, start, end, text);
    if (next.value === current) return false;
    body = next.value;
    dispatch('change', next.value);
    await tick();
    if (textareaEl) {
      textareaEl.focus();
      textareaEl.setSelectionRange(next.cursor, next.cursor);
    }
    return true;
  }

  export function scrollToHeadingText(text, occurrence = 0) {
    const target = String(text || '').trim();
    if (!target) return false;
    const previewFound = Boolean(previewComp?.scrollToHeadingText?.(target, occurrence));

    let editorFound = false;
    if (textareaEl) {
      const lines = String(textareaEl.value ?? body).split(/\r?\n/);
      let seen = 0;
      let offset = 0;
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const m = /^#{1,6}\s+(.+?)\s*$/.exec(line);
        if (m && m[1].trim() === target) {
          if (seen === occurrence) {
            const ratio = lines.length > 1 ? i / lines.length : 0;
            textareaEl.scrollTop = ratio * Math.max(0, textareaEl.scrollHeight - textareaEl.clientHeight);
            textareaEl.setSelectionRange(offset, offset + line.length);
            editorFound = true;
            break;
          }
          seen += 1;
        }
        offset += line.length + 1;
      }
    }
    return previewFound || editorFound;
  }

  onDestroy(() => {
    stopDrag();
    if (scrollRaf) cancelAnimationFrame(scrollRaf);
  });
</script>

<div class="flex h-full min-h-0 w-full flex-col">
  <div class="shrink-0 border-t border-b border-[var(--monos-hairline)] bg-[var(--note-page-bg)] px-4 py-1 md:hidden">
    <div
      role="tablist"
      aria-label={$localizedText.editor.splitMode}
      data-testid="split-mobile-tabs"
      class="grid w-full grid-cols-2 gap-1 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_55%,transparent)] p-0.5"
    >
      {#each mobileTabs as tab (tab.id)}
        <button
          type="button"
          role="tab"
          aria-selected={narrowTab === tab.id}
          data-testid={tab.testid}
          class="inline-flex h-8 items-center justify-center rounded-ui text-xs font-medium normal-case tracking-normal transition {narrowTab === tab.id ? 'bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
          on:click={() => { narrowTab = tab.id; }}
        >{tab.label}</button>
      {/each}
    </div>
  </div>

  <div
    class="shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--monos-hairline)] bg-[var(--note-page-bg)] px-4 py-1.5 md:flex md:border-t lg:px-6 {narrowTab === 'edit' ? 'flex' : 'hidden'}"
    role="toolbar"
    aria-label={$localizedText.editor.splitMode}
    data-testid="split-toolbar"
  >
    {#each toolbarGroups as group, groupIdx}
      {#if groupIdx > 0}
        <span class="mx-1 h-4 w-px shrink-0 bg-[var(--monos-hairline)]" aria-hidden="true"></span>
      {/if}
      {#each group as item (item.id)}
        <IconButton
          bare
          disabled={readonly}
          data-testid={`split-tool-${item.id}`}
          label={item.label}
          class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-ui text-[var(--text-secondary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40"
          on:click={item.run}
        >
          <svelte:component this={item.icon} size="14" strokeWidth="1.7" aria-hidden="true" />
        </IconButton>
      {/each}
    {/each}
    {#if canRecordVoice}
      <div class="ml-auto flex shrink-0 items-center gap-1.5 pl-2">
        {#key voiceKey}
          <VoiceRecorderButton on:recorded={(e) => dispatch('recorded', e.detail)} />
        {/key}
      </div>
    {/if}
  </div>

  <div bind:this={containerEl} class="flex min-h-0 flex-1 overflow-hidden">
    <div
      class="min-h-0 min-w-0 flex-col {narrowTab === 'edit' ? 'flex flex-1' : 'hidden'} md:flex md:flex-none"
      style="flex-basis: {splitPercent}%;"
    >
      <textarea
        bind:this={textareaEl}
        data-testid="raw-source"
        data-split-editor="true"
        value={body}
        readonly={readonly ? true : null}
        {placeholder}
        spellcheck="false"
        on:input={handleInput}
        on:keydown={handleKeydown}
        on:scroll={handleEditorScroll}
        class="min-h-0 w-full flex-1 resize-none bg-transparent px-4 py-4 font-mono text-[length:var(--editor-font-size,16px)] leading-[var(--line-height,1.625)] text-[var(--text-primary)] outline-none md:px-6 md:py-6 lg:px-8 lg:py-6"
      ></textarea>
    </div>

    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      role="separator"
      tabindex="0"
      aria-orientation="vertical"
      aria-label={$localizedText.editor.splitResizer}
      aria-valuenow={Math.round(splitPercent)}
      aria-valuemin="30"
      aria-valuemax="70"
      data-testid="split-resizer"
      class="group hidden w-2 shrink-0 cursor-col-resize select-none items-stretch justify-center focus-visible:outline-none md:flex"
      on:pointerdown={startDrag}
      on:dblclick={() => { splitPercent = 50; }}
      on:keydown={handleResizerKeydown}
    >
      <span class="w-px bg-[var(--monos-hairline)] transition-colors group-hover:bg-[var(--ui-accent)] group-focus-visible:bg-[var(--ui-accent)]"></span>
    </div>

    <div class="min-h-0 min-w-0 flex-1 flex-col {narrowTab === 'preview' ? 'flex' : 'hidden'} md:flex">
      <SplitMarkdownPreview
        bind:this={previewComp}
        bind:scrollEl={previewEl}
        content={body}
        {placeholder}
        {resolveImageSrc}
        on:scroll={handlePreviewScroll}
        on:openNote
        on:openImage
        on:toggleCheckbox
      />
    </div>
  </div>
</div>
