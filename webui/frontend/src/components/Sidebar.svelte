<script>
  import { onMount, createEventDispatcher, tick } from 'svelte';
  import { marked } from 'marked';
  import FileTree from './FileTree.svelte';
  import { Button, Card, FieldControl, IconButton, SearchField, Sidebar as KitSidebar, SidebarItem, SidebarSection, Modal, Portal } from '@monos/ui';
  import { announceTrashed, trashedNote } from '../lib/trash-undo.js';
  import { menuDangerClass, menuItemClass, menuPanelClass, menuSeparatorClass } from '../lib/menu-style.js';
  import { loadSavedSearches, savedSearches } from '../lib/saved-searches.js';
  import { gitFailureText } from '../lib/git-sync.js';
  import { conflictedFiles, conflictedNotes, refreshConflicts, revealConflicts } from '../lib/git-conflicts.js';
  import { terminalBridge, terminalOpen, toggleTerminal } from '../lib/terminal.js';
  import { agentReviewOpen, syncBlockedByReview } from '../lib/agent-review.js';
  import { loadPropertyTableRequest } from '../lib/editor-api.js';
  import RenameModal from './RenameModal.svelte';
  import IconPickerModal from './IconPickerModal.svelte';
  import { Bell, CheckSquare, ChevronRight, Copy, FilePlus, FolderOpen, FolderPlus, List, Pencil, Pin, PinOff, Plus, Search, Smile, SquarePen, Star, Tag, Trash2, Users, Waypoints } from 'lucide-svelte';
  import { cloudUnreadCount } from '../lib/cloud/notifications.js';
  import { cloudSession } from '../lib/cloud/session.js';
  import CloudSessionBar from './CloudSessionBar.svelte';
  import SidebarMoreMenu from './SidebarMoreMenu.svelte';
  import {
    isSameOrDescendant,
    basename,
    parentPath,
    displayNoteName,
    renameInputName,
    fileExtension,
    replacePathPrefix,
  } from '../lib/sidebar-utils.js';
  import { pinnedNotes, isPinned, pinNote, unpinNote, forgetPin, pinSyncMark, setPinnedFromList, migrateLegacyPins } from '../lib/sidebar-pinned.js';
  import { isFavoriteProperties, setFavoriteRequest } from '../lib/favorites.js';
  import { writeNoteDragPayload } from '../lib/drag-payload.js';
  import { computeContextMenuPosition } from '../lib/context-menu-position.js';
  import ConfirmModal from './ConfirmModal.svelte';
  import { iconOptions, noteIconOptions } from '../lib/icons.js';
  import { getTemplateContext, noteTemplates } from '../lib/note-templates.js';
  import {
    buildRuntimeTemplateContent,
    customNoteTemplates,
    getTemplateCatalog,
    getTemplateCatalogById,
    hiddenLibraryTemplateIds,
  } from '../lib/template-library.js';
  import { locale, localizedText } from '../lib/strings.js';
  import { shortcutLabel } from '../lib/shortcut-label.js';
  import { getVaultRuntime } from '../lib/vault/runtime.js';

  let isCloudSidebar = false;
  try {
    isCloudSidebar = getVaultRuntime().mode === 'cloud';
  } catch {
    isCloudSidebar = false;
  }
  function sharePermLabel(permission) {
    if ($locale === 'ru') {
      if (permission === 'write') return 'чтение и запись';
      if (permission === 'comment') return 'комментарии';
      return 'только чтение';
    }
    if (permission === 'write') return 'can edit';
    if (permission === 'comment') return 'can comment';
    return 'read only';
  }

  export let mobile = false;
  export let gitConfigured = true;
  /** The place behind the Library row that the open screen is, as the menu names it; empty when the screen is a note. */
  export let currentPlace = '';
  export let settingsOpen = false;
  export let showAccountMenu = false;
  export let isDark = false;
  export let isDashboard = false;
  export let onPrefetch = null;

  function prefetch(key) {
    if (typeof onPrefetch === 'function') onPrefetch(key);
  }

  let sectionsExpanded = true;
  let workspaceExpanded = true;
  let workspaceMoreExpanded = false;
  let lastCurrentPlace = currentPlace;
  const WORKSPACE_MORE_PLACES = new Set([
    'openMap',
    'openTags',
    'openFavorites',
    'openAttachments',
    'openProperties',
    'openSavedSearches',
    'openTemplatesManager',
    'openTrash',
  ]);
  $: if (currentPlace !== lastCurrentPlace) {
    lastCurrentPlace = currentPlace;
    if (WORKSPACE_MORE_PLACES.has(currentPlace)) workspaceMoreExpanded = true;
  }
  $: incomingShareCount = incomingShares.length + incomingNoteShares.length;

  import {
    createFolderRequest,
    createNoteRequest,
    deleteItemRequest,
    loadDirectoriesRequest,
    loadTagsRequest,
    loadTreeData,
    loadTreeChildrenRequest,
    TREE_CHILDREN_PAGE,
    moveItemRequest,
    renameItemRequest,
    setItemIconRequest,
    syncRequest,
    checkGitStatus,
  } from '../lib/sidebar-api.js';
  import { bulkTagRequest, duplicateNoteRequest, loadFileContent, loadFileInfo, restoreNoteRequest, saveFileContent, uploadAttachment } from '../lib/editor-api.js';
  import { clashPath, isTrashedNameClash } from '../lib/vault/conflict.js';
  import { announceNoteLinksUpdated, announceNotesPulled, flushOpenNote } from '../lib/note-refresh.js';
  import {
    convertImageToWebp,
    imageNameFor,
    firstImageFileFromClipboard,
    firstImageFileFromText,
    markdownImage,
  } from '../lib/attachments.js';
  import { editorState, activeTheme, templateRequest, pinnedCollapsed, propertiesChanged, noteSaveSignal } from '../stores.js';
  import { DEFAULT_ICON_COLOR, getNoteColorOptions } from '../lib/note-colors.js';
  import { extractTemplateMetadata, normalizeEmptyListItems } from '../lib/template-preview.js';
  import { interfaceDateTime, isoStamp } from '../lib/date-format.js';
  import { gitState, gitStateTooltip, refreshGitState } from '../lib/git-state.js';
  import { fileNameProblem } from '../lib/file-name.js';
  import { Icon } from '../lib/tree-icons.js';
  import { buildSidebarTree } from '../lib/sidebar-tree-builder.js';
  import { createSidebarMutationQueue } from '../lib/sidebar-mutation-queue.js';

  const dispatch = createEventDispatcher();

  const iconMap = {
    "folder": Icon.Folder, "folder-open": Icon.FolderOpen, "graduation-cap": Icon.GraduationCap,
    "archive": Icon.Archive, "beaker": Icon.Beaker, "book-open": Icon.BookOpen,
    "briefcase": Icon.Briefcase, "building": Icon.Building, "calendar": Icon.Calendar,
    "chart-bar": Icon.BarChart, "clipboard": Icon.Clipboard, "code": Icon.Code,
    "file-text": Icon.FileText, "globe": Icon.Globe, "heart": Icon.Heart,
    "home": Icon.Home, "inbox": Icon.Inbox, "lightbulb": Icon.Lightbulb,
    "map": Icon.Map, "puzzle": Icon.Puzzle, "rocket": Icon.Rocket, "tag": Icon.Tag, "star": Icon.Star
  };

  /** @type {Object} */
  let tree = null;
  /** @type {string} */
  let selectedPath = null;
  /** @type {boolean} */
  let isLoading = true;
  /** @type {string} */
  let error = '';
  // The create-folder dialog's own failure: the shared `error` also feeds the banner behind the dialog,
  // and showing one text in two alerts (or a stale banner text inside a fresh dialog) read as two errors.
  let folderError = '';

  /** @type {boolean} */
  let showCreateFolderModal = false;
  /** @type {boolean} */
  let showTemplatesModal = false;
  /** @type {string} */
  let selectedTemplateId = noteTemplates[0]?.id || '';
  /** @type {string} */
  let templateQuery = '';
  /** @type {string} */
  let templateTitle = '';
  // Ошибка создания из шаблона: видна в самой модалке, а не за её пределами.
  let templateError = '';
  // Путь заметки с тем же названием: модалка предложит открыть её или создать копию.
  let templateDuplicatePath = '';
  /** @type {string} */
  let templateCategory = '';
  /** @type {string} */
  let templateLocale = '';
  /** @type {string} */
  let newFolderName = '';
  /** @type {string} */
  let newFolderNameInput = '';
  /** @type {boolean} */
  let isCreating = false;

  let allTags = [];
  let showTagSuggestions = false;
  let tagFilter = '';

  let tagsLoadId = 0;
  async function loadTags() {
    const requestId = ++tagsLoadId;
    try {
      const tags = await loadTagsRequest();
      if (requestId === tagsLoadId) allTags = tags;
    } catch {}
  }

  // A new person sees the tools that have something in them. Tags, saved searches and the table of all
  // properties appear once the first one exists; until then each stays one Ctrl/⌘+K away. A failed check
  // shows the link rather than hide a tool that has content.
  let hasProperties = false;
  let propertyPresenceLoadId = 0;
  async function loadPropertyPresence() {
    const requestId = ++propertyPresenceLoadId;
    try {
      const table = await loadPropertyTableRequest({ limit: 1 });
      if (requestId === propertyPresenceLoadId) {
        hasProperties = Array.isArray(table?.keys) && table.keys.length > 0;
      }
    } catch {
      if (requestId === propertyPresenceLoadId) hasProperties = true;
    }
  }
  $: if ($propertiesChanged > 0) void loadPropertyPresence();
  // A property typed into the note's source shows up on the next save: look again while the link is still hidden.
  let presenceCheckedAt = 0;
  $: if ($noteSaveSignal && !hasProperties && Date.now() - presenceCheckedAt > 30000) {
    presenceCheckedAt = Date.now();
    void loadPropertyPresence();
  }
  $: showTagsLink = allTags.length > 0;
  $: showSavedSearchesLink = $savedSearches.length > 0;
  $: showPropertiesLink = hasProperties;

  /** @type {Array<string>} */
  let directoryList = [""];

  /** @type {boolean} */
  let showRenameModal = false;
  /** @type {string} */
  let renameNewName = '';
  let renameServerProblem = '';
  let renameRestorePath = '';
  /** @type {string} */
  let renameOldName = '';
  let renameTarget = null;

  /** @type {boolean} */
  let showIconModal = false;
  /** @type {boolean} */
  let iconPickerIsDir = false;
  /** @type {string} */
  let iconPickerTarget = null;
  /** @type {string} */
  let selectedColor = DEFAULT_ICON_COLOR;

  $: colorOptions = getNoteColorOptions($activeTheme);

  const QUICK_NOTES_CATEGORY = 'Quick Notes';
  const allowedPreviewTags = new Set([
    'A', 'B', 'BLOCKQUOTE', 'BR', 'CODE', 'DEL', 'EM', 'H1', 'H2', 'H3',
    'H4', 'H5', 'H6', 'HR', 'I', 'INPUT', 'LI', 'OL', 'P', 'PRE', 'S',
    'STRONG', 'TABLE', 'TBODY', 'TD', 'TH', 'THEAD', 'TR', 'UL',
  ]);
  const dropPreviewTags = new Set(['IFRAME', 'OBJECT', 'SCRIPT', 'STYLE']);

  // Context Menu State
  let contextMenu = { show: false, x: 0, y: 0, targetPath: null, targetName: '', isDir: false };
  let incomingShares = [];
  let incomingNoteShares = [];
  let sharedFolders = new Set();
  let publishedFolders = new Set();

  export async function refreshShares() {
    if (!isCloudSidebar) return;
    try {
      const runtime = getVaultRuntime();
      if (runtime.mode !== 'cloud') return;
      const [shares, noteShares, pub] = await Promise.all([
        runtime.adapter.cloudGet('/api/cloud/shares/folders'),
        runtime.adapter.cloudGet('/api/cloud/shares/notes').catch(() => ({ incoming: [], outgoing: [] })),
        runtime.adapter.cloudGet('/api/cloud/shares/public-folders'),
      ]);
      const outgoing = Array.isArray(shares?.outgoing) ? shares.outgoing : [];
      incomingShares = Array.isArray(shares?.incoming) ? shares.incoming : [];
      incomingNoteShares = Array.isArray(noteShares?.incoming) ? noteShares.incoming : [];
      const pubList = Array.isArray(pub?.shares) ? pub.shares : [];
      sharedFolders = new Set(outgoing.map((s) => `notes/${String(s.folderPath || '').replace(/^notes\/?/, '')}`));
      publishedFolders = new Set(pubList.map((s) => `notes/${String(s.folderPath || '').replace(/^notes\/?/, '')}`));
    } catch {
      /* leave existing share badges intact on transient error */
    }
  }
  // A favourite is a property of the note, not part of the tree: the note's own properties are read when the
  // menu opens, so the item says whether it will add the mark or take it off.
  let contextFavorite = false;
  let contextFavoritePath = '';
  let contextMenuOpener = null;
  let pendingDelete = null;
  let contextMenuEl = null;
  let contextMenuPos = { x: 0, y: 0 };
  const CONTEXT_MENU_MARGIN = 4;
  $: if (contextMenu.show && contextMenuEl) adjustContextMenuPosition();
  // Arrow keys move through the items, Escape closes the menu (the mouse path already worked).
  function handleContextMenuKeys(event) {
    const items = [...(contextMenuEl?.querySelectorAll('[role="menuitem"]') ?? [])];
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
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      closeContextMenu({ restoreFocus: true });
    }
  }

  async function adjustContextMenuPosition() {
    await tick();
    if (!contextMenu.show || !contextMenuEl) return;
    const rect = contextMenuEl.getBoundingClientRect();
    const next = computeContextMenuPosition({
      x: contextMenu.x,
      y: contextMenu.y,
      menuWidth: rect.width,
      menuHeight: rect.height,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      margin: CONTEXT_MENU_MARGIN,
    });
    contextMenuPos = { x: next.x, y: next.y };
    // Opened from the keyboard (Menu key, Shift+F10), the first item takes the focus. Opened with the mouse,
    // the menu itself does: a focused first item drew the browser's keyboard ring on it, bright and only
    // sometimes, depending on whether a key had been pressed before.
    if (contextMenu.byKeyboard) contextMenuEl.querySelector('[role="menuitem"]')?.focus();
    else contextMenuEl.focus({ preventScroll: true });
  }
  let isDragOverRoot = false;
  let isSyncing = false;
  export let autoPullState = { conflicts: false, received: 0, error: null };
  let syncError = '';

  let selectedPaths = new Set();
  let showBulkTagPrompt = false;
  let bulkTagValue = '';
  let bulkTagInputEl = null;
  let folderNameInputEl = null;
  let bulkBusy = false;
  let bulkError = '';
  let bulkTagPaths = [];
  let duplicateTarget = '';

  $: filteredTree = tree;
  $: localizedTemplates = getTemplateCatalog($locale, $hiddenLibraryTemplateIds, $customNoteTemplates);
  $: selectedTemplate = getTemplateCatalogById(selectedTemplateId, $locale, $hiddenLibraryTemplateIds, $customNoteTemplates);
  $: normalizedTemplateQuery = templateQuery.trim().toLowerCase();
  $: filteredTemplates = localizedTemplates.filter((template) => {
    if (!normalizedTemplateQuery) return true;
    return [
      template.title,
      template.description,
      template.approachTitle,
      template.approachDescription,
      template.group,
      template.category,
      ...(template.tags || []),
    ].join(' ').toLowerCase().includes(normalizedTemplateQuery);
  });
  $: templateGroups = Array.from(new Set(filteredTemplates.map((template) => template.approach)))
    .map((approach) => {
      const firstTemplate = filteredTemplates.find((template) => template.approach === approach);
      return {
        approach,
        title: firstTemplate?.approachTitle || approach,
        description: firstTemplate?.approachDescription || '',
        templates: filteredTemplates.filter((template) => template.approach === approach),
      };
    });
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
  $: if (showTemplatesModal && templateLocale !== $locale) {
    templateLocale = $locale;
    applyTemplateDefaults(getTemplateCatalogById(selectedTemplateId, $locale, $hiddenLibraryTemplateIds, $customNoteTemplates));
  }

  function isSafeHref(value) {
    const href = String(value || '').trim();
    return /^(https?:|mailto:|tel:|#|\/(?!\/)|\.{0,2}\/)/i.test(href);
  }

  function sanitizePreviewHtml(html) {
    if (typeof document === 'undefined') return '';
    const template = document.createElement('template');
    template.innerHTML = html;

    for (const node of [...template.content.querySelectorAll('*')]) {
      if (dropPreviewTags.has(node.tagName)) {
        node.remove();
        continue;
      }

      if (!allowedPreviewTags.has(node.tagName)) {
        node.replaceWith(...node.childNodes);
        continue;
      }

      for (const attr of [...node.attributes]) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on') || name === 'style') {
          node.removeAttribute(attr.name);
          continue;
        }

        const isLinkAttr = node.tagName === 'A'
          && (name === 'href' || name === 'title' || name === 'target' || name === 'rel');
        const isTableAttr = ['TH', 'TD'].includes(node.tagName)
          && (name === 'align' || name === 'colspan' || name === 'rowspan');
        const isCheckboxAttr = node.tagName === 'INPUT'
          && (name === 'type' || name === 'checked' || name === 'disabled');

        if (!isLinkAttr && !isTableAttr && !isCheckboxAttr) {
          node.removeAttribute(attr.name);
        }
      }

      if (node.tagName === 'A') {
        if (node.hasAttribute('href') && !isSafeHref(node.getAttribute('href'))) {
          node.removeAttribute('href');
        }
        if (node.getAttribute('target') === '_blank') {
          node.setAttribute('rel', 'noopener noreferrer');
        }
      }

      if (node.tagName === 'INPUT') {
        node.setAttribute('disabled', '');
      }
    }

    return template.innerHTML;
  }

  function renderTemplateMarkdown(markdown) {
    const previewMarkdown = String(markdown || '').replace(/^#\s+.+(?:\r?\n)+/, '');
    return sanitizePreviewHtml(marked.parse(previewMarkdown));
  }

  function renameRequestName(inputName, oldName = '', isDir = false) {
    const trimmed = String(inputName || '').trim();
    if (isDir) return trimmed;
    const extension = fileExtension(oldName);
    return extension && !trimmed.toLowerCase().endsWith(extension.toLowerCase())
      ? `${trimmed}${extension}`
      : trimmed;
  }


  function closeRenameModal() {
    showRenameModal = false;
    renameTarget = null;
    renameNewName = '';
    renameOldName = '';
    renameServerProblem = '';
    renameRestorePath = '';
  }

  function movedPath(sourcePath, targetPath) {
    const targetDir = targetPath === 'notes' ? 'notes' : targetPath;
    return `${targetDir}/${basename(sourcePath)}`;
  }

  function navigateToPath(itemPath, isDir = false) {
    if (!itemPath) return;
    setSelected(itemPath);
    dispatch('navigate', { path: itemPath, name: basename(itemPath), isDir });
  }

  function countNotes(node) {
    if (!node) return 0;
    let count = node.is_dir ? 0 : 1;
    if (node.children) {
      for (const child of node.children) {
        count += countNotes(child);
      }
    }
    return count;
  }

  $: totalNotes = tree ? (Number.isInteger(tree.total_notes) ? tree.total_notes : countNotes(tree)) : 0;
  $: selectedNoteCount = selectedPaths.size;

  // Заметка «сегодня» и быстрая заметка называются датой по языку интерфейса.
  export function formatTodayNoteTitle(date = new Date()) {
    return isoStamp(date);
  }

  let pendingSelectedPath = null;
  let expandedPaths = new Set();
  let selectionIntentSeq = 0;
  let latestSelectionIntent = null;
  let appliedSelectionIntentId = 0;

  function recordSelectionIntent(path) {
    const intent = { id: ++selectionIntentSeq, path };
    latestSelectionIntent = intent;
    pendingSelectedPath = path;
    // Callers do not all await setSelected. The intent and its version therefore exist before the queue turn.
    treeQueue.invalidate();
    return intent;
  }

  function findNode(node, targetPath) {
    if (!node || !targetPath) return null;
    if (node.path === targetPath) return node;
    for (const child of node.children || []) {
      const found = findNode(child, targetPath);
      if (found) return found;
    }
    return null;
  }

  // Svelte 4 does not see through a nested mutation made via findNode(). Replacing the branch keeps the keyed row
  // instances (and keyboard focus) alive while still updating loading state and newly arrived children.
  function patchTreeFolder(folderPath, patch) {
    if (!tree) return null;
    const walk = (node) => {
      if (node.path === folderPath) return { ...node, ...patch(node) };
      if (!node.children) return node;
      let changed = false;
      const children = node.children.map((child) => {
        const next = walk(child);
        if (next !== child) changed = true;
        return next;
      });
      return changed ? { ...node, children } : node;
    };
    const next = walk(tree);
    if (next !== tree) tree = next;
    return findNode(tree, folderPath);
  }

  function loadChildren(folderPath, options = {}) {
    return treeQueue.enqueue(() => loadChildrenUnlocked(folderPath, options));
  }

  async function loadChildrenUnlocked(folderPath, { append = false, force = false } = {}) {
    if (!folderPath || folderPath === 'notes' && !append && !force) return false;
    const current = findNode(tree, folderPath);
    if (!current || !current.is_dir || current.children_loading) return false;
    if (current.children_loaded && !append && !force) return true;

    const pinMark = pinSyncMark();
    const cursor = append ? current.children_cursor : undefined;
    const offset = append && !cursor ? (current.children_raw_count ?? current.children.length) : 0;
    patchTreeFolder(folderPath, (node) => ({ ...node, children_loading: true }));
    try {
      const page = await loadTreeChildrenRequest(folderPath, { offset, cursor, limit: TREE_CHILDREN_PAGE });
      if (treeQueue.isDestroyed()) return false;
      const target = findNode(tree, folderPath);
      if (!target) return false;
      const seen = new Set(target.children.map((child) => child.path));
      const rawCount = (append ? (target.children_raw_count ?? target.children.length) : 0) + page.children.length;
      patchTreeFolder(folderPath, (node) => ({
        ...node,
        children: append
          ? [...node.children, ...page.children.filter((child) => !seen.has(child.path))]
          : page.children,
        children_loaded: true,
        children_loading: false,
        children_has_more: Boolean(page.children_has_more),
        children_total: page.children_total,
        children_cursor: page.next_cursor ?? null,
        children_raw_count: rawCount,
        ...(folderPath === 'notes' ? { total_notes: page.total_notes } : {}),
      }));
      if (folderPath === 'notes' && Array.isArray(page.pinned)) setPinnedFromList(page.pinned, pinMark);
      return true;
    } catch (err) {
      if (treeQueue.isDestroyed()) return false;
      patchTreeFolder(folderPath, (node) => ({ ...node, children_loading: false }));
      error = $localizedText.sidebar.errors.loadTree(err.message);
      return false;
    }
  }

  async function ensurePathLoadedUnlocked(targetPath) {
    if (!targetPath || !targetPath.startsWith('notes/')) return false;
    const parts = targetPath.split('/');
    let parent = 'notes';
    for (let index = 1; index < parts.length; index += 1) {
      const childPath = parts.slice(0, index + 1).join('/');
      let node = findNode(tree, childPath);
      let attempts = 0;
      while (!node) {
        const parentNode = findNode(tree, parent);
        if (!parentNode?.children_has_more) return false;
        const beforeRaw = parentNode.children_raw_count ?? parentNode.children.length;
        if (!await loadChildrenUnlocked(parent, { append: true }) || treeQueue.isDestroyed()) return false;
        node = findNode(tree, childPath);
        attempts += 1;
        const afterRaw = findNode(tree, parent)?.children_raw_count ?? findNode(tree, parent)?.children.length ?? 0;
        // Raw progress, not deduped row count, is what proves that another page was consumed.
        if (!node && (attempts > 10000 || afterRaw <= beforeRaw)) return false;
      }
      if (index === parts.length - 1) return true;
      if (!node.is_dir) return false;
      if (!node.children_loaded && !await loadChildrenUnlocked(childPath)) return false;
      parent = childPath;
    }
    return false;
  }

  function captureTreeSnapshot() {
    if (!tree) isLoading = true;
    error = '';
    const selectionIntent = latestSelectionIntent && appliedSelectionIntentId !== latestSelectionIntent.id
      ? { ...latestSelectionIntent }
      : null;
    return {
      tree,
      expandedPaths: new Set(expandedPaths),
      targetPath: selectionIntent ? selectionIntent.path : (pendingSelectedPath || selectedPath),
      selectionIntent,
      // A pin changed after this mark is newer than every page in the draft and wins in the pin store.
      pinMark: pinSyncMark(),
    };
  }

  function buildTreeSnapshot(snapshot, ctx = null) {
    return buildSidebarTree({
      currentTree: snapshot.tree,
      expandedPaths: snapshot.expandedPaths,
      pendingPath: snapshot.targetPath,
      loadPage: (path, options) => loadTreeChildrenRequest(path, options),
      pageSize: TREE_CHILDREN_PAGE,
      isCancelled: () => (ctx?.isCancelled ? ctx.isCancelled() : treeQueue.isDestroyed()),
    });
  }

  function commitTreeSnapshot(result, snapshot) {
    // The only visible tree write in the refresh path: tree, expansion, selection and authoritative pins land together.
    tree = result.tree;
    expandedPaths = result.expandedPaths;
    const intent = snapshot.selectionIntent;
    if (intent) {
      appliedSelectionIntentId = intent.id;
      if (latestSelectionIntent?.id === intent.id) pendingSelectedPath = null;
      // The queued apply becomes a no-op after this commit, so the same clear must happen here, not only there.
      selectedPaths = new Set();
      selectedPath = result.targetMissing ? null : result.targetPath;
    } else if (snapshot.targetPath && result.targetMissing && selectedPath === snapshot.targetPath) {
      selectedPath = null;
    }
    // A partial tree cannot reconstruct pins inside unopened folders. The root list is the authoritative source.
    if (Array.isArray(result.pinned)) setPinnedFromList(result.pinned, snapshot.pinMark);
    isLoading = false;
    void loadTags();
    void loadPropertyPresence();
  }

  const treeQueue = createSidebarMutationQueue({
    capture: captureTreeSnapshot,
    build: buildTreeSnapshot,
    commit: commitTreeSnapshot,
    onError: (err) => {
      error = $localizedText.sidebar.errors.loadTree(err?.message || String(err));
      isLoading = false;
    },
  });

  export function loadTree() {
    return treeQueue.refresh();
  }

  function loadTreeUnlocked() {
    return treeQueue.refreshUnlocked();
  }

  function expandToPath(_node, targetPath, { replace = true } = {}) {
    const nextExpandedPaths = replace ? new Set() : new Set(expandedPaths);
    if (!targetPath) {
      const changed = nextExpandedPaths.size !== expandedPaths.size;
      expandedPaths = nextExpandedPaths;
      return changed;
    }
    const before = nextExpandedPaths.size;
    const parts = targetPath.split('/');
    for (let index = 1; index < parts.length - 1; index += 1) {
      nextExpandedPaths.add(parts.slice(0, index + 1).join('/'));
    }
    const changed = nextExpandedPaths.size !== before;
    expandedPaths = nextExpandedPaths;
    return changed;
  }

  // The board's "New folder" opens the same modal the tree's own menu does: one place that makes a folder.
  /** Синхронизация по команде из палитры и по ⌘⇧S: тот же путь, что у строки «Синхронизировать». */
  export function startSync() {
    void handleSync();
  }

  export function openNewFolder() {
    newFolderName = '';
    newFolderNameInput = '';
    folderError = '';
    showCreateFolderModal = true;
  }

  export function setSelected(path) {
    const intent = recordSelectionIntent(path);
    return treeQueue.enqueue(() => applySelectionIntent(intent));
  }

  async function applySelectionIntent(intent) {
    if (treeQueue.isDestroyed() || latestSelectionIntent?.id !== intent.id || appliedSelectionIntentId === intent.id) {
      return false;
    }
    clearSelectedNotesUnlocked();
    expandToPath(tree, intent.path, { replace: false });
    selectedPath = intent.path;
    appliedSelectionIntentId = intent.id;
    if (latestSelectionIntent?.id === intent.id && pendingSelectedPath === intent.path) pendingSelectedPath = null;
    return ensurePathLoadedUnlocked(intent.path);
  }

  function handleToggleExpand(event) {
    const detail = event.detail;
    return treeQueue.enqueue(() => handleToggleExpandUnlocked(detail));
  }

  async function handleToggleExpandUnlocked({ path, expanded }) {
    if (!path) return;
    const next = new Set(expandedPaths);
    if (expanded) next.add(path);
    else {
      for (const expandedPath of [...next]) {
        if (expandedPath === path || expandedPath.startsWith(`${path}/`)) next.delete(expandedPath);
      }
    }
    expandedPaths = next;
    if (expanded) await loadChildrenUnlocked(path);
  }

  function keepParentsExpandedUnlocked(paths) {
    for (const itemPath of paths) {
      const parent = parentPath(itemPath);
      if (parent && parent !== 'notes') expandToPath(tree, parent, { replace: false });
    }
  }

  function removeExpandedDescendantsUnlocked(paths) {
    const next = new Set(expandedPaths);
    for (const itemPath of paths) {
      for (const expandedPath of [...next]) {
        if (expandedPath === itemPath || expandedPath.startsWith(`${itemPath}/`)) next.delete(expandedPath);
      }
    }
    expandedPaths = next;
  }

  function clearSelectedNotes() {
    return treeQueue.enqueue(() => clearSelectedNotesUnlocked());
  }

  function clearSelectedNotesUnlocked() {
    if (selectedPaths.size === 0) return;
    selectedPaths = new Set();
  }

  function toggleSelectedNote(path) {
    return treeQueue.enqueue(() => toggleSelectedNoteUnlocked(path));
  }

  function toggleSelectedNoteUnlocked(path) {
    const next = new Set(selectedPaths);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    selectedPaths = next;
  }

  function selectedContextPaths(path, isDir) {
    if (isDir) return [];
    return selectedPaths.has(path) ? [...selectedPaths] : [];
  }

  export function openCreateNote() {
    dispatch('openCreateNote');
  }

  function applyTemplateDefaults(template = selectedTemplate) {
    if (!template) return;
    const ctx = getTemplateContext('', new Date(), $locale);
    templateTitle = template.suggestedTitle?.(ctx) || template.title;
    templateCategory = template.category || '';
  }

  // Менеджер шаблонов передаёт сюда id: модалка открывается уже на этом шаблоне.
  $: if ($templateRequest) {
    const requestedId = $templateRequest;
    templateRequest.set(null);
    openTemplates(requestedId);
  }

  export function openTemplates(templateId = selectedTemplateId) {
    templateQuery = '';
    templateError = '';
    templateDuplicatePath = '';
    templateLocale = $locale;
    const template = getTemplateCatalogById(templateId, $locale, $hiddenLibraryTemplateIds, $customNoteTemplates) || selectedTemplate;
    selectedTemplateId = template?.id;
    applyTemplateDefaults(template);
    showTemplatesModal = true;
  }

  function selectTemplate(template) {
    selectedTemplateId = template.id;
    applyTemplateDefaults(template);
  }

  let directoriesLoadId = 0;
  async function loadDirectories() {
    const requestId = ++directoriesLoadId;
    try {
      const directories = await loadDirectoriesRequest();
      if (requestId === directoriesLoadId) directoryList = directories;
    } catch (err) {
      if (requestId === directoriesLoadId) console.error('Failed to load directories:', err);
    }
  }

  async function setFolderIcon(icon) {
    if (!iconPickerTarget) return;
    try {
      const body = { icon: icon || null };
      if (icon) body.color = selectedColor;
      await setItemIconRequest(iconPickerTarget, body);
      showIconModal = false;
      await loadTree();
    } catch (err) {
      console.error('Failed to set icon:', err);
    }
  }

  async function setItemColor(color) {
    if (!iconPickerTarget) return;
    selectedColor = color;
    try {
      await setItemIconRequest(iconPickerTarget, { color });
      await loadTree();
    } catch (err) {
      console.error('Failed to set color:', err);
    }
  }

  // Имя папки станет именем каталога на диске: то, что ОС не создаст, отклоняем сразу.
  $: folderNameProblem = fileNameProblem(newFolderNameInput);

  async function createFolder() {
    if (isCreating || !newFolderNameInput.trim() || folderNameProblem) return;
    const fullPath = newFolderName ? `${newFolderName}/${newFolderNameInput}` : newFolderNameInput;
    try {
      isCreating = true;
      folderError = '';
      await createFolderRequest(fullPath);
      showCreateFolderModal = false;
      newFolderNameInput = '';
      await Promise.all([loadTree(), loadDirectories()]);
    } catch (err) {
      folderError = $localizedText.sidebar.errors.createFolder(err.message);
    } finally {
      isCreating = false;
    }
  }

  async function createNoteFromTemplate() {
    if (!selectedTemplate || !templateTitle.trim() || templateTitleProblem) return;
    try {
      isCreating = true;
      templateError = '';
      templateDuplicatePath = '';
      const title = templateTitle.trim();
      const data = await createNoteRequest({
        title,
        category: templateCategory,
        tags: selectedTemplate.tags || [],
        content: buildRuntimeTemplateContent(selectedTemplate, title, new Date(), $locale),
      });
      await finishTemplateCreate(data, title);
    } catch (err) {
      templateDuplicatePath = err.status === 409 && err.body?.path ? err.body.path : '';
      templateError = err.status === 409
        ? $localizedText.sidebar.errors.duplicateNote
        : $localizedText.sidebar.errors.createNote(err.message);
    } finally {
      isCreating = false;
    }
  }

  // Модалка закрывается, заметка открывается: и для новой, и для уже существующей.
  async function finishTemplateCreate(data, title) {
    showTemplatesModal = false;
    templateTitle = '';
    templateQuery = '';
    await Promise.all([loadTree(), loadDirectories()]);
    dispatch('navigate', { path: data.path, name: title, isDir: false });
  }

  async function openExistingTemplateNote() {
    const path = templateDuplicatePath;
    const title = templateTitle.trim();
    templateError = '';
    templateDuplicatePath = '';
    await finishTemplateCreate({ path }, title);
  }

  // Имя занято: создаём копию с номером — первое свободное из 2…20, как при обычном создании.
  async function createTemplateNumberedCopy() {
    if (isCreating || !selectedTemplate) return;
    const base = templateTitle.trim();
    try {
      isCreating = true;
      templateError = '';
      for (let n = 2; n <= 20; n += 1) {
        const title = `${base} ${n}`;
        try {
          const data = await createNoteRequest({
            title,
            category: templateCategory,
            tags: selectedTemplate.tags || [],
            content: buildRuntimeTemplateContent(selectedTemplate, title, new Date(), $locale),
          });
          await finishTemplateCreate(data, title);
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

  // Two captures in the same second get the same timestamp title. The backend refuses a
  // taken name with 409, so the capture takes the next free number instead of failing.
  async function createQuickNoteRecord(baseTitle, payload) {
    for (let n = 1; n <= 20; n += 1) {
      const title = n === 1 ? baseTitle : `${baseTitle} ${n}`;
      try {
        return { title, data: await createNoteRequest({ ...payload, title }) };
      } catch (err) {
        if (err.status !== 409) throw err;
      }
    }
    throw new Error(`no free note name for ${baseTitle}`);
  }

  async function createQuickNoteFromImage(file) {
    const { title, data } = await createQuickNoteRecord(formatTodayNoteTitle(), {
      category: QUICK_NOTES_CATEGORY,
      tags: [],
      content: '',
    });

    const converted = await convertImageToWebp(file, { name: imageNameFor(file) });
    const uploaded = await uploadAttachment(data.path, converted, converted.name);
    const created = await loadFileContent(data.path);
    const nextContent = `${created.content.trim()}\n\n${markdownImage(uploaded.name, uploaded.relativePath)}\n`;
    await saveFileContent(data.path, nextContent);

    await loadTree();
    await loadDirectories();
    dispatch('quickNoteSaved', { path: data.path, name: title, isDir: false });
  }

  export async function createQuickNoteFromClipboard() {
    if (!navigator?.clipboard?.readText && !navigator?.clipboard?.read) {
      dispatch('quickNoteIssue', $localizedText.sidebar.modals.quickNoteClipboardUnavailableHint);
      return;
    }

    try {
      isCreating = true;
      error = '';
      try {
        const clipboardImage = await firstImageFileFromClipboard();
        if (clipboardImage) {
          await createQuickNoteFromImage(clipboardImage);
          return;
        }
      } catch {
        if (!navigator?.clipboard?.readText) {
          dispatch('quickNoteIssue', $localizedText.sidebar.modals.quickNoteClipboardUnavailableHint);
          return;
        }
      }

      if (!navigator?.clipboard?.readText) {
        dispatch('quickNoteIssue', $localizedText.sidebar.modals.quickNoteClipboardUnavailableHint);
        return;
      }

      let clipboardText = '';
      try {
        clipboardText = await navigator.clipboard.readText();
      } catch {
        dispatch('quickNoteIssue', $localizedText.sidebar.modals.quickNoteClipboardUnavailableHint);
        return;
      }

      if (!clipboardText.trim()) {
        dispatch('quickNoteIssue', $localizedText.sidebar.modals.quickNoteClipboardEmptyHint);
        return;
      }

      const textImage = firstImageFileFromText(clipboardText);
      if (textImage) {
        await createQuickNoteFromImage(textImage);
        return;
      }

      const { title, data } = await createQuickNoteRecord(formatTodayNoteTitle(), {
        category: QUICK_NOTES_CATEGORY,
        tags: [],
        content: clipboardText,
      });
      await loadTree();
      await loadDirectories();
      dispatch('quickNoteSaved', { path: data.path, name: title, isDir: false });
    } catch (err) {
      error = err.status === 409 ? $localizedText.sidebar.errors.duplicateNote : $localizedText.sidebar.errors.createNote(err.message);
    } finally {
      isCreating = false;
    }
  }

  function handleSelectFile(event) {
    const detail = event.detail;
    setSelected(detail.path);
    dispatch('navigate', detail);
  }

  function handleToggleSelectFile(event) {
    const { path } = event.detail;
    if (!path) return;
    toggleSelectedNote(path);
  }

  function handleRightClick(event) {
    const { x, y, path, name, isDir, byKeyboard = false } = event.detail;
    contextMenuOpener = typeof document !== 'undefined' ? document.activeElement : null;
    const selectionPaths = selectedContextPaths(path, isDir);
    if (selectionPaths.length === 0) clearSelectedNotes();
    if (typeof window !== 'undefined') {
      contextMenuPos = computeContextMenuPosition({
        x,
        y,
        menuWidth: 220,
        menuHeight: 260,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        margin: CONTEXT_MENU_MARGIN,
      });
    }
    contextMenu = {
      show: true,
      x,
      y,
      targetPath: path,
      targetName: name,
      isDir,
      selectionPaths,
      byKeyboard,
    };
    contextFavorite = false;
    contextFavoritePath = isDir ? '' : path;
    if (!isDir) {
      const requested = path;
      loadFileInfo(path)
        .then((info) => {
          if (contextFavoritePath === requested) contextFavorite = isFavoriteProperties(info?.properties);
        })
        .catch(() => { /* the menu keeps "Add to favorites"; setting it again is harmless */ });
    }
  }

  function handleBackgroundRightClick(e) {
    if (e.target !== e.currentTarget) return;
    e.preventDefault();
    contextMenuOpener = typeof document !== 'undefined' ? document.activeElement : null;
    if (typeof window !== 'undefined') {
      contextMenuPos = computeContextMenuPosition({
        x: e.clientX,
        y: e.clientY,
        menuWidth: 220,
        menuHeight: 200,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        margin: CONTEXT_MENU_MARGIN,
      });
    }
    contextMenu = { show: true, x: e.clientX, y: e.clientY, targetPath: 'notes', targetName: 'notes', isDir: true, selectionPaths: [] };
  }

  function closeContextMenu({ restoreFocus = false } = {}) {
    contextMenu.show = false;
    if (restoreFocus && contextMenuOpener?.focus) {
      const target = contextMenuOpener;
      contextMenuOpener = null;
      tick().then(() => target.focus());
    } else if (!restoreFocus) {
      contextMenuOpener = null;
    }
  }

  // «Показать в Finder» есть только в приложении для компьютера: там оболочка умеет открыть папку.
  const canRevealInFinder = !isCloudSidebar && typeof window !== 'undefined' && Boolean(window.monosMenu?.reveal);

  function revealInFinder(path) {
    closeContextMenu();
    window.monosMenu?.reveal?.(path);
  }

  function handleContextAction(action) {
    const path = contextMenu.targetPath;
    const name = contextMenu.targetName;
    let categoryPath = "";
    if (path !== "notes") {
      categoryPath = path.startsWith('notes/') ? path.slice(6) : path;
    }

    if (action === 'newNote') {
      dispatch('openCreateNote', { category: categoryPath });
    } else if (action === 'newFolder') {
      newFolderName = categoryPath;
      newFolderNameInput = '';
      folderError = '';
      showCreateFolderModal = true;
    } else if (action === 'shareFolder') {
      closeContextMenu();
      dispatch('openFolderShare', { folderPath: categoryPath, tab: 'collab' });
    } else if (action === 'setIcon') {
      iconPickerIsDir = contextMenu.isDir;
      iconPickerTarget = path;
      showIconModal = true;
    } else if (action === 'rename') {
      renameTarget = { path, name, isDir: contextMenu.isDir };
      renameOldName = renameInputName(name, contextMenu.isDir);
      renameNewName = renameOldName;
      showRenameModal = true;
    } else if (action === 'pin') {
      pinNote(path, name).catch((error) => console.error('Failed to pin:', error));
    } else if (action === 'unpin') {
      unpinNote(path, name).catch((error) => console.error('Failed to unpin:', error));
    } else if (action === 'favorite') {
      setFavoriteRequest(path, true).catch((error) => console.error('Failed to add to favorites:', error));
    } else if (action === 'unfavorite') {
      setFavoriteRequest(path, false).catch((error) => console.error('Failed to remove from favorites:', error));
    } else if (action === 'delete') {
      const deletePaths = contextMenu.selectionPaths?.length ? contextMenu.selectionPaths : [path];
      // One note goes to the trash at once, with an undo notice. A folder is deleted for good and a
      // selection touches many notes, so those still ask first.
      if (!contextMenu.isDir && deletePaths.length === 1) {
        const note = trashedNote(deletePaths[0], displayNoteName(name));
        closeContextMenu();
        void deleteItems(deletePaths).then((done) => { if (done) announceTrashed([note]); });
        return;
      }
      pendingDelete = {
        paths: deletePaths,
        message: deletePaths.length > 1
          ? $localizedText.sidebar.confirmDeleteMany(deletePaths.length)
          : $localizedText.sidebar.confirmDelete(name, contextMenu.isDir),
      };
    }
    closeContextMenu();
  }

  async function renameItem() {
    const target = renameTarget;
    const nextInputName = renameNewName.trim();
    if (!target || !nextInputName || nextInputName === renameOldName) {
      closeRenameModal();
      return;
    }

    try {
      isCreating = true;
      const requestName = renameRequestName(nextInputName, target.name, target.isDir);
      if (!(await flushOpenNote())) return;
      const data = await renameItemRequest(target.path, requestName);
      announceNoteLinksUpdated(data);
      closeRenameModal();

      const affectedSelectedPath = selectedPath && isSameOrDescendant(selectedPath, target.path)
        ? replacePathPrefix(selectedPath, target.path, data.path)
        : null;

      await Promise.all([loadTree(), loadDirectories()]);
      if (affectedSelectedPath) {
        navigateToPath(affectedSelectedPath, target.isDir && affectedSelectedPath === data.path);
      }
    } catch (err) {
      if (isTrashedNameClash(err)) {
        // The Trash holds that name: the dialog stays open and says so, with a way to bring that note back.
        renameServerProblem = $localizedText.sidebar.errors.trashedName;
        renameRestorePath = clashPath(target.path, renameRequestName(nextInputName, target.name, target.isDir));
      } else {
        error = $localizedText.sidebar.errors.rename(err.message);
      }
    } finally {
      isCreating = false;
    }
  }

  async function restoreTrashedForRename() {
    const path = renameRestorePath;
    if (!path || isCreating) return;
    try {
      isCreating = true;
      await restoreNoteRequest(path);
      closeRenameModal();
      await Promise.all([loadTree(), loadDirectories()]);
    } catch (err) {
      renameServerProblem = $localizedText.sidebar.errors.restoreFailed(err?.message || String(err));
      renameRestorePath = '';
    } finally {
      isCreating = false;
    }
  }

  function cancelPendingDelete() {
    pendingDelete = null;
  }

  function confirmPendingDelete() {
    const paths = pendingDelete?.paths;
    pendingDelete = null;
    if (paths?.length) deleteItems(paths);
  }

  // A note is resolved in the note itself; a file that is not a note (an attachment) in Settings.
  function openFirstConflict() {
    const [path] = [...$conflictedNotes].sort();
    if (!path) {
      revealConflicts.set(true);
      dispatch('openSettings');
      return;
    }
    dispatch('navigate', { path, name: path.split('/').pop(), isDir: false });
  }

  async function deleteItems(paths) {
    const uniquePaths = [...new Set(paths.filter(Boolean))];
    if (uniquePaths.length === 0) return false;
    const outcome = await treeQueue.enqueue(() => deleteItemsUnlocked(uniquePaths));
    if (outcome?.done) {
      // Board and editor notifications stay outside the refresh turn and fire once for the committed deletion.
      dispatch('itemsDeleted', uniquePaths);
      if (outcome.clearActive) dispatch('fileDeleted');
    }
    return outcome?.done === true;
  }

  async function deleteItemsUnlocked(uniquePaths) {
    const selectionIntentId = latestSelectionIntent?.id ?? 0;
    try {
      const deletedActivePath = selectedPath && uniquePaths.some((path) => isSameOrDescendant(selectedPath, path));
      keepParentsExpandedUnlocked(uniquePaths);
      for (const path of uniquePaths) {
        await deleteItemRequest(path);
        if (treeQueue.isDestroyed()) return { done: false, cancelled: true };
        forgetPin(path);
      }
      removeExpandedDescendantsUnlocked(uniquePaths);
      selectedPaths = new Set([...selectedPaths].filter((path) => !uniquePaths.includes(path)));
      const refreshed = await loadTreeUnlocked();
      if (refreshed?.cancelled || treeQueue.isDestroyed()) return { done: false, cancelled: true };
      await loadDirectories();
      const clearActive = Boolean(deletedActivePath) && (latestSelectionIntent?.id ?? 0) === selectionIntentId;
      if (clearActive) {
        selectedPath = null;
        pendingSelectedPath = null;
      }
      return { done: true, clearActive };
    } catch (err) {
      // A partial delete is still real: refresh before naming the failure, because the refresh clears old errors.
      await loadTreeUnlocked();
      if (!treeQueue.isDestroyed()) error = $localizedText.sidebar.errors.delete(err.message);
      return { done: false };
    }
  }

  async function handleMoveFile(event) {
    const { sourcePath, sourcePaths = [], targetPath } = event.detail;
    const movePaths = [...new Set((sourcePaths.length ? sourcePaths : [sourcePath]).filter(Boolean))]
      .filter((path) => path !== targetPath && !isSameOrDescendant(targetPath, path));
    if (movePaths.length === 0) return null;
    const outcome = await treeQueue.enqueue(() => handleMoveFileUnlocked(movePaths, targetPath));
    if (outcome?.navigation && latestSelectionIntent?.id === outcome.intentId) {
      dispatch('navigate', outcome.navigation);
    }
    return outcome;
  }

  async function handleMoveFileUnlocked(movePaths, targetPath) {
    try {
      const movedPaths = [];
      const activeMoveIndex = selectedPath ? movePaths.indexOf(selectedPath) : -1;
      for (const path of movePaths) {
        const newSourcePath = movedPath(path, targetPath);
        await moveItemRequest(path, targetPath);
        if (treeQueue.isDestroyed()) return { cancelled: true };
        movedPaths.push(newSourcePath);
      }
      selectedPaths = new Set(movedPaths);
      const navigationPath = activeMoveIndex >= 0
        ? movedPaths[activeMoveIndex]
        : movedPaths.length === 1 ? movedPaths[0] : null;
      const intent = navigationPath ? recordSelectionIntent(navigationPath) : null;
      const refreshed = await loadTreeUnlocked();
      if (refreshed?.cancelled || treeQueue.isDestroyed()) return { cancelled: true };
      await loadDirectories();
      return {
        intentId: intent?.id ?? null,
        navigation: navigationPath ? { path: navigationPath, name: basename(navigationPath), isDir: false } : null,
      };
    } catch (err) {
      const message = isTrashedNameClash(err) ? $localizedText.sidebar.errors.trashedName : $localizedText.sidebar.errors.move(err.message);
      await loadTreeUnlocked();
      if (!treeQueue.isDestroyed()) error = message;
      return { done: false };
    }
  }

  function handleRootDragOver(e) {
    if (e.target.closest('[draggable]')) return;
    e.preventDefault();
    isDragOverRoot = true;
  }

  function handleRootDragLeave(e) {
    if (!e.currentTarget.contains(e.relatedTarget)) {
      isDragOverRoot = false;
    }
  }

  async function handleRootDrop(e) {
    if (e.defaultPrevented) return;
    e.preventDefault();
    isDragOverRoot = false;
    const sourcePath = e.dataTransfer.getData('text/plain');
    let sourcePaths = [];
    try {
      sourcePaths = JSON.parse(e.dataTransfer.getData('application/x-monos-note-paths') || '[]');
    } catch {
      sourcePaths = [];
    }
    if (sourcePath) {
      await handleMoveFile({ detail: { sourcePath, sourcePaths, targetPath: 'notes' } });
    }
  }

  // On a phone three pinned rows and a way to the rest: fifteen pins took the whole panel there, and the folders a person
  // came for started below the fold. A wide window keeps the list, capped at a third of the panel and scrolling inside.
  const PINNED_PREVIEW = 3;
  let pinnedExpanded = false;
  $: visiblePinnedNotes = pinnedExpanded || !mobile ? $pinnedNotes : $pinnedNotes.slice(0, PINNED_PREVIEW);

  // The sync row says what happened: a failed background round is named here, with the reason in the tooltip.
  $: syncRowLabel = $editorState.saving || $editorState.dirty
    ? $localizedText.sidebar.saveBeforeSync
    : autoPullState?.error
      ? $localizedText.sidebar.syncFailed
      : $localizedText.sidebar.syncWithGit;
  // Подсказка строки говорит, что сейчас с репозиторием: ветка, неотправленное, когда синхронизировались.
  // Без подключённого репозитория это одно предложение, и оно отвечает на вопрос «а файлы куда уходят».
  $: syncRowTooltip = autoPullState?.error
    ? gitFailureText(autoPullState.error, $localizedText.settings, '')
    : gitStateTooltip($gitState, $localizedText.settings, (value) => interfaceDateTime(new Date(value), $locale));

  async function handleSync() {    if (isSyncing) return;
    if ($editorState.saving || $editorState.dirty) {
      syncError = $editorState.saving
        ? $localizedText.sidebar.waitForSaveBeforeSync
        : $localizedText.sidebar.saveBeforeSync;
      return;
    }
    isSyncing = true;
    syncError = '';
    try {
      await syncRequest();
      syncBlockedByReview.set([]);
      await loadTree();
      void refreshConflicts();
      announceNotesPulled();
      await loadDirectories();
      gitConfigured = true;
      // The sync worked: an earlier failure no longer tells the truth.
      dispatch('syncOk');
      void refreshGitState();
    } catch (e) {
      if (e?.body?.reason === 'agent-review') {
        // Not a failure to retry: the agent's edits here wait for review and changed elsewhere too.
        const files = Array.isArray(e.body.files) ? e.body.files : [];
        syncBlockedByReview.set(files);
        syncError = $localizedText.agentReview.syncBlocked(files);
      } else {
        syncError = e?.body?.detail || e.message || $localizedText.sidebar.errors.syncFailed;
      }
      dispatch('syncError', syncError);
    } finally {
      isSyncing = false;
    }
  }

  function resetDragOver() { isDragOverRoot = false; }

  async function applyBulkTag() {
    const tag = bulkTagValue.trim();
    if (bulkBusy || !tag || bulkTagPaths.length === 0) return;
    bulkBusy = true;
    bulkError = '';
    try {
      const result = await bulkTagRequest(bulkTagPaths, tag);
      showBulkTagPrompt = false;
      await clearSelectedNotes();
      await loadTree();
      dispatch('bulkTagged', { tag, changed: result?.changed?.length ?? 0, missing: result?.missing?.length ?? 0 });
    } catch (err) {
      bulkError = err?.message || String(err);
    } finally {
      bulkBusy = false;
    }
  }

  async function duplicateNote() {
    const target = duplicateTarget;
    if (!target) return;
    duplicateTarget = '';
    bulkBusy = true;
    bulkError = '';
    try {
      const created = await duplicateNoteRequest(target, $localizedText.sidebar.context.duplicateSuffix);
      await loadTree();
      dispatch('noteDuplicated', created);
    } catch (err) {
      error = err?.message || String(err);
    } finally {
      bulkBusy = false;
    }
  }

  let initialReadyEmitted = false;
  function emitSidebarReady() {
    if (initialReadyEmitted) return;
    initialReadyEmitted = true;
    dispatch('ready');
  }
  $: treeSelectedPath = (currentPlace || isDashboard || settingsOpen) ? null : selectedPath;

  onMount(() => {
    // Пины из прежнего localStorage переезжают в файлы один раз.
    migrateLegacyPins().catch(() => {});
    const treePromise = loadTree();
    loadDirectories();
    if (!isCloudSidebar) loadTags();
    void loadSavedSearches();
    if (isCloudSidebar) {
      void Promise.allSettled([treePromise, refreshShares()]).then(emitSidebarReady);
    } else {
      void Promise.resolve(treePromise).finally(emitSidebarReady);
    }
    window.addEventListener('click', closeContextMenu);
    window.addEventListener('dragend', resetDragOver);
    return () => {
      treeQueue.destroy();
      tagsLoadId += 1;
      propertyPresenceLoadId += 1;
      directoriesLoadId += 1;
      window.removeEventListener('click', closeContextMenu);
      window.removeEventListener('dragend', resetDragOver);
    };
  });
</script>

{#if pendingDelete}
  <ConfirmModal
    danger={true}
    title={$localizedText.sidebar.delete}
    message={pendingDelete.message}
    on:confirm={confirmPendingDelete}
    on:cancel={cancelPendingDelete}
  />
{/if}

  <KitSidebar
    label={$localizedText.app.sidebarLabel}
    width=""
    scroll={false}
    bordered={false}
    class="relative overflow-hidden {isCloudSidebar ? (mobile ? 'bg-[var(--monos-sidebar-bg)]' : 'bg-[var(--monos-substrate-bg)]') : 'bg-[var(--monos-sidebar-bg)]'}"
    role="presentation"
    on:contextmenu={handleBackgroundRightClick}
  >
    {#if isCloudSidebar}
      <!-- Linear-inspired single-column borderless Cloud sidebar -->
      {#if mobile}
        <div class="window-drag-bar window-top-row window-mobile-bar flex min-h-14 shrink-0 items-center justify-between gap-2 px-3">
          <div class="flex min-w-0 items-center gap-2">
            <IconButton
              bare
              on:click={() => dispatch('toggleSidebar')}
              class="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-ui text-[var(--text-secondary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)]"
              label={$localizedText.sidebar.close}
            >
              <Icon.X class="h-5 w-5" strokeWidth="1.7" aria-hidden="true" />
            </IconButton>
            <img src={isDark ? '/brand-mark-dark.png?v=3' : '/brand-mark.png?v=3'} width="24" height="24" decoding="async" alt="" class="h-6 w-6 shrink-0 object-contain" aria-hidden="true" />
            <span class="truncate text-sm font-semibold text-[var(--text-primary)]">Monos</span>
          </div>
          <div class="flex shrink-0 items-center gap-1">
            <IconButton
              bare
              data-testid="sidebar-search-btn"
              on:click={() => { dispatch('openQuickSwitcher'); dispatch('toggleSidebar'); }}
              class="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-ui text-[var(--text-secondary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)]"
              label={$locale === 'ru' ? 'Поиск' : 'Search'}
            >
              <Search size="16" strokeWidth="1.7" aria-hidden="true" />
            </IconButton>
            <IconButton
              bare
              data-testid="tree-new-note"
              on:click={() => { dispatch('openCreateNote'); dispatch('toggleSidebar'); }}
              class="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-primary)] text-[var(--text-primary)] transition hover:bg-[var(--bg-secondary)]"
              label={$localizedText.app.board.newNoteAria}
            >
              <SquarePen size="16" strokeWidth="1.7" aria-hidden="true" />
            </IconButton>
          </div>
        </div>
      {:else}
        <div class="window-sidebar-top window-drag-bar min-h-8 shrink-0 items-center px-3" aria-hidden="true"></div>
        <div class="window-drag-bar flex min-h-14 shrink-0 items-center justify-between gap-1 px-3 pt-2">
          {#if showAccountMenu && $cloudSession.user}
            <CloudSessionBar
              variant="workspace"
              {isDark}
              user={$cloudSession.user}
              verified={$cloudSession.status === 'verified'}
              on:openSettings={() => dispatch('openSettings')}
              on:openInbox={() => dispatch('openInbox')}
            />
          {:else}
            <button
              type="button"
              on:click={() => dispatch('goHome')}
              class="inline-flex h-9 min-w-0 items-center gap-2 rounded-ui px-2 text-base font-semibold text-[var(--text-primary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_75%,transparent)]"
            >
              <img src={isDark ? '/brand-mark-dark.png?v=3' : '/brand-mark.png?v=3'} width="24" height="24" decoding="async" alt="" class="h-6 w-6 shrink-0 object-contain" aria-hidden="true" />
              <span class="truncate">Monos</span>
            </button>
          {/if}
          <div class="flex shrink-0 items-center gap-1">
            <IconButton
              bare
              data-testid="tree-new-note"
              on:click={() => dispatch('openCreateNote')}
              class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-sm transition hover:bg-[var(--bg-secondary)]"
              label={$localizedText.app.board.newNoteAria}
              tooltipText={$locale === 'ru' ? 'Новая заметка (C)' : 'New note (C)'}
            >
              <SquarePen size="16" strokeWidth="1.7" aria-hidden="true" />
            </IconButton>
          </div>
        </div>
      {/if}

      <!-- Primary Linear navigation stack -->
      <div class="shrink-0 space-y-0.5 px-2 pb-1">
        <SidebarItem
          active={currentPlace === 'openInbox'}
          data-testid="sidebar-inbox"
          on:pointerenter={() => prefetch('inbox')}
          on:focus={() => prefetch('inbox')}
          on:click={() => {
            dispatch('openInbox');
            if (mobile) dispatch('toggleSidebar');
          }}
          class={mobile ? 'min-h-11 gap-2' : 'min-h-8 gap-2'}
        >
          <svelte:fragment slot="icon">
            <Bell size="16" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
          </svelte:fragment>
          <span class="truncate">{$localizedText.sidebar?.inbox || ($locale === 'ru' ? 'Входящие' : 'Inbox')}</span>
          <svelte:fragment slot="trailing">
            {#if $cloudUnreadCount > 0}
              <span class="inline-flex h-5 min-w-5 items-center justify-center rounded-ui bg-[var(--monos-cta)] px-1 text-[length:var(--text-whisper)] font-semibold text-[var(--monos-cta-ink)]" data-testid="sidebar-inbox-count">{$cloudUnreadCount > 99 ? '99+' : $cloudUnreadCount}</span>
            {/if}
          </svelte:fragment>
        </SidebarItem>
        <SidebarItem
          active={currentPlace === 'openTasks'}
          data-testid="sidebar-tasks"
          on:pointerenter={() => prefetch('tasks')}
          on:focus={() => prefetch('tasks')}
          on:click={() => {
            dispatch('openTasks');
            if (mobile) dispatch('toggleSidebar');
          }}
          class={mobile ? 'min-h-11 gap-2' : 'min-h-8 gap-2'}
        >
          <svelte:fragment slot="icon">
            <CheckSquare size="16" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
          </svelte:fragment>
          <span class="flex-1 truncate">{$localizedText.sidebar.tasks}</span>
        </SidebarItem>
        <SidebarItem
          active={isDashboard}
          data-testid="sidebar-all-notes"
          on:click={() => {
            dispatch('goHome');
            if (mobile) dispatch('toggleSidebar');
          }}
          class={mobile ? 'min-h-11 gap-2' : 'min-h-8 gap-2'}
        >
          <svelte:fragment slot="icon">
            <List size="16" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
          </svelte:fragment>
          <span class="flex-1 truncate">{$locale === 'ru' ? 'Все заметки' : 'All notes'}</span>
        </SidebarItem>
      </div>

      <!-- Scrollable middle: Pinned, Sections, Workspace -->
      <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-4">
        {#if isLoading && !tree}
          <div class="monos-loader-fade space-y-3 px-3 py-3" role="status">
            <div class="h-4 w-1/3 rounded-ui bg-[color-mix(in_srgb,var(--text-tertiary)_12%,transparent)]"></div>
            <div class="space-y-2">
              <div class="h-4 w-4/5 rounded-ui bg-[color-mix(in_srgb,var(--text-tertiary)_14%,transparent)]"></div>
              <div class="h-4 w-2/3 rounded-ui bg-[color-mix(in_srgb,var(--text-tertiary)_14%,transparent)]"></div>
              <div class="h-4 w-3/4 rounded-ui bg-[color-mix(in_srgb,var(--text-tertiary)_14%,transparent)]"></div>
            </div>
            <div class="h-4 w-2/5 rounded-ui bg-[color-mix(in_srgb,var(--text-tertiary)_12%,transparent)] pt-2"></div>
            <div class="space-y-2">
              <div class="h-4 w-3/5 rounded-ui bg-[color-mix(in_srgb,var(--text-tertiary)_14%,transparent)]"></div>
              <div class="h-4 w-1/2 rounded-ui bg-[color-mix(in_srgb,var(--text-tertiary)_14%,transparent)]"></div>
            </div>
            <span class="sr-only">{$localizedText.sidebar.loading}</span>
          </div>
        {:else}
        {#if $pinnedNotes.length > 0}
          <div class="mt-2">
            <button
              type="button"
              data-testid="pinned-toggle"
              aria-expanded={!$pinnedCollapsed}
              on:click={() => pinnedCollapsed.update((value) => !value)}
              class="flex h-7 w-full items-center gap-1 rounded-ui px-2 text-xs font-medium text-[var(--text-tertiary)] transition hover:text-[var(--text-primary)]"
            >
              <ChevronRight size="12" strokeWidth="1.7" class="shrink-0 transition-transform {!$pinnedCollapsed ? 'rotate-90' : ''}" aria-hidden="true" />
              <span class="truncate">{$localizedText.sidebar.pinned}</span>
            </button>
            {#if !$pinnedCollapsed}
              <div data-testid="pinned-list" class="space-y-0.5">
                {#each visiblePinnedNotes as note (note.path)}
                  <SidebarItem
                    draggable="true"
                    on:dragstart={(event) => writeNoteDragPayload(event.dataTransfer, [note.path])}
                    on:click={() => handleSelectFile({ detail: { path: note.path, name: note.name, isDir: false } })}
                    on:contextmenu={(event) => {
                      event.preventDefault();
                      handleRightClick({ detail: { x: event.clientX, y: event.clientY, path: note.path, name: note.name, isDir: false } });
                    }}
                    class={mobile ? 'min-h-11 gap-2' : 'min-h-8 gap-2'}
                  >
                    <svelte:fragment slot="icon">
                      <Pin size="14" strokeWidth="1.7" class="shrink-0 text-[var(--monos-cta)]" aria-hidden="true" />
                    </svelte:fragment>
                    <span class="truncate">{note.name}</span>
                  </SidebarItem>
                {/each}
                {#if mobile && $pinnedNotes.length > PINNED_PREVIEW}
                  <Button
                    variant="text"
                    size="sm"
                    type="button"
                    data-testid="pinned-more"
                    class="min-h-8 w-full justify-start px-2 text-[length:var(--text-whisper)] normal-case tracking-normal text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    on:click={() => (pinnedExpanded = !pinnedExpanded)}
                  >
                    {pinnedExpanded ? $localizedText.sidebar.pinnedFewer : $localizedText.sidebar.pinnedMore($pinnedNotes.length)}
                  </Button>
                {/if}
              </div>
            {/if}
          </div>
        {/if}

        <!-- Sections (folders & notes tree) -->
        <div class="mt-2">
          <div class="flex items-center justify-between gap-1 px-2">
            <button
              type="button"
              aria-expanded={sectionsExpanded}
              on:click={() => { sectionsExpanded = !sectionsExpanded; }}
              class="flex h-11 min-w-0 flex-1 items-center gap-1 rounded-ui text-xs font-medium text-[var(--text-tertiary)] transition hover:text-[var(--text-primary)] lg:h-7"
            >
              <ChevronRight size="12" strokeWidth="1.7" class="shrink-0 transition-transform {sectionsExpanded ? 'rotate-90' : ''}" aria-hidden="true" />
              <span class="truncate">{$locale === 'ru' ? 'Разделы' : 'Sections'}</span>
            </button>
            <IconButton
              bare
              data-testid="tree-new-folder"
              on:click={() => openNewFolder()}
              class="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-ui text-[var(--text-tertiary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_70%,transparent)] hover:text-[var(--text-primary)] lg:h-6 lg:w-6"
              label={$localizedText.app.board.newFolderAria}
              tooltipText={$localizedText.app.board.newFolderAria}
            >
              <Plus size="14" strokeWidth="1.7" aria-hidden="true" />
            </IconButton>
          </div>
          {#if sectionsExpanded}
            <div
              data-testid="tree-drop-zone"
              class="rounded-ui"
              class:bg-[var(--border-subtle)]={isDragOverRoot}
              role="presentation"
              on:contextmenu|self={handleBackgroundRightClick}
              on:dragover={handleRootDragOver}
              on:dragleave={handleRootDragLeave}
              on:drop={handleRootDrop}
            >
              {#if isLoading}
                <div class="monos-loader-fade space-y-2 px-3 py-2" role="status">
                  <div class="h-4 w-3/4 rounded-ui bg-[color-mix(in_srgb,var(--text-tertiary)_14%,transparent)]"></div>
                  <div class="h-4 w-1/2 rounded-ui bg-[color-mix(in_srgb,var(--text-tertiary)_14%,transparent)]"></div>
                  <div class="h-4 w-2/3 rounded-ui bg-[color-mix(in_srgb,var(--text-tertiary)_14%,transparent)]"></div>
                  <span class="sr-only">{$localizedText.sidebar.loading}</span>
                </div>
              {:else if tree}
                <div class="space-y-0.5">
                  {#if isDragOverRoot}
                    <div
                      class="mx-2 rounded-ui border-2 border-dashed border-[color-mix(in_srgb,var(--text-secondary)_30%,transparent)] py-3 text-center"
                      role="presentation"
                      on:dragover|preventDefault
                      on:drop={handleRootDrop}
                    >
                      <span class="text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">{$localizedText.sidebar.dropToRoot}</span>
                    </div>
                  {/if}
                  {#if (filteredTree.children || []).length === 0 && !tree.children_has_more && !isDragOverRoot}
                    <div class="flex flex-col items-start gap-2 px-3 py-4" data-testid="sidebar-empty-hint">
                      <p class="text-sm font-medium text-[var(--text-primary)]">{$localizedText.sidebar.emptyTitle}</p>
                      <p class="text-xs leading-relaxed text-[var(--text-secondary)]">{$localizedText.sidebar.emptyHint}</p>
                      <Button
                        variant="text"
                        size="sm"
                        type="button"
                        data-testid="sidebar-empty-create"
                        class="mt-1 self-end !px-0 font-medium normal-case tracking-normal"
                        on:click={() => dispatch('openCreateNote')}
                      >
                        {$localizedText.sidebar.emptyAction}
                      </Button>
                    </div>
                  {:else}
                    {#each filteredTree.children || [] as node (node.path)}
                      <FileTree
                        {node}
                        selectedPath={treeSelectedPath}
                        {selectedPaths}
                        {expandedPaths}
                        {sharedFolders}
                        {publishedFolders}
                        searchMode={false}
                        cloudScale={true}
                        expanded={expandedPaths.has(node.path)}
                        on:navigate={handleSelectFile}
                        on:toggleSelect={handleToggleSelectFile}
                        on:toggleExpand={handleToggleExpand}
                        on:rightClick={handleRightClick}
                        on:moveFile={handleMoveFile}
                        on:loadMoreChildren={(e) => loadChildren(e.detail.path, { append: true })}
                      />
                    {/each}
                    {#if tree.children_has_more}
                      <Button
                        variant="text"
                        size="sm"
                        type="button"
                        disabled={tree.children_loading}
                        data-testid="tree-root-more"
                        class="min-h-8 w-full justify-start px-2 text-[length:var(--text-whisper)] normal-case tracking-normal text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        on:click={() => loadChildren('notes', { append: true })}
                      >{$localizedText.sidebar.loadMoreChildren(tree.children.length, tree.children_total)}</Button>
                    {/if}
                  {/if}
                </div>
              {:else if error}
                <div class="flex flex-col items-center justify-center gap-2 px-3 py-4 text-center" data-testid="sidebar-tree-error">
                  <span class="text-xs text-[var(--red-text)]">{error}</span>
                  <Button variant="secondary" size="sm" type="button" class="normal-case tracking-normal font-medium" on:click={() => { error = ''; isLoading = true; void loadTree(); }}>{$localizedText.cloud.retry}</Button>
                </div>
              {:else}
                <div class="flex h-20 items-center justify-center">
                  <span class="text-xs uppercase text-[var(--text-tertiary)] tracking-[0.12em]">{$localizedText.sidebar.empty}</span>
                </div>
              {/if}
            </div>
          {/if}
        </div>

        <!-- Workspace section -->
        <div class="mt-3">
          <div class="flex items-center gap-1 px-2">
            <button
              type="button"
              aria-expanded={workspaceExpanded}
              on:click={() => { workspaceExpanded = !workspaceExpanded; }}
              class="flex h-11 min-w-0 flex-1 items-center gap-1 rounded-ui text-xs font-medium text-[var(--text-tertiary)] transition hover:text-[var(--text-primary)] lg:h-7"
            >
              <ChevronRight size="12" strokeWidth="1.7" class="shrink-0 transition-transform {workspaceExpanded ? 'rotate-90' : ''}" aria-hidden="true" />
              <span class="truncate">{$locale === 'ru' ? 'Пространство' : 'Workspace'}</span>
            </button>
          </div>
          {#if workspaceExpanded}
            <div class="space-y-0.5">
              <SidebarItem
                active={currentPlace === 'openShared'}
                data-testid="open-shared"
                on:pointerenter={() => prefetch('shared')}
                on:focus={() => prefetch('shared')}
                on:click={() => {
                  dispatch('openShared');
                  if (mobile) dispatch('toggleSidebar');
                }}
                class={mobile ? 'min-h-11 gap-2' : 'min-h-8 gap-2'}
              >
                <svelte:fragment slot="icon">
                  <Users size="16" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                </svelte:fragment>
                <span class="truncate">{$locale === 'ru' ? 'Общие' : 'Shared'}</span>
                <svelte:fragment slot="trailing">
                  {#if incomingShareCount > 0}
                    <span class="text-[length:var(--text-whisper)] font-medium text-[var(--text-tertiary)]">{incomingShareCount}</span>
                  {/if}
                </svelte:fragment>
              </SidebarItem>
              {#if incomingShareCount > 0}
                <div class="space-y-0.5 pl-6" data-testid="sidebar-shared-with-me">
                  {#each incomingShares as s (s.id)}
                    <SidebarItem
                      data-testid="sidebar-shared-folder-item"
                      title={`${s.ownerEmail} (${sharePermLabel(s.permission)})`}
                      on:click={() => {
                        dispatch('openShared', { shareId: s.id });
                        if (mobile) dispatch('toggleSidebar');
                      }}
                      class={mobile ? 'min-h-11 gap-2' : 'min-h-8 gap-2'}
                    >
                      <svelte:fragment slot="icon">
                        <Icon.Folder size="14" strokeWidth="1.7" class="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
                      </svelte:fragment>
                      <span class="truncate">{s.folderPath}</span>
                    </SidebarItem>
                  {/each}
                  {#each incomingNoteShares as ns (ns.id)}
                    <SidebarItem
                      data-testid="sidebar-shared-note-item"
                      title={`${ns.ownerEmail} (${sharePermLabel(ns.permission)})`}
                      on:click={() => {
                        dispatch('openShared', { noteShareId: ns.id });
                        if (mobile) dispatch('toggleSidebar');
                      }}
                      class={mobile ? 'min-h-11 gap-2' : 'min-h-8 gap-2'}
                    >
                      <svelte:fragment slot="icon">
                        <Icon.FileText size="14" strokeWidth="1.7" class="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
                      </svelte:fragment>
                      <span class="truncate">{ns.noteTitle}</span>
                    </SidebarItem>
                  {/each}
                </div>
              {/if}
              <SidebarItem
                data-testid="cloud-workspace-more"
                aria-expanded={workspaceMoreExpanded}
                aria-controls="cloud-workspace-more-list"
                on:click={() => { workspaceMoreExpanded = !workspaceMoreExpanded; }}
                class={mobile ? 'min-h-11 gap-2' : 'min-h-8 gap-2'}
              >
                <svelte:fragment slot="icon">
                  <ChevronRight size="14" strokeWidth="1.7" class="shrink-0 text-[var(--text-tertiary)] transition-transform {workspaceMoreExpanded ? 'rotate-90' : ''}" aria-hidden="true" />
                </svelte:fragment>
                <span class="truncate">{$locale === 'ru' ? 'Ещё' : 'More'}</span>
              </SidebarItem>
              {#if workspaceMoreExpanded}
                <div id="cloud-workspace-more-list" data-testid="cloud-workspace-more-list" class="space-y-0.5 pl-4">
                  <SidebarItem
                    active={currentPlace === 'openMap'}
                    data-testid="open-map"
                    on:pointerenter={() => prefetch('map')}
                    on:focus={() => prefetch('map')}
                    on:click={() => {
                      dispatch('openMap');
                      if (mobile) dispatch('toggleSidebar');
                    }}
                    class={mobile ? 'min-h-11 gap-2' : 'min-h-8 gap-2'}
                  >
                    <svelte:fragment slot="icon">
                      <Waypoints size="16" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                    </svelte:fragment>
                    <span class="truncate">{$localizedText.map.sidebar}</span>
                  </SidebarItem>
                  <SidebarItem
                    active={currentPlace === 'openTags'}
                    data-testid="open-tags"
                    on:click={() => {
                      dispatch('openTags');
                      if (mobile) dispatch('toggleSidebar');
                    }}
                    class={mobile ? 'min-h-11 gap-2' : 'min-h-8 gap-2'}
                  >
                    <svelte:fragment slot="icon">
                      <Icon.Hash size="16" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                    </svelte:fragment>
                    <span class="truncate">{$localizedText.tags.title}</span>
                  </SidebarItem>
                  <SidebarItem
                    active={currentPlace === 'openFavorites'}
                    data-testid="open-favorites"
                    on:pointerenter={() => prefetch('favorites')}
                    on:focus={() => prefetch('favorites')}
                    on:click={() => {
                      dispatch('openFavorites');
                      if (mobile) dispatch('toggleSidebar');
                    }}
                    class={mobile ? 'min-h-11 gap-2' : 'min-h-8 gap-2'}
                  >
                    <svelte:fragment slot="icon">
                      <Icon.Star size="16" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                    </svelte:fragment>
                    <span class="truncate">{$localizedText.favorites.sidebar}</span>
                  </SidebarItem>
                  <SidebarItem
                    active={currentPlace === 'openAttachments'}
                    data-testid="open-attachments"
                    on:pointerenter={() => prefetch('attachments')}
                    on:focus={() => prefetch('attachments')}
                    on:click={() => {
                      dispatch('openAttachments');
                      if (mobile) dispatch('toggleSidebar');
                    }}
                    class={mobile ? 'min-h-11 gap-2' : 'min-h-8 gap-2'}
                  >
                    <svelte:fragment slot="icon">
                      <Icon.Paperclip size="16" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                    </svelte:fragment>
                    <span class="truncate">{$localizedText.attachments.sidebar}</span>
                  </SidebarItem>
                  {#if showPropertiesLink}
                    <SidebarItem
                      active={currentPlace === 'openProperties'}
                      data-testid="open-properties"
                      on:pointerenter={() => prefetch('properties')}
                      on:focus={() => prefetch('properties')}
                      on:click={() => {
                        dispatch('openProperties');
                        if (mobile) dispatch('toggleSidebar');
                      }}
                      class={mobile ? 'min-h-11 gap-2' : 'min-h-8 gap-2'}
                    >
                      <svelte:fragment slot="icon">
                        <Icon.SlidersHorizontal size="16" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                      </svelte:fragment>
                      <span class="truncate">{$localizedText.properties.sidebar}</span>
                    </SidebarItem>
                  {/if}
                  {#if showSavedSearchesLink}
                    <SidebarItem
                      active={currentPlace === 'openSavedSearches'}
                      data-testid="open-saved-searches"
                      on:click={() => {
                        dispatch('openSavedSearches');
                        if (mobile) dispatch('toggleSidebar');
                      }}
                      class={mobile ? 'min-h-11 gap-2' : 'min-h-8 gap-2'}
                    >
                      <svelte:fragment slot="icon">
                        <Icon.Bookmark size="16" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                      </svelte:fragment>
                      <span class="truncate">{$localizedText.savedSearches.title}</span>
                    </SidebarItem>
                  {/if}
                  <SidebarItem
                    active={currentPlace === 'openTemplatesManager'}
                    data-testid="open-templates"
                    on:pointerenter={() => prefetch('templates')}
                    on:focus={() => prefetch('templates')}
                    on:click={() => {
                      dispatch('openTemplatesManager');
                      if (mobile) dispatch('toggleSidebar');
                    }}
                    class={mobile ? 'min-h-11 gap-2' : 'min-h-8 gap-2'}
                  >
                    <svelte:fragment slot="icon">
                      <Icon.LayoutTemplate size="16" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                    </svelte:fragment>
                    <span class="truncate">{$localizedText.sidebar.templates}</span>
                  </SidebarItem>
                  <div role="separator" class="mx-2 my-1 border-t border-[var(--border-subtle)]"></div>
                  <SidebarItem
                    active={currentPlace === 'openTrash'}
                    data-testid="open-trash"
                    on:pointerenter={() => prefetch('trash')}
                    on:focus={() => prefetch('trash')}
                    on:click={() => {
                      dispatch('openTrash');
                      if (mobile) dispatch('toggleSidebar');
                    }}
                    class={mobile ? 'min-h-11 gap-2' : 'min-h-8 gap-2'}
                  >
                    <svelte:fragment slot="icon">
                      <Icon.Trash2 size="16" strokeWidth="1.7" class="shrink-0 text-[var(--red-text)]" aria-hidden="true" />
                    </svelte:fragment>
                    <span class="truncate text-[var(--red-text)]">{$localizedText.sidebar.trash}</span>
                  </SidebarItem>
                </div>
              {/if}
            </div>
          {/if}
        </div>
        {/if}
      </div>

      {#if error}
        <div class="flex shrink-0 items-start justify-between gap-2 border-t border-[var(--border-subtle)] px-3 py-2" role="alert">
          <p class="text-xs leading-relaxed text-[var(--red-text)]">{error}</p>
          <div class="flex shrink-0 items-center gap-1">
            {#if !tree}
              <Button variant="text" size="sm" class="shrink-0 font-medium normal-case tracking-normal" on:click={() => { error = ''; isLoading = true; void loadTree(); }}>{$localizedText.cloud.retry}</Button>
            {/if}
            <Button variant="text" size="sm" class="shrink-0 font-medium normal-case tracking-normal" on:click={() => { error = ''; }}>{$localizedText.modal.close}</Button>
          </div>
        </div>
      {/if}

      {#if mobile}
        <div class="safe-sidebar-footer shrink-0 border-t border-[var(--monos-hairline)] px-3 pb-6 pt-2">
          <SidebarItem
            label={$localizedText.sidebar.settings}
            active={settingsOpen}
            on:click={() => { dispatch('openSettings'); dispatch('toggleSidebar'); }}
            class="min-h-11 gap-2"
          >
            <svelte:fragment slot="icon"><Icon.Settings size="16" strokeWidth="1.7" aria-hidden="true" /></svelte:fragment>
          </SidebarItem>
        </div>
      {/if}
    {:else}
    <!-- Integrated macOS traffic-light spacer (visible only on desktop non-fullscreen macOS). -->
    <div class="window-sidebar-top window-drag-bar min-h-14 shrink-0 items-center px-4" aria-hidden="true"></div>
    <!-- Mobile Navigation Sheet Header -->
    <div class="window-drag-bar window-top-row window-mobile-bar flex min-h-14 items-center lg:hidden">
        <IconButton
          bare
          on:click={() => dispatch('toggleSidebar')}
          class="h-11 w-11 shrink-0 justify-center rounded-ui text-[var(--text-secondary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)]"
          label={$localizedText.sidebar.close}
        >
          <Icon.X class="mx-auto h-5 w-5" strokeWidth="1.7" aria-hidden="true" />
        </IconButton>
    </div>

  <!-- Pinned Notes Section -->
  {#if $pinnedNotes.length > 0}
    <SidebarSection
      title={$localizedText.sidebar.pinned}
      count={$pinnedNotes.length}
      collapsible
      open={!$pinnedCollapsed}
      toggleTestid="pinned-toggle"
      bodyTestid="pinned-list"
      on:toggle={() => pinnedCollapsed.update((value) => !value)}
      class="monos-calm-section mb-2 shrink-0 px-4"
    >
      <!-- Three rows and a way to see the rest: with fifteen pinned notes the block took the whole panel on a phone, and
           the folders a person came for started below the fold. -->
      <div class="space-y-1 pr-2 max-sm:max-h-none max-sm:overflow-visible max-h-[32vh] overflow-y-auto">
        {#each visiblePinnedNotes as note (note.path)}
          <SidebarItem
            draggable="true"
            on:dragstart={(event) => writeNoteDragPayload(event.dataTransfer, [note.path])}
            on:click={() => handleSelectFile({ detail: { path: note.path, name: note.name, isDir: false } })}
            on:contextmenu={(event) => {
              event.preventDefault();
              handleRightClick({ detail: { x: event.clientX, y: event.clientY, path: note.path, name: note.name, isDir: false } });
            }}
          >
            <div class="truncate text-xs font-medium tracking-tight">{note.name}</div>
          </SidebarItem>
        {/each}
        {#if mobile && $pinnedNotes.length > PINNED_PREVIEW}
          <Button
            variant="text"
            size="sm"
            type="button"
            data-testid="pinned-more"
            class="min-h-8 w-full justify-start px-2 text-[length:var(--text-whisper)] normal-case tracking-normal text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            on:click={() => (pinnedExpanded = !pinnedExpanded)}
          >
            {pinnedExpanded ? $localizedText.sidebar.pinnedFewer : $localizedText.sidebar.pinnedMore($pinnedNotes.length)}
          </Button>
        {/if}
      </div>
    </SidebarSection>
  {/if}

  <!-- Tree View Header -->
    <div class="mb-2 shrink-0 px-4 {$pinnedNotes.length > 0 ? 'lg:mb-2' : 'lg:mb-4'}">
      <!-- Without pins this is the app's top row, so "Create" lines up with the sidebar toggle. Once pins push the
           tree down, a 56px row is just empty space: the heading keeps its 32px reading height instead. -->
      <div class="window-sidebar-tree-heading window-drag-bar flex min-h-14 items-center justify-between gap-2 {$pinnedNotes.length > 0 ? 'max-lg:min-h-8 lg:min-h-8' : ''}">
        <p class="text-xs font-semibold normal-case tracking-normal text-[var(--text-secondary)]">{$localizedText.sidebar.knowledgeTree}</p>
        <div class="window-sidebar-mobile-create absolute top-1.5 flex shrink-0 items-center gap-1 lg:static">
          <Button
            variant="text"
            size="sm"
            data-testid="tree-new-folder"
            aria-label={$localizedText.app.board.newFolderAria}
            title={$localizedText.app.board.newFolderAria}
            on:click={() => openNewFolder()}
            class="h-11 w-11 shrink-0 justify-center rounded-ui px-0 lg:h-8 lg:w-8"
          >
            <FolderPlus size="16" strokeWidth="1.7" aria-hidden="true" />
            <span class="sr-only">{$localizedText.app.board.newFolderAria}</span>
          </Button>
          <Button
            variant="text"
            size="sm"
            data-testid="tree-new-note"
            aria-label={$localizedText.app.board.newNoteAria}
            title={$localizedText.app.board.newNoteAria}
            on:click={() => dispatch('openCreateNote')}
            class="h-11 w-11 shrink-0 justify-center rounded-ui px-0 lg:h-8 lg:w-8"
          >
            <FilePlus size="16" strokeWidth="1.7" aria-hidden="true" />
            <span class="sr-only">{$localizedText.app.board.newNoteAria}</span>
          </Button>
        </div>
      </div>
    </div>

  <!-- The row already owns 8px of inner padding. A second 12/16px gutter put tree icons at 20/24px while the
       header sits at 16px; one 8px outer gutter keeps the tree on the same left edge. -->
  <div class="min-h-0 flex-1 overflow-hidden px-2 pb-2">
    <div
      data-testid="tree-drop-zone"
      class="h-full overflow-y-auto overscroll-contain pr-2"
      class:bg-[var(--border-subtle)]={isDragOverRoot}
      role="presentation"
      on:contextmenu|self={handleBackgroundRightClick}
      on:dragover={handleRootDragOver}
      on:dragleave={handleRootDragLeave}
      on:drop={handleRootDrop}
    >
    {#if isLoading}
      <div class="monos-loader-fade space-y-2 px-3 py-2" role="status">
        <div class="h-4 w-3/4 rounded-ui bg-[color-mix(in_srgb,var(--text-tertiary)_14%,transparent)]"></div>
        <div class="h-4 w-1/2 rounded-ui bg-[color-mix(in_srgb,var(--text-tertiary)_14%,transparent)]"></div>
        <div class="h-4 w-2/3 rounded-ui bg-[color-mix(in_srgb,var(--text-tertiary)_14%,transparent)]"></div>
        <span class="sr-only">{$localizedText.sidebar.loading}</span>
      </div>
    {:else if tree}
      <div class="space-y-0.5 lg:space-y-1">
        {#if isDragOverRoot}
          <div
            class="mx-2 rounded-ui border-2 border-dashed border-[color-mix(in_srgb,var(--text-secondary)_30%,transparent)] py-3 text-center"
            role="presentation"
            on:dragover|preventDefault
            on:drop={handleRootDrop}
          >
            <span class="text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">{$localizedText.sidebar.dropToRoot}</span>
          </div>
        {/if}
        {#if (filteredTree.children || []).length === 0 && !tree.children_has_more && !isDragOverRoot}
          <div class="flex flex-col items-start gap-2 px-3 py-6" data-testid="sidebar-empty-hint">
            <p class="text-sm font-medium text-[var(--text-primary)]">{$localizedText.sidebar.emptyTitle}</p>
            <p class="text-xs leading-relaxed text-[var(--text-secondary)]">{$localizedText.sidebar.emptyHint}</p>
            <Button
              variant="text"
              size="sm"
              type="button"
              data-testid="sidebar-empty-create"
              class="mt-1 self-end !px-0"
              on:click={() => dispatch('openCreateNote')}
            >
              {$localizedText.sidebar.emptyAction}
            </Button>
          </div>
        {:else}
          <!-- Render children directly to hide 'notes' root node -->
          {#each filteredTree.children || [] as node (node.path)}
            <FileTree
              {node}
              {selectedPath}
              {selectedPaths}
              {expandedPaths}
              {sharedFolders}
              {publishedFolders}
              searchMode={false}
              expanded={expandedPaths.has(node.path)}
              on:navigate={handleSelectFile}
              on:toggleSelect={handleToggleSelectFile}
              on:toggleExpand={handleToggleExpand}
              on:rightClick={handleRightClick}
              on:moveFile={handleMoveFile}
              on:loadMoreChildren={(e) => loadChildren(e.detail.path, { append: true })}
            />
          {/each}
          {#if tree.children_has_more}
            <Button
              variant="text"
              size="sm"
              type="button"
              disabled={tree.children_loading}
              data-testid="tree-root-more"
              class="min-h-8 w-full justify-start px-2 text-[length:var(--text-whisper)] normal-case tracking-normal text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              on:click={() => loadChildren('notes', { append: true })}
            >{$localizedText.sidebar.loadMoreChildren(tree.children.length, tree.children_total)}</Button>
          {/if}
        {/if}
        {#if isCloudSidebar && (incomingShares.length > 0 || incomingNoteShares.length > 0)}
          <div class="mt-4 space-y-1 border-t border-[var(--monos-hairline)] pt-3" data-testid="sidebar-shared-with-me">
            <p class="px-2 text-xs font-semibold text-[var(--text-secondary)]">{$locale === 'ru' ? 'Доступные мне' : 'Shared with me'}</p>
            {#each incomingShares as s (s.id)}
              <SidebarItem
                data-testid="sidebar-shared-folder-item"
                title={`${s.ownerEmail} (${sharePermLabel(s.permission)})`}
                on:click={() => {
                  dispatch('openShared', { shareId: s.id });
                  if (mobile) dispatch('toggleSidebar');
                }}
                class={mobile ? 'min-h-11 gap-2' : 'lg:text-xs'}
              >
                <svelte:fragment slot="icon">
                  <Icon.Users size="14" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                </svelte:fragment>
                <span class="truncate">{s.folderPath}</span>
              </SidebarItem>
            {/each}
            {#each incomingNoteShares as ns (ns.id)}
              <SidebarItem
                data-testid="sidebar-shared-note-item"
                title={`${ns.ownerEmail} (${sharePermLabel(ns.permission)})`}
                on:click={() => {
                  dispatch('openShared', { noteShareId: ns.id });
                  if (mobile) dispatch('toggleSidebar');
                }}
                class={mobile ? 'min-h-11 gap-2' : 'lg:text-xs'}
              >
                <svelte:fragment slot="icon">
                  <Icon.FileText size="14" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                </svelte:fragment>
                <span class="truncate">{ns.noteTitle}</span>
              </SidebarItem>
            {/each}
          </div>
        {/if}
      </div>
    {:else}
      <div class="flex items-center justify-center h-32">
        <span class="text-xs uppercase text-[var(--text-tertiary)] tracking-[0.12em]">{$localizedText.sidebar.empty}</span>
      </div>
    {/if}
    </div>
  </div>

  {#if error}
    <div class="flex shrink-0 items-start justify-between gap-2 border-t border-[var(--border-subtle)] px-3 py-2" role="alert">
      <p class="text-xs leading-relaxed text-[var(--red-text)]">{error}</p>
      <Button variant="text" size="sm" class="shrink-0" on:click={() => { error = ''; }}>{$localizedText.modal.close}</Button>
    </div>
  {/if}

  <!-- Stats Footer -->
  <div class="{mobile ? 'safe-sidebar-footer flex shrink-0 flex-col gap-1 border-t border-[var(--monos-hairline)] px-4 pb-6 pt-3' : 'flex shrink-0 flex-col gap-1 border-t border-[var(--monos-hairline)] px-3 py-2 text-xs'}">
    {#if mobile}
      <!-- Three rows, as on a desktop: Other, Terminal, Settings. The tools and the trash live in Other. -->
      <div class="flex flex-col gap-0.5" data-testid="phone-tools">
        {#if gitConfigured}
          <Button variant="text" size="sm" on:click={() => { handleSync(); dispatch('toggleSidebar'); }} disabled={isSyncing || $editorState.saving || $editorState.dirty} class="min-h-11 justify-start gap-4 normal-case">
            {#if isSyncing}
              <span class="block w-5 h-5 rounded-full border-2 border-[var(--text-secondary)] border-t-transparent motion-safe:animate-spin"></span>
            {:else if autoPullState?.error}
              <Icon.AlertTriangle size="20" strokeWidth="1.7" />
            {:else}
              <Icon.RefreshCw size="20" strokeWidth="1.7" />
            {/if}
            <span>{syncRowLabel}</span>
          </Button>
        {/if}
        <SidebarMoreMenu
          mobile
          {showTagsLink}
          {showPropertiesLink}
          {showSavedSearchesLink}
          showTasksLink={isCloudSidebar}
          showSharedLink={isCloudSidebar}
          {currentPlace}
          on:picked={() => dispatch('toggleSidebar')}
          on:openMap={() => dispatch('openMap')}
          on:openFavorites={() => dispatch('openFavorites')}
          on:openAttachments={() => dispatch('openAttachments')}
          on:openProperties={() => dispatch('openProperties')}
          on:openTags={() => dispatch('openTags')}
          on:openSavedSearches={() => dispatch('openSavedSearches')}
          on:openTemplatesManager={() => dispatch('openTemplatesManager')}
          on:openTasks={() => dispatch('openTasks')}
          on:openShared={() => dispatch('openShared')}
          on:openTrash={() => dispatch('openTrash')}
        />
        {#if terminalBridge && !isCloudSidebar}
          <SidebarItem
            data-testid="phone-terminal"
            aria-pressed={$terminalOpen}
            label={$localizedText.terminal.open}
            on:click={() => { toggleTerminal(); dispatch('toggleSidebar'); }}
            class="min-h-11 gap-4"
          >
            <svelte:fragment slot="icon"><Icon.TerminalSquare size="20" strokeWidth="1.7" /></svelte:fragment>
          </SidebarItem>
        {/if}
        <SidebarItem
          label={$localizedText.sidebar.settings}
          active={settingsOpen}
          on:click={() => { dispatch('openSettings'); dispatch('toggleSidebar'); }}
          class="min-h-11 gap-4"
        >
          <svelte:fragment slot="icon"><Icon.Settings size="20" strokeWidth="1.7" /></svelte:fragment>
        </SidebarItem>
      </div>
    {:else}
      <span class="px-2 text-xs normal-case tracking-normal text-[var(--text-tertiary)]">
        {selectedNoteCount > 0 ? $localizedText.sidebar.selectedNotes(selectedNoteCount) : $localizedText.sidebar.notes(tree ? totalNotes : 0)}
      </span>
      <div class="flex flex-col gap-0.5">
        {#if $syncBlockedByReview.length}
          <!-- The sync waits for the agent's edits to be reviewed (they changed on another device too). -->
          <Button
            variant="text"
            size="sm"
            data-testid="sync-blocked-review"
            on:click={() => agentReviewOpen.set(true)}
            class="min-h-8 w-full justify-start gap-2 px-2 text-sm normal-case tracking-normal text-[var(--blue)] hover:bg-[color-mix(in_srgb,var(--blue)_10%,transparent)]"
            title={$localizedText.agentReview.syncBlocked($syncBlockedByReview)}
          >
            <span class="h-2 w-2 shrink-0 rounded-full bg-[var(--blue)]" aria-hidden="true"></span>
            <span class="truncate">{$localizedText.agentReview.syncWaits}</span>
          </Button>
        {/if}
        {#if $conflictedNotes.size + $conflictedFiles.size > 0}
          <!-- A conflict is resolved inside its note: this opens the first one. -->
          <Button
            variant="text"
            size="sm"
            data-testid="open-conflict"
            on:click={openFirstConflict}
            class="min-h-8 w-full justify-start gap-2 px-2 text-sm normal-case tracking-normal text-[var(--red-text)] hover:bg-[color-mix(in_srgb,var(--red)_10%,transparent)]"
          >
            <span class="h-2 w-2 shrink-0 rounded-full bg-[var(--red)]" aria-hidden="true"></span>
            <span class="truncate">{$conflictedNotes.size > 0 ? $localizedText.sidebar.conflictNotice($conflictedNotes.size) : $localizedText.sidebar.conflictFilesNotice($conflictedFiles.size)}</span>
          </Button>
        {/if}
        <!-- These rows show their names, so they carry no tooltip that repeats it; only a row whose name needs
             explaining (the notes table) has one. -->
        {#if gitConfigured}
          <IconButton
            bare
            on:click={handleSync}
            disabled={isSyncing || $editorState.saving || $editorState.dirty}
            class="flex min-h-8 w-full !justify-start gap-2 px-2 text-left text-sm normal-case tracking-normal text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:opacity-30"
            label={syncRowLabel}
            tooltipText={syncRowTooltip}
          >
            {#if isSyncing}
              <span class="block w-3 h-3 rounded-full border border-[var(--text-secondary)] border-t-transparent motion-safe:animate-spin"></span>
            {:else if autoPullState?.error || autoPullState?.conflicts}
              <Icon.AlertTriangle class="w-4 h-4" strokeWidth="1.7" aria-hidden="true" />
            {:else}
              <Icon.RefreshCw class="w-4 h-4" strokeWidth="1.7" aria-hidden="true" />
            {/if}
            <span class="truncate">{syncRowLabel}</span>
          </IconButton>
        {/if}
        <!-- Everything that is not a place of its own shares one row, so the footer keeps three lines:
             Other, Terminal, Settings. Each item is also in the command palette (⌘K). -->
        <SidebarMoreMenu
          {showTagsLink}
          {showPropertiesLink}
          {showSavedSearchesLink}
          showTasksLink={isCloudSidebar}
          showSharedLink={isCloudSidebar}
          {currentPlace}
          on:openMap={() => dispatch('openMap')}
          on:openFavorites={() => dispatch('openFavorites')}
          on:openAttachments={() => dispatch('openAttachments')}
          on:openProperties={() => dispatch('openProperties')}
          on:openTags={() => dispatch('openTags')}
          on:openSavedSearches={() => dispatch('openSavedSearches')}
          on:openTemplatesManager={() => dispatch('openTemplatesManager')}
          on:openTasks={() => dispatch('openTasks')}
          on:openShared={() => dispatch('openShared')}
          on:openTrash={() => dispatch('openTrash')}
        />
        {#if terminalBridge && !isCloudSidebar}
          <!-- The panel docks at the bottom of the content column; its switch stays at the bottom edge too. -->
          <SidebarItem
            data-testid="sidebar-terminal"
            aria-pressed={$terminalOpen}
            active={$terminalOpen}
            on:click={toggleTerminal}
            label={$localizedText.terminal.open}
          >
            <svelte:fragment slot="icon">
              <Icon.TerminalSquare class="h-4 w-4 shrink-0" strokeWidth="1.7" aria-hidden="true" />
            </svelte:fragment>
          </SidebarItem>
        {/if}
        <SidebarItem
          on:click={() => dispatch('openSettings')}
          active={settingsOpen}
          label={$localizedText.sidebar.settings}
        >
          <svelte:fragment slot="icon">
            <Icon.Settings class="h-4 w-4 shrink-0" strokeWidth="1.7" aria-hidden="true" />
          </svelte:fragment>
        </SidebarItem>
      </div>
    {/if}
    </div>
    {/if}

  <!-- Context Menu -->
  {#if contextMenu.show}
    <div
      bind:this={contextMenuEl}
      role="menu"
      tabindex="-1"
      on:keydown={handleContextMenuKeys}
      class="fixed z-[100] w-56 max-sm:w-72 max-h-[70dvh] overflow-y-auto {menuPanelClass}"
      style="left: {contextMenuPos.x}px; top: {contextMenuPos.y}px;"
    >
      {#if contextMenu.isDir}
        <Button variant="quiet" size="md" on:click={() => handleContextAction('newNote')} class={menuItemClass} role="menuitem"><FilePlus size="14" strokeWidth="1.7" aria-hidden="true" /> {$localizedText.sidebar.context.newNote}</Button>
        <Button variant="quiet" size="md" on:click={() => handleContextAction('newFolder')} class={menuItemClass} role="menuitem"><FolderPlus size="14" strokeWidth="1.7" aria-hidden="true" /> {$localizedText.sidebar.context.newFolder}</Button>
        {#if isCloudSidebar && contextMenu.targetPath !== 'notes'}
          <Button variant="quiet" size="md" data-testid="context-share-folder" on:click={() => handleContextAction('shareFolder')} class={menuItemClass} role="menuitem"><Icon.Share2 size="14" strokeWidth="1.7" aria-hidden="true" /> {$locale === 'ru' ? 'Поделиться / Опубликовать' : 'Share / Publish'}</Button>
        {/if}
        <div class={menuSeparatorClass} role="separator"></div>
      {/if}
      {#if !contextMenu.isDir}
        {#if isPinned(contextMenu.targetPath)}
          <Button variant="quiet" size="md" on:click={() => handleContextAction('unpin')} class={menuItemClass} role="menuitem"><PinOff size="14" strokeWidth="1.7" aria-hidden="true" /> {$localizedText.sidebar.context.unpin}</Button>
        {:else}
          <Button variant="quiet" size="md" on:click={() => handleContextAction('pin')} class={menuItemClass} role="menuitem"><Pin size="14" strokeWidth="1.7" aria-hidden="true" /> {$localizedText.sidebar.context.pin}</Button>
        {/if}
        {#if contextFavorite}
          <Button variant="quiet" size="md" data-testid="context-favorite" on:click={() => handleContextAction('unfavorite')} class={menuItemClass} role="menuitem"><Star size="14" strokeWidth="1.7" aria-hidden="true" /> {$localizedText.editor.favoriteRemove}</Button>
        {:else}
          <Button variant="quiet" size="md" data-testid="context-favorite" on:click={() => handleContextAction('favorite')} class={menuItemClass} role="menuitem"><Star size="14" strokeWidth="1.7" aria-hidden="true" /> {$localizedText.editor.favoriteAdd}</Button>
        {/if}
        <div class={menuSeparatorClass} role="separator"></div>
      {/if}
      <Button variant="quiet" size="md" on:click={() => handleContextAction('setIcon')} class={menuItemClass} role="menuitem"><Smile size="14" strokeWidth="1.7" aria-hidden="true" /> {$localizedText.sidebar.context.editIcon}</Button>
      <Button variant="quiet" size="md" on:click={() => handleContextAction('rename')} class={menuItemClass} role="menuitem"><Pencil size="14" strokeWidth="1.7" aria-hidden="true" /> {$localizedText.sidebar.context.rename}</Button>
      {#if !contextMenu.isDir}
        <Button variant="quiet" size="md"
          type="button"
          data-testid="bulk-tag"
          role="menuitem"
          on:click={() => { bulkTagPaths = contextMenu.selectionPaths?.length ? contextMenu.selectionPaths : [contextMenu.targetPath]; showBulkTagPrompt = true; bulkTagValue = ''; bulkError = ''; closeContextMenu(); }}
          class={menuItemClass}
        >
          <Tag size="14" strokeWidth="1.7" aria-hidden="true" /> {contextMenu.selectionPaths?.length > 1
            ? $localizedText.sidebar.context.tagSelected(contextMenu.selectionPaths.length)
            : $localizedText.sidebar.context.addTag}
        </Button>
        <Button variant="quiet" size="md"
          type="button"
          data-testid="duplicate-note"
          role="menuitem"
          on:click={() => { duplicateTarget = contextMenu.targetPath; closeContextMenu(); duplicateNote(); }}
          class={menuItemClass}
        >
          <Copy size="14" strokeWidth="1.7" aria-hidden="true" /> {$localizedText.sidebar.context.duplicate}
        </Button>
        <div class={menuSeparatorClass} role="separator"></div>
      {/if}
      {#if canRevealInFinder}
        <Button variant="quiet" size="md"
          type="button"
          data-testid="show-in-finder"
          role="menuitem"
          on:click={() => revealInFinder(contextMenu.targetPath)}
          class={menuItemClass}
        >
          <FolderOpen size="14" strokeWidth="1.7" aria-hidden="true" /> {$localizedText.sidebar.context.showInFinder}
        </Button>
        <div class={menuSeparatorClass} role="separator"></div>
      {/if}
      <Button variant="quiet" size="md" on:click={() => handleContextAction('delete')} role="menuitem" class="{menuItemClass} {menuDangerClass}">
        <Trash2 size="14" strokeWidth="1.7" aria-hidden="true" /> {contextMenu.selectionPaths?.length > 1 ? $localizedText.sidebar.context.deleteSelected : $localizedText.sidebar.context.delete}
      </Button>
    </div>
  {/if}
</KitSidebar>

<!-- Bulk Tag Modal -->
{#if showBulkTagPrompt}
  <Portal><Modal open={true} closeLabel={$localizedText.modal.close}
    title={bulkTagPaths.length > 1
      ? $localizedText.sidebar.modals.tagSelectedTitle(bulkTagPaths.length)
      : $localizedText.sidebar.context.addTag}
    widthClass="w-[min(94vw,28rem)]"
    initialFocus={bulkTagInputEl}
    closeOnEscape={true}
    on:close={() => showBulkTagPrompt = false}
  >
    <div class="space-y-3">
      <p class="text-xs leading-relaxed text-[var(--text-secondary)]">{$localizedText.sidebar.modals.tagHint}</p>
      <FieldControl
        bind:inputEl={bulkTagInputEl}
        data-testid="bulk-tag-input"
        variant="boxed"
        size="md"
        type="text"
        placeholder={$localizedText.sidebar.modals.tagPlaceholder}
        bind:value={bulkTagValue}
        on:keydown={(e) => { if (e.key === 'Enter') applyBulkTag(); }}
      />
      {#if bulkError}
        <p class="text-xs text-[var(--red-text)]">{bulkError}</p>
      {/if}
      <div class="mt-6 flex items-center justify-end gap-2 pt-2">
        <Button variant="secondary" size="sm" class="h-8 px-3 text-xs font-medium normal-case tracking-normal" on:click={() => showBulkTagPrompt = false}>{$localizedText.editor.cancel}</Button>
        <Button variant="primary" size="sm" data-testid="bulk-tag-apply" disabled={bulkBusy || !bulkTagValue.trim()} class="h-8 px-3 text-xs font-semibold normal-case tracking-normal" on:click={applyBulkTag}>{$localizedText.sidebar.context.addTag}</Button>
      </div>
    </div>
  </Modal></Portal>
{/if}

<!-- Rename Modal -->
{#if showRenameModal}
  <RenameModal
    isDir={renameTarget?.isDir}
    currentName={renameOldName}
    busy={isCreating}
    serverProblem={renameServerProblem}
    canRestore={Boolean(renameRestorePath)}
    sectionLabel={$localizedText.sidebar.modals.section}
    noteLabel={$localizedText.sidebar.modals.note}
    on:restore={restoreTrashedForRename}
    on:close={closeRenameModal}
    on:submit={(e) => { renameNewName = e.detail.newName; renameItem(); }}
  />
{/if}

<!-- Icon Picker Modal -->
{#if showIconModal}
  <IconPickerModal
    {colorOptions}
    iconOptions={iconPickerIsDir ? iconOptions : noteIconOptions}
    {iconMap}
    {selectedColor}
    noneLabel={$localizedText.sidebar.modals.none}
    showIcons={!(isCloudSidebar && !iconPickerIsDir)}
    on:close={() => showIconModal = false}
    on:color={(e) => setItemColor(e.detail)}
    on:icon={(e) => setFolderIcon(e.detail)}
  />
{/if}

<!-- Create Folder Modal -->
{#if showCreateFolderModal}
  <Portal><Modal open={true} closeLabel={$localizedText.modal.close} title={$localizedText.sidebar.modals.newSection} initialFocus={folderNameInputEl} closeOnEscape={true} on:close={() => showCreateFolderModal = false}>
      <div>
        <label for="folder-name" class="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">{$localizedText.sidebar.modals.folderName}</label>
        <FieldControl bind:inputEl={folderNameInputEl} id="folder-name" variant="boxed" size="md" type="text" bind:value={newFolderNameInput} placeholder={$localizedText.sidebar.modals.folderPlaceholder} on:keydown={(e) => { if (e.key === 'Enter' && newFolderNameInput.trim() && !folderNameProblem) createFolder(); if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); showCreateFolderModal = false; } }} />
        {#if folderNameProblem && folderNameProblem !== 'empty'}
          <p role="alert" class="mt-2 text-xs leading-relaxed text-[var(--red-text)]">{$localizedText.sidebar.nameProblem(folderNameProblem)}</p>
        {:else if folderError}
          <p role="alert" class="mt-2 text-xs leading-relaxed text-[var(--red-text)]">{folderError}</p>
        {/if}
      </div>
      <div class="mt-6 flex items-center justify-end gap-2">
        <Button variant="secondary" size="sm" class="h-8 px-3 text-xs font-medium normal-case tracking-normal" on:click={() => showCreateFolderModal = false}>{$localizedText.sidebar.modals.cancel}</Button>
        <Button variant="primary" size="sm" class="h-8 px-3 text-xs font-semibold normal-case tracking-normal" on:click={createFolder} disabled={isCreating || !newFolderNameInput.trim() || Boolean(folderNameProblem)}>
          {isCreating ? $localizedText.sidebar.modals.creating : $localizedText.sidebar.modals.create}
        </Button>
      </div>
  </Modal></Portal>
{/if}

<!-- Templates Modal -->
{#if showTemplatesModal}
  <Portal><Modal open={true} closeLabel={$localizedText.modal.close} title={$localizedText.sidebar.templateLibrary} description={$localizedText.sidebar.templateLibrarySubtitle} widthClass="w-[min(94vw,68rem)] max-h-[88vh] lg:h-[88vh] lg:!overflow-hidden flex flex-col [&>.mt-4]:flex [&>.mt-4]:min-h-0 [&>.mt-4]:flex-1 [&>.mt-4]:flex-col" closeOnEscape={true} on:close={() => showTemplatesModal = false}>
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
          <Button variant="secondary" size="md" on:click={() => showTemplatesModal = false}>{$localizedText.sidebar.modals.cancel}</Button>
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
{/if}

<style>
  :global(.sidebar button) {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--ui-space-snug);
  }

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

  /* Пустой пункт маркированного списка подписан строкой templates.emptyItem. Пункт нумерованного
     списка остаётся с номером, как в редакторе. */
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

  /* Задача рисуется чекбоксом без маркера, как в редакторе. */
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

  @media (max-width: 639px) {
    :global([data-testid="pinned-toggle"]) {
      min-height: 2.75rem;
    }
  }
</style>
