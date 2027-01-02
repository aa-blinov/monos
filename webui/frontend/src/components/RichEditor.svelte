<script>
  import UrlPromptModal from './UrlPromptModal.svelte';
  import { onMount, tick } from 'svelte';
  import { createEventDispatcher } from 'svelte';
  import { Editor } from '@tiptap/core';
  import { Fragment, Slice } from '@tiptap/pm/model';
  import { TextSelection } from '@tiptap/pm/state';
  import FindInNotePanel from './FindInNotePanel.svelte';
  import EditorToolbar from './EditorToolbar.svelte';
  import SlashMenu from './SlashMenu.svelte';
  import WikiSuggestionsMenu from './WikiSuggestionsMenu.svelte';
  import WikiLinkBar from './WikiLinkBar.svelte';
  import { createRichEditor } from './createRichEditor.js';
  import { createEditorContentSync, shouldApplyExternal } from '../lib/rich-editor-content.js';
  import { markdownToEditorContent } from '../lib/markdown-editor-content.js';
  import { applyUrlPrompt as applyUrlPromptTo, urlPromptCopy, createUrlPromptController } from '../lib/rich-editor-input.js';
  import { matchesSlashQuery, isValidSlashTriggerContext, wikiLinkContextAt, refreshSlashQuery, createLatestSuggestionFetcher, shouldRefreshWikiSuggestions, createSlashMenuController, createWikiSuggestionController } from '../lib/rich-editor-suggestions.js';
  import { findHeadingPos } from '../lib/outline.js';
  import { pop, scrollBehavior } from '../lib/motion.js';
  import { isPdfFile } from '../lib/attachments.js';
  import { insertImageFile as insertImageFileInto, insertPdfFile, insertAttachedFile, insertNoteLink as insertNoteLinkAt, handlePaste as pasteIntoEditor, handleDrop as dropIntoEditor, dragKind } from '../lib/rich-editor-clipboard.js';
  import {
    findStateOf,
    applyFindQueryTo,
    applyFindTermTo,
    stepFindIn,
    replaceCurrentIn,
    replaceAllIn,
    findPositionLabel,
    createFindPanelController,
  } from '../lib/rich-editor-find.js';
  import { editorKeydownAction, editorKeyupAction } from '../lib/rich-editor-keys.js';
  import { createWikiBarController } from '../lib/rich-editor-wiki-bar.js';
  import { createMenuPlacementController, menuHeightOf, menuWidthOf } from '../lib/rich-editor-menu-placement.js';
  import { createEditorCallbacks, openSlashMenuSequence } from '../lib/rich-editor-callbacks.js';
  import { executeSlashCommandWith, selectWikiSuggestionWith } from '../lib/rich-editor-execute.js';
  import { localizedText, locale } from '../lib/strings.js';
  import { Bold, Italic, Strikethrough, Code, Highlighter, Heading2, Link, MessageSquare } from 'lucide-svelte';
  import { externalLinkAt, setEmbedText, wikiLinksKey } from '../lib/richEditorExtras.js';
  import { commentHighlightsKey } from '../lib/richEditorExtensions.js';
  import { isOpenableUrl, wikiLinkAt, wikiLinkKey, wikiLinkStatus } from '../lib/wiki-link-decorations.js';
  import { newNoteForWikiLink } from '../lib/wiki-links.js';
  import { resolveWikiLink, suggestNotesRequest } from '../lib/editor-api.js';
  import { attachmentRawUrl, resolveMarkdownImagePath } from '../lib/attachments.js';
  import { isE2eeAttachmentPath, plainAttachmentName } from '../lib/cloud/e2ee.js';
  import { extractDictationContext } from '../lib/tinyasr-transcript.js';

  // Focus mode leaves the text and nothing else: the rows above it go, and Escape brings them back.
  export let focus = false;

  export let content = '';
  export let onUpdate = (md) => {};
  export let placeholder = null;
  export let onImageFile = null;
  // Uploads a PDF next to the note and answers with its name and note-relative path.
  export let onDocumentFile = null;
  export let resolveImageSrc = (src) => src;
  export let resolveImagePath = () => '';
  export let notePath = '';
  export let editable = true;
  // Allows checking task items in read-only mode (e.g. mobile reading mode) without opening the keyboard.
  export let allowReadOnlyTaskToggle = false;
  // Capability gates from the editor. Wiki resolve/suggest/open/create need
  // links.resolve; uploads need attachments.
  export let linksResolve = true;
  export let attachmentsEnabled = true;
  // Optional real-time Yjs collaboration descriptor ({ doc, provider, user, roomKey }).
  export let collab = null;
  // Open comment quotes to highlight directly in the document body: [{ id, quote }].
  export let commentQuotes = [];
  $: bubbleFormatActions = [
    { testid: 'bubble-bold', label: $localizedText.richEditor.bold, pressed: active.bold, icon: Bold, run: cmd('toggleBold') },
    { testid: 'bubble-italic', label: $localizedText.richEditor.italic, pressed: active.italic, icon: Italic, run: cmd('toggleItalic') },
    { testid: 'bubble-strike', label: $localizedText.richEditor.strikethrough, pressed: active.strike, icon: Strikethrough, run: cmd('toggleStrike') },
    { testid: 'bubble-code', label: $localizedText.richEditor.inlineCode, pressed: active.code, icon: Code, run: cmd('toggleCode') },
    { testid: 'bubble-highlight', label: $localizedText.richEditor.highlight, pressed: active.highlight, icon: Highlighter, run: cmd('toggleHighlight') },
    { testid: 'bubble-h2', label: $localizedText.richEditor.heading2, pressed: active.heading === 2, icon: Heading2, run: cmd('toggleHeading', { level: 2 }) },
    { testid: 'bubble-link', label: $localizedText.richEditor.addLink, pressed: undefined, icon: Link, run: cmd('link') },
  ];

  // Cloud mode can hide the static formatting row by default and expose a floating selection bubble bar instead.
  export let showToolbar = true;
  export let bubbleToolbar = false;
  export let commentSelectionEnabled = false;

  const dispatch = createEventDispatcher();

  let bubbleVisible = false;
  let bubblePos = { left: 0, top: 0 };
  let bubbleEl = null;

  function updateBubbleBar() {
    if (!editor || editor.isDestroyed || !surfaceEl || focus || slashMenuOpen || wikiSuggestionsOpen) {
      bubbleVisible = false;
      return;
    }
    const showFormat = bubbleToolbar && editable;
    const showComment = commentSelectionEnabled;
    if (!showFormat && !showComment) {
      bubbleVisible = false;
      return;
    }
    const { from, to, empty } = editor.state.selection;
    if (empty || from === to || editor.isActive('codeBlock')) {
      bubbleVisible = false;
      return;
    }
    const selected = editor.state.doc.textBetween(from, to, ' ').trim();
    if (!selected) {
      bubbleVisible = false;
      return;
    }
    try {
      const rect = surfaceEl.getBoundingClientRect();
      const start = editor.view.coordsAtPos(from);
      const end = editor.view.coordsAtPos(to);
      if (Math.max(start.bottom, end.bottom) < rect.top || Math.min(start.top, end.top) > rect.bottom) {
        bubbleVisible = false;
        return;
      }
      const barWidth = bubbleEl?.offsetWidth || (showFormat ? 360 : 140);
      const half = barWidth / 2;
      const centerX = ((start.left + end.left) / 2) - rect.left;
      const left = Math.max(8, Math.min(Math.max(8, rect.width - barWidth - 8), centerX - half));
      const above = Math.min(start.top, end.top) - rect.top - 44;
      const rawTop = above >= 8 ? above : Math.max(8, Math.max(start.bottom, end.bottom) - rect.top + 8);
      const top = Math.max(8, Math.min(Math.max(8, rect.height - 44), rawTop));
      bubblePos = { left: Math.round(left), top: Math.round(top) };
      bubbleVisible = true;
      tick().then(() => {
        if (!bubbleVisible || !bubbleEl || !surfaceEl) return;
        const nextRect = surfaceEl.getBoundingClientRect();
        const measured = bubbleEl.offsetWidth || barWidth;
        const adjustedLeft = Math.max(8, Math.min(Math.max(8, nextRect.width - measured - 8), centerX - (measured / 2)));
        if (Math.abs(adjustedLeft - bubblePos.left) > 2) {
          bubblePos = { ...bubblePos, left: Math.round(adjustedLeft) };
        }
      });
    } catch {
      bubbleVisible = false;
    }
  }

  function commentFromBubble() {
    const quote = getSelectedText();
    if (!quote) return;
    bubbleVisible = false;
    dispatch('commentSelection', { quote });
  }

  $: if (focus || slashMenuOpen || wikiSuggestionsOpen) bubbleVisible = false;

  let editorEl;
  // The URL prompt's open state lives in the tested controller (lib/rich-editor-input.js);
  // this mirror keeps the existing reactive readers unchanged.
  const urlPromptCtl = createUrlPromptController();
  $: pendingUrl = $urlPromptCtl.pending;
  let editor;
  let editorFocused = false;
  let canUndo = false;
  let canRedo = false;
  let active = { bold: false, italic: false, strike: false, code: false, highlight: false, subscript: false, superscript: false, heading: 0, bullet: false, ordered: false, task: false, quote: false, codeBlock: false, table: false, codeLanguage: '' };
  // The slash menu's open/close/query/step sequencing lives in the tested controller
  // (lib/rich-editor-suggestions.js); these mirrors keep the existing reactive readers unchanged.
  const slashMenu = createSlashMenuController();
  $: slashMenuOpen = $slashMenu.open;
  $: activeSlashIndex = $slashMenu.activeIndex;
  $: slashQuery = $slashMenu.query;

  // While a typing menu is open the text box says so and names the highlighted item, which a screen
  // reader cannot see: focus stays in the text. One sync for both menus, so closing one never wipes
  // the other's attributes.
  $: syncSlashAria(slashMenuOpen, activeSlashIndex, wikiSuggestionsOpen, activeWikiSuggestionIndex);
  // The menu can be shorter than the list of commands, so the highlighted one has to stay in view inside it.
  $: if (slashMenuOpen) scrollSlashOption(activeSlashIndex);
  $: if (wikiSuggestionsOpen) scrollWikiOption(activeWikiSuggestionIndex);
  function scrollSlashOption(index) {
    tick().then(() => document.getElementById(`slash-option-${index}`)?.scrollIntoView({ block: 'nearest' }));
  }
  function scrollWikiOption(index) {
    tick().then(() => document.getElementById(`wiki-option-${index}`)?.scrollIntoView({ block: 'nearest' }));
  }
  function syncSlashAria(slashOpen, slashIndex, wikiOpen, wikiIndex) {
    const dom = editor?.view?.dom;
    if (!dom) return;
    // Wiki first, like the keys (rich-editor-keys.js): if both menus are somehow open, the arrows and
    // Enter drive the wiki list, so the announced descendant must name that list's item, not the
    // slash menu's — otherwise a screen reader names a different action than Enter would run.
    if (wikiOpen) {
      dom.setAttribute('aria-haspopup', 'listbox');
      dom.setAttribute('aria-expanded', 'true');
      dom.setAttribute('aria-controls', 'wiki-suggestions-menu');
      dom.setAttribute('aria-activedescendant', `wiki-option-${wikiIndex}`);
    } else if (slashOpen) {
      dom.setAttribute('aria-haspopup', 'listbox');
      dom.setAttribute('aria-expanded', 'true');
      dom.setAttribute('aria-controls', 'slash-menu');
      dom.setAttribute('aria-activedescendant', `slash-option-${slashIndex}`);
    } else {
      for (const name of ['aria-haspopup', 'aria-expanded', 'aria-controls', 'aria-activedescendant']) dom.removeAttribute(name);
    }
  }
  let slashMenuEl;
  let surfaceEl;
  // Both typing menus' placement sequencing lives in the tested controller
  // (lib/rich-editor-menu-placement.js); these mirrors keep the template readers unchanged.
  const menuPlacement = createMenuPlacementController();
  $: slashMenuPosition = $menuPlacement.slash;
  $: wikiMenuPosition = $menuPlacement.wiki;
  let isImageDragging = false;
  // The wiki suggestions' fetch/assign sequencing lives in the tested controller
  // (lib/rich-editor-suggestions.js); these mirrors keep the existing reactive readers unchanged.
  const wikiSuggestionsCtl = createWikiSuggestionController();
  $: wikiSuggestions = $wikiSuggestionsCtl.suggestions;
  $: wikiSuggestionRange = $wikiSuggestionsCtl.range;
  $: activeWikiSuggestionIndex = $wikiSuggestionsCtl.activeIndex;
  // Content sync lives in lib/rich-editor-content.js: debounced serialization (a full serialize
  // cost ~2ms per character, and long notes lagged typing), echo suppression, external replacement.
  // Everything that reads the content outward (save, note switch, raw mode, unload) flushes first.
  const contentSync = createEditorContentSync({
    emitUpdate: (md) => onUpdate(md),
    fallbackContent: () => content || '',
  });

  const WIKI_SUGGESTION_LIMIT = 8;

  const slashCommands = [
    // `markdown`: what typed at the start of a line makes the same block, shown beside the item so the menu
    // also teaches the shortcut. A table has none.
    { id: 'heading1', markdown: '#', run: () => editor.chain().focus().toggleHeading({ level: 1 }).run() },
    { id: 'heading2', markdown: '##', run: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
    { id: 'heading3', markdown: '###', run: () => editor.chain().focus().toggleHeading({ level: 3 }).run() },
    { id: 'heading4', markdown: '####', run: () => editor.chain().focus().toggleHeading({ level: 4 }).run() },
    { id: 'bulletList', markdown: '-', run: () => editor.chain().focus().toggleBulletList().run() },
    { id: 'numberedList', markdown: '1.', run: () => editor.chain().focus().toggleOrderedList().run() },
    { id: 'checklist', markdown: '[ ]', run: () => editor.chain().focus().toggleTaskList().run() },
    { id: 'blockquote', markdown: '>', run: () => editor.chain().focus().toggleBlockquote().run() },
    { id: 'codeBlock', markdown: '```', run: () => editor.chain().focus().toggleCodeBlock().run() },
    { id: 'table', markdown: '', run: () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
    { id: 'horizontalRule', markdown: '---', run: () => editor.chain().focus().setHorizontalRule().run() },
    ...(attachmentsEnabled ? [{ id: 'attachment', markdown: '', run: () => pickAttachmentFile() }] : []),
  ];

  // Typing after the '/' filters the list, as a menu opened by typing is expected to: '/tab' leaves the table,
  // not the whole list with Heading 1 preselected. The query is read back from the document between the slash
  // that opened the menu and the caret, so it cannot drift from what is on the page.
  $: filteredSlashCommands = slashQuery ? slashCommands.filter((command) => matchesSlashQuery(command, slashQuery, $localizedText.richEditor.slashCommands[command.id])) : slashCommands;

  // The query-refresh sequencing (trigger recovery, caret backtrack close, advance) lives in the
  // tested module (refreshSlashQuery in lib/rich-editor-suggestions.js); this adapter is the slash
  // controller's own surface, and the document reads stay here.
  const slashMenuAdapter = {
    get open() { return slashMenu.state.open; },
    get from() { return slashMenu.state.from; },
    setFrom: (value) => slashMenu.setFrom(value),
    close: () => slashMenu.close(),
    setActiveIndex: (index) => slashMenu.setActiveIndex(index),
    advance: (query, hasMatches) => slashMenu.advance(query, hasMatches),
  };

  function updateSlashQuery() {
    if (!editor) return;
    refreshSlashQuery({
      menu: slashMenuAdapter,
      caretFrom: editor.state.selection.from,
      textBetween: (from, to) => editor.state.doc.textBetween(from, to),
      commands: slashCommands,
      labelFor: (command) => $localizedText.richEditor.slashCommands[command.id],
    });
  }

  function editorMarkdown(ed = editor) {
    return contentSync.serialize(ed);
  }

  /**
   * Отдать накопленную разметку немедленно, не дожидаясь паузы в печати.
   * Обязателен перед сохранением и уходом из заметки: иначе последние
   * нажатия остались бы в редакторе, но не в файле.
   */
  export function flushMarkdown() {
    contentSync.flush();
  }

  // Поиск по тексту заметки. Плагин prosemirror-search считает совпадения и подсвечивает их;
  // панель показывает, сколько их и где каретка.
  // Panel open/term/count state lives in the tested controller (lib/rich-editor-find.js);
  // these mirrors keep the existing reactive readers unchanged.
  const findCtl = createFindPanelController();
  $: findOpen = $findCtl.open;
  $: findTerm = $findCtl.term;
  $: findTotal = $findCtl.total;
  $: findAt = $findCtl.at;
  let findInput;
  let replaceOpen = false;
  let replaceValue = '';
  let findCaseSensitive = false;
  let selectedImg = null; // { pos, src, alt, width, left, top }

  // The find core (state reading, term application, stepping) lives in lib/rich-editor-find.js;
  // the component keeps the panel state and mirrors the returned counts into it.
  function updateFindState() {
    const state = findStateOf(editor?.view);
    if (!state) return;
    findCtl.applyState(state);
  }

  function applyFindTerm(term) {
    findCtl.setTerm(term);
    const state = applyFindQueryTo(editor?.view, {
      term,
      replace: replaceValue,
      caseSensitive: findCaseSensitive,
    });
    if (!state) return;
    findCtl.applyState(state);
  }

  function applyReplaceCurrent() {
    const state = replaceCurrentIn(editor?.view, $findCtl.term, replaceValue, findCaseSensitive);
    if (state) findCtl.applyState(state);
  }

  function applyReplaceAll() {
    const state = replaceAllIn(editor?.view, $findCtl.term, replaceValue, findCaseSensitive);
    if (state) findCtl.applyState(state);
  }

  function stepFind(backwards) {
    const state = stepFindIn(editor?.view, backwards, $findCtl.term);
    if (!state) return;
    findCtl.applyState(state);
  }

  export function openFind() {
    findCtl.open();
    tick().then(() => { findInput?.focus(); findInput?.select(); });
  }

  export function openFindReplace() {
    if (editable) replaceOpen = true;
    openFind();
  }

  export function refreshContent(md) {
    if (!editor || editor.isDestroyed) return;
    applyEditorContent(md || '');
    contentSync.markApplied(md || '');
  }

  // An attachment got its address after it was drawn (it had to be decrypted first). The document did not
  // change, so nothing would redraw it: the addresses are put in place on the elements themselves.
  function repaintAttachments() {
    if (!editorEl) return;
    for (const img of editorEl.querySelectorAll('img[data-raw-src]')) {
      const next = resolveImageSrc(img.dataset.rawSrc);
      if (next !== img.getAttribute('src')) img.setAttribute('src', next);
    }
    for (const card of editorEl.querySelectorAll('[data-type="file-attachment"]')) {
      card.dispatchEvent(new Event('monos:repaint'));
    }
  }
  $: if (resolveImageSrc) repaintAttachments();

  let fileInputEl = null;

  export function pickAttachmentFile() {
    if (!editable || !attachmentsEnabled || !fileInputEl) return;
    fileInputEl.value = '';
    fileInputEl.click();
  }

  async function handlePickedFiles(event) {
    const files = Array.from(event?.currentTarget?.files || []);
    if (!files.length || !editor) return;
    for (const file of files) {
      if (file.type?.startsWith('image/')) await insertImageFile(file);
      else if (onDocumentFile) {
        if (isPdfFile(file)) await insertPdfFile(editor, file, null, onDocumentFile);
        else await insertAttachedFile(editor, file, null, onDocumentFile);
      }
    }
    if (event?.currentTarget) event.currentTarget.value = '';
  }

  function collectNoteImages(clicked) {
    if (!editorEl) return { images: [], index: 0 };
    const els = [...editorEl.querySelectorAll('img')];
    const images = els.map((el) => {
      const attPath = el.dataset?.attachmentPath || '';
      const rawSrc = attPath ? attachmentRawUrl(attPath) : (el.getAttribute('src') || '');
      const fallbackName = attPath ? attPath.split('/').pop() : '';
      const altText = el.getAttribute('alt') || '';
      const extMatch = /\.([a-z0-9]{2,5})$/i.exec(fallbackName || '');
      const hasExt = /\.[a-z0-9]{2,5}$/i.test(altText);
      return {
        src: el.getAttribute('src') || '',
        downloadSrc: rawSrc || el.getAttribute('src') || '',
        downloadName: fallbackName || (altText && hasExt ? altText : `${altText || 'image'}${extMatch ? `.${extMatch[1]}` : ''}`),
        alt: altText,
        caption: el.closest('.editor-image-frame')?.querySelector('.editor-image-caption')?.textContent || '',
      };
    });
    const idx = Math.max(0, els.indexOf(clicked));
    return { images, index: idx };
  }

  function imagePosAt(el) {
    const isImage = (pos) => pos >= 0 && editor.state.doc.nodeAt(pos)?.type.name === 'image';
    const frame = el.closest('.editor-image-frame') || el;
    try {
      const pos = editor.view.posAtDOM(frame, 0);
      if (isImage(pos)) return pos;
      if (isImage(pos - 1)) return pos - 1;
    } catch { /* the element left the document */ }
    return null;
  }

  function applyImageWidth(width) {
    if (!editor || !selectedImg || !Number.isInteger(selectedImg.pos)) return;
    const node = editor.state.doc.nodeAt(selectedImg.pos);
    if (!node || node.type.name !== 'image') { selectedImg = null; return; }
    editor.view.dispatch(editor.state.tr.setNodeMarkup(selectedImg.pos, undefined, {
      ...node.attrs,
      width: width || null,
    }));
    selectedImg = { ...selectedImg, width: width || null };
  }

  export function findText(query) {
    const clean = String(query || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!clean) return;
    openFind();
    tick().then(() => {
      applyFindTerm(clean);
      stepFind(false);
      const view = editor?.isDestroyed ? null : editor?.view;
      if (view) {
        const pos = view.state?.selection?.from;
        if (Number.isInteger(pos)) {
          try {
            const domAt = view.domAtPos(pos);
            const el = domAt?.node?.nodeType === 1 ? domAt.node : domAt?.node?.parentElement;
            el?.scrollIntoView?.({ block: 'center', behavior: scrollBehavior() });
          } catch { /* ignore */ }
        }
      }
    });
  }

  export function closeFind({ focus = false } = {}) {
    findCtl.close();
    const view = editor?.isDestroyed ? null : editor?.view;
    if (view) applyFindTermTo(view, '');
    // Как в macOS: панель закрылась — каретка снова в тексте, можно печатать дальше.
    // Фокус возвращается после того, как поле убрано из страницы: иначе он уйдёт вместе с ним.
    if (focus) tick().then(() => { if (editor && !editor.isDestroyed) editor.view?.focus?.(); });
  }

  $: findLabel = findPositionLabel(findAt, findTotal, $localizedText.richEditor.findCount);
  // Другая заметка: искать в ней нечего, панель закрывается.
  $: if (findCtl.syncNotePath(notePath)) closeFind();

  // The callbacks' sequencing (editable guard, dirty marking, refresh order) lives in the tested
  // module (lib/rich-editor-callbacks.js); the refreshes themselves stay here with their state.
  const editorCallbacks = createEditorCallbacks({
    isEditable: () => editable,
    noteDirty: () => contentSync.noteDirty(),
    updateActive,
    updateFindState,
    updateSlashQuery,
    updateWikiBar: updateWikiLinkHere,
  });

  function handleReadOnlyTaskChecked(node, checked) {
    if (!allowReadOnlyTaskToggle || !editor || editor.isDestroyed) return false;
    let targetPos = -1;
    editor.state.doc.descendants((candidate, pos) => {
      if (candidate === node) {
        targetPos = pos;
        return false;
      }
      return targetPos === -1;
    });
    if (targetPos < 0) return false;
    const tr = editor.state.tr.setNodeMarkup(targetPos, undefined, { ...node.attrs, checked });
    editor.view.dispatch(tr);
    contentSync.noteDirty();
    contentSync.flush();
    return true;
  }

  export function focusWithoutScroll() {
    if (!editor || editor.isDestroyed) return;
    editor.commands.focus(null, { scrollIntoView: false });
  }

  function createEditor() {
    if (editor) return;
    // Assembly (extensions, content, burst-aware text input) lives in createRichEditor.js.
    editor = createRichEditor({
      placeholder: placeholder || $localizedText.richEditor.beginWriting,
      content,
      editable,
      bodyLabel: $localizedText.richEditor.bodyLabel,
      resolveImageSrc: (src) => resolveImageSrc(src),
      resolveImagePath,
      onWikiLinkActivate: ({ target }) => activateWikiLink(target),
      resolveLocalPath,
      onOpenLocalPath: (path) => { void openLocalFile(path); },
      onReadOnlyTaskChecked: (node, checked) => handleReadOnlyTaskChecked(node, checked),
      // No shell without Electron: the same words there are a link, never a button that does nothing.
      collab,
      onUpdate: editorCallbacks.onUpdate,
      onSelectionUpdate: (...args) => { editorCallbacks.onSelectionUpdate?.(...args); updateBubbleBar(); },
      onTransaction: (...args) => {
        const tx = args[0]?.transaction;
        if (!applyingDictation && dictationSession && tx?.docChanged) {
          dictationSession.anchorFrom = tx.mapping.map(dictationSession.anchorFrom, -1);
          dictationSession.currentTo = tx.mapping.map(dictationSession.currentTo, 1);
        }
        editorCallbacks.onTransaction?.(...args);
        updateBubbleBar();
      },
      onFocus: (...args) => { editorFocused = true; editorCallbacks.onFocus?.(...args); updateBubbleBar(); },
      onBlur: (...args) => { editorFocused = false; bubbleVisible = false; slashMenu.close(); wikiSuggestionsCtl.close(); editorCallbacks.onBlur?.(...args); },
    });
    editor.mount(editorEl);
    contentSync.bind(editor, content || '');
    applyCommentHighlights(commentQuotes);
    if (pendingSeed && collab && pendingSeed.roomKey === collab.roomKey) {
      const queued = pendingSeed;
      pendingSeed = null;
      applySeedNow(queued.md, queued.onDone);
    }
  }

  function applyCommentHighlights(quotes) {
    if (!editor?.view || editor.isDestroyed) return;
    try {
      const tr = editor.view.state.tr.setMeta(commentHighlightsKey, Array.isArray(quotes) ? quotes : []);
      editor.view.dispatch(tr);
    } catch { /* ignore when view is tearing down */ }
  }

  $: if (editor && !editor.isDestroyed) {
    applyCommentHighlights(commentQuotes);
  }

  $: if (editor && editor.isEditable !== editable) {
    editor.setEditable(editable);
    editor.view.dispatch(editor.state.tr.setMeta(wikiLinksKey, 'editable'));
  }

  function applyEditorContent(nextContent) {
    contentSync.applyContent(editor, nextContent);
  }

  // The link the caret is in. While the editor has focus a small bar under it opens the note, offers to
  // create a missing one, or lists the notes that share the name. Clicking a link only places the caret,
  // so its text stays editable; Ctrl/⌘+click and Ctrl/⌘+Enter open it at once. The sequencing (which
  // link, where the bar stands, activating it) lives in the tested controller
  // (lib/rich-editor-wiki-bar.js); the editor/DOM reads below are its dependencies.
  let wikiBarEl;
  const wikiBar = createWikiBarController({
    readLink: (ed) => {
      // Without links.resolve there is no wiki bar: no resolve, open or create control.
      if (!linksResolve) return null;
      const state = wikiLinksKey.getState(ed.state);
      return state ? wikiLinkAt(state.links, ed.state.selection.from) : null;
    },
    readExternal: (ed, caret) => externalLinkAt(ed.state, caret),
    statusOf: (ed, target) => ed?.storage.wikiLinks?.statuses.get(wikiLinkKey(target)) || { kind: 'pending' },
    resolveStatus: async (target) => (linksResolve ? wikiLinkStatus(await resolveWikiLink(target)) : { kind: 'missing' }),
    focusAmbiguous: (ed, target) => {
      const link = (wikiLinksKey.getState(ed.state)?.links || []).find((item) => wikiLinkKey(item.target) === wikiLinkKey(target));
      if (link) ed.chain().focus().setTextSelection(link.from + 2).run();
    },
    measure: () => {
      if (!surfaceEl || !editor) return null;
      const rect = surfaceEl.getBoundingClientRect();
      // The bar is 18rem wide, or the surface less a margin on each side when that is narrower.
      return {
        rect,
        coordsAtPos: (pos) => editor.view.coordsAtPos(pos),
        barWidth: Math.min(wikiBarEl?.offsetWidth || 288, rect.width - 16),
        barHeight: wikiBarEl?.offsetHeight || 44,
      };
    },
    onOpen: (note) => { if (linksResolve) dispatch('openNote', { path: note.path, name: note.name }); },
    onCreate: (target) => { if (linksResolve) dispatch('createLinkedNote', { target, ...newNoteForWikiLink(target) }); },
  });
  $: wikiLinkHere = $wikiBar.link;
  $: wikiBarPosition = $wikiBar.position;

  function updateWikiLinkHere() {
    wikiBar.update(editor, editable);
  }

  function activateWikiLink(target) {
    return wikiBar.activate(editor, target);
  }

  // Tools for the block the caret is in: a table grows and shrinks here, a code block picks its language
  // and copies its text. They appear under the toolbar only while they apply.
  let codeCopied = false;
  let codeCopiedTimer = null;

  function tableCommand(name) {
    editor?.chain().focus()[name]().run();
  }

  function setCodeLanguage(language) {
    editor?.chain().focus().updateAttributes('codeBlock', { language: language || null }).run();
  }

  async function copyCodeBlock() {
    const block = editor?.state.selection.$from.parent;
    if (!block || block.type.name !== 'codeBlock') return;
    try {
      await navigator.clipboard.writeText(block.textContent);
      codeCopied = true;
      if (codeCopiedTimer) clearTimeout(codeCopiedTimer);
      codeCopiedTimer = setTimeout(() => { codeCopied = false; }, 1500);
    } catch (error) {
      console.error('Failed to copy the code block:', error);
    }
  }

  function resolveLocalPath(src) {
    const value = String(src ?? '').trim();
    if (!value) return '';
    return resolveMarkdownImagePath(notePath, value);
  }

  async function openLocalFile(appPath) {
    if (!appPath || !String(appPath).replace(/\\/g, '/').startsWith('notes/')) return;
    if (isE2eeAttachmentPath(appPath)) {
      const blobUrl = resolveImageSrc(appPath);
      if (!blobUrl) return;
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = plainAttachmentName(appPath.split('/').pop());
      link.click();
      return;
    }
    const url = attachmentRawUrl(appPath);
    if (url && typeof window !== 'undefined') window.open(url, '_blank', 'noopener,noreferrer');
  }

  function openExternal(href) {
    if (!isOpenableUrl(href)) return;
    window.open(href, '_blank', 'noopener,noreferrer');
  }

  function openWikiNote(note) {
    wikiBar.clear();
    dispatch('openNote', { path: note.path, name: note.name });
  }

  function createWikiNote(target) {
    wikiBar.clear();
    dispatch('createLinkedNote', { target, ...newNoteForWikiLink(target) });
  }

  function updateActive(ed) {
    active = {
      bold: ed.isActive('bold'), italic: ed.isActive('italic'), strike: ed.isActive('strike'), code: ed.isActive('code'),
      highlight: ed.isActive('highlight'), subscript: ed.isActive('subscript'), superscript: ed.isActive('superscript'),
      heading: ed.isActive('heading') ? ed.getAttributes('heading').level : 0,
      bullet: ed.isActive('bulletList'), ordered: ed.isActive('orderedList'), task: ed.isActive('taskList'),
      quote: ed.isActive('blockquote'), codeBlock: ed.isActive('codeBlock'),
      table: ed.isActive('table'), codeLanguage: ed.getAttributes('codeBlock')?.language || '',
    };
    canUndo = ed.can().undo(); canRedo = ed.can().redo();
  }

  function cmd(method, attrs) {
    return () => {
      if (!editor) return;
      // Opening a modal must not queue an editor focus: TipTap applies it on
      // the next tick and would pull the caret out of the URL field.
      if (method === 'attachFile') {
        slashMenu.close();
        wikiSuggestionsCtl.emptyList();
        pickAttachmentFile();
        return;
      }
      if (method === 'link' || method === 'image') {
        slashMenu.close();
        wikiSuggestionsCtl.emptyList();
        urlPromptCtl.open(method);
        return;
      }
      const c = editor.chain().focus();
      if (method === 'undo') c.undo().run();
      else if (method === 'redo') c.redo().run();
      else if (method === 'hr') c.setHorizontalRule().run();
      else if (method === 'table') c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
      else c[method](attrs).run();
    };
  }

  // Команды форматирования из родного меню «Формат»: те же, что и на панели над текстом.
  const FORMAT_COMMANDS = {
    bold: ['toggleBold'],
    italic: ['toggleItalic'],
    strikethrough: ['toggleStrike'],
    code: ['toggleCode'],
    'heading-1': ['toggleHeading', { level: 1 }],
    'heading-2': ['toggleHeading', { level: 2 }],
    'bullet-list': ['toggleBulletList'],
    'numbered-list': ['toggleOrderedList'],
    'task-list': ['toggleTaskList'],
  };

  export function runFormat(name) {
    const command = FORMAT_COMMANDS[name];
    if (!command) return;
    cmd(command[0], command[1])();
  }

  // «Выделить всё» из меню «Правка»: текст заметки, а не страница.
  export function selectAllText() {
    if (!editor) return;
    editor.chain().focus().selectAll().run();
  }

  // «Удалить» из меню «Правка»: удаляет выделенное в тексте. Нативная роль браузера в редакторе
  // ничего не удаляет, поэтому удаляем сами.
  export function deleteSelectionText() {
    if (!editor) return;
    editor.chain().focus().deleteSelection().run();
  }

  // Paste/drop mechanics live in lib/rich-editor-clipboard.js (tested there); these keep the editor's
  // own surface: the exported inserters other components call, and the capture handlers on the surface.
  export async function insertImageFile(file) {
    if (!attachmentsEnabled) return undefined;
    return insertImageFileInto(editor, file, onImageFile);
  }

  export function insertNoteLink(note, event = {}) {
    return insertNoteLinkAt(editor, note, event);
  }

  async function handlePaste(event) {
    await pasteIntoEditor(editor, event, {
      onImageFile: attachmentsEnabled ? onImageFile : null,
      onDocumentFile: attachmentsEnabled ? onDocumentFile : null,
    });
  }

  function handleDragOver(event) {
    const kind = dragKind(event.dataTransfer);
    if (!kind) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    isImageDragging = kind === 'file';
  }

  async function handleDrop(event) {
    await dropIntoEditor(editor, event, {
      onImageFile: attachmentsEnabled ? onImageFile : null,
      onDocumentFile: attachmentsEnabled ? onDocumentFile : null,
      setDragging: (value) => { isImageDragging = value; },
      // Only the shell knows where a dropped file lies; a browser has no such answer.
    });
  }

  function handleClick(event) {
    const highlight = event.target?.closest?.('.monos-comment-highlight[data-comment-id]');
    if (highlight) {
      dispatch('commentQuoteClick', { id: highlight.dataset.commentId });
      return;
    }
    const anyImage = event.target?.closest?.('img');
    if (!anyImage) {
      selectedImg = null;
      return;
    }
    const src = anyImage.getAttribute('src') || '';
    if (!editable) {
      const { images, index } = collectNoteImages(anyImage);
      if (images.length > 0) dispatch('openImage', { images, index });
      return;
    }
    if (editor && surfaceEl) {
      // The position of the clicked element, not of the first picture with the same address.
      const foundPos = imagePosAt(anyImage);
      const foundWidth = foundPos === null ? null : editor.state.doc.nodeAt(foundPos).attrs.width || null;
      if (foundPos !== null) {
        const sRect = surfaceEl.getBoundingClientRect();
        const iRect = anyImage.getBoundingClientRect();
        selectedImg = {
          pos: foundPos,
          el: anyImage,
          src,
          alt: anyImage.getAttribute('alt') || '',
          width: foundWidth,
          left: Math.max(8, Math.min(Math.max(8, sRect.width - 230), Math.round(iRect.left - sRect.left))),
          top: Math.max(8, Math.round(iRect.top - sRect.top + 8)),
        };
      }
    }
    // The picture remains note content without attachments, and tapping an image in read mode
    // must not open the attachment rename modal.
    if (!attachmentsEnabled) return;
    const image = event.target.closest('img[data-attachment-path]');
    if (!image) return;
    if (event.detail >= 2) {
      dispatch('imageClick', {
        path: image.dataset.attachmentPath,
        src,
        alt: image.getAttribute('alt') || '',
      });
    }
  }

  $: wikiSuggestionsOpen = wikiSuggestionRange && wikiSuggestions.length > 0;

  function wikiLinkContext() {
    if (!editor) return null;
    const { from } = editor.state.selection;
    const selectionHead = editor.state.selection.$from;
    const textBeforeCaret = selectionHead.parent.textBetween(0, selectionHead.parentOffset, '\n', '\n');
    return wikiLinkContextAt(textBeforeCaret, from);
  }

  // The fetch itself is latest-only (lib/rich-editor-suggestions.js): a superseded response
  // resolves null and leaves the state alone, exactly as the request-id guard did inline.
  const fetchWikiSuggestions = createLatestSuggestionFetcher(async (query) => {
    if (!linksResolve) return [];
    try {
      const data = await suggestNotesRequest(query.trim(), WIKI_SUGGESTION_LIMIT, notePath || '');
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  });

  async function updateWikiSuggestions() {
    if (!linksResolve) return;
    const context = wikiLinkContext();
    const began = wikiSuggestionsCtl.begin(context);
    if (!began) return;
    tick().then(placeWikiMenu);
    const suggestions = await fetchWikiSuggestions(context.query);
    wikiSuggestionsCtl.apply(suggestions, began);
  }

  function refreshWikiSuggestionsAfterDomUpdate() {
    tick().then(updateWikiSuggestions);
  }

  function selectWikiSuggestion(suggestion) {
    selectWikiSuggestionWith({
      suggestion,
      range: wikiSuggestionRange,
      doc: editor?.state.doc,
      hasEditor: Boolean(editor),
      replaceRange: (selection) => editor.chain().focus().deleteRange({ from: selection.from, to: selection.to }).insertContent(selection.text).run(),
      closeSuggestions: () => wikiSuggestionsCtl.close(),
    });
  }

  function deleteSlashTrigger() {
    if (!editor) return;
    const { from } = editor.state.selection;
    const previousChar = editor.state.doc.textBetween(Math.max(0, from - 1), from);
    if (previousChar === '/') {
      editor.commands.deleteRange({ from: from - 1, to: from });
    }
  }

  // The menu opens under the caret, where the slash was typed: its left edge is the slash's, and it
  // opens above the line when the editor has no room below it. It never leaves the editor surface.
  async function openSlashMenu() {
    // The '/' lands before this tick runs, so its position is one before the caret — the sequence
    // (lib/rich-editor-callbacks.js) recovers it, opens, refreshes the query, then settles on a tick.
    const from = editor?.state.selection.from ?? 0;
    await openSlashMenuSequence({
      caretFrom: from,
      charBeforeCaret: from > 0 ? editor.state.doc.textBetween(from - 1, from) : '',
      open: (trigger) => slashMenu.open(trigger),
      refreshQuery: updateSlashQuery,
      settle: async () => { await tick(); placeSlashMenu(); },
    });
  }

  // The measurements a placement needs; which anchor each menu hangs from and keeping the last
  // place on a failed measure live in lib/rich-editor-menu-placement.js.
  function menuGeometry(menuEl, fallbackWidth) {
    if (!editor || !surfaceEl) return null;
    return {
      surface: surfaceEl.getBoundingClientRect(),
      coordsAtPos: (pos) => editor.view.coordsAtPos(pos),
      caretFrom: editor.state.selection.from,
      menuWidth: menuWidthOf(menuEl?.offsetWidth, fallbackWidth),
      menuHeight: menuHeightOf(menuEl),
    };
  }

  function placeSlashMenu() {
    menuPlacement.placeSlash(menuGeometry(slashMenuEl, 256));
  }

  let wikiMenuEl;
  // Measured again once the list is drawn: its height decides whether it fits below the line.
  $: if (wikiSuggestionsOpen && wikiSuggestions) tick().then(placeWikiMenu);
  function placeWikiMenu() {
    // The list starts under the `[[` that opened it.
    menuPlacement.placeWiki(wikiSuggestionRange, menuGeometry(wikiMenuEl, 448));
  }

  function executeSlashCommand(command) {
    executeSlashCommandWith({
      command,
      menu: slashMenuAdapter,
      caretFrom: editor?.state.selection.from ?? 0,
      hasEditor: Boolean(editor),
      deleteRange: (from, to) => editor.commands.deleteRange({ from, to }),
      deleteSlashTrigger,
    });
  }

  function canOpenSlashAtCaret() {
    if (!editor || editor.isDestroyed) return false;
    const { $from } = editor.state.selection;
    const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');
    return isValidSlashTriggerContext(before);
  }

  function maybeOpenSlashFromInput() {
    if (!editor || editor.isDestroyed || !editable || slashMenuOpen || wikiSuggestionsOpen) return;
    if (editor.isActive?.('codeBlock')) return;
    const { $from } = editor.state.selection;
    const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');
    if (before.endsWith('/') && isValidSlashTriggerContext(before.slice(0, -1))) {
      void openSlashMenu();
    }
  }

  // Which open menu claims a key (wiki suggestions before the slash menu) is decided by the tested
  // classifier (lib/rich-editor-keys.js); this component only performs the action it names.
  function handleEditorKeydown(event) {
    const action = editorKeydownAction({
      key: event.key,
      wikiOpen: wikiSuggestionsOpen,
      slashOpen: slashMenuOpen,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      inCodeBlock: Boolean(editor?.isActive?.('codeBlock')),
      canOpenSlash: canOpenSlashAtCaret(),
    });
    if (action === 'open-slash') {
      // The slash is inserted after this keydown, so the menu is placed on the next tick, under the caret.
      window.setTimeout(openSlashMenu);
      return;
    }
    if (!action) return;
    event.preventDefault();
    if (action === 'close-wiki') wikiSuggestionsCtl.close();
    else if (action === 'wiki-step-down') wikiSuggestionsCtl.step(1);
    else if (action === 'wiki-step-up') wikiSuggestionsCtl.step(-1);
    else if (action === 'wiki-select') selectWikiSuggestion(wikiSuggestions[activeWikiSuggestionIndex]);
    else if (action === 'close-slash') slashMenu.close();
    else if (action === 'slash-step-down') slashMenu.step(1, filteredSlashCommands.length);
    else if (action === 'slash-step-up') slashMenu.step(-1, filteredSlashCommands.length);
    else if (action === 'slash-execute') {
      // The last characters may have landed before the menu opened (its tick): refresh the filter first,
      // or Enter executes the head of the unfiltered list.
      updateSlashQuery();
      executeSlashCommand(filteredSlashCommands[activeSlashIndex]);
    }
  }

  function handleEditorKeyup(event) {
    const action = editorKeyupAction({ key: event.key, slashOpen: slashMenuOpen });
    if (!action) return;
    // Keyup follows the character landing: re-read the filter query from the document here.
    updateSlashQuery();
    if (action !== 'slash-execute') return;
    event.preventDefault();
    executeSlashCommand(filteredSlashCommands[activeSlashIndex]);
  }

  export function getMarkdown() { return editor ? editorMarkdown(editor) : content; }

  /**
   * Scroll the editor to the `occurrence`-th heading (0-based) whose text
   * matches `headingText`. Used by the OutlinePanel for click-to-jump: a note
   * can repeat a heading, and the occurrence tells the repeats apart.
   * Returns true if found and scrolled, false otherwise.
   */
  export function scrollToHeadingText(headingText, occurrence = 0) {
    if (!editor || !headingText) return false;
    const headings = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'heading') headings.push({ text: node.textContent, pos });
    });
    const headingPos = findHeadingPos(headings, headingText, occurrence);
    const found = headingPos !== null;
    const targetPos = found ? headingPos + 1 : null;
    if (found && targetPos !== null) {
      try {
        // scrollIntoView: false — иначе focus() в следующем кадре вызовет
        // минимальную прокрутку к выделению и оборвёт плавную прокрутку ниже:
        // дальний заголовок оказывался у низа экрана, а не у верха.
        editor.commands.focus(null, { scrollIntoView: false });
        editor.commands.setTextSelection(targetPos);
        // Выделение само страницу не двигает. Ставим заголовок в начало поля
        // редактора, а не «как можно меньше»: минимальная прокрутка оставляла
        // его у верхнего края, иногда под самой шапкой заметки.
        const { node } = editor.view.domAtPos(targetPos);
        const element = node instanceof HTMLElement ? node : node?.parentElement;
        element?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
      } catch (_) {
        // ignore
      }
    }
    return found;
  }
  /** Put the caret at the start of the note, for a note that was just created. */
  export function focusStart() {
    editor?.commands.focus('start');
  }

  export function setMarkdown(md) {
    const nextContent = md || '';
    if (!editor) {
      contentSync.markApplied(nextContent);
      return;
    }
    applyEditorContent(nextContent);
    contentSync.markApplied(nextContent);
    updateActive(editor);
  }

  let pendingSeed = null;

  function applySeedNow(md, onDone) {
    const nextContent = md || '';
    if (!editor || !collab?.doc) return false;
    if (editor.state.doc.textContent.length === 0 && editor.state.doc.childCount <= 1 && nextContent.trim().length > 0) {
      const parsed = markdownToEditorContent(nextContent);
      collab.doc.transact(() => {
        editor.commands.setContent(parsed, { emitUpdate: false });
      }, 'seed');
    }
    contentSync.markApplied(nextContent);
    updateActive(editor);
    onDone?.();
    return true;
  }

  export function seedMarkdown(md, onDone = null, roomKey = null) {
    const expectedKey = roomKey || collab?.roomKey || null;
    if (!editor || !collab?.doc || mountedCollabKey !== collab.roomKey || (expectedKey && expectedKey !== collab.roomKey)) {
      pendingSeed = { roomKey: expectedKey, md: md || '', onDone };
      return false;
    }
    pendingSeed = null;
    return applySeedNow(md, onDone);
  }

  export function resetScroll() {
    if (editorEl) editorEl.scrollTop = 0;
  }

  export function scrollToTop() {
    const behavior = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
      ? 'auto'
      : 'smooth';
    editorEl?.scrollTo?.({ top: 0, behavior });
  }

  export function getSelectedText() {
    if (!editor || editor.isDestroyed) return '';
    const { from, to } = editor.state.selection;
    if (from === to) return '';
    return editor.state.doc.textBetween(from, to, ' ').trim();
  }

  export function getDictationContext() {
    if (!editor || editor.isDestroyed) return '';
    const { from } = editor.state.selection;
    const before = editor.state.doc.textBetween(0, from, ' ');
    return extractDictationContext(before, before.length);
  }

  let dictationSession = null;
  let applyingDictation = false;

  export function beginDictation() {
    if (!editor || editor.isDestroyed) return false;
    const { from, to, $from, $to } = editor.state.selection;
    const prevChar = $from.parentOffset > 0 ? editor.state.doc.textBetween(from - 1, from, '') : '';
    const nextChar = $to.parentOffset < $to.parent.content.size ? editor.state.doc.textBetween(to, to + 1, '') : '';
    dictationSession = {
      anchorFrom: from,
      currentTo: to,
      leadingSpace: prevChar && !/\s/.test(prevChar) ? ' ' : '',
      trailingSpace: nextChar && /^[\p{L}\p{N}]/u.test(nextChar) ? ' ' : '',
      originalSlice: editor.state.doc.slice(from, to),
      lastAppliedText: null,
    };
    editor.commands.focus();
    return true;
  }

  export function updateDictation(text, { addToHistory = false } = {}) {
    if (!editor || editor.isDestroyed || !dictationSession) return false;
    const clean = String(text ?? '').trim();
    if (!addToHistory && clean === dictationSession.lastAppliedText) return true;
    const prevSize = editor.state.doc.content.size;
    const rangeFrom = Math.max(1, Math.min(prevSize, dictationSession.anchorFrom));
    const rangeTo = Math.max(rangeFrom, Math.min(prevSize, dictationSession.currentTo));
    const tr = editor.state.tr;
    if (!clean) {
      if (rangeTo > rangeFrom) tr.delete(rangeFrom, rangeTo);
    } else {
      const paragraphs = clean.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
      if (paragraphs.length <= 1) {
        const out = `${dictationSession.leadingSpace}${paragraphs[0] || clean}${dictationSession.trailingSpace}`;
        tr.insertText(out, rangeFrom, rangeTo);
      } else {
        const nodes = paragraphs.map((p, idx) => {
          const piece = `${idx === 0 ? dictationSession.leadingSpace : ''}${p}${idx === paragraphs.length - 1 ? dictationSession.trailingSpace : ''}`;
          return editor.state.schema.nodes.paragraph.create(null, piece ? [editor.state.schema.text(piece)] : []);
        });
        const slice = new Slice(Fragment.from(nodes), 1, 1);
        tr.replaceRange(rangeFrom, rangeTo, slice);
      }
    }
    const newTo = Math.max(rangeFrom, rangeTo + (tr.doc.content.size - prevSize));
    const clampedSel = Math.max(1, Math.min(tr.doc.content.size, newTo));
    tr.setSelection(TextSelection.near(tr.doc.resolve(clampedSel)));
    tr.scrollIntoView();
    if (!collab && !addToHistory) tr.setMeta('addToHistory', false);
    applyingDictation = true;
    try {
      editor.view.dispatch(tr);
    } finally {
      applyingDictation = false;
    }
    dictationSession.currentTo = newTo;
    dictationSession.lastAppliedText = clean;
    return true;
  }

  export function commitDictation(finalText) {
    if (dictationSession) {
      const textToCommit = typeof finalText === 'string' ? finalText : (dictationSession.lastAppliedText || '');
      if (!collab && editor && !editor.isDestroyed) {
        const prevSize = editor.state.doc.content.size;
        const rangeFrom = Math.max(1, Math.min(prevSize, dictationSession.anchorFrom));
        const rangeTo = Math.max(rangeFrom, Math.min(prevSize, dictationSession.currentTo));
        if (rangeTo !== rangeFrom || dictationSession.originalSlice.size > 0) {
          const revertTr = editor.state.tr;
          revertTr.replaceRange(rangeFrom, rangeTo, dictationSession.originalSlice);
          revertTr.setMeta('addToHistory', false);
          applyingDictation = true;
          try {
            editor.view.dispatch(revertTr);
          } finally {
            applyingDictation = false;
          }
          dictationSession.currentTo = rangeFrom + dictationSession.originalSlice.size;
        }
        dictationSession.lastAppliedText = null;
        if (String(textToCommit).trim()) {
          updateDictation(textToCommit, { addToHistory: true });
        }
      } else if (typeof finalText === 'string') {
        updateDictation(finalText, { addToHistory: true });
      }
      dictationSession = null;
      flushMarkdown();
      return true;
    }
    return insertText(finalText);
  }

  export function cancelDictation() {
    if (!dictationSession || !editor || editor.isDestroyed) {
      dictationSession = null;
      return false;
    }
    const maxPos = editor.state.doc.content.size;
    const rangeFrom = Math.max(1, Math.min(maxPos, dictationSession.anchorFrom));
    const rangeTo = Math.max(rangeFrom, Math.min(maxPos, dictationSession.currentTo));
    const tr = editor.state.tr;
    tr.replaceRange(rangeFrom, rangeTo, dictationSession.originalSlice);
    const restorePos = Math.max(1, Math.min(tr.doc.content.size, rangeFrom + dictationSession.originalSlice.size));
    tr.setSelection(TextSelection.near(tr.doc.resolve(restorePos)));
    if (!collab) tr.setMeta('addToHistory', false);
    applyingDictation = true;
    try {
      editor.view.dispatch(tr);
    } finally {
      applyingDictation = false;
    }
    dictationSession = null;
    flushMarkdown();
    return true;
  }

  export function insertText(text) {
    const clean = String(text ?? '').trim();
    if (!clean || !editor || editor.isDestroyed) return false;
    const { from } = editor.state.selection;
    const prevChar = from > 1 ? editor.state.doc.textBetween(Math.max(0, from - 1), from, '') : '';
    const prefix = prevChar && !/\s/.test(prevChar) ? ' ' : '';
    const paragraphs = clean.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    if (paragraphs.length === 0) return false;
    const chain = editor.chain().focus();
    if (paragraphs.length === 1) {
      chain.insertContent(`${prefix}${paragraphs[0]}`).run();
    } else {
      chain.insertContent(`${prefix}${paragraphs[0]}`);
      for (let i = 1; i < paragraphs.length; i += 1) {
        chain.insertContent({ type: 'paragraph', content: [{ type: 'text', text: paragraphs[i] }] });
      }
      chain.run();
    }
    flushMarkdown();
    return true;
  }

  let mountedCollabKey = null;
  $: if (editor) {
    const nextKey = collab?.roomKey || null;
    if (nextKey !== mountedCollabKey) {
      dictationSession = null;
      mountedCollabKey = nextKey;
      editor.destroy();
      editor = null;
      createEditor();
    }
  }

  $: if (editor && !collab) {
    const nextContent = content || '';
    if (nextContent !== contentSync.lastAppliedContent) {
      // Разметка, которую мы сами отдали родителю мигновением назад, — это не
      // внешнее изменение. Её не нужно ни сериализовать заново, ни применять
      // обратно через setContent: это лишняя полная сериализация и лишняя
      // пересборка документа на каждое нажатие.
      if (shouldApplyExternal({
        nextContent,
        lastAppliedContent: contentSync.lastAppliedContent,
        lastEmittedMarkdown: contentSync.lastEmittedMarkdown,
        currentMarkdown: editorMarkdown(editor),
      })) {
        applyEditorContent(nextContent);
        updateActive(editor);
      }
      contentSync.markApplied(nextContent);
    }
  }

  // The embed error words follow the interface language; the extras module keeps them in the
  // language it was handed last, which is also the language already-open embeds redraw in.
  $: setEmbedText({
    missing: $localizedText.richEditor.embedMissing,
    cycle: $localizedText.richEditor.embedCycle,
    depth: $localizedText.richEditor.embedDepth,
    limit: $localizedText.richEditor.embedLimit,
    empty: $localizedText.richEditor.embedEmptyLink,
    error: $localizedText.richEditor.embedFailed,
    fallback: $localizedText.richEditor.embedFallback,
    emptyNote: $localizedText.richEditor.embedEmptyNote,
    ambiguous: $localizedText.richEditor.embedAmbiguous,
  });

  onMount(() => {
    // Mount synchronously when the host element is already bound so the editor body renders on frame 0.
    let destroyed = false;
    mountedCollabKey = collab?.roomKey || null;
    if (editorEl) {
      createEditor();
    } else {
      tick().then(() => { if (!destroyed) createEditor(); });
    }
    return () => {
      destroyed = true;
      dictationSession = null;
      if (codeCopiedTimer) clearTimeout(codeCopiedTimer);
      editor?.destroy();
    };
  });
  $: promptCopy = pendingUrl ? urlPromptCopy(pendingUrl.kind, $localizedText.richEditor) : null;

  function applyUrlPrompt(url) {
    const kind = urlPromptCtl.take();
    applyUrlPromptTo(editor, kind, url);
  }
