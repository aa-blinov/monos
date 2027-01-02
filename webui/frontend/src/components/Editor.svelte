<script>
  import { onDestroy, onMount, createEventDispatcher, tick } from 'svelte';
  import { get } from 'svelte/store';
  import { sidebarOpen, setSidebarOpen } from '../lib/sidebar.js';
  import EditorHeader from './EditorHeader.svelte';
  import PageLoader from './PageLoader.svelte';
  import RichEditor from './RichEditor.svelte';
  import OutlinePanel from './OutlinePanel.svelte';
  import { fade, pop, scrollBehavior, TOAST } from '../lib/motion.js';
  import DuePanel from './DuePanel.svelte';
  import NoteFooter from './NoteFooter.svelte';
  import { createPropertyPanelController } from '../lib/property-panels.js';
  import { buildFooterMenuItems, runFooterMenuPick, saveLineIsError, saveLineText } from '../lib/editor-footer-menu.js';
  import { createSaveLifecycleController } from '../lib/editor-save-lifecycle.js';
  import { createSaveWriter } from '../lib/editor-save-writer.js';
  import { createLoadLifecycle, createMetadataSaver, createReloadAfterPull, conflictStateFrom } from '../lib/editor-load-lifecycle.js';
  import NoteTagsPanel from './NoteTagsPanel.svelte';
  import CategoryPanel from './CategoryPanel.svelte';
  import ColorPanel from './ColorPanel.svelte';
  import PropertiesPanel from './PropertiesPanel.svelte';
  import ExportPanel from './ExportPanel.svelte';
  import VoiceRecorderButton from './VoiceRecorderButton.svelte';
  import DictationBar from './DictationBar.svelte';
  import ImageLightbox from './ImageLightbox.svelte';
  import { nextDictationLang, resolveEditorShortcut } from '../lib/keyboard-shortcuts.js';
  import { asrState, isTinyAsrSupported, tinyAsr } from '../lib/tinyasr.js';
  import {
    applyInlineDictation,
    createInlineDictationRange,
    extractDictationContext,
    revertInlineDictation,
  } from '../lib/tinyasr-transcript.js';
  import { createCollabSession } from '../lib/cloud/collab.js';
  import { consumeCommentsQueryFlag, createCommentPreloader, flushAndDestroyCollab } from '../lib/cloud/collab-comments-controller.js';
  import { cloudSession } from '../lib/cloud/session.js';
  import {
    createE2eeAttachmentResolver,
    encryptE2eeAttachment,
    getActiveE2eePassphrase,
    isE2eeAttachmentPath,
  } from '../lib/cloud/e2ee.js';
  import PromptModal from './PromptModal.svelte';
  import { Button, FieldControl, IconButton, Menu as DropdownMenu } from '@monos/ui';
  import { editorState, editorAction, noteSaveSignal, activeTheme, outlineHidden, outlineWidth, focusNoteBody, propertiesChanged, updateMenuState, quietMode, editorViewCommand } from '../stores.js';
  import { noteMode } from '../lib/note-mode.js';
  import { getNoteColorOptions } from '../lib/note-colors.js';
  import { announceNoteContentChanged, announceNoteLinksUpdated, FLUSH_OPEN_NOTE_EVENT, NOTE_LINKS_UPDATED_EVENT, NOTES_PULLED_EVENT } from '../lib/note-refresh.js';
  import { markPinned, pinEvents } from '../lib/sidebar-pinned.js';

  import { agentCommand, loadAgentCommand } from '../lib/agents.js';

  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { capabilityRequired, portablePathOf } from '../lib/vault/contract.js';
  import { copyPathCandidates, isNoteChangedError, isNoteExistsError } from '../lib/vault/conflict.js';

  import { layoutLocalGraph } from '../lib/local-graph.js';
  import { dueLabel, dueStatus, parseFrontmatter, parseNoteExtras, replaceFrontmatterBody, setFrontmatterKey, splitFrontmatter } from '../lib/frontmatter.js';
  import { dailyDateFromPath, dailyNotePathFor, shiftIsoDay } from '../lib/calendar-model.js';
  import { cleanupDictationText } from '../lib/dictation-cleanup.js';
  import { ChevronLeft, ChevronRight, Sparkles } from 'lucide-svelte';
  import { parseDueInput, formatDueInput } from '../lib/due-input.js';
  import { fileNameProblem } from '../lib/file-name.js';
  import { extractOutline } from '../lib/outline.js';
  import { hasRawHtml } from '../lib/raw-html.js';
  import { relatedRows } from '../lib/related-notes.js';
  import { notifyDue } from '../lib/reminders.js';
  import { downloadFile, exportFileName, fetchExportBundle, fetchNoteHtml, markdownToPlainText } from '../lib/note-export.js';
  import { openPrintView } from '../lib/print.js';
  import {
    deleteFileRequest,
    linkMentionRequest,
    loadBacklinksRequest,
    loadCategoriesRequest,
    loadFileContent,
    loadFileInfo,
    loadNeighborsRequest,
    loadUnlinkedMentionsRequest,
    renameAttachment,
    resolveWikiLink,
    saveFileContent,
    saveFileContentOnLeave,
    saveFileMetadata,
    setItemColorRequest,
    uploadAttachment,
  } from '../lib/editor-api.js';
  import { isFavoriteProperties, setFavoriteRequest } from '../lib/favorites.js';
  import { replaceTabs, tabsToSpaces } from '../lib/tabs.js';
  import { flushOpenNote } from '../lib/note-refresh.js';
  import { isTrashedNameClash } from '../lib/vault/conflict.js';
  import { createFolderRequest, createNoteRequest, loadDirectoriesRequest, loadTagsRequest, moveItemRequest, renameItemRequest } from '../lib/sidebar-api.js';
  import { announceTrashed, trashedNote } from '../lib/trash-undo.js';

  import {
    convertImageToWebp,
    imageNameFor,
    displayImageSrc,
    replaceMarkdownImagePath,
    resolveMarkdownImagePath,
  } from '../lib/attachments.js';
  import { displayFolderName, localizedText, locale } from '../lib/strings.js';
  import { taskProgress as taskProgressOf, wordStats } from '../lib/note-stats.js';
  import { summarizeConflicts } from '../lib/conflict-markers.js';

  import { ALargeSmall, Check, Columns2, Copy, Download, Folder, FolderOpen, History, Link2, Lock, MessageSquare, Mic, MoreHorizontal, Palette, PanelRightClose, PanelRightOpen, Pencil, Share2, SlidersHorizontal, Trash2, FileText, X, Focus, Pin, Star, TerminalSquare } from 'lucide-svelte';

  import { interfaceDateTime } from '../lib/date-format.js';

  let richEditor;
  let rawTextareaEl = null;
  let lastDictationPath = '';
  let dictationTarget = null;

  const dispatch = createEventDispatcher();

  export let currentFile;
  // A command from the native menu: focus mode and the structure column live here, not in the app.
  export let editorCommand = null;
  // Task 6: the Cloud openRoute already fetched the note; the first load adopts
  // this snapshot once instead of reading it again, then ordinary readNote
  // loads resume. Local always passes null and keeps its own load sequence.
  export let initialSnapshot = null;
  // NotePage owns openRoute and keeps the previous currentFile on failure.
  // These explicit signals let a failed copy route reach that still-mounted Editor.
  export let routeError = null;
  export let requestedRouteKey = '';
  export let showCloudAccount = true;

  // The vault runtime decides the transport and which surfaces exist. It is
  // installed before App mounts (main.js, or the Cloud session after
  // verification), so one snapshot per editor is the truth: Local keeps every
  // existing behavior, Cloud holds only the four note capabilities.
  const vault = getVaultRuntime();
  const localMode = false;
  const can = (name) => vault.capabilities.includes(name);

  // Transport always receives the whole ref; display and equality state keeps
  // comparing paths. A Cloud path-only ref fails closed (note_ref_required)
  // inside the wrapper rather than reaching a Local URL.
  let loadedRef = null;
  function pathOfRef(ref) {
    return typeof ref === 'string' ? ref : String(ref?.path ?? ref?.id ?? '');
  }
  function refForPath(path) {
    if (!path) return path;
    if (loadedRef && (loadedRef.path === path || loadedRef.id === path)) return loadedRef;
    const current = currentFile?.ref ?? currentFile;
    if (current && (current.path === path || current.id === path || currentFile?.path === path)) return current;
    return { path };
  }

  // The one-time adoption of the openRoute snapshot: consumed only for the note
  // it belongs to, once, before ordinary readNote loads resume.
  let consumedSnapshot = null;
  function takeInitialSnapshot(noteRef) {
    const snapshot = initialSnapshot;
    if (!snapshot || snapshot === consumedSnapshot) return null;
    const id = noteRef?.id ?? noteRef?.path ?? null;
    const snapshotId = snapshot.ref?.id ?? snapshot.ref?.path ?? null;
    if (id && snapshotId && id !== snapshotId) return null;
    consumedSnapshot = snapshot;
    return snapshot;
  }
  let lastEditorCommandId = null;
  let pendingVoiceNoteId = '';

  let content = '';
  let editedContent = '';
  // Raw Markdown view: the note *is* a file in git, so seeing exactly the bytes
  // that will be committed matters — not only what the rich editor rebuilds.
  let rawMode = $noteMode === 'source';
  let splitMode = $noteMode === 'split';
  let splitEditor = null;
  $: splitBody = splitFrontmatter(editedContent).body;
  let formatToolbarOpen = false;
  // A note with raw HTML opens as source text: the visual editor would save its tags as `&lt;div&gt;`. The mode the
  // person had chosen comes back when the next note has no HTML; choosing a mode by hand ends the automatic one.
  let rawForHtml = false;
  let rawModeBeforeHtml = false;
  function chooseRawMode(next) {
    rawMode = next;
    if (next) splitMode = false;
    rawForHtml = false;
    // The switch is a setting, not a screen state: the next note opens the same way, and Settings shows the choice.
    noteMode.set(next ? 'source' : (splitMode ? 'split' : 'rich'));
  }
  function chooseSplitMode(next) {
    splitMode = next;
    if (next) rawMode = false;
    rawForHtml = false;
    noteMode.set(next ? 'split' : 'rich');
  }
  function toggleNthTaskCheckbox({ index, checked }) {
    const lines = editedContent.split(/\r?\n/);
    const eol = editedContent.includes('\r\n') ? '\r\n' : '\n';
    let seen = 0;
    let inFm = false;
    let inFence = false;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (i === 0 && line.trim() === '---') { inFm = true; continue; }
      if (inFm) { if (line.trim() === '---') inFm = false; continue; }
      if (/^```|^~~~/.test(line.trim())) { inFence = !inFence; continue; }
      if (inFence) continue;
      const m = /^((?:[ \t]*>[ \t]*)*[ \t]*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s+.*)$/.exec(line);
      if (m) {
        if (seen === index) {
          lines[i] = `${m[1]}${checked ? 'x' : ' '}${m[3]}`;
          editedContent = lines.join(eol);
          return;
        }
        seen += 1;
      }
    }
  }
  async function handleVoiceRecorded(file) {
    const targetPath = loadedFilePath || currentFile?.path;
    const uploaded = await handleDocumentFile(file);
    if (!uploaded?.name || !targetPath || (loadedFilePath || currentFile?.path) !== targetPath) return;
    const embed = `![[${uploaded.name}]]`;
    editedContent = `${editedContent.trimEnd()}\n\n${embed}\n`;
  }

  $: dictationAvailable = Boolean(!localMode && !lockedFilePath && !cloudCopyHandoff && !inConflict && isTinyAsrSupported());
  $: if (loadedFilePath !== lastDictationPath) {
    if (lastDictationPath && $asrState.status !== 'idle') {
      tinyAsr.cancel();
    }
    lastDictationPath = loadedFilePath || '';
  }

  function applyDictationChange(text, target) {
    if (!target || (loadedFilePath || currentFile?.path) !== target.path) return;
    if (target.mode === 'split') {
      void splitEditor?.updateDictation?.(text);
      return;
    }
    if (target.mode === 'raw' && target.rawRange) {
      const next = applyInlineDictation(editedContent, target.rawRange, text);
      target.rawRange = next.nextRange;
      editedContent = next.value;
      tick().then(() => rawTextareaEl?.setSelectionRange?.(next.cursor, next.cursor));
      return;
    }
    richEditor?.updateDictation?.(text);
  }

  let lastDictated = null; // { path, text }
  let cleanupTimer = null;
  let lightboxState = null; // { images, index }

  function applyDictationCleanup() {
    if (!lastDictated || (loadedFilePath || currentFile?.path) !== lastDictated.path) return;
    const raw = lastDictated.text;
    const cleaned = cleanupDictationText(raw);
    lastDictated = null;
    if (cleanupTimer) { clearTimeout(cleanupTimer); cleanupTimer = null; }
    if (!cleaned || cleaned === raw) return;
    const idx = editedContent.lastIndexOf(raw);
    if (idx !== -1) {
      editedContent = editedContent.slice(0, idx) + cleaned + editedContent.slice(idx + raw.length);
      if (richEditor?.refreshContent) richEditor.refreshContent(editedContent);
    }
  }

  function handleDictationFinal(text, target) {
    dictationTarget = null;
    if (!target || (loadedFilePath || currentFile?.path) !== target.path) return;
    const finalText = String(text || '').trim();
    if (finalText.length >= 6) {
      lastDictated = { path: target.path, text: finalText };
      if (cleanupTimer) clearTimeout(cleanupTimer);
      cleanupTimer = setTimeout(() => { lastDictated = null; }, 20000);
    }
    if (target.mode === 'split') {
      void splitEditor?.commitDictation?.(text);
      return;
    }
    if (target.mode === 'raw' && target.rawRange) {
      const next = applyInlineDictation(editedContent, target.rawRange, text);
      target.rawRange = null;
      editedContent = next.value;
      tick().then(() => {
        rawTextareaEl?.focus?.();
        rawTextareaEl?.setSelectionRange?.(next.cursor, next.cursor);
      });
      return;
    }
    richEditor?.commitDictation?.(text);
  }

  function handleDictationCancel(target) {
    dictationTarget = null;
    if (!target || (loadedFilePath || currentFile?.path) !== target.path) return;
    if (target.mode === 'split') {
      void splitEditor?.cancelDictation?.();
      return;
    }
    if (target.mode === 'raw' && target.rawRange) {
      const next = revertInlineDictation(editedContent, target.rawRange);
      target.rawRange = null;
      editedContent = next.value;
      tick().then(() => {
        rawTextareaEl?.focus?.();
        rawTextareaEl?.setSelectionRange?.(next.cursor, next.cursor);
      });
      return;
    }
    richEditor?.cancelDictation?.();
  }

  function startDictation() {
    const targetPath = loadedFilePath || currentFile?.path;
    const mode = splitMode ? 'split' : rawMode ? 'raw' : 'rich';
    let rawRange = null;
    let caption = '';
    if (mode === 'split') {
      caption = splitEditor?.getDictationContext?.() || '';
      splitEditor?.beginDictation?.();
    } else if (mode === 'raw') {
      const start = rawTextareaEl?.selectionStart ?? editedContent.length;
      const end = rawTextareaEl?.selectionEnd ?? start;
      caption = extractDictationContext(editedContent, start);
      rawRange = createInlineDictationRange(editedContent, start, end);
    } else {
      caption = richEditor?.getDictationContext?.() || '';
      richEditor?.beginDictation?.();
    }
    const descriptionParts = [];
    if (editableTags.length) descriptionParts.push(editableTags.join(', '));
    for (const prop of customProperties.slice(0, 8)) {
      if (prop?.key && prop?.value !== undefined && prop?.value !== null && String(prop.value).trim()) {
        descriptionParts.push(`${prop.key}: ${prop.value}`);
      }
    }
    const target = { mode, path: targetPath, rawRange };
    dictationTarget = target;
    void tinyAsr.start({
      context: {
        title: editedTitle,
        description: descriptionParts.join(', '),
        caption,
      },
      onChange: (snap) => applyDictationChange(snap?.fullText ?? '', target),
      onFinal: (text) => handleDictationFinal(text, target),
      onCancel: () => handleDictationCancel(target),
    });
  }

  function toggleDictation() {
    if ($asrState.status === 'listening') {
      void tinyAsr.stop();
    } else if ($asrState.status === 'downloading' || $asrState.status === 'loading') {
      tinyAsr.cancel();
    } else {
      startDictation();
    }
  }
  // «Только текст»: одна мысль на экране — узкая колонка и никакой второстепенной панели. Выбор живёт в настройке
  // (`quietMode`), а не в этой заметке: иначе каждую главу начинают с нажатия на переключатель.
  let focusMode = get(quietMode);
  let sidebarBeforeFocus = null;
  // The sidebar goes while the text is alone and comes back as it was. The switch says both, because a mode that is
  // saved and a mode that is shown must not disagree after a reload.
  function setFocusMode(on) {
    if (on === focusMode) return;
    focusMode = on;
    quietMode.set(on);
    if (on) {
      sidebarBeforeFocus = get(sidebarOpen);
      setSidebarOpen(false);
    } else if (sidebarBeforeFocus !== null) {
      setSidebarOpen(sidebarBeforeFocus);
      sidebarBeforeFocus = null;
    }
  }
  // Opened in text mode: collapse synchronously so the sidebar never flashes on frame 0.
  if (focusMode && typeof window !== 'undefined') {
    sidebarBeforeFocus = get(sidebarOpen);
    setSidebarOpen(false);
  }
  onMount(() => {
    if (!focusMode) return undefined;
    if (sidebarBeforeFocus === null) sidebarBeforeFocus = get(sidebarOpen);
    setSidebarOpen(false);
    return undefined;
  });
  // Оглавление на узком экране открывается поверх заметки (см. OutlinePanel).
  let outlineOpen = false;
  // One control, «Outline» in the note header, on every screen. On a wide window it shows or hides the
  // column beside the note, and the choice to hide it is remembered; on a narrow one it opens the panel over
  // the note. The column comes up by itself only when it helps: from three headings on. A shorter note
  // shows its headings in the text already, so a column repeating them is noise until asked for.
  const OUTLINE_MIN_HEADINGS = 3;
  let wideWindow = typeof window !== 'undefined' && Boolean(window.matchMedia?.('(min-width: 1024px)')?.matches);
  onMount(() => {
    const query = window.matchMedia?.('(min-width: 1024px)');
    if (!query) return undefined;
    const update = () => { wideWindow = Boolean(query.matches); };
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  });
  function toggleComments() {
    if (!commentsOpen) {
      outlineOpen = false;
      commentsQuote = richEditor?.getSelectedText?.() || '';
    }
    commentsOpen = !commentsOpen;
  }
  function toggleOutline() {
    if (!wideWindow) {
      if (!outlineOpen) commentsOpen = false;
      outlineOpen = !outlineOpen;
      return;
    }
    if (outlineColumnShown) {
      if (localMode) outlineHidden.set(true);
      outlineRevealed = false;
    } else {
      commentsOpen = false;
      if (localMode) outlineHidden.set(false);
      outlineRevealed = true;
    }
  }
  // The native menu asked for the view to change. The id keeps the same command from running twice.
  $: if (editorCommand && editorCommand.id !== lastEditorCommandId) {
    lastEditorCommandId = editorCommand.id;
    if (editorCommand.kind === 'focus') setFocusMode(true);
    else if (editorCommand.kind === 'outline') toggleOutline();
    else if (editorCommand.kind === 'voice') pendingVoiceNoteId = editorCommand.noteId || '';
  }
  // The command arrives together with the navigation: recording starts when that very note is on screen and loaded.
  $: if (pendingVoiceNoteId && !isLoading && loadedFilePath && currentFile?.id === pendingVoiceNoteId) {
    pendingVoiceNoteId = '';
    editorViewCommand.set(null);
    void tick().then(() => startDictation());
  }
  // Дедлайн заметки живёт в YAML-шапке и потому переживает перезагрузку,
  // экспорт в PDF и попадает в git как обычная строка. В поле его можно печатать
  // в привычной записи, а в файл всегда пишется ISO (YYYY-MM-DD).
  let dueDate = '';
  let dueText = '';
  let dueFocused = false;
  let dueInvalid = false;
  let footerMoreOpen = false;
  let prevFooterMoreOpen = false;
  $: {
    if (footerMoreOpen && !prevFooterMoreOpen && propertyPanel) propertyPanels.close();
    prevFooterMoreOpen = footerMoreOpen;
  }
  // Меню «…» разбито на группы: тринадцать пунктов одной простынёй ставили «Закрепить» рядом со «Скопировать путь»,
  // а «В корзину» отличалась только красным цветом. Группы — состояние, сама заметка, файл, инструменты, вид, — и
  // разделитель между ними; на телефоне из файла остаются только те пункты, у которых на телефоне есть адресат.
  const PHONE_QUERY = '(max-width: 639px)';
  let footerPhone = typeof window !== 'undefined' && Boolean(window.matchMedia?.(PHONE_QUERY)?.matches);
  const trackFooterPhone = (event) => { footerPhone = event.matches; };
  onMount(() => {
    const query = window.matchMedia?.(PHONE_QUERY);
    if (!query) return;
    footerPhone = query.matches;
    query.addEventListener?.('change', trackFooterPhone);
    return () => query.removeEventListener?.('change', trackFooterPhone);
  });

  // The «…» menu's grouping and conditions live in the tested builder
  // (lib/editor-footer-menu.js); picking an item stays below, with the actions it calls.
  // Cloud keeps only the actions its capabilities truthfully support: pin (frontmatter),
  // source mode, text-only and copy-path. Everything Local-only is filtered out here and
  // its wrapper fails closed before fetch as well.
  const CLOUD_MENU_CAPABILITIES = {
    pin: null,
    raw: null,
    split: 'notes.update',
    focus: null,
    'copy-path': null,
    favorite: 'favorites',
    properties: 'notes.properties',
    color: 'notes.color',
    share: 'notes.read',
    lock: 'locks',
    history: 'history',
    export: 'export',
    trash: 'trash',
    related: 'links.resolve',
  };
  function cloudMenuAllowed(item) {
    if (item.separator) return true;
    if (!(item.value in CLOUD_MENU_CAPABILITIES)) return false;
    const cap = CLOUD_MENU_CAPABILITIES[item.value];
    return cap === null || can(cap);
  }
  function normalizeMenuSeparators(items) {
    const out = [];
    for (const item of items) {
      if (item.separator) {
        if (out.length === 0 || out[out.length - 1].separator) continue;
      }
      out.push(item);
    }
    while (out.length > 0 && out[out.length - 1].separator) out.pop();
    return out;
  }
  $: footerMenuItems = normalizeMenuSeparators(buildFooterMenuItems({
    text: $localizedText.editor,
    propertiesTitle: $localizedText.properties.title,
    terminalLabel: $localizedText.terminal.open,
    askAgentLabel: $localizedText.terminal.askAboutNote,
    icons: { Pin, Star, SlidersHorizontal, Palette, Lock, Share2, History, Download, FileText, Columns2, Copy, FolderOpen, Link2, TerminalSquare, Focus, Trash2 },
    pinned: pinnedNow,
    favorite: favoriteNow,
    locked: Boolean(fileInfo?.locked),
    inConflict,
    hasPath: Boolean(loadedFilePath),
    rawMode,
    splitMode,
    focusMode,
    phone: footerPhone,
    cloudMode: true,
    canReveal: false,
    relatedCount,
    hasTerminal: false,
    agentCommand: $agentCommand,
  }).filter(cloudMenuAllowed));

  async function copyFilePath() {
    if (!loadedFilePath) return;
    try {
      await navigator.clipboard.writeText(`notes/${loadedFilePath.replace(/^notes\//, '')}`);
      showToast($localizedText.editor.pathCopied, 2500);
    } catch {
      showToast(loadedFilePath, 6000);
    }
  }

  // The routing (which pick closes the menu, anchors a panel, flushes before raw mode) lives in the
  // tested module (lib/editor-footer-menu.js); the actions themselves stay here with their state.
  function footerMenuPick(value) {
    runFooterMenuPick(value, {
      closeMenu: () => { footerMoreOpen = false; },
      togglePinned,
      toggleFavorite,
      toggleTerminal: () => {},
      askAgent: () => {},
      anchorPanel: (name) => { propertyTriggers[name] = document.querySelector('[data-testid="editor-more"]'); },
      togglePanel: togglePropertyPanel,
      toggleFocus: () => setFocusMode(!focusMode),
      flushEditor: flushEditorMarkdown,
      toggleRaw: () => chooseRawMode(!rawMode),
      toggleSplit: () => chooseSplitMode(!splitMode),
      showHistory: () => { if (can('history')) { showHistory = true; historyNote = visibleFile; } },
      copyPath: () => void copyFilePath(),
      revealFile: () => { if (localMode) window.monosMenu?.reveal?.(loadedFilePath); },
      trash: () => { if (can('trash')) void deleteFile(); },
    });
  }
  // Свойства открываются окошками над нижней панелью. Открыто не больше одного:
  // 'category' | 'tags' | 'due' | 'related' | 'color' | null. The open/close sequencing lives in
  // the tested controller (lib/property-panels.js); this mirror keeps the reactive readers unchanged.
  const propertyPanels = createPropertyPanelController({
    onBeforeClose: (panel) => {
      if (panel === 'due' && dueFocused) commitDueText();
      if (typeof document !== 'undefined') {
        const active = document.activeElement;
        if (active?.closest?.('[data-testid="property-panel"]')) active.blur?.();
      }
    },
    onClose: (panel, restoreFocus) => {
      dueFocused = false;
      dueInvalid = false;
      // Category/related bind their button element through the kit Button; tags/due are kit
      // IconButtons (no node handed out), found by their test ids instead.
      if (restoreFocus) {
        const fallback = panel === 'properties'
          ? document.querySelector('[data-testid="property-add-field"]')
          : document.querySelector(`[data-testid="property-${panel}-button"]`);
        (propertyTriggers[panel] ?? fallback)?.focus();
      }
    },
  });
  $: propertyPanel = $propertyPanels;
  let propertyTriggers = {};
  // Экспорт: файлы для просмотра вне Monos. Ошибка показывается в самом окошке.
  let exporting = false;
  let exportError = '';

  $: dueDate = parseFrontmatter(editedContent).due;
  $: if (!dueFocused && !dueInvalid) dueText = formatDueInput(dueDate, $locale);
  $: notePath = currentFile?.path ?? null;
  $: notePath, resetPropertyPanel();
  $: exportFormats = [
    { id: 'md', label: $localizedText.editor.exportMarkdown, extension: 'md' },
    { id: 'html', label: $localizedText.editor.exportHtml, extension: 'html' },
    { id: 'txt', label: $localizedText.editor.exportText, extension: 'txt' },
    { id: 'pdf', label: $localizedText.editor.exportPdf, extension: 'pdf' },
  ];
  function syncFromFooter() {}
  $: headingCount = extractOutline(splitFrontmatter(editedContent).body).length;
  // Asked for on this note with the button: shown even with few headings, until the next note opens.
  // In Cloud mode the outline stays hidden by default to keep the reading canvas calm.
  let outlineRevealed = false;
  $: if (currentFile?.path) outlineRevealed = false;
  $: outlineColumnShown = localMode
    ? (outlineRevealed || (!$outlineHidden && headingCount >= OUTLINE_MIN_HEADINGS))
    : outlineRevealed;
  $: outlineCollapsed = !outlineColumnShown;
  // The native menu draws its checkmarks from this.
  $: updateMenuState({ hasNote: Boolean(currentFile?.path), editable: !lockedFilePath && !inConflict, focus: focusMode, outline: outlineColumnShown || outlineOpen, noteId: currentFile?.id || '', notePath: currentFile?.path || '', noteTitle: title || currentFile?.name || '' });
  let title = '';
  let editedTitle = '';
  let fileInfo = null;
  let isLoading = true;
  let isSaving = false;
  let isDeleting = false;
  let wordCharStats = '';
  let conflictCount = 0;
  // The Cloud stale-write boundary: a 409 note_changed suspends saving and opens
  // the explicit conflict modal. Nothing merges, retries or autosaves while open.
  let cloudConflict = null;
  // Save-as-copy resolved-source handoff: from the copy POST until the copy snapshot is
  // adopted, every write that could still target the original stays suspended. The modal is
  // closed during the handoff — this marker, not the modal, keeps the save guards engaged.
  let cloudCopyHandoff = null;
  // Set when the copy snapshot is adopted: a late note_changed for the resolved source must
  // not reopen the modal. Cleared when the source is loaded again, so genuine conflicts re-arm.
  let cloudResolvedSource = null;
  /** The version of the text on disk this editor started from; sent with every save (see saveFileContent). */
  let diskVersion = '';
  /** Who wrote each side of this note's conflict, and when; null until known. */
  let conflictSides = null;
  /** One device deleted the note and the other changed it: `{ deletedHere }`, or null. */
  let deletedConflict = null;
  let resolvingDeleted = false;
  /** A locked note in a sync conflict (its entry from the conflict list), or null: see LockedConflictView. */
  let lockedConflictEntry = null;
  /** The note last loaded while the conflict list already named it: a later arrival of that list reloads once. */
  let conflictCheckedFor = null;
  // In conflict either way: markers in the text, a deletion against a change, a sealed note,
  // an open Cloud stale-write conflict (nothing saves while its modal is open), or the
  // save-as-copy handoff (nothing targets the original until the copy snapshot is adopted).
  $: inConflict = conflictCount > 0 || Boolean(deletedConflict) || Boolean(lockedConflictEntry) || Boolean(cloudConflict) || Boolean(cloudCopyHandoff);


  let conflictNotice = '';
  let showHistory = false;
  let historyNote = null;
  let formatToast = '';
  let formatToastTimer;
  let imageRename = null;
  let imageRenameBusy = false;
  let attachmentNewName = '';
  // Имя картинки — имя файла во вложениях: то же правило, что и для заметок.
  $: attachmentProblem = fileNameProblem(attachmentNewName);
  let lastSaved = null;
  let saveMessage = '';
  let saveFailed = false;
  // Saving, saved, or a failure; a failure is drawn red so it is not mistaken for progress.
  $: saveMessageIsError = saveLineIsError(saveMessage, { ...$localizedText.editor, savedOffline: $localizedText.cloud.offline.savedOffline });
  // A note saves itself, and «saved» used to flash for three seconds and go: a person writing could not tell a written
  // note from an unwritten one. The bar says when the text last reached the file, and says plainly when it has not.
  $: savedClock = (() => {
    const stamp = lastSaved || (fileInfo?.modified ? new Date(fileInfo.modified).getTime() : 0);
    if (!stamp) return '';
    const time = new Date(stamp).toLocaleTimeString($locale === 'ru' ? 'ru-RU' : 'en-US', { hour: '2-digit', minute: '2-digit' });
    return $localizedText.editor.savedAt(time);
  })();
  $: saveLine = saveLineText({
    message: saveMessage,
    savingNow: $editorState.saving || isSaving,
    dirty: $editorState.dirty || hasUnsavedChanges(),
    savedClock,
    savingLabel: $localizedText.editor.saving,
    notSavedLabel: $localizedText.editor.notSaved,
  });
  let backlinks = [];
  // Plain-prose mentions of this note that do not link to it yet, and its neighbours for the local graph.
  let unlinkedMentions = [];
  let neighborhood = { nodes: [], edges: [] };
  let linkMentionFailed = false;
  // The note that is locked and waiting for its passphrase; its text is not loaded.
  let lockedFilePath = null;
  let isPageUnloading = false;
  let editableTags = [];
  let editableCategory = '';
  // Подсказки для поля категории: категории, уже встречающиеся в хранилище.
  let categorySuggestions = [];
  let loadedFilePath = null;
  // Save sequencing — the autosave timer, the «saved» message's timeout, and flush-before-leave —
  // lives in the tested controller (lib/editor-save-lifecycle.js); the guarded writer itself
  // (saveContent below) stays here, and the state it writes remains these variables.
  const saveLifecycle = createSaveLifecycleController({
    hasPath: () => Boolean(loadedFilePath),
    hasUnsavedChanges,
    isSaving: () => isSaving,
    inConflict: () => inConflict,
    flushEditor: flushEditorMarkdown,
    save: (options) => saveContent(options),
    clearSavedMessage: () => { if (saveMessage === $localizedText.editor.saved) saveMessage = ''; },
  });
  // The guarded writer itself — guard order, tab normalisation, snapshot adoption, and the
  // destroy-time final save — lives in the tested module (lib/editor-save-writer.js); the state
  // it writes and the server round-trip stay here as its hooks.
  const saveWriter = createSaveWriter({
    getFilePath: () => loadedFilePath || currentFile?.path,
    getLoadedFilePath: () => loadedFilePath,
    getEditedContent: () => editedContent,
    getEditedTitle: () => editedTitle,
    setEditedContent: (text) => { editedContent = text; },
    setContent: (text) => { content = text; },
    setTitle: (nextTitle) => { title = nextTitle; },
    hasUnsavedChanges,
    isSaving: () => isSaving,
    setSaving: (value) => { isSaving = value; },
    inConflict: () => inConflict,
    flushEditor: flushEditorMarkdown,
    normalizeTabs: (text) => replaceTabs(text, get(tabsToSpaces)),
    // Transport hooks receive the whole ref; the writer's display state keeps paths.
    write: (path, text, opts) => saveOrCombine(refForPath(path), text, opts),
    isUnloading: () => isPageUnloading,
    onLocked: (filePath, error) => {
      if (error?.status !== 423) return false;
      if (loadedFilePath === filePath) {
        lockedFilePath = filePath;
        loadedFilePath = '';
      }
      return true;
    },
    markFileSaved: (path, saved) => markFileSaved(refForPath(path), saved),
    recordSaveFailure: () => saveLifecycle.recordSaveFailure(),
    recordSaveSuccess: () => saveLifecycle.recordSaveSuccess(),
    beginSave: () => { saveFailed = false; saveMessage = $localizedText.editor.saving; },
    showSaved: (saved) => {
      saveMessage = saved?.offlineQueued
        ? $localizedText.cloud.offline.savedOffline
        : $localizedText.editor.saved;
    },
    showFailure: (error) => { saveMessage = saveFailureMessage(error); saveFailed = true; },
    stampSaved: (stamp) => { lastSaved = stamp; },
    noteSaved: () => saveLifecycle.noteSaved(),
    cancelTimers: () => { saveLifecycle.cancelAutosave(); saveLifecycle.cancelSavedMessageTimer(); },
    scheduleAutosave,
    logError: (message, error) => console.error(message, error),
    flushPending: flushPendingEdits,
    renameAttachment: (path, imagePath, newName) => renameAttachment(refForPath(path), imagePath, newName),
    loadFileContent: (path) => loadFileContent(refForPath(path)),
    replaceImagePath: replaceMarkdownImagePath,
    setDiskVersion: (version) => { diskVersion = version; },
    showInEditor: (text) => { if (richEditor) richEditor.setMarkdown(richEditorBody(text)); },
    clearRename: () => { imageRename = null; attachmentNewName = ''; },
    cancelAutosave: () => saveLifecycle.cancelAutosave(),
    renameFailed: (error) => {
      console.error('Image rename failed:', error);
      formatToast = $localizedText.editor.imageRenameFailed;
      if (formatToastTimer) clearTimeout(formatToastTimer);
      formatToastTimer = setTimeout(() => formatToast = '', 3000);
    },
  });
  // Opening a note (previous-note save gate, staleness checks, locked/conflict branches) and the
  // debounced metadata save live in the tested module (lib/editor-load-lifecycle.js); fetches and
  // state writes stay here as hooks.
  let cloudConnectionsSeq = 0;
  let lastRichEmittedContent = null;
  const loadLifecycle = createLoadLifecycle({
    getCurrentFile: () => currentFile,
    getLoadedFilePath: () => loadedFilePath,
    isConflicted: () => false,
    peekSyncSnapshot: localMode ? undefined : (noteRef) => {
      const snapshot = initialSnapshot;
      if (!snapshot || snapshot === consumedSnapshot) return null;
      const id = noteRef?.id ?? noteRef?.path ?? null;
      const snapshotId = snapshot.ref?.id ?? snapshot.ref?.path ?? null;
      if (id && snapshotId && id !== snapshotId) return null;
      return snapshot;
    },
    // Cloud loads one readNote snapshot (adopting the openRoute snapshot once);
    // Local keeps the established loadFileContent/loadFileInfo sequence below.
    readNote: localMode ? undefined : (noteRef) => {
      const snapshot = takeInitialSnapshot(noteRef);
      if (snapshot) {
        loadedRef = snapshot.ref ?? noteRef;
        return Promise.resolve(snapshot);
      }
      return vault.adapter.readNote(noteRef).then((answer) => {
        loadedRef = answer?.ref ?? noteRef;
        return answer;
      });
    },
    onTransientLoadError: (error) => {
      const msg = saveFailureMessage(error);
      saveMessage = msg;
      saveFailed = true;
      showToast(msg, 5000);
    },
    hasDisplayedFile: () => Boolean(displayedFile),
    getRawModeState: () => ({ rawMode, rawForHtml, rawModeBeforeHtml }),
    setLoadingFilePath: (p) => { loadingFilePath = p; },
    setFailedLoadPath: (p) => { failedLoadPath = p; },
    setIsLoading: (v) => { isLoading = v; },
    setLockedConflictEntry: (e) => { lockedConflictEntry = e; },
    setConflictCheckedFor: (p) => { conflictCheckedFor = p; },
    setLockedFilePath: (p) => { lockedFilePath = p; },
    setLoadedFilePath: (p) => {
      const changed = Boolean(p && p !== loadedFilePath);
      loadedFilePath = p;
      lastRichEmittedContent = null;
      if (false) loadedRef = null;
      if (changed) void tick().then(() => richEditor?.resetScroll?.());
    },
    setDisplayedFile: (f) => { displayedFile = f; },
    setContent: (t) => { content = t; },
    setEditedContent: (t) => { editedContent = t; },
    setTitle: (t) => { title = t; },
    setEditedTitle: (t) => { editedTitle = t; },
    setDiskVersion: (v) => { diskVersion = v; },
    setRawModeState: (s) => {
      rawMode = s.rawMode;
      rawForHtml = s.rawForHtml;
      rawModeBeforeHtml = s.rawModeBeforeHtml;
      if (s.rawForHtml) splitMode = false;
    },
    setConflictCount: (n) => { conflictCount = n; },
    setDeletedConflict: (v) => { deletedConflict = v; },
    applyConflictEntry,
    setFileInfo: (f) => { fileInfo = f; },
    setCurrentNoteColor: (c) => { currentNoteColor = c; },
    setEditableTags: (t) => { editableTags = t; },
    setEditableCategory: (c) => { editableCategory = c; },
    setBacklinks: (b) => { backlinks = b; },
    setUnlinkedMentions: (m) => { unlinkedMentions = m; },
    setNeighborhood: (g) => { neighborhood = g; },
    setLinkMentionFailed: (v) => { linkMentionFailed = v; },
    dispatchOpened: (p) => dispatch('fileOpened', p),
    dispatchDeleted: () => dispatch('fileDeleted'),
    focusNoteBodyIf: (p) => {
      if ($focusNoteBody === p) {
        focusNoteBody.set(null);
        if (footerPhone) mobileEditMode = true;
        // The editor mounts after the loading state clears; wait for it, then put the caret in the text.
        tick().then(() => setTimeout(() => richEditor?.focusStart?.(), 0));
      }
    },
    logError: (message, error) => console.error(message, error),
    savePendingLoadedFile,
    fetchConflictEntry,
    loadFileContent: (path) => loadFileContent(refForPath(path)),
    loadFileInfo: (path) => loadFileInfo(refForPath(path)),
    fetchBacklinks,
    fetchConnections,
    loadCloudConnections: !localMode && (can('links.resolve') || can('map'))
      ? async (_ref, _reqId, filePath) => {
          const seq = ++cloudConnectionsSeq;
          const [nextBacklinks, nextConnections] = await Promise.all([
            fetchBacklinks(filePath),
            fetchConnections(filePath),
          ]);
          if (seq !== cloudConnectionsSeq || (loadedFilePath !== filePath && currentFile?.path !== filePath)) return;
          backlinks = nextBacklinks;
          unlinkedMentions = nextConnections.mentions;
          neighborhood = nextConnections.graph;
        }
      : undefined,
  });
  const metadataSaver = createMetadataSaver({
    getCurrentFilePath: () => currentFile?.path,
    getFileInfo: () => fileInfo,
    hasMetadataChanges,
    inConflict: () => inConflict,
    flushEditor: flushEditorMarkdown,
    cancelAutosave: () => saveLifecycle.cancelAutosave(),
    isSaving: () => isSaving,
    setSaving: (value) => { isSaving = value; },
    getEditedContent: () => editedContent,
    setEditedContent: (t) => { editedContent = t; },
    getEditedTitle: () => editedTitle,
    getEditableCategory: () => editableCategory,
    getEditableTags: () => editableTags,
    getPinned: () => noteIsPinned(),
    baseFor: (p) => baseFor(p),
    saveFileMetadata: (path, payload) => saveFileMetadata(refForPath(path), payload),
    // A Cloud 409 note_changed never combines silently: the conflict boundary opens.
    onNoteChanged: () => { void enterCloudConflict(refForPath(loadedFilePath || currentFile?.path)); },
    setTitle: (t) => { title = t; },
    setEditableTags: (t) => { editableTags = t; },
    setFileInfo: (f) => { fileInfo = f; },
    setContent: (t) => { content = t; },
    setDiskVersion: (v) => { diskVersion = v; },
    saveOrCombine: (path, text) => saveOrCombine(refForPath(path), text),
    markFileSaved: (path, saved) => markFileSaved(refForPath(path), saved),
    logError: (message, error) => console.error(message, error),
  });
  const conflictResolver = {
    fetchConflictEntry: async () => null,
    loadConflictSides: async () => null,
    resolveLocked: async () => {},
    resolveDeleted: async () => {},
    sendResolution: async () => {},
    applyResolution: async () => {},
  };
  // Reloading the open note after a sync pulled changes (guarded before and after the read) lives
  // in the same tested module as the load lifecycle.
  const reloadAfterPullCtl = createReloadAfterPull({
    getLoadedFilePath: () => (collabSession ? '' : loadedFilePath),
    flushEditor: flushEditorMarkdown,
    hasUnsavedChanges,
    isSaving: () => isSaving,
    loadFileContent: (path) => loadFileContent(refForPath(path)),
    getDiskVersion: () => diskVersion,
    onSnapshot: (data) => { if (!localMode && data?.ref) loadedRef = data.ref; },
    onLocked: (filePath, error) => {
      if (error?.status !== 423) return false;
      if (loadedFilePath === filePath) {
        lockedFilePath = filePath;
        loadedFilePath = '';
      }
      return true;
    },
    showInEditor: (text) => {
      if (!localMode && richEditor) richEditor.setMarkdown(richEditorBody(text));
    },
    setContent: (t) => { content = t; },
    setEditedContent: (t) => { editedContent = t; },
    setDiskVersion: (v) => { diskVersion = v; },
    setConflictCount: (n) => { conflictCount = n; },
    isConflicted: () => false,
    fetchConflictEntry,
    applyEntry: applyConflictEntry,
    loadFileInfo: (path) => loadFileInfo(refForPath(path)),
    setFileInfo: (f) => { fileInfo = f; },
    setEditableTags: (t) => { editableTags = t; },
    setEditableCategory: (c) => { editableCategory = c; },
    setCurrentNoteColor: (c) => { currentNoteColor = c; },
    deletedElsewhere: () => showToast($localizedText.editor.deletedElsewhere, 7000),
    goHome: () => dispatch('goHome'),
  });
  // The review names notes as `notes/…`; the open note may be named with or without that prefix.
  // Agent review is a Local shell surface: Cloud never reads its store.
  $: agentChangedHere = false;
  let loadingFilePath = null;
  let displayedFile = null;
  let visibleFile = null;
  let failedLoadPath = null;
  let currentNoteColor = '';
  let isColorSaving = false;

  $: colorOptions = getNoteColorOptions($activeTheme);

  $: dueStatusOf = dueStatus(dueDate);
  $: dueLabelOf = dueDate
    ? dueLabel(dueDate, new Date(), {
      overdue: (days) => $localizedText.editor.dueOverdue(days),
      today: $localizedText.editor.dueToday,
      tomorrow: $localizedText.editor.dueTomorrow,
      inDays: (days) => $localizedText.editor.dueInDays(days),
      onDate: (date) => new Intl.DateTimeFormat($locale === 'ru' ? 'ru-RU' : 'en-US', { day: 'numeric', month: 'short' }).format(date),
    })
    : '';

  // Напоминание показывается один раз на каждую пару «заметка + срок»:
  // перезагрузка страницы не должна снова дёргать уведомлением.
  $: if (currentFile?.path && dueDate && dueStatusOf !== 'none') {
    notifyDue(
      { path: currentFile.path, name: editedTitle, due: dueDate, status: dueStatusOf },
      {
        title: editedTitle || $localizedText.editor.due,
        body: dueLabelOf,
      },
    );
  }

  $: dueRepeat = parseNoteExtras(editedContent).repeat || '';
  $: currentDailyDate = dailyDateFromPath(loadedFilePath || currentFile?.portablePath || currentFile?.path || '');

  function setRepeatRule(rule) {
    if (!currentFile?.path) return;
    editedContent = setFrontmatterKey(editedContent, 'repeat', String(rule || ''));
  }

  async function jumpDailyNote(iso) {
    if (!iso || localMode) return;
    try {
      const created = await createNoteRequest({
        title: iso,
        category: 'Daily',
        tags: [],
        content: `---\ntitle: "${iso}"\ncategory: "Daily"\ntags: []\n---\n\n# ${iso}\n\n`,
        openIfExists: true,
      });
      if (created?.id) dispatch('navigate', { ...created, name: iso, isDir: false });
    } catch (error) {
      showToast(error?.body?.detail || $localizedText.cloud.errors.network);
    }
  }

  function applyDue(value) {
    if (!currentFile?.path) return;
    editedContent = setFrontmatterKey(editedContent, 'due', value || '');
  }

  // Срок принимаем по Enter или при уходе из поля. Непонятную дату не угадываем: текст
  // остаётся, появляется подсказка, а файл не меняется.
  function commitDueText() {
    const result = parseDueInput(dueText);
    if (!result.ok) {
      dueInvalid = true;
      return;
    }
    dueInvalid = false;
    applyDue(result.due);
    dueText = formatDueInput(result.due, $locale);
  }

  function clearDue() {
    dueText = '';
    dueInvalid = false;
    applyDue('');
  }

  // The quick days and the system calendar live in DuePanel; picking there lands here as an ISO date.
  let dueTextInput;
  $: if (dueTextInput) {
    dueTextInput.onfocus = () => { dueFocused = true; };
    dueTextInput.onblur = () => { dueFocused = false; commitDueText(); };
    dueTextInput.onkeydown = (event) => { if (event.key === 'Enter') { event.preventDefault(); commitDueText(); } };
    dueTextInput.oninput = () => { dueInvalid = false; };
  }
  function setDueIso(iso) {
    if (iso === '') {
      clearDue();
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?$/.test(iso)) return;
    dueInvalid = false;
    applyDue(iso);
    dueText = formatDueInput(iso, $locale);
  }

  // Окошко свойств открыто одно. Ввод, который ещё не принят (тег, срок), принимается
  // при закрытии, а не пропадает вместе с окошком.
  function togglePropertyPanel(panel) {
    // Panels whose surface is Local-only never open without their capability.
    const required = { lock: 'locks', properties: 'notes.properties', export: 'export', color: 'notes.color', related: 'links.resolve', category: null };
    if (panel in required && required[panel] && !can(required[panel])) return;
    if (panel === 'category' && !can('tags.list')) return;
    const wasOpen = propertyPanels.current;
    propertyPanels.toggle(panel);
    if (wasOpen !== panel) {
      footerMoreOpen = false;
      exportError = '';
    }
  }

  // Окошко и черновики относятся к одной заметке. При переходе на другую они
  // закрываются без записи: ввод прежней заметки уже принят при уходе фокуса.
  function resetPropertyPanel() {
    propertyPanels.reset();
    footerMoreOpen = false;
    exportError = '';
    dueFocused = false;
    dueInvalid = false;
    commentsQuote = '';
    highlightCommentId = '';
  }

  // Нажатие вне окошка или меню закрывает его, как в обычных меню.
  function closePopoversOnPress(event) {
    const target = event.target;
    if (footerMoreOpen && !target.closest?.('[data-footer-more]')) footerMoreOpen = false;
    // «Поля» и «Экспорт» открываются из меню «…» и живут внутри его же узла, поэтому первого условия мало: нажатие
    // внутри самого окошка закрывало его до того, как кнопка успевала сработать, и экспорт не начинался.
    const insidePanel = target.closest?.('[data-testid="property-panel"]');
    propertyPanels.pressOutside({
      insidePanel: Boolean(insidePanel),
      onAnchor: Boolean(target.closest?.(`[data-panel-anchor="${propertyPanels.current}"]`)),
    });
  }

  function closePopoversOnEscape(event) {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if ($asrState.status !== 'idle') return;
    // Escape leaves focus mode only when nothing else is open to close.
    if (focusMode && !footerMoreOpen && !propertyPanel && !document.querySelector('[aria-modal="true"]')) {
      setFocusMode(false);
      return;
    }
    footerMoreOpen = false;
    propertyPanels.escape();
  }

  // Focus mode leaves only the text: the sidebar closes (and comes back as it was), the bottom bar and
  // the stats go, the header folds to the title row with a way out. Escape leaves it too.

  // Экспорт сначала отдаёт правки редактора и дожидается сохранения: HTML и PDF
  // собирает сервер из файла на диске, поэтому им нужна сохранённая версия.
  async function exportNote(format) {
    if (!can('export')) return;
    if (!currentFile?.path || exporting) return;
    exporting = true;
    exportError = '';
    try {
      await flushPendingEdits();
      const name = editedTitle || title || currentFile.name?.replace(/\.md$/, '') || 'note';
      if (format === 'md' || format === 'txt') {
        const fileName = exportFileName(name, format);
        const text = format === 'md' ? editedContent : markdownToPlainText(splitFrontmatter(editedContent).body);
        // With pictures or PDFs the note leaves as a folder (a zip): the file and its _attachments side by side.
        const bundle = await fetchExportBundle(currentFile.path, fileName, format === 'md' ? editedContent : text, editedContent).catch((error) => {
          console.error('Export with attachments failed, saving the plain file:', error);
          return null;
        });
        if (bundle) downloadFile(bundle.fileName, bundle.blob);
        else downloadFile(fileName, text, format === 'md' ? 'text/markdown' : 'text/plain');
      } else if (format === 'html') {
        downloadFile(exportFileName(name, 'html'), await fetchNoteHtml(currentFile.path), 'text/html');
      } else {
        if (localMode) {
          await printNoteToPdf(currentFile.path);
        } else {
          const opened = openPrintView({ scope: 'note', id: currentFile?.id || loadedRef?.id || '', path: currentFile.path, autoPrint: true });
          if (!opened) {
            exportError = $locale === 'ru' ? 'Браузер заблокировал окно печати' : 'Browser blocked the print popup';
            return;
          }
        }
      }
      if (propertyPanels.current === 'export') propertyPanels.close({ restoreFocus: true });
    } catch (error) {
      exportError = error?.message || String(error);
    } finally {
      exporting = false;
    }
  }

  // Окошко получает фокус сразу: поле ввода или первый пункт.
  function focusFirstControl(node) {
    tick().then(() => (node.querySelector('input') || node.querySelector('button'))?.focus());
  }

  // Окошко над нижней панелью. На телефоне это широкая шторка над той же панелью.
  const panelClass = 'mobile-property-panel absolute bottom-full left-0 z-30 mb-2 w-72 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-3 shadow-2xl max-sm:fixed max-sm:inset-x-3 max-sm:z-40 max-sm:w-auto';
  const cloudPanelClass = 'mobile-property-panel absolute top-full left-0 sm:!left-0 sm:!right-auto z-30 mt-2 w-72 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-3 shadow-2xl max-sm:fixed max-sm:inset-x-3 max-sm:top-auto max-sm:z-40 max-sm:mt-0 max-sm:w-auto';
  const cloudRightPanelClass = 'mobile-property-panel absolute top-full right-0 z-30 mt-2 w-72 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-3 shadow-2xl max-sm:fixed max-sm:inset-x-3 max-sm:top-auto max-sm:z-40 max-sm:mt-0 max-sm:w-auto';
  const panelLabelClass = 'mb-2 text-[length:var(--text-whisper)] font-bold uppercase tracking-[0.2em] text-[var(--text-tertiary)]';
  function richEditorBody(noteContent) {
    return splitFrontmatter(noteContent).body;
  }

  /**
   * Отдать отложенную разметку редактора до того, как содержимое заметки
   * прочитают снаружи. Без этого последние нажатия (до 250 мс) попали бы в
   * файл только по счастливому совпадению таймингов.
   */
  function flushEditorMarkdown() {
    try {
      richEditor?.flushMarkdown?.();
    } catch {
      // Редактора ещё нет или он уже уничтожен — читать нечего.
    }
  }

  function tagsEqual(a = [], b = []) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  function hasMetadataChanges() {
    const currentTags = fileInfo?.metadata?.tags || [];
    return editedTitle !== title
      || !tagsEqual(editableTags, currentTags)
      || editableCategory !== (fileInfo?.metadata?.category || '')
      // Закрепление живёт в той же шапке. Без этой строки переключение
      // меняло содержимое в памяти и уходило дальше по коду: saveMetadataFields
      // видел, что метаданные не тронуты, и выходил, ничего не записав.
      || noteIsPinned() !== Boolean(fileInfo?.metadata?.pinned);
  }

  async function fetchBacklinks(filePath = currentFile?.path) {
    if (!filePath || currentFile?.isDir) return [];
    try {
      return await loadBacklinksRequest(filePath);
    } catch (error) {
      console.error('Failed to load backlinks:', error);
      return [];
    }
  }

  async function loadBacklinks(filePath = currentFile?.path) {
    backlinks = await fetchBacklinks(filePath);
  }

  async function openLinkedNote(item) {
    if (item?.path) {
      dispatch('navigate', { path: item.path, name: item.name, isDir: false });
      return;
    }
    if (item?.target && can('links.resolve')) {
      try {
        const res = await resolveWikiLink(item.target);
        if (res?.found && res?.path) {
          dispatch('navigate', { ...(res.id ? { id: res.id } : {}), path: res.path, name: res.name || item.target, isDir: false });
        }
      } catch { /* ignore unresolved link */ }
    }
  }

  // The title is the file's name. Editing it and leaving the field (or pressing Enter) renames the file,
  // and the server rewrites the links to it. A note whose frontmatter title differs from its file name,
  // as imported notes can, keeps both until its title is edited here.
  let titleTouched = false;
  // Reading down a long note folds the big title and the stats into the top row; scrolling back up
  // unfolds them. The toolbar stays where it is.
  // Hysteresis: folding makes the text area taller, which can pull the scroll back a little; unfolding
  // only near the very top keeps the header from flickering at the threshold. A note that barely
  // scrolls is never folded.
  const HEADER_FOLD_AFTER = 28;
  const HEADER_UNFOLD_BEFORE = 16;
  const HEADER_FOLD_MIN_BUFFER = 32;
  const HEADER_FOLD_COOLDOWN_MS = 380;
  const HEADER_UNFOLD_UPWARD_TRAVEL = 44;
  let headerCompact = false;
  let headerFoldHeight = 110;
  let lastScrollTop = 0;
  let upwardScrollTravel = 0;
  let headerFoldLockedUntil = 0;
  let headerFoldSettleTimer = null;
  let lastHeaderFoldPath = '';

  function resetHeaderFold() {
    headerCompact = false;
    lastScrollTop = 0;
    upwardScrollTravel = 0;
    headerFoldLockedUntil = 0;
    if (headerFoldSettleTimer) {
      clearTimeout(headerFoldSettleTimer);
      headerFoldSettleTimer = null;
    }
  }

  function updateHeaderCompact({ top, room }) {
    const now = Date.now();
    const delta = top - lastScrollTop;
    lastScrollTop = top;
    if (delta < 0) upwardScrollTravel += -delta;
    else if (delta > 0) upwardScrollTravel = 0;

    if (now < headerFoldLockedUntil) {
      // If the user flicks all the way back to the top during the fold animation,
      // unfold once the transition finishes so the header never stays stuck folded at top=0.
      if (headerCompact && top <= HEADER_UNFOLD_BEFORE && !headerFoldSettleTimer) {
        headerFoldSettleTimer = setTimeout(() => {
          headerFoldSettleTimer = null;
          if (headerCompact && lastScrollTop <= HEADER_UNFOLD_BEFORE) {
            headerCompact = false;
            upwardScrollTravel = 0;
            headerFoldLockedUntil = Date.now() + HEADER_FOLD_COOLDOWN_MS;
          }
        }, Math.max(20, headerFoldLockedUntil - now));
      }
      return;
    }

    const minRoom = Math.max(120, Math.round(headerFoldHeight || 110) + HEADER_FOLD_MIN_BUFFER);
    if (!headerCompact && delta > 0 && top > HEADER_FOLD_AFTER && room > minRoom) {
      headerCompact = true;
      upwardScrollTravel = 0;
      headerFoldLockedUntil = now + HEADER_FOLD_COOLDOWN_MS;
    } else if (
      headerCompact
      && (top <= HEADER_UNFOLD_BEFORE || (top <= 120 && upwardScrollTravel >= HEADER_UNFOLD_UPWARD_TRAVEL))
      && (delta < 0 || top <= 2)
    ) {
      headerCompact = false;
      upwardScrollTravel = 0;
      headerFoldLockedUntil = now + HEADER_FOLD_COOLDOWN_MS;
    }
  }
  $: if ((currentFile?.path || '') !== lastHeaderFoldPath) {
    lastHeaderFoldPath = currentFile?.path || '';
    resetHeaderFold();
  }
  let mobileEditMode = false;
  let lastMobileModePath = '';
  $: if ((currentFile?.path || '') !== lastMobileModePath) {
    lastMobileModePath = currentFile?.path || '';
    mobileEditMode = Boolean(footerPhone && lastMobileModePath && $focusNoteBody === lastMobileModePath);
    if (footerPhone && !mobileEditMode) formatToolbarOpen = false;
  }
  $: mobileReadMode = !localMode && footerPhone && !rawMode && !splitMode && !inConflict && !lockedFilePath && !cloudCopyHandoff && !mobileEditMode;
  $: richEditable = !cloudCopyHandoff && !mobileReadMode;
  $: canMobileEditToggle = !localMode && footerPhone && !rawMode && !splitMode && !inConflict && !lockedFilePath && !cloudCopyHandoff;

  async function enterMobileEditMode() {
    if (!footerPhone || cloudCopyHandoff || inConflict || lockedFilePath) return;
    mobileEditMode = true;
    await tick();
    richEditor?.focusWithoutScroll?.();
  }

  function exitMobileEditMode() {
    if ($asrState.status !== 'idle') void tinyAsr.stop();
    formatToolbarOpen = false;
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    flushEditorMarkdown();
    void flushPendingEdits();
    mobileEditMode = false;
  }
  const fileBaseName = (path) => String(path || '').split('/').pop().replace(/\.md$/i, '');

  async function commitTitle() {
    if (!titleTouched || !currentFile?.path || currentFile.isDir || inConflict) return;
    titleTouched = false;
    const filePath = currentFile.path;
    const currentName = fileBaseName(filePath);
    const next = editedTitle.trim();
    if (!next) {
      editedTitle = currentName;
      return;
    }
    if (next === currentName) return;
    const problem = fileNameProblem(next);
    if (problem) {
      saveMessage = $localizedText.sidebar.nameProblem(problem);
      editedTitle = currentName;
      return;
    }
    try {
      // The frontmatter title follows the name first, so the card and search do not keep the old one.
      editedTitle = next;
      await saveMetadataFields();
      await flushPendingEdits();
      // Renaming the file is a Local surface (notes.rename); in Cloud the title
      // lives in the frontmatter the metadata save just wrote.
      if (collabSession) collabSession.sendTitle(next);
      if (can('notes.rename')) {
        const data = await renameItemRequest(loadedRef || currentFile || filePath, `${next}.md`);
        announceNoteLinksUpdated(data);
        const nextId = data?.id || loadedRef?.id;
        if (!localMode && data?.path && data.path !== filePath) {
          loadedFilePath = data.path;
          loadedRef = loadedRef ? { ...loadedRef, ...(nextId ? { id: nextId } : {}), path: data.path, name: data.name } : { ...(nextId ? { id: nextId } : {}), path: data.path, name: data.name };
          if (displayedFile) displayedFile = { ...displayedFile, ...(nextId ? { id: nextId } : {}), path: data.path, name: data.name };
          if (currentFile?.path === filePath) currentFile = { ...currentFile, ...(nextId ? { id: nextId } : {}), path: data.path, name: data.name };
        }
        dispatch('renamed', { ...(nextId ? { id: nextId } : {}), oldPath: filePath, path: data.path, name: data.name, isDir: false });
      }
    } catch (error) {
      saveMessage = isTrashedNameClash(error)
        ? $localizedText.sidebar.errors.trashedName
        : error?.status === 409
        ? $localizedText.sidebar.errors.duplicateNote
        : $localizedText.sidebar.errors.rename(error?.message || String(error));
      editedTitle = currentName;
    }
  }

  function finishTitle() {
    // Enter moves on to the text, as in a document: the title is done.
    if (rawMode || splitMode) {
      document.querySelector('[data-testid="raw-source"]')?.focus?.();
      return;
    }
    richEditor?.focusStart?.();
  }

  // A link that leads nowhere creates its note, as Obsidian does: in the folder the link names, or at the top.
  // A note of that name made meanwhile is opened instead of a copy.
  // Wiki resolve/create controls require links.resolve; hidden in this Cloud slice.
  async function createLinkedNote({ title, category }) {
    if (!title || !can('links.resolve')) return;
    try {
      const note = await createNoteRequest({ title, category, tags: [], content: '', openIfExists: true });
      openLinkedNote({ path: note.path, name: note.name || title });
    } catch (error) {
      console.error('Failed to create the linked note:', error);
      saveMessage = $localizedText.editor.linkedNoteFailed;
    }
  }

  // Mentions and the local graph are read next to the backlinks. A failed read leaves them empty.
  async function fetchConnections(filePath = currentFile?.path) {
    const empty = { mentions: [], graph: { nodes: [], edges: [] } };
    if (!filePath || currentFile?.isDir) return empty;
    try {
      const [mentions, graph] = await Promise.all([
        loadUnlinkedMentionsRequest(filePath),
        loadNeighborsRequest(filePath),
      ]);
      return {
        mentions: Array.isArray(mentions) ? mentions : [],
        graph: Array.isArray(graph?.nodes) ? graph : empty.graph,
      };
    } catch (error) {
      console.error('Failed to load connections:', error);
      return empty;
    }
  }

  async function refreshConnections() {
    if (!loadedFilePath) return;
    const [nextBacklinks, nextConnections] = await Promise.all([
      fetchBacklinks(loadedFilePath),
      fetchConnections(loadedFilePath),
    ]);
    backlinks = nextBacklinks;
    unlinkedMentions = nextConnections.mentions;
    neighborhood = nextConnections.graph;
  }

  // Links the mention in another note to this note. The lists are read again either way.
  async function linkMention(item) {
    if (!item?.path || !loadedFilePath || !can('links.resolve')) return;
    linkMentionFailed = false;
    try {
      announceNoteLinksUpdated(await linkMentionRequest(item.path, loadedFilePath));
    } catch (error) {
      console.error('Failed to link mention:', error);
      linkMentionFailed = true;
    }
    await refreshConnections();
  }

  $: relatedCount = new Set([
    ...backlinks.map((item) => item.path),
    ...neighborhood.nodes.filter((node) => !node.center).map((node) => node.path),
    ...unlinkedMentions.map((item) => item.path),
  ]).size;
  $: graphLayout = layoutLocalGraph(neighborhood);
  $: relatedList = relatedRows(neighborhood, backlinks);
  // The due date has its own button in this bar; counted again under Properties it read as two settings.
  $: customProperties = (fileInfo?.properties || []).filter((property) => !['due', 'monos-favorite'].includes(String(property.key).toLowerCase()));

  onMount(() => {
    const onOfflineNoteSynced = (event) => {
      const detail = event?.detail;
      if (!detail?.localId || !detail?.ref?.id) return;
      if (loadedRef?.id === detail.localId || currentFile?.id === detail.localId) {
        loadedRef = detail.ref;
        if (detail.ref.path) loadedFilePath = detail.ref.path;
        if (detail.ref.version) diskVersion = detail.ref.version;
        if (detail.ref.modified && fileInfo) fileInfo = { ...fileInfo, modified: detail.ref.modified };
        if (typeof window !== 'undefined' && window.location?.pathname === `/notes/${detail.localId}`) {
          window.history.replaceState({}, '', `/notes/${encodeURIComponent(detail.ref.id)}`);
        }
        saveMessage = $localizedText.editor.saved;
      }
    };
    const onOfflineNoteUpdated = (event) => {
      const detail = event?.detail;
      if (!detail?.noteId) return;
      if (loadedRef?.id === detail.noteId || currentFile?.id === detail.noteId) {
        if (detail.version) diskVersion = detail.version;
        if (loadedRef) {
          loadedRef = {
            ...loadedRef,
            ...(detail.ref || {}),
            ...(detail.version ? { version: detail.version } : {}),
            ...(detail.modified ? { modified: detail.modified } : {}),
          };
        }
        if (detail.modified && fileInfo) fileInfo = { ...fileInfo, modified: detail.modified };
        if (!hasUnsavedChanges() || (typeof detail.syncedContent === 'string' && editedContent === detail.syncedContent)) {
          if (typeof detail.syncedContent === 'string') content = detail.syncedContent;
          lastSaved = new Date();
          if (saveMessage === $localizedText.cloud.offline.savedOffline) {
            saveMessage = $localizedText.editor.saved;
          }
        }
      }
    };
    const onOfflineNotePathChanged = (event) => {
      const detail = event?.detail;
      const nextPath = detail?.result?.path;
      if (!detail?.noteId || !nextPath) return;
      if (loadedRef?.id === detail.noteId || currentFile?.id === detail.noteId) {
        const nextName = nextPath.split('/').pop()?.replace(/\.md$/i, '') || '';
        loadedFilePath = nextPath;
        if (loadedRef) loadedRef = { ...loadedRef, path: nextPath, ...(nextName ? { name: nextName } : {}) };
        if (fileInfo) fileInfo = { ...fileInfo, path: nextPath, ...(nextName ? { name: nextName } : {}) };
      }
    };
    window.addEventListener('monos:offline-note-synced', onOfflineNoteSynced);
    window.addEventListener('monos:offline-note-updated', onOfflineNoteUpdated);
    window.addEventListener('monos:offline-note-path-changed', onOfflineNotePathChanged);
    return () => {
      window.removeEventListener('monos:offline-note-synced', onOfflineNoteSynced);
      window.removeEventListener('monos:offline-note-updated', onOfflineNoteUpdated);
      window.removeEventListener('monos:offline-note-path-changed', onOfflineNotePathChanged);
    };
  });

  let e2eeAttachmentsEpoch = 0;
  const e2eeAttachments = createE2eeAttachmentResolver({ onReady: () => { e2eeAttachmentsEpoch += 1; } });

  function editorImageSrc(src) {
    const raw = displayImageSrc(visibleFile?.path, src);
    return raw.startsWith('/api/') && isE2eeAttachmentPath(raw) ? e2eeAttachments.resolve(raw) : raw;
  }
  // A new function per decrypted file: the surfaces that draw attachments repaint when it changes.
  $: resolveEditorImageSrc = ((_epoch) => (src) => editorImageSrc(src))(e2eeAttachmentsEpoch);

  function resolveEditorImagePath(src) {
    return resolveMarkdownImagePath(visibleFile?.path, src);
  }

  function markFileSaved(ref, response = {}) {
    const filePath = pathOfRef(ref);
    const modified = response?.modified || new Date().toISOString();
    if (loadedFilePath === filePath) {
      fileInfo = fileInfo ? { ...fileInfo, modified } : fileInfo;
      if (response?.version) diskVersion = response.version;
    }
    const detail = {
      ...(loadedRef?.id || currentFile?.id ? { id: loadedRef?.id || currentFile?.id } : {}),
      path: filePath,
      title: editedTitle || title || '',
      modified,
      savedAt: Date.now(),
    };
    // The rename-coordination announcement is a Local surface; the save signal
    // and the event stay mode-neutral.
    if (localMode) announceNoteContentChanged(filePath);
    noteSaveSignal.set(detail);
    dispatch('fileSaved', detail);
  }

  async function handleImageFile(file) {
    if (!can('attachments')) return null;
    const filePath = visibleFile?.path || currentFile?.path;
    if (!filePath) return null;
    formatToast = $locale === 'ru' ? 'Загрузка изображения…' : 'Uploading image…';
    if (formatToastTimer) clearTimeout(formatToastTimer);
    try {
      const converted = await convertImageToWebp(file, { name: imageNameFor(file) });
      let uploadFile = converted;
      let uploadName = converted.name;
      const e2eePass = fileInfo?.e2ee ? getActiveE2eePassphrase() : null;
      if (e2eePass && typeof converted.arrayBuffer === 'function') {
        const encBytes = await encryptE2eeAttachment(new Uint8Array(await converted.arrayBuffer()), e2eePass, { mime: converted.type || 'image/webp', name: converted.name });
        uploadName = converted.name.toLowerCase().endsWith('.e2ee') ? converted.name : `${converted.name}.e2ee`;
        uploadFile = new File([encBytes], uploadName, { type: 'application/octet-stream' });
      }
      const uploaded = await uploadAttachment(filePath, uploadFile, uploadName);
      formatToast = '';
      // Do not insert into a different note if the user switched while uploading.
      if ((visibleFile?.path || currentFile?.path) !== filePath) return null;
      return uploaded;
    } catch (error) {
      console.error('Image upload failed:', error);
      formatToast = $localizedText.editor.imageUploadFailed;
      if (formatToastTimer) clearTimeout(formatToastTimer);
      formatToastTimer = setTimeout(() => formatToast = '', 3000);
      return null;
    }
  }

  function openImageRename(event) {
    if (!can('attachments')) return;
    if (!event.detail?.path) return;
    imageRename = event.detail;
    attachmentNewName = event.detail.path.split('/').pop() || '';
  }

  // A PDF is attached as it is (no picture conversion), next to the note.
  async function handleDocumentFile(file) {
    if (!can('attachments')) return null;
    const filePath = visibleFile?.path || currentFile?.path;
    if (!filePath) return null;
    try {
      let uploadFile = file;
      let uploadName = file.name;
      const e2eePass = fileInfo?.e2ee ? getActiveE2eePassphrase() : null;
      if (e2eePass && typeof file.arrayBuffer === 'function') {
        const encBytes = await encryptE2eeAttachment(new Uint8Array(await file.arrayBuffer()), e2eePass, { mime: file.type || 'application/octet-stream', name: file.name });
        uploadName = file.name.toLowerCase().endsWith('.e2ee') ? file.name : `${file.name}.e2ee`;
        uploadFile = new File([encBytes], uploadName, { type: 'application/octet-stream' });
      }
      return await uploadAttachment(filePath, uploadFile, uploadName);
    } catch (error) {
      console.error('Attachment upload failed:', error);
      formatToast = $localizedText.editor.attachmentUploadFailed;
      if (formatToastTimer) clearTimeout(formatToastTimer);
      formatToastTimer = setTimeout(() => formatToast = '', 3000);
      return null;
    }
  }

  async function saveImageRename() {
    // Enter in the field and the save button share this path: a second Enter while the rename is in
    // flight would rename the same path again and fail against the result of the first.
    if (imageRenameBusy) return;
    imageRenameBusy = true;
    try {
      return await saveWriter.saveImageRename({
        filePath: visibleFile?.path || loadedFilePath || currentFile?.path,
        imagePath: imageRename?.path,
        newName: attachmentNewName.trim(),
        hasProblem: Boolean(attachmentProblem),
      });
    } finally {
      imageRenameBusy = false;
    }
  }

  async function loadFile() {
    // Back on the resolved source: its genuine conflict boundary re-arms.
    if (cloudResolvedSource && (currentFile?.path === cloudResolvedSource.path || currentFile?.id === cloudResolvedSource.id)) {
      cloudResolvedSource = null;
    }
    return loadLifecycle.load();
  }

  async function savePendingLoadedFile(filePath) {
    if (!filePath || loadedFilePath !== filePath) return true;
    // Save-as-copy handoff: the original's dirty text already rode the copy POST. The
    // previous-note flush must neither write the original again nor block the copy load.
    if (cloudCopyHandoff && filePath === cloudCopyHandoff.sourcePath) return true;
    flushEditorMarkdown();
    return flushPendingEdits();
  }

  function scheduleAutosave() {
    // While the Cloud conflict modal is open nothing autosaves: the person chooses first.
    // The save-as-copy handoff suspends autosave the same way until the copy is adopted.
    // Active real-time Yjs collaboration persists through WebSocket checkpoints instead of REST PUT.
    if (cloudConflict || cloudCopyHandoff || collabSession) return;
    saveLifecycle.scheduleAutosave();
  }

  /**
   * Write whatever the editor still holds before the window goes away. The
   * autosave timer would otherwise be dropped with the page, taking the last
   * edits (up to AUTOSAVE_DELAY old) with it. Waits briefly for a save already
   * in flight, then saves through the same guarded path as autosave.
   */
  async function flushPendingEdits() {
    return saveLifecycle.flushPending();
  }

  /**
   * Apply per-region choices made in the conflict view.
   *
   * The result is composed from the raw file text, never from the editor, so
   * everything outside a conflict survives byte-for-byte. The backend writes it
   * and stages the path so git can finish the merge.
   */
  const baseFor = (filePath) => (loadedFilePath === filePath ? diskVersion : '');

  /**
   * Save, and when a sync changed the file since this editor read it, combine the two instead of writing
   * over the other device's edit: parts changed on one side are taken, parts changed on both become a
   * conflict to resolve. `content` is the text the edit started from.
   *
   * Cloud never takes that merge branch: a 409 note_changed is refused explicitly — the save
   * lifecycle suspends and the conflict modal opens (enterCloudConflict). No automatic retry,
   * last-write-wins or silent merge exists there.
   */
  async function saveOrCombine(ref, text, options = {}) {
    const filePath = pathOfRef(ref);
    if (!localMode) {
      try {
        return await saveFileContent(ref, text, baseFor(filePath), options);
      } catch (error) {
        if (isNoteChangedError(error)) void enterCloudConflict(ref);
        throw error;
      }
    }
    try {
      return await saveFileContent(ref, text, baseFor(filePath), options);
    } catch (error) {
      if (error?.status !== 409 || !error.body?.changed) throw error;
      // The marker lines carry the device names too, so the file itself says whose each side is.
      const sides = error.body.sides || null;
      const merged = mergeThreeWay(content, text, error.body.content, {
        ours: sides?.ours?.device || 'this device',
        theirs: sides?.theirs?.device || 'synced',
      });
      const saved = await saveFileContent(ref, merged.text, error.body.version);
      if (loadedFilePath === filePath) {
        content = merged.text;
        // Typing that arrived while the save was out is not dropped: it is applied on top only if nothing else changed.
        editedContent = editedContent === text ? merged.text : editedContent;
        diskVersion = saved?.version || '';
        conflictCount = summarizeConflicts(content).count;
        if (conflictCount > 0) conflictSides = sides;
        const other = sides?.theirs?.device || '';
        showToast(conflictCount > 0 ? $localizedText.editor.syncedWhileOpenConflict(other) : $localizedText.editor.syncedWhileOpenMerged(other), 7000);
      }
      void refreshConflicts();
      return saved;
    }
  }

  // --- The Cloud stale-write boundary ----------------------------------------
  // A 409 note_changed never merges, retries or autosaves silently: the save
  // lifecycle suspends (inConflict covers the open modal) and the person chooses
  // between reloading the latest, saving a copy, or merging by hand.

  function cloudConflictIsCurrent(conflict) {
    return Boolean(cloudConflict) && cloudConflict.ref === conflict.ref;
  }

  async function enterCloudConflict(ref) {
    if (localMode || cloudConflict) return;
    // A save-as-copy handoff owns the transition: no conflict UI opens while it runs, and a
    // late note_changed for the already-resolved source must not reopen the modal.
    if (cloudCopyHandoff) return;
    if (cloudResolvedSource && (pathOfRef(ref) === cloudResolvedSource.path || ref?.id === cloudResolvedSource.id)) return;
    saveLifecycle.cancelAutosave();
    saveLifecycle.cancelSavedMessageTimer();
    const conflict = { ref, localText: editedContent, latestContent: '', latestVersion: '', error: '', busy: true };
    cloudConflict = conflict;
    try {
      const snapshot = await vault.adapter.readNote(ref);
      if (!cloudConflictIsCurrent(conflict)) return;
      cloudConflict = {
        ...conflict,
        busy: false,
        latestContent: snapshot?.content ?? '',
        latestVersion: snapshot?.version ?? snapshot?.ref?.version ?? '',
      };
    } catch (fetchError) {
      // The dirty text stays on screen; the failure is said plainly, localized.
      if (!cloudConflictIsCurrent(conflict)) return;
      cloudConflict = { ...conflict, busy: false, error: $localizedText.editor.cloudConflict.loadLatestFailed };
    }
  }

  function adoptCloudSnapshot(snapshot) {
    const nextContent = snapshot?.content ?? '';
    content = nextContent;
    editedContent = nextContent;
    diskVersion = snapshot?.version ?? snapshot?.ref?.version ?? '';
    if (snapshot?.info) fileInfo = snapshot.info;
    conflictCount = summarizeConflicts(nextContent).count;
    if (snapshot?.ref) loadedRef = snapshot.ref;
  }

  async function cloudConflictReload() {
    const conflict = cloudConflict;
    if (!conflict || conflict.busy) return;
    cloudConflict = { ...conflict, busy: true, error: '' };
    try {
      // Re-read at confirmation time: the server may have moved on since the modal opened.
      const snapshot = await vault.adapter.readNote(conflict.ref);
      if (!cloudConflictIsCurrent(conflict)) return;
      adoptCloudSnapshot(snapshot);
      cloudConflict = null;
      if (failedLoadPath && currentFile?.path === failedLoadPath && loadedFilePath !== currentFile.path) {
        failedLoadPath = null;
      }
    } catch (error) {
      if (!cloudConflictIsCurrent(conflict)) return;
      cloudConflict = { ...conflict, busy: false, error: $localizedText.editor.cloudConflict.loadLatestFailed };
    }
  }

  async function cloudConflictSaveAsCopy() {
    const conflict = cloudConflict;
    if (!conflict || conflict.busy) return;
    cloudConflict = { ...conflict, busy: true, error: '' };
    // The handoff suspends every write that could still target the original: the autosave and
    // saved-message timers and the debounced metadata save are cancelled now, and the handoff
    // marker below keeps the save guards engaged until the copy snapshot is adopted.
    saveLifecycle.cancelAutosave();
    saveLifecycle.cancelSavedMessageTimer();
    metadataSaver.cancel();
    const portablePath = conflict.ref?.portablePath || portablePathOf(pathOfRef(conflict.ref));
    for (const candidate of copyPathCandidates(portablePath, 100)) {
      try {
        // A new UUID next to the original; the original is never written.
        const createdRef = await vault.adapter.createNoteAt({ portablePath: candidate, content: conflict.localText });
        if (!cloudConflictIsCurrent(conflict)) return;
        // Resolved-source transition: the modal closes now, but the handoff marker — not the
        // modal — holds every original-targeting write suspended until the copy is adopted.
        cloudCopyHandoff = {
          sourceRef: conflict.ref,
          sourcePath: pathOfRef(conflict.ref),
          copyRef: createdRef,
          copyPath: pathOfRef(createdRef),
          copyId: createdRef?.id ?? null,
          copyRouteSeen: false,
          localText: conflict.localText,
          latestContent: conflict.latestContent,
          latestVersion: conflict.latestVersion,
        };
        cloudConflict = null;
        // The whole new ref rides the existing navigate event.
        dispatch('navigate', createdRef);
        return;
      } catch (error) {
        if (isNoteExistsError(error)) continue;
        if (cloudConflictIsCurrent(conflict)) {
          cloudConflict = { ...conflict, busy: false, error: $localizedText.editor.cloudConflict.copyFailed };
        }
        return;
      }
    }
    if (cloudConflictIsCurrent(conflict)) {
      cloudConflict = { ...conflict, busy: false, error: $localizedText.editor.cloudConflict.copyFailed };
    }
  }

  // --- The save-as-copy handoff reactives ------------------------------------------------
  // The copy route was actually requested: only after this does a requested route that is no
  // longer the copy mean the person navigated away mid-handoff, rather than the route simply
  // not having caught up with the copy POST yet.
  $: if (cloudCopyHandoff && !cloudCopyHandoff.copyRouteSeen && requestedRouteKey && (requestedRouteKey === cloudCopyHandoff.copyId || requestedRouteKey === cloudCopyHandoff.copyRef?.id)) {
    cloudCopyHandoff = { ...cloudCopyHandoff, copyRouteSeen: true };
  }
  // Adoption: the copy snapshot is on screen. The handoff ends and the resolved source is
  // remembered, so a late note_changed for the original cannot reopen the modal.
  $: if (cloudCopyHandoff && !isLoading && (currentFile?.path === cloudCopyHandoff.copyPath || currentFile?.id === cloudCopyHandoff.copyId) && (loadedFilePath === cloudCopyHandoff.copyPath || loadedRef?.id === cloudCopyHandoff.copyId)) {
    cloudResolvedSource = { path: cloudCopyHandoff.sourcePath, id: cloudCopyHandoff.sourceRef?.id ?? null };
    cloudCopyHandoff = null;
  }
  function restoreCloudCopyConflict(handoff) {
    cloudCopyHandoff = null;
    const conflict = {
      ref: handoff.sourceRef,
      // The surface is read-only during the handoff, so the handoff's own snapshot is the
      // authoritative pre-handoff dirty text: a source snapshot adopted during navigation
      // cannot replace it before the modal opens.
      localText: handoff.localText,
      latestContent: handoff.latestContent,
      latestVersion: handoff.latestVersion,
      busy: false,
      error: '',
    };
    cloudConflict = conflict;
    void refreshCloudConflictLatest(conflict, { exactIdentity: true });
  }
  // NotePage route failure: openRoute rejected before currentFile could swap to the copy.
  // Only the explicit error for the active handoff's requested UUID may restore the modal;
  // a normal pending copy GET has routeError = null and leaves the handoff untouched.
  $: if (cloudCopyHandoff && routeError && requestedRouteKey && (requestedRouteKey === cloudCopyHandoff.copyId || requestedRouteKey === cloudCopyHandoff.copyRef?.id)) {
    restoreCloudCopyConflict(cloudCopyHandoff);
  }
  // Editor-level route failure: the copy became current, but its own read failed. Restore
  // the explicit dirty conflict rather than writing the source.
  $: if (cloudCopyHandoff && failedLoadPath && (currentFile?.path === cloudCopyHandoff.copyPath || currentFile?.id === cloudCopyHandoff.copyId) && (failedLoadPath === cloudCopyHandoff.copyPath || (currentFile?.path === failedLoadPath && loadedFilePath === cloudCopyHandoff.sourcePath))) {
    restoreCloudCopyConflict(cloudCopyHandoff);
  }
  // Navigation away from the copy mid-handoff: the person went back to the source — still
  // mounted and settled — or asked for a newer route that failed. Restore the explicit dirty
  // conflict instead of leaving a hidden handoff. A normal pending copy GET never gets here
  // (its requested key is the copy's), and a clean opening of a different note never restores
  // over that note (the clearance below owns that case).
  $: if (cloudCopyHandoff && cloudCopyHandoff.copyRouteSeen && requestedRouteKey && requestedRouteKey !== cloudCopyHandoff.copyId && requestedRouteKey !== cloudCopyHandoff.copyRef?.id) {
    const handoff = cloudCopyHandoff;
    const requestedIsSource = requestedRouteKey === handoff.sourceRef?.id || requestedRouteKey === handoff.sourcePath;
    const onSource = currentFile?.path === handoff.sourcePath || currentFile?.id === handoff.sourceRef?.id;
    const sourceSettled = requestedIsSource && onSource && !isLoading && (loadedFilePath === handoff.sourcePath || loadedRef?.id === handoff.sourceRef?.id);
    if (sourceSettled || routeError) restoreCloudCopyConflict(handoff);
  }
  // The person moved on to a different note mid-handoff and it settled: the copy POST already
  // carries the dirty text, so the suspension simply ends. The source is never cleared here —
  // the explicit restore above owns that case.
  $: if (cloudCopyHandoff && !isLoading && currentFile?.path && currentFile.path !== cloudCopyHandoff.copyPath && currentFile.id !== cloudCopyHandoff.copyId) {
    const onSource = currentFile.path === cloudCopyHandoff.sourcePath || currentFile.id === cloudCopyHandoff.sourceRef?.id;
    const settledHere = currentFile.path === loadedFilePath || currentFile.path === failedLoadPath;
    if (settledHere && !onSource) cloudCopyHandoff = null;
  }

  async function refreshCloudConflictLatest(conflict, { exactIdentity = false } = {}) {
    const isActive = () => (exactIdentity ? cloudConflict === conflict : cloudConflictIsCurrent(conflict));
    try {
      const snapshot = await vault.adapter.readNote(conflict.ref);
      if (!isActive()) return;
      cloudConflict = {
        ...conflict,
        busy: false,
        latestContent: snapshot?.content ?? '',
        latestVersion: snapshot?.version ?? snapshot?.ref?.version ?? '',
      };
    } catch {
      if (!isActive()) return;
      cloudConflict = {
        ...conflict,
        ...(exactIdentity ? {} : { busy: false }),
        error: $localizedText.editor.cloudConflict.loadLatestFailed,
      };
    }
  }

  async function cloudConflictMergeSubmit(event) {
    const conflict = cloudConflict;
    if (!conflict || conflict.busy) return;
    const mergedText = event.detail?.content ?? '';
    cloudConflict = { ...conflict, busy: true, error: '' };
    try {
      // The original updates only on this explicit submit, against the latest version.
      const saved = await vault.adapter.updateNote(conflict.ref, { content: mergedText, baseVersion: conflict.latestVersion });
      if (!cloudConflictIsCurrent(conflict)) return;
      adoptCloudSnapshot({ content: mergedText, version: saved?.version ?? conflict.latestVersion, ref: saved?.ref ?? conflict.ref, info: null });
      markFileSaved(conflict.ref, saved);
      cloudConflict = null;
    } catch (error) {
      if (!cloudConflictIsCurrent(conflict)) return;
      if (isNoteChangedError(error)) {
        // A second 409: refresh the latest and leave the modal open.
        await refreshCloudConflictLatest(conflict);
        return;
      }
      cloudConflict = { ...conflict, busy: false, error: $localizedText.editor.cloudConflict.mergeFailed };
    }
  }

  /** After a sync: the open note reads its file again, unless it holds edits not yet saved (those combine on save). */
  async function reloadAfterPull() {
    return reloadAfterPullCtl.reloadAfterPull();
  }

  /** This note's entry in the server's conflict list, or null. */
  async function fetchConflictEntry(filePath) {
    return conflictResolver.fetchConflictEntry(filePath);
  }

  function applyConflictEntry(entry) {
    const state = conflictStateFrom(entry);
    conflictSides = state.sides;
    deletedConflict = state.deletedConflict;
  }

  async function loadConflictSides(filePath) {
    return conflictResolver.loadConflictSides(filePath);
  }

  /** A locked note's conflict: keep one sealed side whole, or save the merged text (sealed by the server). */
  async function resolveLockedConflict(body) {
    return conflictResolver.resolveLocked(body);
  }

  /** Keep the note or let the deletion stand (ConflictDeletedView), then send the result. */
  async function resolveDeletedConflict(event) {
    return conflictResolver.resolveDeleted(event.detail.side);
  }

  function showToast(message, ms = 3000) {
    formatToast = message;
    if (formatToastTimer) clearTimeout(formatToastTimer);
    formatToastTimer = setTimeout(() => formatToast = '', ms);
  }

  /**
   * A resolved conflict is only half done until the other devices have it. When sync sends changes on its
   * own, the result goes out now; otherwise the person is told when it will.
   */
  async function sendResolution(whole) {
    return conflictResolver.sendResolution(whole);
  }

  async function applyConflictResolution(event) {
    return conflictResolver.applyResolution({ choices: event.detail?.choices || {}, whole: event.detail?.whole });
  }

  // One line for six different refusals said nothing: the server named the reason, and it was thrown away.
  // The code in the answer says which 403 it is, so a request from another address is not blamed on the path.
  function saveFailureMessage(error) {
    const reason = $localizedText.editor.saveFailedReason(error?.status, error?.body?.code);
    return reason ? `${$localizedText.editor.saveFailed}: ${reason}` : $localizedText.editor.saveFailed;
  }

  async function saveContent(options) {
    return saveWriter.saveContent(options);
  }

  function handleKeydown(e) {
    const hasOpenModal = Boolean(
      cloudConflict
      || imageRename
      || showHistory
      || lightboxState
      || (typeof document !== 'undefined' && document.querySelector('[aria-modal="true"]')),
    );
    if (!hasOpenModal && ((e.metaKey || e.ctrlKey) && ((e.altKey && String(e.key || '').toLowerCase() === 'f') || (!e.shiftKey && !e.altKey && String(e.key || '').toLowerCase() === 'h')))) {
      if (!rawMode && !splitMode) {
        e.preventDefault();
        richEditor?.openFindReplace?.();
        return;
      }
    }
    const action = resolveEditorShortcut(e, {
      hasOpenModal,
      dictationStatus: $asrState.status,
      dictationAvailable,
      sourceAvailable: Boolean(loadedFilePath) && !inConflict && !fileInfo?.locked,
      showFormatToolbarToggle: !localMode && !rawMode && !splitMode && !inConflict && !lockedFilePath && !cloudCopyHandoff,
      outlineAvailable: !inConflict,
      showCommentsButton,
    });
    if (!action) return;
    e.preventDefault();
    if (action === 'save') { saveContent(); return; }
    if (action === 'dictation-finish') { void tinyAsr.stop(); return; }
    if (action === 'dictation-toggle') { toggleDictation(); return; }
    if (action === 'dictation-next-lang') { void tinyAsr.setLang(nextDictationLang($asrState.lang, $asrState.recentLangs)); return; }
    if (action === 'toggle-split') { flushEditorMarkdown(); chooseSplitMode(!splitMode); return; }
    if (action === 'toggle-format-toolbar') { formatToolbarOpen = !formatToolbarOpen; return; }
    if (action === 'toggle-outline') { toggleOutline(); return; }
    if (action === 'toggle-comments') { toggleComments(); }
  }

  $: editedContent, editedTitle, isSaving, scheduleAutosave();

  $: if (fileInfo) editedTitle, scheduleMetadataSave();

  // Tags already in use are offered by the kit's TagInput; it filters them as the person types.
  let knownTags = [];
  async function loadKnownTags() {
    try {
      const tags = await loadTagsRequest();
      knownTags = (Array.isArray(tags) ? tags : []).map((tag) => (typeof tag === 'string' ? tag : tag?.name)).filter(Boolean);
    } catch {
      knownTags = [];
    }
  }
  $: if (propertyPanel === 'tags' && can('tags.list')) void loadKnownTags();

  function togglePinned() {
    const pinning = !noteIsPinned();
    editedContent = setFrontmatterKey(editedContent, 'pinned', pinning ? 'true' : '');
    // The sidebar pin list is a Local store; in Cloud the frontmatter write above is the whole effect.
    if (can('notes.pins')) markPinned(currentFile?.path, pinning, editedTitle);
    void saveMetadataFields();
    // The effect is on the board and in the sidebar, not here: say where to look.
    showToast(pinning ? $localizedText.editor.pinnedToast : $localizedText.editor.unpinnedToast);
  }

  // The note's folder is where its file is: this button shows it and moves the note. (The `category` key in a
  // note's properties is a separate label from older versions; it is left as it is.)
  const folderOf = (notePath) => {
    const parts = String(notePath || '').replace(/^notes\//, '').split('/');
    parts.pop();
    return parts.join('/');
  };
  const folderLabel = (folder) => (folder
    ? folder.split('/').map((part, index) => (index === 0 ? displayFolderName(part, $localizedText) : part)).join(' / ')
    : $localizedText.editor.noFolder);
  $: currentFolder = folderOf(loadedFilePath || currentFile?.path);
  // The bottom bar names the folder, not the note: the note's name is already the title above.
  $: currentFolderLabel = folderLabel(currentFolder);

  // The hints of the property buttons: the name of the field and, if it has one, its value.
  $: tagsLabel = editableTags.length
    ? `${$localizedText.editor.propertyTags}: ${editableTags.map((tag) => `#${tag}`).join(' ')}`
    : $localizedText.editor.propertyTags;
  $: dueFieldLabel = dueDate ? `${$localizedText.editor.propertyDue}: ${dueLabelOf}` : $localizedText.editor.propertyDue;
  $: propertiesLabel = customProperties.length
    ? `${$localizedText.properties.title}: ${customProperties.length}`
    : $localizedText.properties.title;
  let folderOptions = [];

  async function loadFolderOptions() {
    try {
      const folders = await loadDirectoriesRequest();
      folderOptions = (Array.isArray(folders) ? folders : []).map((raw) => ({ name: folderLabel(raw), raw, count: 0 }));
    } catch {
      folderOptions = [];
    }
  }

  async function moveToFolder(event) {
    if (!can('notes.move')) return;
    const filePath = loadedFilePath || currentFile?.path;
    const rawTyped = String(event.detail || '').trim();
    if (!filePath) return;
    const isRoot = !rawTyped || rawTyped.toLowerCase() === String($localizedText.editor.noFolder || '').toLowerCase();
    const known = isRoot ? { raw: '' } : folderOptions.find((option) => option.name.toLowerCase() === rawTyped.toLowerCase());
    const target = isRoot ? '' : (known ? known.raw : rawTyped.replace(/\s*\/\s*/g, '/').replace(/^\/+|\/+$/g, ''));
    if (target === currentFolder) return;
    const name = filePath.split('/').pop();
    try {
      await flushPendingEdits();
      if (!known && target) await createFolderRequest(`notes/${target}`);
      const moved = await moveItemRequest(loadedRef || currentFile || filePath, target ? `notes/${target}` : 'notes');
      propertyPanels.reset();
      const nextPath = moved?.path || (target ? `notes/${target}/${name}` : `notes/${name}`);
      const nextId = moved?.id || loadedRef?.id || currentFile?.id;
      if (!localMode && nextPath !== filePath) {
        loadedFilePath = nextPath;
        loadedRef = loadedRef ? { ...loadedRef, ...(nextId ? { id: nextId } : {}), path: nextPath, name } : { ...(nextId ? { id: nextId } : {}), path: nextPath, name };
        if (displayedFile) displayedFile = { ...displayedFile, ...(nextId ? { id: nextId } : {}), path: nextPath, name };
        if (currentFile?.path === filePath) currentFile = { ...currentFile, ...(nextId ? { id: nextId } : {}), path: nextPath, name };
      }
      dispatch('renamed', { ...(nextId ? { id: nextId } : {}), oldPath: filePath, path: nextPath, name, isDir: false });
      showToast($localizedText.editor.movedToFolder(folderLabel(target)));
    } catch (error) {
      showToast(isTrashedNameClash(error)
        ? $localizedText.sidebar.errors.trashedName
        : error?.status === 409 ? $localizedText.editor.moveExists(folderLabel(target)) : $localizedText.editor.moveFailed, 5000);
    }
  }

  async function loadCategorySuggestions() {
    if (!can('tags.list')) { categorySuggestions = []; return; }
    try {
      categorySuggestions = await loadCategoriesRequest();
    } catch (error) {
      // Без подсказок поле продолжает работать как обычное текстовое.
      console.error('Failed to load category suggestions:', error);
      categorySuggestions = [];
    }
  }

  function commitCategory(event) {
    editableCategory = event.detail;
    void saveMetadataFields();
  }

  async function saveMetadataFields() {
    return metadataSaver.save();
  }

  function scheduleMetadataSave() {
    metadataSaver.schedule();
  }

  // The note goes to the trash at once: the move is reversible, and the app's notice offers to undo it.
  async function deleteFile() {
    if (!can('trash')) return;
    const filePath = currentFile?.path;
    if (!filePath || isDeleting) return;
    const note = trashedNote(filePath, currentFile?.name);
    try {
      isDeleting = true;
      await deleteFileRequest(filePath);
      announceTrashed([note]);
      if (currentFile?.path === filePath || loadedFilePath === filePath) {
        dispatch('fileDeleted');
        dispatch('syncComplete');
      }
    } catch (error) {
      saveMessage = $localizedText.editor.deleteError(error.message);
    } finally {
      isDeleting = false;
    }
  }

  function handleOutlineNavigate(event) {
    const { text, occurrence = 0 } = event.detail || {};
    outlineOpen = false;
    if (!text) return;
    if (splitMode && splitEditor) {
      splitEditor.scrollToHeadingText?.(text, occurrence);
      return;
    }
    if (!richEditor) return;
    if (!richEditor.scrollToHeadingText?.(text, occurrence)) {
      // fallback: попробуем найти по anchor id, если рендерер когда-то добавит
      const target = document.getElementById(event.detail.anchor || '');
      if (target) target.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
    }
  }

  async function setNoteColor(color) {
    if (!can('notes.color')) return;
    if (!currentFile?.path || isColorSaving) return;
    const filePath = currentFile.path;
    const nextColor = color || '';
    try {
      isColorSaving = true;
      await setItemColorRequest(filePath, nextColor || null);
      if (currentFile?.path !== filePath || loadedFilePath !== filePath) return;
      currentNoteColor = nextColor;
      fileInfo = fileInfo ? { ...fileInfo, color: nextColor || null } : fileInfo;
      dispatch('noteColorChanged', { path: filePath, color: nextColor || null });
    } catch (error) {
      console.error('Failed to recolor note:', error);
      showToast($localizedText.properties.saveFailed, 4000);
    } finally {
      isColorSaving = false;
    }
  }

  function hasUnsavedChanges() {
    return editedContent !== content || editedTitle !== title;
  }

  $: editorState.set({
    path: currentFile?.path || null,
    dirty: hasUnsavedChanges(),
    saving: isSaving,
  });

  // The desktop shell asks the page to flush before it closes the window; see
  // electron/main.cjs. Components are not destroyed on window close, so this hook
  // is the only chance to save then.
  onMount(() => {
    // The desktop shell asks the page to flush before it closes the window; see
    // electron/main.cjs. Components are not destroyed on window close, so this hook
    // is the only chance to save then. A Local shell bridge only.
    const isDesktopCloud = typeof window !== 'undefined' && window.monosDesktop?.mode === 'cloud';
    if (localMode || isDesktopCloud) window.monosFlushPendingEdits = flushPendingEdits;
    // In a browser, leaving the page with unsaved text asks first. The desktop shell
    // saves before it closes, and a prompt there would keep the window from closing.
    const inDesktopShell = /Electron\//.test(navigator.userAgent);
    const warnBeforeLeaving = (event) => {
      flushEditorMarkdown();
      if (!hasUnsavedChanges() && !isSaving) return;
      event.preventDefault();
      event.returnValue = '';
    };
    const resetUnloading = () => { isPageUnloading = false; };
    // In a browser the autosave timer dies with the page: the last second of typing is handed over as the page
    // goes (a keepalive request outlives it), and when the tab is only hidden the ordinary save runs.
    const saveOnPageHide = (event) => {
      isPageUnloading = true;
      if (collabSession) {
        try {
          const body = richEditor?.getMarkdown?.() ?? splitFrontmatter(editedContent).body;
          collabSession.flushCheckpoint(body);
        } catch { /* ignore */ }
        return;
      }
      if (event.persisted) { void flushPendingEdits(); return; }
      const filePath = loadedFilePath;
      if (!filePath || inConflict) return;
      flushEditorMarkdown();
      if (!hasUnsavedChanges()) return;
      try {
        // The whole ref travels: Cloud sends UUID + baseVersion keepalive.
        saveFileContentOnLeave(refForPath(filePath), editedContent, baseFor(filePath));
      } catch {
        // Cloud refuses an unversioned leave-save client-side (base_version_required);
        // the before-unload warning still asks before the page goes.
      }
    };
    const saveWhenHidden = () => {
      if (document.visibilityState !== 'hidden') return;
      flushEditorMarkdown();
      if (hasUnsavedChanges() && !isSaving && !inConflict && !collabSession) void flushPendingEdits();
    };
    if (!inDesktopShell) {
      window.addEventListener('beforeunload', warnBeforeLeaving);
      window.addEventListener('pagehide', saveOnPageHide);
      window.addEventListener('pageshow', resetUnloading);
      document.addEventListener('visibilitychange', saveWhenHidden);
    }
    return () => {
      if (!inDesktopShell) {
        window.removeEventListener('beforeunload', warnBeforeLeaving);
        window.removeEventListener('pagehide', saveOnPageHide);
        window.removeEventListener('pageshow', resetUnloading);
        document.removeEventListener('visibilitychange', saveWhenHidden);
      }
      if (window.monosFlushPendingEdits === flushPendingEdits) delete window.monosFlushPendingEdits;
    };
  });

  // Rename coordination (lib/note-refresh.js): save before the sidebar renames a file,
  // and reload when the server rewrote links or another device/MCP updated the open note.
  onMount(() => {
    const flushOnRequest = (event) => event.detail.pending.push(flushPendingEdits());
    const reloadIfRewritten = (event) => {
      if (loadedFilePath && event.detail.updatedPaths.includes(loadedFilePath)) loadFile();
    };
    const reloadOnPull = () => { void reloadAfterPull(); };
    window.addEventListener(FLUSH_OPEN_NOTE_EVENT, flushOnRequest);
    if (localMode) {
      window.addEventListener(NOTE_LINKS_UPDATED_EVENT, reloadIfRewritten);
    }
    window.addEventListener(NOTES_PULLED_EVENT, reloadOnPull);
    return () => {
      window.removeEventListener(FLUSH_OPEN_NOTE_EVENT, flushOnRequest);
      if (localMode) {
        window.removeEventListener(NOTE_LINKS_UPDATED_EVENT, reloadIfRewritten);
      }
      window.removeEventListener(NOTES_PULLED_EVENT, reloadOnPull);
    };
  });

  // Real-time collaboration & threaded comments for Cloud shared notes.
  let collabSession = null;
  let collabNoteId = '';
  let collabPeers = [];
  let collabStatus = '';
  let collabReady = false;
  let pendingCollabSeed = null;
  let commentsOpen = false;
  // Held in a variable, not awaited in the markup: inside `{#await}` the panel's exit belongs to a block that is thrown
  // away whole, so it vanished where it had slid in.
  let CommentsPanelComp = null;
  $: if (commentsOpen && !CommentsPanelComp) {
    import('./CommentsPanel.svelte')
      .then((module) => { CommentsPanelComp = module.default; })
      .catch(() => { commentsOpen = false; });
  }
  let commentsCount = 0;
  let commentsRefreshTick = 0;
  let commentsQuote = '';
  let commentQuotes = [];
  let highlightCommentId = '';
  let lastCommentQuotesNoteId = '';
  let lastCommentsQueryNote = '';
  const commentPreloader = createCommentPreloader({
    fetchComments: (targetId) => vault.adapter.cloudGet(`/api/cloud/notes/${encodeURIComponent(targetId)}/comments`),
    isCurrent: (targetId) => activeCloudNoteId === targetId,
    onResult: ({ count, quotes }) => {
      commentsCount = count;
      commentQuotes = quotes;
    },
  });

  $: if (activeCloudNoteId !== lastCommentQuotesNoteId) {
    lastCommentQuotesNoteId = activeCloudNoteId;
    commentsCount = Number(fileInfo?.openCommentsCount || 0);
    commentQuotes = [];
    if (activeCloudNoteId && commentsCount > 0 && !commentsOpen) {
      void commentPreloader.preload(activeCloudNoteId);
    }
  }

  $: if (!localMode && showCommentsButton && activeCloudNoteId && activeCloudNoteId !== lastCommentsQueryNote && typeof window !== 'undefined') {
    lastCommentsQueryNote = activeCloudNoteId;
    if (consumeCommentsQueryFlag()) commentsOpen = true;
  }

  onMount(() => {
    if (localMode) return undefined;
    const onCloudCommentsChanged = (event) => {
      const noteId = event?.detail?.noteId || '';
      if (!activeCloudNoteId || noteId !== activeCloudNoteId) return;
      commentsRefreshTick += 1;
      if (!commentsOpen) void commentPreloader.preload(activeCloudNoteId);
    };
    window.addEventListener('monos:cloud-comments-changed', onCloudCommentsChanged);
    return () => window.removeEventListener('monos:cloud-comments-changed', onCloudCommentsChanged);
  });

  function teardownCollab() {
    collabSession = flushAndDestroyCollab(collabSession, () => richEditor?.getMarkdown?.() ?? splitFrontmatter(editedContent).body);
    collabNoteId = '';
    collabPeers = [];
    collabStatus = '';
    collabReady = false;
    pendingCollabSeed = null;
  }

  $: activeCloudNoteId = !localMode ? (loadedRef?.id || currentFile?.id || '') : '';
  $: showCommentsButton = Boolean(!localMode && activeCloudNoteId && !lockedFilePath && !fileInfo?.e2ee && !inConflict);
  $: wantCollab = Boolean(
    !localMode
    && activeCloudNoteId
    && loadedFilePath
    && !lockedFilePath
    && !fileInfo?.e2ee
    && !inConflict
    && !rawMode
    && !splitMode
    && Array.isArray(fileInfo?.sharedWith)
    && fileInfo.sharedWith.length > 0,
  );
  $: if (wantCollab && collabNoteId !== activeCloudNoteId) {
    teardownCollab();
    collabNoteId = activeCloudNoteId;
    collabSession = createCollabSession({
      noteId: activeCloudNoteId,
      user: $cloudSession.user,
      onSeed: (initialBody) => {
        pendingCollabSeed = initialBody;
      },
      onPeersChange: (peers) => { collabPeers = peers; },
      onStatusChange: (next) => {
        collabStatus = next;
        if (next === 'connected') collabReady = true;
      },
      onTitleChange: (msg) => {
        if (msg?.title) {
          title = msg.title;
          editedTitle = msg.title;
        }
        if (msg?.version) diskVersion = msg.version;
      },
      onSaved: (msg) => {
        if (msg?.version) diskVersion = msg.version;
        content = editedContent;
        lastSaved = Date.now();
        saveMessage = $localizedText.editor.saved;
        saveFailed = false;
      },
      onCommentsChanged: () => { commentsRefreshTick += 1; },
      onError: (msg) => { showToast(msg?.detail || $localizedText.cloud.errors.network, 5000); },
    });
  } else if (!wantCollab && collabSession) {
    teardownCollab();
  }
  $: if (richEditor && pendingCollabSeed !== null && collabSession && collabReady) {
    const body = pendingCollabSeed;
    const session = collabSession;
    pendingCollabSeed = null;
    void tick().then(() => {
      if (collabSession === session) {
        richEditor?.seedMarkdown?.(body, () => session.markSeeded(), session.roomKey);
      }
    });
  }
  $: if (!showCommentsButton && commentsOpen) {
    commentsOpen = false;
  }

  onDestroy(() => {
    if ($asrState.status !== 'idle') tinyAsr.cancel();
    const collabHandled = Boolean(collabSession);
    teardownCollab();
    flushEditorMarkdown();
    e2eeAttachments.destroy();
    if (formatToastTimer) {
      clearTimeout(formatToastTimer);
      formatToastTimer = null;
    }
    if (headerFoldSettleTimer) {
      clearTimeout(headerFoldSettleTimer);
      headerFoldSettleTimer = null;
    }
    metadataSaver.cancel();
    // The note is gone: the menu must not keep its checkmarks.
    updateMenuState({ hasNote: false, focus: false, outline: false, notePath: '', noteTitle: '' });
    // Leaving the note in text mode gives the sidebar back as it was: the next note opens alone, and the sidebar of
    // the board is the only one left.
    if (sidebarBeforeFocus !== null) setSidebarOpen(sidebarBeforeFocus);
    saveLifecycle.dispose();
    if (!collabHandled) saveWriter.saveOnDestroy();
    editorState.set({ path: null, dirty: false, saving: false });
  });

  $: {
    const { words, readingMinutes } = wordStats(editedContent);
    wordCharStats = words === 0
      ? $localizedText.editorHeader.stats.empty
      : `${$localizedText.editorHeader.stats.words(words)}, ${$localizedText.editorHeader.stats.readingMinutes(readingMinutes)}`;
  }

  $: taskProgress = taskProgressOf(editedContent);
  // Логика читает содержимое напрямую: `$:`-переменная пересчитывается позже
  // текущего блока, и снятие закрепления успевало записать старое значение
  // обратно. Шаблон же должен видеть реактивную переменную — обычную функцию
  // Svelte не пересчитывает, и кнопка не перерисовывалась до перезагрузки.
  function noteIsPinned() {
    return Boolean(parseFrontmatter(editedContent).pinned);
  }
  $: pinnedNow = Boolean(parseFrontmatter(editedContent).pinned);

  // A pin changed anywhere else (the sidebar, the board) reaches the open note at once: its text and the saved
  // baseline take the new flag together, so the note neither shows the old state nor writes it back.
  function followPinEvent(event) {
    if (!event || !loadedFilePath) return;
    if (String(event.path).replace(/^notes\//, '') !== String(loadedFilePath).replace(/^notes\//, '')) return;
    if (noteIsPinned() === event.pinned) return;
    const value = event.pinned ? 'true' : '';
    editedContent = setFrontmatterKey(editedContent, 'pinned', value);
    content = setFrontmatterKey(content, 'pinned', value);
    if (fileInfo?.metadata) fileInfo = { ...fileInfo, metadata: { ...fileInfo.metadata, pinned: event.pinned } };
  }
  // A subscription, not a `$:` statement: the note's own reactive marks must run after the change, not in the same pass.
  // Pin events are a Local store; Cloud pins live in the frontmatter alone.
  onMount(() => {
    if (!localMode && !can('notes.pins')) return undefined;
    return pinEvents.subscribe(followPinEvent);
  });

  // A favourite is a property of the note (lib/favorites.js); the list of them is its own page.
  $: favoriteNow = isFavoriteProperties(fileInfo?.properties);
  async function toggleFavorite() {
    if (!loadedFilePath || inConflict || !can('notes.properties')) return;
    const on = !favoriteNow;
    try {
      if (!(await flushOpenNote())) return;
      await setFavoriteRequest(loadedFilePath, on);
      if (fileInfo) {
        const currentProps = Array.isArray(fileInfo.properties) ? fileInfo.properties : [];
        const rest = currentProps.filter((p) => String(p?.key || '').toLowerCase() !== 'favorite');
        const nextProps = on ? [...rest, { key: 'favorite', value: true, type: 'checkbox' }] : rest;
        fileInfo = {
          ...fileInfo,
          properties: nextProps,
          metadata: { ...(fileInfo.metadata || {}), favorite: on },
        };
      }
      showToast(on ? $localizedText.editor.favoriteToast : $localizedText.editor.unfavoriteToast);
    } catch (error) {
      console.error('Failed to change the favourite mark:', error);
      showToast($localizedText.properties.saveFailed);
    }
  }

  $: if (currentFile?.path && !currentFile.isDir && currentFile.path !== loadedFilePath && currentFile.path !== loadingFilePath && currentFile.path !== failedLoadPath) loadFile();
  $: visibleFile = displayedFile || currentFile;

  $: richContentForEditor = richEditorBody(editedContent);

  $: if (richEditor && !collabSession && editedContent !== lastRichEmittedContent) {
    const md = richEditor.getMarkdown();
    if (md !== richContentForEditor) {
      richEditor.setMarkdown(richContentForEditor);
    }
  }

  // The note's colour belongs to its header, as on its card: a tint and a soft glow behind the title.
  // The page the text is written on stays the theme's own, so the colour never sits under every line.
  // Focus mode narrows the column and drops the colour: only the text being written is left.
  const NEUTRAL_PAGE = '--note-page-bg: var(--bg-primary); --note-page-panel: var(--bg-primary); --note-page-border: var(--border-subtle);';
  // The Structure column or Comments drawer sits beside the text but not beside the header: the header leaves the same room, so the
  // title and the text are centred on one axis.
  $: outlineInset = wideWindow && !focusMode && !inConflict && outlineColumnShown && !commentsOpen
    ? `min(${$outlineWidth}px, 45vw)`
    : '0px';
  $: noteSurfaceStyle = `--outline-inset: ${outlineInset}; ${surfaceStyle}`;
  $: surfaceStyle = focusMode
    // About 68 characters at the default size: a book line, not a sheet of paper.
    ? `--content-width: 36rem; ${NEUTRAL_PAGE}`
    : currentNoteColor
    ? `${NEUTRAL_PAGE} --note-accent: ${currentNoteColor}; --note-header-tint: color-mix(in srgb, ${currentNoteColor} 13%, transparent); --note-header-glow: color-mix(in srgb, ${currentNoteColor} 18%, transparent);`
    : NEUTRAL_PAGE;

  $: if ($editorAction && currentFile) {
    const action = $editorAction;
    editorAction.set(null);
    if (action === 'delete') void deleteFile();
    else if (action === 'save') void flushPendingEdits();
    else if (action === 'find') richEditor?.openFind?.();
    else if (action?.startsWith('format-')) richEditor?.runFormat?.(action.slice('format-'.length));
    else if (action === 'select-all') richEditor?.selectAllText?.();
    else if (action === 'delete-selection') richEditor?.deleteSelectionText?.();
  }
</script>

<svelte:window on:pointerdown={closePopoversOnPress} on:keydown={closePopoversOnEscape} on:keydown={handleKeydown} />

<div
  class="h-full flex bg-[var(--note-page-bg)] overflow-hidden relative min-h-0"
  style={noteSurfaceStyle}
  data-testid="editor-shell"
  role="region"
  aria-label={$localizedText.settings.editor}
>
<div class="flex min-w-0 flex-1 flex-col overflow-hidden relative min-h-0">
  <EditorHeader
    bind:editedTitle
    currentFile={visibleFile}
    {fileInfo}
    syncInfo={null}
    {wordCharStats}
    {taskProgress}
    outlineOpen={wideWindow ? outlineColumnShown : outlineOpen}
    onToggleOutline={toggleOutline}
    outlineAvailable={!inConflict}
    sourceMode={rawMode}
    splitMode={splitMode}
    {collabPeers}
    {collabStatus}
    {showCommentsButton}
    {commentsOpen}
    {commentsCount}
    onToggleComments={toggleComments}
    sourceUrl={parseNoteExtras(editedContent).sourceUrl}
    sourceAvailable={Boolean(loadedFilePath) && !inConflict && !fileInfo?.locked}
    onToggleSource={() => { flushEditorMarkdown(); chooseRawMode(!rawMode); }}
    onToggleSplit={() => { flushEditorMarkdown(); chooseSplitMode(!splitMode); }}
    titleLocked={inConflict || mobileReadMode}
    compact={headerCompact || focusMode}
    bind:foldHeight={headerFoldHeight}
    onExpandHeader={() => richEditor?.scrollToTop?.()}
    {focusMode}
    onExitFocus={() => setFocusMode(false)}
    onEnterFocus={() => setFocusMode(true)}
    onOpenSettings={() => dispatch('openSettings')}
    onOpenInbox={() => dispatch('openInbox')}
    {showCloudAccount}
    onBack={() => dispatch('goHome')}
    onTitleInput={() => { titleTouched = true; }}
    onCommitTitle={commitTitle}
    onFinishTitle={finishTitle}
    formatToolbarOpen={formatToolbarOpen}
    onToggleFormatToolbar={() => { formatToolbarOpen = !formatToolbarOpen; }}
    showFormatToolbarToggle={!rawMode && !splitMode && !inConflict && !lockedFilePath && !cloudCopyHandoff}
    dictationAvailable={dictationAvailable}
    dictationActive={$asrState.status !== 'idle'}
    dictationState={$asrState}
    onToggleDictation={toggleDictation}
    onStopDictation={() => { void tinyAsr.stop(); }}
    onCancelDictation={() => tinyAsr.cancel()}
    onRetryDictation={startDictation}
    onChangeDictationLang={(lang) => { void tinyAsr.setLang(lang); }}
    folderAvailable={can('notes.move')}
    folderLabel={currentFolderLabel}
    tags={editableTags}
    tagsLabel={tagsLabel}
    dueLabel={dueFieldLabel}
    dueText={dueDate ? dueLabelOf : ''}
    dueStatus={dueStatusOf}
    relatedCount={relatedCount}
    pinnedNow={pinnedNow}
    onTogglePin={togglePinned}
    saveLine={saveLine}
    saveFailed={saveFailed}
    saveError={saveMessageIsError}
    onRetrySave={saveContent}
    openPanel={propertyPanel}
    togglePanel={togglePropertyPanel}
    menuItems={footerMenuItems}
    bind:moreOpen={footerMoreOpen}
    onMenuPick={footerMenuPick}
    loading={isLoading}
    {inConflict}
    triggers={propertyTriggers}
    {customProperties}
    propertiesAvailable={can('notes.properties')}
    mobileBottomActions={!localMode && footerPhone && !focusMode}
  >
    <svelte:fragment slot="category">
      {#if !localMode && can('notes.move')}
        <CategoryPanel
          value={currentFolderLabel}
          suggestions={folderOptions}
          panelClass={cloudPanelClass}
          labelClass={panelLabelClass}
          focusAction={focusFirstControl}
          on:open={loadFolderOptions}
          on:commit={moveToFolder}
        />
      {/if}
    </svelte:fragment>
    <svelte:fragment slot="tags">
      {#if !localMode}
        <NoteTagsPanel
          bind:tags={editableTags}
          suggestions={knownTags}
          panelClass={cloudPanelClass}
          labelClass={panelLabelClass}
          focusAction={focusFirstControl}
          on:change={saveMetadataFields}
        />
      {/if}
    </svelte:fragment>
    <svelte:fragment slot="due">
      {#if !localMode}
        <DuePanel
          bind:value={dueText}
          bind:inputEl={dueTextInput}
          invalid={dueInvalid}
          date={dueDate}
          repeat={dueRepeat}
          status={dueStatusOf}
          label={dueLabelOf}
          panelClass={cloudPanelClass}
          labelClass={panelLabelClass}
          focusAction={focusFirstControl}
          on:clear={clearDue}
          on:pick={(event) => setDueIso(event.detail)}
          on:repeat={(event) => setRepeatRule(event.detail)}
        />
      {/if}
    </svelte:fragment>
    <svelte:fragment slot="related">
      {#if !localMode && can('links.resolve') && propertyPanel === 'related'}
        {#await import('./RelatedPanel.svelte') then relatedMod}
          <svelte:component
            this={relatedMod.default}
            items={relatedList}
            missing={neighborhood.missing}
            graph={graphLayout}
            mentions={unlinkedMentions}
            mentionFailed={linkMentionFailed}
            panelClass={cloudPanelClass}
            labelClass={panelLabelClass}
            focusAction={focusFirstControl}
            on:open={(event) => { propertyPanels.close(); openLinkedNote(event.detail); }}
            on:linkmention={(event) => linkMention(event.detail)}
            on:showmap={() => { propertyPanels.close(); dispatch('showOnMap', { path: loadedFilePath }); }}
          />
        {/await}
      {/if}
    </svelte:fragment>
    <svelte:fragment slot="color">
      {#if !localMode && can('notes.color')}
        <ColorPanel
          value={currentNoteColor}
          options={colorOptions}
          saving={isColorSaving}
          panelClass={cloudRightPanelClass}
          labelClass={panelLabelClass}
          focusAction={focusFirstControl}
          on:pick={(event) => setNoteColor(event.detail)}
        />
      {/if}
    </svelte:fragment>
    <svelte:fragment slot="lock">
      {#if !localMode && can('locks') && propertyPanel === 'lock'}
        {#await import('./LockPanel.svelte') then lockPanelMod}
          <svelte:component
            this={lockPanelMod.default}
            filePath={loadedFilePath}
            locked={Boolean(fileInfo?.locked)}
            unlocked={Boolean(fileInfo?.unlocked)}
            e2ee={Boolean(fileInfo?.e2ee)}
            panelClass={cloudRightPanelClass}
            focusAction={focusFirstControl}
            on:changed={() => loadFile()}
          />
        {/await}
      {/if}
    </svelte:fragment>
    <svelte:fragment slot="properties">
      {#if !localMode && can('notes.properties')}
        <PropertiesPanel
          filePath={loadedFilePath}
          properties={customProperties}
          panelClass={cloudPanelClass}
          labelClass={panelLabelClass}
          focusAction={focusFirstControl}
          on:changed={() => { propertiesChanged.update((n) => n + 1); loadFile(); }}
        />
      {/if}
    </svelte:fragment>
    <svelte:fragment slot="export">
      {#if !localMode && can('export')}
        <ExportPanel
          formats={exportFormats}
          exporting={exporting}
          error={exportError}
          panelClass={cloudRightPanelClass}
          labelClass={panelLabelClass}
          focusAction={focusFirstControl}
          on:pick={(event) => exportNote(event.detail)}
        />
      {/if}
    </svelte:fragment>
    <svelte:fragment slot="share">
      {#if !localMode && !fileInfo?.locked && propertyPanel === 'share'}
        {#await import('./SharePanel.svelte') then sharePanelMod}
          <svelte:component
            this={sharePanelMod.default}
            noteId={currentFile?.id || loadedRef?.id || ''}
            folderPath={currentFolder}
            panelClass={cloudRightPanelClass}
            labelClass={panelLabelClass}
            focusAction={focusFirstControl}
            on:collaboratorsChanged={(e) => {
              if (fileInfo) fileInfo = { ...fileInfo, sharedWith: Array.isArray(e.detail) ? e.detail : [] };
            }}
            on:openFolderShare={(e) => {
              propertyPanels.reset();
              dispatch('openFolderShare', e.detail);
            }}
          />
        {/await}
      {/if}
    </svelte:fragment>
  </EditorHeader>

  <!-- After the header in the DOM, although it paints over everything (absolute, z-40): the header carries
       the page's H1 (the note title), and the locked heading inside the overlay is an H2 under it. Before the
       header the outline read H2 then H1. -->
  {#if lockedFilePath}
    <div class="absolute inset-x-0 bottom-0 top-[calc(3.5rem+var(--safe-top))] z-40 flex items-center justify-center bg-[var(--note-page-bg)] p-6" data-testid="locked-overlay">
      {#await import('./LockedNote.svelte') then lockedNoteMod}
        <svelte:component
          this={lockedNoteMod.default}
          filePath={lockedFilePath}
          fileRef={loadedRef || currentFile}
          e2ee={Boolean(fileInfo?.e2ee)}
          ciphertext={fileInfo?.ciphertext || ''}
          onBack={() => dispatch('goHome')}
          on:unlocked={(e) => {
            lockedFilePath = null;
            if (e.detail?.e2ee) {
              void loadFile();
            } else {
              loadFile();
            }
          }}
        />
      {/await}
    </div>
  {/if}

  {#if showHistory && historyNote?.path}
    {#await import('./NoteHistoryModal.svelte') then historyModal}
      <svelte:component
        this={historyModal.default}
        notePath={(historyNote.path || '').replace(/^notes\//, '')}
        noteRef={historyNote}
        on:close={() => { showHistory = false; }}
        on:openSettings={() => { showHistory = false; dispatch('openSettings'); }}
        on:restored={async () => { if (loadedFilePath) await loadFile(); }}
      />
    {/await}
  {/if}
  {#if localMode}
    <div class="border-b border-[var(--note-page-border)]"></div>
  {/if}
  <!-- Save-as-copy handoff: the copy is opening and every original-targeting write is
       suspended. The surface says so and stays read-only until the copy is adopted or the
       explicit conflict returns. -->
  {#if cloudCopyHandoff}
    <p class="shrink-0 border-b border-[var(--border-subtle)] px-4 py-2 text-[length:var(--text-whisper-lg)] leading-relaxed text-[var(--text-secondary)] lg:px-12" data-testid="cloud-copy-pending" role="status">
      {$localizedText.editor.cloudConflict.copyPending}
    </p>
  {/if}
  <!-- Content Area -->
  {#if isLoading && !displayedFile}
    <PageLoader label={$localizedText.editor.gatheringThoughts} />
  {:else}
    {#if currentDailyDate && !focusMode}
      <div class="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-1 text-xs text-[var(--text-secondary)] lg:px-12" data-testid="daily-nav-bar">
        <button type="button" class="inline-flex items-center gap-1 rounded-ui px-2 py-0.5 hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]" on:click={() => void jumpDailyNote(shiftIsoDay(currentDailyDate, -1))}>
          <ChevronLeft size="14" strokeWidth="1.7" aria-hidden="true" />
          <span class="tabular-nums">{shiftIsoDay(currentDailyDate, -1)}</span>
        </button>
        <span class="font-medium tabular-nums text-[var(--text-primary)]">{currentDailyDate}</span>
        <button type="button" class="inline-flex items-center gap-1 rounded-ui px-2 py-0.5 hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]" on:click={() => void jumpDailyNote(shiftIsoDay(currentDailyDate, 1))}>
          <span class="tabular-nums">{shiftIsoDay(currentDailyDate, 1)}</span>
          <ChevronRight size="14" strokeWidth="1.7" aria-hidden="true" />
        </button>
      </div>
    {/if}
    {#if lastDictated && lastDictated.path === (loadedFilePath || currentFile?.path) && $asrState.status === 'idle'}
      <div class="flex shrink-0 items-center justify-end gap-2 border-b border-[var(--border-subtle)] px-4 py-1 text-xs lg:px-12" data-testid="dictation-cleanup-bar">
        <button
          type="button"
          data-testid="dictation-cleanup-btn"
          class="inline-flex items-center gap-1 rounded-ui bg-[color-mix(in_srgb,var(--bg-secondary)_75%,transparent)] px-2.5 py-1 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]"
          on:click={applyDictationCleanup}
        >
          <Sparkles size="12" strokeWidth="1.7" aria-hidden="true" />
          <span>{$locale === 'ru' ? 'Причесать текст' : 'Clean up text'}</span>
        </button>
        <button type="button" class="px-1 text-[var(--text-tertiary)] hover:text-[var(--text-primary)]" on:click={() => { lastDictated = null; }}>×</button>
      </div>
    {/if}
    <div class="flex-1 flex min-w-0 min-h-0">
      <div class="flex-1 flex flex-col min-w-0 min-h-0">
        {#if splitMode}
          {#await import('./SplitMarkdownEditor.svelte') then splitMod}
            <svelte:component
              this={splitMod.default}
              bind:this={splitEditor}
              body={splitBody}
              readonly={cloudCopyHandoff}
              placeholder={isLoading ? '' : $localizedText.editor.beginWriting}
              resolveImageSrc={resolveEditorImageSrc}
              canRecordVoice={can('attachments') && !lockedFilePath}
              voiceKey={loadedFilePath}
              on:change={(e) => { editedContent = replaceFrontmatterBody(editedContent, e.detail); }}
              on:openNote={(e) => openLinkedNote(e.detail)}
              on:toggleCheckbox={(e) => toggleNthTaskCheckbox(e.detail)}
              on:openImage={(e) => { lightboxState = e.detail; }}
              on:recorded={(e) => handleVoiceRecorded(e.detail)}
            />
          {/await}
        {:else if rawMode}
          <div class="flex h-full min-h-0 flex-col">
          {#if can('attachments') && !lockedFilePath}
            <div class="flex shrink-0 items-center justify-end border-b border-[var(--border-subtle)] px-3 py-1">
              {#key loadedFilePath}
                <VoiceRecorderButton on:recorded={(e) => handleVoiceRecorded(e.detail)} />
              {/key}
            </div>
          {/if}
          {#if rawForHtml}
            <p class="shrink-0 border-b border-[var(--border-subtle)] px-4 py-2 text-[length:var(--text-whisper-lg)] leading-relaxed text-[var(--text-secondary)] lg:px-12" data-testid="raw-html-notice">{$localizedText.editor.rawHtmlNotice}</p>
          {/if}
          <!-- null, not false: FieldControl spreads its rest props onto the textarea, and a spread
               readonly="false" still renders the attribute present — read-only in every browser. -->
          <FieldControl
            bare
            as="textarea"
            bind:inputEl={rawTextareaEl}
            data-testid="raw-source"
            readonly={cloudCopyHandoff ? true : null}
            class="min-h-0 w-full flex-1 resize-none bg-transparent px-4 py-4 max-sm:pb-16 font-mono text-[length:var(--editor-font-size,16px)] leading-[var(--line-height,1.625)] text-[var(--text-primary)] outline-none lg:px-12 lg:py-8"
            placeholder={isLoading ? '' : $localizedText.editor.beginWriting}
            spellcheck="false"
            bind:value={editedContent}
          />
          </div>
        {:else}
        <!-- While the save-as-copy handoff is active the surface is honestly read-only. -->
        <RichEditor
          bind:this={richEditor}
          content={richContentForEditor}
          editable={richEditable}
          allowReadOnlyTaskToggle={mobileReadMode && !cloudCopyHandoff && !inConflict && !lockedFilePath}
          collab={collabReady ? collabSession : null}
          {commentQuotes}
          focus={focusMode}
          showToolbar={localMode ? true : (formatToolbarOpen && richEditable)}
          bubbleToolbar={!localMode}
          commentSelectionEnabled={showCommentsButton}
          placeholder={isLoading ? '' : $localizedText.editor.beginWriting}
          notePath={visibleFile?.path}
          linksResolve={can('links.resolve')}
          attachmentsEnabled={can('attachments')}
          onImageFile={handleImageFile}
          onDocumentFile={handleDocumentFile}
          resolveImageSrc={resolveEditorImageSrc}
          resolveImagePath={resolveEditorImagePath}
          onUpdate={(md) => {
            const next = replaceFrontmatterBody(editedContent, md);
            lastRichEmittedContent = next;
            editedContent = next;
            if (collabSession) collabSession.sendCheckpoint(md);
          }}
          on:imageClick={openImageRename}
          on:openImage={(event) => { lightboxState = event.detail; }}
          on:openNote={(event) => openLinkedNote(event.detail)}
          on:scrolled={(event) => updateHeaderCompact(event.detail)}
          on:createLinkedNote={(event) => createLinkedNote(event.detail)}
          on:openFailed={(event) => showToast(event.detail.text)}
          on:commentQuoteClick={(event) => {
            highlightCommentId = event.detail?.id || '';
            commentsOpen = true;
          }}
          on:commentSelection={(event) => {
            commentsQuote = event.detail?.quote || '';
            commentsOpen = true;
          }}
        />
        {/if}
      </div>
      <!-- No outline over a conflict: the merge markers would read as Markdown headings and list both
           versions of a title as if they were the note's structure. -->
      {#if !focusMode && !inConflict && !commentsOpen}
        <OutlinePanel
          content={editedContent}
          open={outlineOpen}
          collapsed={outlineCollapsed}
          on:navigate={handleOutlineNavigate}
          on:close={() => { if (wideWindow) toggleOutline(); else outlineOpen = false; }}
        />
      {/if}
    </div>
  {/if}

  {#if localMode && displayedFile && !displayedFile.isDir && !focusMode}
    <!-- Нижняя панель: свойства заметки открываются окошками над ней, поэтому текст
         не сдвигается. Во время загрузки следующей заметки панель inert: её контролы
         относятся к запрошенной заметке, а текст ещё от прежней. -->
    <NoteFooter
      loading={isLoading}
      {inConflict}
      triggers={propertyTriggers}
      openPanel={propertyPanel}
      togglePanel={togglePropertyPanel}
      folderLabel={currentFolderLabel}
      filePath={loadedFilePath}
      tagsLabel={tagsLabel}
      tagsCount={editableTags.length}
      dueLabel={dueFieldLabel}
      dueStatus={dueStatusOf}
      relatedCount={relatedCount}
      saveLine={saveLine}
      saveFailed={saveFailed}
      saveError={saveMessageIsError}
      onRetrySave={saveContent}
      pinnedNow={pinnedNow}
      onTogglePin={togglePinned}
      menuItems={footerMenuItems}
      bind:moreOpen={footerMoreOpen}
      onMenuPick={footerMenuPick}
      folderAvailable={can('notes.move')}
    >
      <svelte:fragment slot="category">
        {#if can('notes.move')}
        <CategoryPanel
          value={currentFolderLabel}
          suggestions={folderOptions}
          panelClass={panelClass}
          labelClass={panelLabelClass}
          focusAction={focusFirstControl}
          on:open={loadFolderOptions}
          on:commit={moveToFolder}
        />
        {/if}
      </svelte:fragment>
      <NoteTagsPanel
        slot="tags"
        bind:tags={editableTags}
        suggestions={knownTags}
        panelClass={panelClass}
        labelClass={panelLabelClass}
        focusAction={focusFirstControl}
        on:change={saveMetadataFields}
      />
      <DuePanel
        slot="due"
        bind:value={dueText}
        bind:inputEl={dueTextInput}
        invalid={dueInvalid}
        date={dueDate}
        repeat={dueRepeat}
        status={dueStatusOf}
        label={dueLabelOf}
        panelClass={panelClass}
        labelClass={panelLabelClass}
        focusAction={focusFirstControl}
        on:clear={clearDue}
        on:pick={(event) => setDueIso(event.detail)}
        on:repeat={(event) => setRepeatRule(event.detail)}
      />
      <svelte:fragment slot="related">
        {#if can('links.resolve') && propertyPanel === 'related'}
          {#await import('./RelatedPanel.svelte') then relatedMod}
            <svelte:component
              this={relatedMod.default}
              items={relatedList}
              missing={neighborhood.missing}
              graph={graphLayout}
              mentions={unlinkedMentions}
              mentionFailed={linkMentionFailed}
              panelClass="{panelClass} sm:left-auto sm:right-0"
              labelClass={panelLabelClass}
              focusAction={focusFirstControl}
              on:open={(event) => { propertyPanels.close(); openLinkedNote(event.detail); }}
              on:linkmention={(event) => linkMention(event.detail)}
              on:showmap={() => { propertyPanels.close(); dispatch('showOnMap', { path: loadedFilePath }); }}
            />
          {/await}
        {/if}
      </svelte:fragment>
      <svelte:fragment slot="color">
        {#if can('notes.color')}
        <ColorPanel
          value={currentNoteColor}
          options={colorOptions}
          saving={isColorSaving}
          panelClass={panelClass}
          labelClass={panelLabelClass}
          focusAction={focusFirstControl}
          on:pick={(event) => setNoteColor(event.detail)}
        />
        {/if}
      </svelte:fragment>
      <svelte:fragment slot="lock">
        {#if can('locks') && propertyPanel === 'lock'}
          {#await import('./LockPanel.svelte') then lockPanelMod}
            <svelte:component
              this={lockPanelMod.default}
              filePath={loadedFilePath}
              locked={Boolean(fileInfo?.locked)}
              unlocked={Boolean(fileInfo?.unlocked)}
              e2ee={Boolean(fileInfo?.e2ee)}
              panelClass={panelClass}
              focusAction={focusFirstControl}
              on:changed={() => loadFile()}
            />
          {/await}
        {/if}
      </svelte:fragment>
      <svelte:fragment slot="properties">
        {#if can('notes.properties')}
        <PropertiesPanel
          filePath={loadedFilePath}
          properties={customProperties}
          panelClass={panelClass}
          labelClass={panelLabelClass}
          focusAction={focusFirstControl}
          on:changed={() => { propertiesChanged.update((n) => n + 1); loadFile(); }}
        />
        {/if}
      </svelte:fragment>
      <svelte:fragment slot="export">
        {#if can('export')}
        <ExportPanel
          formats={exportFormats}
          exporting={exporting}
          error={exportError}
          panelClass={panelClass}
          labelClass={panelLabelClass}
          focusAction={focusFirstControl}
          on:pick={(event) => exportNote(event.detail)}
        />
        {/if}
      </svelte:fragment>
    </NoteFooter>
  {:else if !localMode && footerPhone && displayedFile && !displayedFile.isDir && !focusMode}
    <footer
      class="safe-footer-bar relative flex shrink-0 items-center justify-around gap-1 border-t border-[var(--note-page-border,var(--monos-hairline))] bg-[var(--note-page-panel)] px-2"
      data-testid="cloud-mobile-footer"
      inert={isLoading}
    >
      {#if $asrState.status !== 'idle'}
        <DictationBar
          layout="bar"
          menuPlacement="top"
          state={$asrState}
          onStop={() => { void tinyAsr.stop(); }}
          onCancel={() => tinyAsr.cancel()}
          onRetry={startDictation}
          onChangeLang={(lang) => { void tinyAsr.setLang(lang); }}
        />
      {:else}
      {#if !mobileReadMode && !rawMode && !splitMode && !inConflict && !lockedFilePath && !cloudCopyHandoff && can('attachments')}
        <div class="inline-flex shrink-0 items-center">
          {#key loadedFilePath}
            <VoiceRecorderButton on:recorded={(e) => handleVoiceRecorded(e.detail)} />
          {/key}
        </div>
      {/if}
      {#if !mobileReadMode && !rawMode && !splitMode && !inConflict && !lockedFilePath && !cloudCopyHandoff}
        <IconButton
          bare
          type="button"
          data-testid="format-toolbar-toggle"
          aria-pressed={formatToolbarOpen}
          label={$locale === 'ru' ? 'Панель форматирования' : 'Formatting toolbar'}
          class="inline-flex h-11 min-w-11 flex-1 basis-0 flex-col items-center justify-center gap-0.5 rounded-ui text-[var(--text-secondary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] {formatToolbarOpen ? 'bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] text-[var(--text-primary)]' : ''}"
          on:click={() => { formatToolbarOpen = !formatToolbarOpen; }}
        >
          <ALargeSmall size="16" strokeWidth="1.7" aria-hidden="true" />
          <span class="max-w-full truncate text-[length:var(--text-whisper)] leading-none">{$locale === 'ru' ? 'Формат' : 'Format'}</span>
        </IconButton>
      {/if}
      {#if !mobileReadMode && dictationAvailable}
        <span class="contents" role="presentation" on:mousedown|preventDefault>
          <IconButton
            bare
            type="button"
            data-testid="voice-dictation-button"
            aria-pressed={$asrState.status !== 'idle'}
            label={$asrState.status !== 'idle' ? $localizedText.dictation.stop : $localizedText.dictation.start}
            class="inline-flex h-11 min-w-11 flex-1 basis-0 flex-col items-center justify-center gap-0.5 rounded-ui transition {$asrState.status !== 'idle' ? 'bg-[color-mix(in_srgb,var(--red)_16%,transparent)] text-[var(--red-text)]' : 'text-[var(--text-secondary)] hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)]'}"
            on:click={toggleDictation}
          >
            <Mic size="16" strokeWidth="1.7" aria-hidden="true" />
            <span class="max-w-full truncate text-[length:var(--text-whisper)] leading-none">{$localizedText.dictation.mobileLabel}</span>
          </IconButton>
        </span>
      {/if}
      {#if (!canMobileEditToggle || mobileReadMode) && showCommentsButton}
        <IconButton
          bare
          type="button"
          data-testid="comments-toggle"
          aria-expanded={commentsOpen}
          label={$locale === 'ru' ? 'Комментарии' : 'Comments'}
          class="relative inline-flex h-11 min-w-11 flex-1 basis-0 flex-col items-center justify-center gap-0.5 rounded-ui text-[var(--text-secondary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] {commentsOpen ? 'bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] text-[var(--text-primary)]' : ''}"
          on:click={toggleComments}
        >
          <span class="relative inline-flex">
            <MessageSquare size="16" strokeWidth="1.7" aria-hidden="true" />
            {#if commentsCount > 0}
              <span class="absolute -right-2 -top-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-ui px-1 bg-[var(--monos-cta)] text-[length:var(--text-whisper)] font-semibold text-[var(--monos-cta-ink)]">{commentsCount > 9 ? '9+' : commentsCount}</span>
            {/if}
          </span>
          <span class="max-w-full truncate text-[length:var(--text-whisper)] leading-none">{$locale === 'ru' ? 'Комментарии' : 'Comments'}</span>
        </IconButton>
      {/if}
      {#if (!canMobileEditToggle || mobileReadMode) && !inConflict}
        <IconButton
          bare
          type="button"
          data-testid="outline-toggle"
          aria-expanded={wideWindow ? outlineColumnShown : outlineOpen}
          label={$localizedText.editor.outline}
          class="inline-flex h-11 min-w-11 flex-1 basis-0 flex-col items-center justify-center gap-0.5 rounded-ui text-[var(--text-secondary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)]"
          on:click={toggleOutline}
        >
          {#if wideWindow ? outlineColumnShown : outlineOpen}
            <PanelRightClose size="16" strokeWidth="1.7" aria-hidden="true" />
          {:else}
            <PanelRightOpen size="16" strokeWidth="1.7" aria-hidden="true" />
          {/if}
          <span class="max-w-full truncate text-[length:var(--text-whisper)] leading-none">{$localizedText.editor.outline}</span>
        </IconButton>
      {/if}
      {#if footerMenuItems.length > 0}
        <div class="relative flex min-w-11 flex-1 basis-0 justify-center" data-footer-more data-panel-anchor="lock" inert={isLoading || undefined}>
          <DropdownMenu
            bind:open={footerMoreOpen}
            items={footerMenuItems}
            label={$localizedText.editor.moreActions}
            placement="top"
            align="end"
            width="auto"
            menuTestid="editor-more-menu"
            on:select={(event) => footerMenuPick(event.detail.value)}
          >
            <svelte:fragment slot="trigger" let:open let:toggle let:triggerProps>
              <IconButton
                bare
                {...triggerProps}
                type="button"
                data-testid="editor-more"
                class="inline-flex h-11 w-full flex-col items-center justify-center gap-0.5 rounded-ui text-[var(--text-secondary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] {open ? 'bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] text-[var(--text-primary)]' : ''}"
                label={$localizedText.editor.moreActions}
                on:click={toggle}
              >
                <MoreHorizontal size="16" strokeWidth="1.7" aria-hidden="true" />
                <span class="max-w-full truncate text-[length:var(--text-whisper)] leading-none">{$locale === 'ru' ? 'Ещё' : 'More'}</span>
              </IconButton>
            </svelte:fragment>
          </DropdownMenu>
          {#if propertyPanel === 'lock' && can('locks')}
            {#await import('./LockPanel.svelte') then lockPanelMod}
              <svelte:component
                this={lockPanelMod.default}
                filePath={loadedFilePath}
                locked={Boolean(fileInfo?.locked)}
                unlocked={Boolean(fileInfo?.unlocked)}
                e2ee={Boolean(fileInfo?.e2ee)}
                panelClass={panelClass}
                focusAction={focusFirstControl}
                on:changed={() => loadFile()}
              />
            {/await}
          {/if}
          {#if propertyPanel === 'share' && !fileInfo?.locked}
            {#await import('./SharePanel.svelte') then sharePanelMod}
              <svelte:component
                this={sharePanelMod.default}
                noteId={currentFile?.id || loadedRef?.id || ''}
                folderPath={currentFolder}
                panelClass={panelClass}
                labelClass={panelLabelClass}
                focusAction={focusFirstControl}
                on:collaboratorsChanged={(e) => {
                  if (fileInfo) fileInfo = { ...fileInfo, sharedWith: Array.isArray(e.detail) ? e.detail : [] };
                }}
                on:openFolderShare={(e) => {
                  propertyPanels.reset();
                  dispatch('openFolderShare', e.detail);
                }}
              />
            {/await}
          {/if}
          {#if propertyPanel === 'export' && can('export')}
            <ExportPanel
              formats={exportFormats}
              exporting={exporting}
              error={exportError}
              panelClass={panelClass}
              labelClass={panelLabelClass}
              focusAction={focusFirstControl}
              on:pick={(event) => exportNote(event.detail)}
            />
          {/if}
          {#if propertyPanel === 'color' && can('notes.color')}
            <ColorPanel
              value={currentNoteColor}
              options={colorOptions}
              saving={isColorSaving}
              panelClass={panelClass}
              labelClass={panelLabelClass}
              focusAction={focusFirstControl}
              on:pick={(event) => setNoteColor(event.detail)}
            />
          {/if}
        </div>
      {/if}
      {#if canMobileEditToggle}
        <Button
          variant="primary"
          size="sm"
          type="button"
          data-testid="mobile-edit-toggle"
          aria-label={mobileReadMode ? $localizedText.editor.mobileEdit : $localizedText.editor.mobileDone}
          title={mobileReadMode ? $localizedText.editor.mobileEdit : $localizedText.editor.mobileDone}
          aria-pressed={!mobileReadMode}
          class="monos-cta ml-auto inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-ui p-0 max-sm:h-11 max-sm:w-11 touch:h-11 touch:w-11"
          on:click={() => { if (mobileReadMode) void enterMobileEditMode(); else exitMobileEditMode(); }}
        >
          {#if mobileReadMode}
            <Pencil size="16" strokeWidth="1.7" aria-hidden="true" />
          {:else}
            <Check size="16" strokeWidth="1.7" aria-hidden="true" />
          {/if}
        </Button>
      {/if}
      {/if}
    </footer>
  {/if}
</div>
{#if lightboxState?.images?.length}
  <ImageLightbox
    images={lightboxState.images}
    index={lightboxState.index || 0}
    on:close={() => { lightboxState = null; }}
  />
{/if}
{#if displayedFile && !displayedFile.isDir && !focusMode && !inConflict && commentsOpen && showCommentsButton && CommentsPanelComp}
  <svelte:component
    this={CommentsPanelComp}
    noteId={activeCloudNoteId}
    canWrite={true}
    selectedQuote={commentsQuote}
    {highlightCommentId}
    refreshTick={commentsRefreshTick}
    on:count={(e) => { commentsCount = e.detail; }}
    on:quotes={(e) => { commentQuotes = Array.isArray(e.detail) ? e.detail : []; }}
    on:jumpQuote={(e) => {
      if (rawMode || splitMode) {
        const rawEl = document.querySelector('[data-testid="raw-source"]');
        const needle = String(e.detail || '').trim();
        if (rawEl && needle) {
          const idx = String(rawEl.value ?? '').toLowerCase().indexOf(needle.toLowerCase());
          if (idx >= 0) {
            rawEl.focus();
            rawEl.setSelectionRange(idx, idx + needle.length);
          }
        }
      } else {
        richEditor?.findText?.(e.detail);
      }
    }}
    onClose={() => { commentsOpen = false; highlightCommentId = ''; }}
  />
{/if}
</div>


{#if cloudConflict}
  {#await import('./CloudNoteConflictModal.svelte') then conflictMod}
    <svelte:component
      this={conflictMod.default}
      open={true}
      busy={cloudConflict.busy}
      error={cloudConflict.error}
      latestContent={cloudConflict.latestContent}
      localText={cloudConflict.localText}
      on:reload={cloudConflictReload}
      on:saveAsCopy={cloudConflictSaveAsCopy}
      on:merge={cloudConflictMergeSubmit}
    />
  {/await}
{/if}

{#if imageRename}
  <PromptModal
    open={true}
    title={$localizedText.editor.renameImageTitle}
    closeLabel={$localizedText.modal.close}
    description={$localizedText.editor.renameImageHint}
    bind:value={attachmentNewName}
    error={attachmentProblem && attachmentProblem !== 'empty' ? $localizedText.sidebar.nameProblem(attachmentProblem) : ''}
    busy={imageRenameBusy}
    submitDisabled={!attachmentNewName.trim() || Boolean(attachmentProblem)}
    confirmLabel={$localizedText.editor.renameImage}
    cancelLabel={$localizedText.editor.cancel}
    on:submit={saveImageRename}
    on:close={() => imageRename = null}
  />
{/if}

{#if formatToast}
  <!-- Above the note's bottom bar, not over its Export button. -->
  <div in:pop={TOAST} out:fade class="safe-toast-bottom fixed bottom-16 right-6 z-[200] max-sm:left-4 max-sm:right-4" role="status" data-testid="editor-toast">
    <div class="rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 py-3 max-w-xs text-sm shadow-2xl max-sm:max-w-none">
      {formatToast}
    </div>
  </div>
{/if}

<style>
  /* The phone menu keeps every action reachable without covering the note from title to footer. */
  :global([data-testid="editor-more-menu"]) {
    max-height: min(70dvh, calc(var(--visual-viewport-height, 100dvh) - 5rem), 32rem);
    overscroll-behavior: contain;
  }
</style>