</script>

{#if pendingUrl}
  <UrlPromptModal
    title={promptCopy.title}
    label={promptCopy.label}
    placeholder="https://"
    submitLabel={$localizedText.richEditor.insertButton}
    on:submit={(e) => applyUrlPrompt(e.detail)}
    on:cancel={() => urlPromptCtl.cancel()}
  />
{/if}

<svelte:window on:keydown={(e) => { if (e.key === 'Escape' && bubbleVisible) bubbleVisible = false; }} on:resize={() => { if (slashMenuOpen) placeSlashMenu(); if (wikiSuggestionsOpen) placeWikiMenu(); if (bubbleVisible) updateBubbleBar(); if (wikiLinkHere) updateWikiLinkHere(); }} />
<div class="flex flex-col flex-1 min-h-0">
  <!-- Поиск по тексту заметки: поле, счётчик совпадений и шаги по ним. -->
  {#if findOpen}
    <FindInNotePanel
      bind:value={findTerm}
      bind:replaceValue={replaceValue}
      bind:inputEl={findInput}
      {editable}
      {replaceOpen}
      caseSensitive={findCaseSensitive}
      label={findLabel}
      on:termchange={(event) => applyFindTerm(event.detail)}
      on:replacechange={(event) => { replaceValue = event.detail; }}
      on:togglereplace={() => { replaceOpen = !replaceOpen; }}
      on:togglecase={() => { findCaseSensitive = !findCaseSensitive; applyFindTerm($findCtl.term); }}
      on:replace={applyReplaceCurrent}
      on:replaceall={applyReplaceAll}
      on:step={(event) => stepFind(event.detail.backwards)}
      on:close={() => { replaceOpen = false; closeFind({ focus: true }); }}
    />
  {/if}
  <!-- Toolbar: one scrolling row on a phone, the everyday buttons plus "More tools" on a desktop -->
  {#if !focus && showToolbar}
    <EditorToolbar
      {active}
      {canUndo}
      {canRedo}
      focused={editorFocused}
      codeCopied={codeCopied}
      run={(method, attrs) => cmd(method, attrs)()}
      tableCommand={tableCommand}
      setLanguage={setCodeLanguage}
      copyCode={copyCodeBlock}
    />
  {/if}

  <!-- Editor -->
  <div
    bind:this={surfaceEl}
    class="relative flex flex-col flex-1 min-h-0 overflow-hidden"
    data-testid="rich-editor-surface"
  >
  {#if bubbleVisible && ((bubbleToolbar && editable) || commentSelectionEnabled)}
    <div in:pop={{ side: 'top' }} out:pop={{ side: 'top' }}
      bind:this={bubbleEl}
      role="toolbar"
      aria-label={$locale === 'ru' ? 'Форматирование выделения' : 'Selection formatting'}
      data-testid="selection-bubble-bar"
      class="absolute z-30 flex max-w-[calc(100%-1rem)] overflow-x-auto items-center gap-0.5 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-1 shadow-lg"
      style={`left: ${bubblePos.left}px; top: ${bubblePos.top}px;`}
    >
      {#if bubbleToolbar && editable}
        {#each bubbleFormatActions as item (item.testid)}
          <button
            type="button"
            data-testid={item.testid}
            aria-label={item.label}
            title={item.label}
            aria-pressed={item.pressed}
            on:mousedown|preventDefault
            on:click={item.run}
            class="inline-flex h-7 w-7 max-sm:h-9 max-sm:w-9 shrink-0 items-center justify-center rounded-ui transition {item.pressed ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'}"
          >
            <svelte:component this={item.icon} size="14" strokeWidth="1.7" aria-hidden="true" />
          </button>
        {/each}
      {/if}
      {#if bubbleToolbar && editable && commentSelectionEnabled}
        <span class="mx-0.5 h-4 w-px bg-[var(--border-subtle)]" aria-hidden="true"></span>
      {/if}
      {#if commentSelectionEnabled}
        <button
          type="button"
          data-testid="bubble-comment"
          aria-label={$locale === 'ru' ? 'Комментировать' : 'Comment'}
          title={$locale === 'ru' ? 'Комментировать' : 'Comment'}
          on:mousedown|preventDefault
          on:click={commentFromBubble}
          class="inline-flex h-7 max-sm:h-9 max-sm:w-9 max-sm:justify-center max-sm:px-0 shrink-0 items-center gap-1 rounded-ui px-2 text-xs font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
        >
          <MessageSquare size="14" strokeWidth="1.7" aria-hidden="true" />
          <span class="max-sm:hidden">{$locale === 'ru' ? 'Комментировать' : 'Comment'}</span>
        </button>
      {/if}
    </div>
  {/if}
  {#if wikiLinkHere && !wikiSuggestionsOpen && !slashMenuOpen && ['found', 'missing', 'ambiguous', 'external'].includes(wikiLinkHere.status.kind)}
    <WikiLinkBar
      link={wikiLinkHere}
      position={wikiBarPosition}
      bind:el={wikiBarEl}
      on:open={(event) => openWikiNote(event.detail)}
      on:create={(event) => createWikiNote(event.detail)}
      on:external={(event) => openExternal(event.detail)}
    />
  {/if}
  {#if slashMenuOpen}
    <SlashMenu
      commands={filteredSlashCommands}
      activeIndex={activeSlashIndex}
      position={slashMenuPosition}
      bind:el={slashMenuEl}
      on:hover={(event) => { slashMenu.setActiveIndex(event.detail); }}
      on:pick={(event) => executeSlashCommand(event.detail)}
    />
  {/if}
  <div bind:this={editorEl}
    role="textbox"
    aria-multiline="true"
    tabindex="-1"
    data-testid="rich-editor-input"
    on:scroll={(event) => { if (selectedImg) selectedImg = null; if (slashMenuOpen) placeSlashMenu(); if (wikiSuggestionsOpen) placeWikiMenu(); if (bubbleVisible) updateBubbleBar(); if (wikiLinkHere) updateWikiLinkHere(); dispatch('scrolled', { top: event.currentTarget.scrollTop, room: event.currentTarget.scrollHeight - event.currentTarget.clientHeight }); }}
    on:keydown|capture={handleEditorKeydown}
    on:keyup|capture={(event) => { handleEditorKeyup(event); if (wikiSuggestionsOpen && shouldRefreshWikiSuggestions(wikiSuggestionsOpen, event.key)) refreshWikiSuggestionsAfterDomUpdate(); }}
    on:input|capture={() => { maybeOpenSlashFromInput(); refreshWikiSuggestionsAfterDomUpdate(); }}
    on:paste|capture={handlePaste}
    on:dragover|capture={handleDragOver}
    on:dragleave={() => isImageDragging = false}
    on:drop|capture={handleDrop}
    on:click={(event) => { handleClick(event); if (wikiSuggestionsOpen) refreshWikiSuggestionsAfterDomUpdate(); }}
    class="min-h-0 h-full flex-1 overflow-y-auto overscroll-contain px-4 lg:px-12 pt-4 pb-4 max-sm:pb-16 lg:py-8 {editable ? 'cursor-text' : 'cursor-default'} touch-pan-y [&_.ProseMirror>:first-child]:mt-0
      {isImageDragging ? 'ring-1 ring-inset ring-[color-mix(in_srgb,var(--text-secondary)_35%,transparent)]' : ''}
      [&_.ProseMirror]:outline-none [&_.ProseMirror]:min-h-full [&_.ProseMirror]:max-w-[var(--content-width,56rem)] [&_.ProseMirror]:mx-auto [&_.ProseMirror_p]:my-2
      [&_.ProseMirror]:[line-height:var(--line-height,1.625)] [&_.ProseMirror]:[font-size:var(--editor-font-size,16px)]
      [&_.ProseMirror_h1]:font-bold [&_.ProseMirror_h1]:my-4
      [&_.ProseMirror_h2]:font-bold [&_.ProseMirror_h2]:my-3
      [&_.ProseMirror_h3]:font-bold [&_.ProseMirror_h3]:my-2
      [&_.ProseMirror_h4]:font-bold [&_.ProseMirror_h4]:my-1.5
      [&_.ProseMirror_h5]:font-bold [&_.ProseMirror_h5]:my-1.5
      [&_.ProseMirror_h6]:font-bold [&_.ProseMirror_h6]:my-1.5 [&_.ProseMirror_h6]:text-[var(--text-secondary)]
      [&_.ProseMirror_ul]:list-disc [&_.ProseMirror_ul]:ml-6 [&_.ProseMirror_ol]:list-decimal [&_.ProseMirror_ol]:ml-6
      [&_.ProseMirror_ul[data-type='taskList']]:list-none [&_.ProseMirror_ul[data-type='taskList']]:ml-0
      [&_label]:flex [&_label]:mt-0.5
      [&_.ProseMirror_blockquote:not(.callout)]:border-l-2 [&_.ProseMirror_blockquote:not(.callout)]:border-[var(--text-primary)] [&_.ProseMirror_blockquote:not(.callout)]:pl-4 [&_.ProseMirror_blockquote:not(.callout)]:italic [&_.ProseMirror_blockquote:not(.callout)]:my-4
      [&_.ProseMirror_code]:bg-[var(--bg-secondary)] [&_.ProseMirror_code]:border [&_.ProseMirror_code]:border-[color-mix(in_srgb,var(--border-subtle)_75%,transparent)] [&_.ProseMirror_code]:px-1.5 [&_.ProseMirror_code]:py-0.5 [&_.ProseMirror_code]:rounded-ui [&_.ProseMirror_code]:text-sm
      [&_.ProseMirror_pre]:bg-[var(--bg-secondary)] [&_.ProseMirror_pre]:p-4 [&_.ProseMirror_pre]:rounded-ui [&_.ProseMirror_pre]:my-4 [&_.ProseMirror_pre]:overflow-x-auto
      [&_.ProseMirror_pre_code]:bg-transparent [&_.ProseMirror_pre_code]:border-0 [&_.ProseMirror_pre_code]:p-0 [&_.ProseMirror_pre_code]:rounded-none [&_.ProseMirror_pre_code]:text-[length:var(--editor-font-size,16px)]
      [&_.ProseMirror_pre_code[class^='language-']]:text-left
      [&_.ProseMirror_hr]:border-[var(--border-subtle)] [&_.ProseMirror_hr]:my-6
      [&_.ProseMirror_a]:underline [&_.ProseMirror_s]:line-through
      [&_.ProseMirror_table]:w-full [&_.ProseMirror_table]:my-4
      [&_.ProseMirror_th]:px-3 [&_.ProseMirror_th]:py-2 [&_.ProseMirror_th]:text-left [&_.ProseMirror_th]:font-semibold [&_.ProseMirror_th]:bg-[var(--bg-secondary)]
      [&_.ProseMirror_td]:px-3 [&_.ProseMirror_td]:py-2"
  ></div>
  {#if selectedImg && editable}
    <div in:pop out:pop
      data-testid="image-resize-pill"
      role="toolbar"
      aria-label={$locale === 'ru' ? 'Размер изображения' : 'Image size'}
      class="absolute z-30 flex items-center gap-0.5 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-0.5 text-xs shadow-md"
      style={`left: ${selectedImg.left}px; top: ${selectedImg.top}px;`}
    >
      {#each ['25%', '50%', '75%', '100%'] as size (size)}
        <button
          type="button"
          class="rounded-ui px-1.5 py-0.5 transition {selectedImg.width === size ? 'ui-selected font-semibold text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]'}"
          on:mousedown|preventDefault
          on:click={() => applyImageWidth(size === '100%' ? null : size)}
        >{size}</button>
      {/each}
      <button
        type="button"
        class="rounded-ui px-1.5 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]"
        on:mousedown|preventDefault
        on:click={() => {
          const { images, index } = collectNoteImages(selectedImg.el || selectedImg.src);
          selectedImg = null;
          if (images.length > 0) dispatch('openImage', { images, index });
        }}
      >{$locale === 'ru' ? 'Открыть' : 'View'}</button>
    </div>
  {/if}
  <input
    bind:this={fileInputEl}
    type="file"
    multiple
    accept="image/*,application/pdf,*/*"
    class="hidden"
    tabindex="-1"
    aria-hidden="true"
    on:change={handlePickedFiles}
  />
  {#if wikiSuggestionsOpen}
    <WikiSuggestionsMenu
      suggestions={wikiSuggestions}
      activeIndex={activeWikiSuggestionIndex}
      position={wikiMenuPosition}
      bind:el={wikiMenuEl}
      on:hover={(event) => { wikiSuggestionsCtl.setActiveIndex(event.detail); }}
      on:pick={(event) => selectWikiSuggestion(event.detail)}
    />
  {/if}
  </div>
</div>

<style>
  :global(.ProseMirror p.is-editor-empty:first-child::before) { content: attr(data-placeholder); float: left; pointer-events: none; height: 0; color: var(--text-secondary); opacity: 0.3; }
  /* A table is one rectangle with the one radius: the outer frame carries the corner, the cells draw only the lines between them.
     A collapsed border cannot take a corner, so the table keeps its borders separate with no spacing. */
  :global(.ProseMirror table) { border-collapse: separate; border-spacing: 0; border: 1px solid var(--border-subtle); border-radius: var(--radius); overflow: hidden; }
  :global(.ProseMirror th), :global(.ProseMirror td) { border-right: 1px solid var(--border-subtle); border-bottom: 1px solid var(--border-subtle); }
  :global(.ProseMirror tr > :last-child) { border-right: 0; }
  /* A cell holds a paragraph; its block margins would make every row twice as tall as its text. */
  :global(.ProseMirror td > p), :global(.ProseMirror th > p) { margin: 0; }
  :global(.ProseMirror table > :last-child > tr:last-child > *) { border-bottom: 0; }
  /* A wiki link reads as a link; one that leads nowhere is drawn dashed and quieter, like a draft. */
  /* A link to another note reads as a link: the faint hairline vanished next to the text, and "See also Welcome"
     then looked like a sentence about a word rather than a door. The brackets are hidden, so the line is what
     says a note is behind the name. */
  :global(.ProseMirror .wiki-link) { color: var(--ui-accent-text); text-decoration: underline; text-decoration-color: color-mix(in srgb, var(--ui-accent) 65%, transparent); text-underline-offset: 3px; text-decoration-thickness: 1.5px; border-radius: var(--radius); transition: background-color var(--ui-duration-fast) var(--ui-ease-out); }
  :global(.ProseMirror .wiki-link:hover) { background: color-mix(in srgb, var(--ui-accent) 12%, transparent); }
  :global(.ProseMirror .external-link) { text-decoration: underline; text-decoration-color: color-mix(in srgb, var(--text-primary) 40%, transparent); text-underline-offset: 3px; text-decoration-thickness: 1px; }
  /* A path in the text: dotted, because a file on this computer is neither a note nor a web page, and
     Ctrl/⌘+click opens it — the same gesture as the two kinds of link beside it. */
  :global(.ProseMirror .local-file-link) { text-decoration: underline; text-decoration-style: dotted; text-decoration-color: color-mix(in srgb, var(--text-primary) 45%, transparent); text-underline-offset: 3px; cursor: pointer; }
  :global(.ProseMirror .wiki-link-bracket) { font-size: 0; }
  :global(.ProseMirror .wiki-link-missing) { color: var(--text-secondary); text-decoration-style: dashed; text-decoration-color: color-mix(in srgb, var(--text-secondary) 55%, transparent); }
  :global(.ProseMirror .wiki-link-ambiguous) { text-decoration-style: double; }
  :global(.ProseMirror[contenteditable="false"] a),
  :global(.ProseMirror[contenteditable="false"] .wiki-link),
  :global(.ProseMirror[contenteditable="false"] .external-link) { cursor: pointer; }
  /* flow-root keeps the paragraphs' margins inside the editor: a collapsed margin would stick out past min-height and show a scrollbar on a short note. */
  :global(.ProseMirror) { --editor-caret: color-mix(in srgb, var(--text-primary) 82%, var(--yellow) 18%); display: flow-root; min-height: 100%; outline: none; caret-color: var(--editor-caret); }
  :global(.ProseMirror ::selection) { background: color-mix(in srgb, var(--editor-caret) 18%, transparent); color: var(--text-primary); }
  /* Highlight (==text==): the palette's warning tint under the text, and the text pushed a little toward black (light)
     or white (dark) so that the tint never costs it its 4.5:1. A test measures all twelve palette and mode pairs. */
  :global(.ProseMirror mark) { background: color-mix(in srgb, var(--yellow) 20%, transparent); color: color-mix(in srgb, var(--text-primary) 70%, black); border-radius: var(--radius); padding: 0 0.1em; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
  :global(:root[data-mode='dark'] .ProseMirror mark) { color: color-mix(in srgb, var(--text-primary) 70%, white); }
  :global(.ProseMirror sub), :global(.ProseMirror sup) { line-height: 0; }
  /* A footnote: the reference is a small raised label, the definition a smaller paragraph that carries its label in front. */
  :global(.ProseMirror .footnote-ref) { font-size: 0.75em; color: var(--text-secondary); padding: 0 0.1em; user-select: none; }
  :global(.ProseMirror .footnote-ref.ProseMirror-selectednode) { background: color-mix(in srgb, var(--text-primary) 12%, transparent); border-radius: var(--radius); }
  :global(.ProseMirror .footnote-def) { font-size: 0.875em; color: var(--text-secondary); margin: var(--ui-space-tight) 0; }
  :global(.ProseMirror .footnote-def::before) { content: attr(data-footnote-def); font-size: 0.8em; vertical-align: super; line-height: 0; margin-right: 0.35em; }
  /* Совпадения поиска по заметке: тем же жёлтым, что и в справке. */
  :global(.ProseMirror-search-match) { background: color-mix(in srgb, var(--yellow) 35%, transparent); }
  :global(.ProseMirror-active-search-match) { background: color-mix(in srgb, var(--yellow) 60%, transparent); }
  :global(.ProseMirror hr) { border: none; border-top: 1px solid var(--border-subtle); margin: var(--ui-space-roomy) 0; }
  :global(.ProseMirror ul[data-type='taskList'] > li[data-checked]) {
    /* TipTap puts data-type on the <ul> and only data-checked on the <li>;
       without this the checkbox and the text stack on separate lines. */
    display: flex;
    align-items: flex-start;
    gap: var(--ui-space-snug);
  }
  :global(.ProseMirror ul[data-type='taskList'] > li[data-checked] > label) { display: flex; align-items: flex-start; gap: var(--ui-space-snug); }
  :global(.ProseMirror ul[data-type='taskList'] > li[data-checked] > div) { flex: 1 1 auto; min-width: 0; }
  :global(.ProseMirror ul[data-type='taskList'] > li[data-checked] > div > p:first-child) { margin-top: 0; }
  :global(.ProseMirror ul[data-type='taskList'] > li[data-checked] input[type='checkbox']) {
    appearance: none;
    -webkit-appearance: none;
    position: relative;
    flex: 0 0 auto;
    width: 1rem;
    height: 1rem;
    margin: 0.18rem 0 0;
    border: 1px solid color-mix(in srgb, var(--text-secondary) 45%, var(--border-subtle));
    border-radius: var(--radius);
    background: var(--note-page-panel, var(--bg-primary));
    cursor: pointer;
    transition: background var(--ui-duration-fast) var(--ui-ease-out), border-color var(--ui-duration-fast) var(--ui-ease-out), box-shadow var(--ui-duration-fast) var(--ui-ease-out);
  }
  :global(.ProseMirror ul[data-type='taskList'] > li[data-checked] input[type='checkbox']:hover) {
    border-color: var(--note-accent, var(--monos-cta));
  }
  :global(.ProseMirror ul[data-type='taskList'] > li[data-checked] input[type='checkbox']:focus-visible) {
    outline: none;
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--note-accent, var(--monos-cta)) 22%, transparent);
  }
  :global(.ProseMirror ul[data-type='taskList'] > li[data-checked] input[type='checkbox']:checked) {
    border-color: var(--note-accent, var(--monos-cta));
    background: var(--note-accent, var(--monos-cta));
  }
  :global(.ProseMirror ul[data-type='taskList'] > li[data-checked] input[type='checkbox']:checked::after) {
    content: '';
    position: absolute;
    left: 0.31rem;
    top: 0.12rem;
    width: 0.28rem;
    height: 0.55rem;
    border: solid var(--monos-cta-ink);
    border-width: 0 0.12rem 0.12rem 0;
    transform: rotate(45deg);
  }
  :global(.ProseMirror ul[data-type='taskList'] > li[data-checked][data-checked='true'] > div) {
    color: var(--text-secondary);
  }
  :global(.ProseMirror .math-block) {
    display: flex;
    justify-content: center;
    margin: var(--ui-space-comfortable) 0;
    padding: var(--ui-space-snug) 0;
    overflow-x: auto;
  }
  :global(.ProseMirror .math-block .katex-display) { margin: 0; }
  :global(.ProseMirror) { font-family: var(--font-family); }
  :global(.ProseMirror h1),
  :global(.ProseMirror h2),
  :global(.ProseMirror h3),
  :global(.ProseMirror h4),
  :global(.ProseMirror h5),
  :global(.ProseMirror h6) { font-family: var(--font-note-heading, var(--font-heading)); }
  :global(.ProseMirror code),
  :global(.ProseMirror pre) { font-family: var(--font-mono); }
  :global(.ProseMirror .math-error) {
    color: var(--red-text);
    font-family: var(--font-mono, monospace);
    white-space: pre-wrap;
  }
  :global(.ProseMirror .mermaid-block) {
    margin: var(--ui-space-comfortable) 0;
    padding: var(--ui-space-base);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius);
    background: var(--note-page-panel, var(--bg-primary));
    overflow-x: auto;
  }
  :global(.ProseMirror .mermaid-block svg) { max-width: 100%; height: auto; }
  :global(.ProseMirror .mermaid-block .mermaid-source) {
    margin: 0;
    font-family: var(--font-mono, monospace);
    font-size: 0.85em;
    color: var(--text-secondary);
    white-space: pre;
  }
  :global(.ProseMirror .editor-image-frame) { display: inline-flex; max-width: 100%; flex-direction: column; align-items: center; gap: var(--ui-space-field); margin: var(--ui-space-comfortable) 0; vertical-align: top; }
  :global(.ProseMirror img.editor-image) { max-width: 100%; height: auto; border-radius: var(--radius); border: 1px solid var(--border-subtle); background: var(--bg-secondary); }
  :global(.ProseMirror .editor-image-caption) { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-secondary); font-size: 0.72em; line-height: 1.35; }
  :global(.ProseMirror .tableWrapper) { overflow-x: auto; -webkit-overflow-scrolling: touch; max-width: 100%; margin: var(--ui-space-comfortable) 0; }
  @media (max-width: 639px) {
    :global(.ProseMirror table) { display: block; overflow-x: auto; -webkit-overflow-scrolling: touch; max-width: 100%; width: max-content; min-width: 100%; }
    :global(.ProseMirror ul[data-type='taskList'] > li[data-checked] input[type='checkbox']) { width: 1.25rem; height: 1.25rem; margin: 0.1rem 0 0; }
    :global(.ProseMirror ul[data-type='taskList'] > li[data-checked] input[type='checkbox']::before) { content: ''; position: absolute; inset: -0.625rem; }
    :global(.ProseMirror ul[data-type='taskList'] > li[data-checked] input[type='checkbox']:checked::after) { left: 0.4rem; top: 0.15rem; width: 0.34rem; height: 0.68rem; }
  }
</style>
