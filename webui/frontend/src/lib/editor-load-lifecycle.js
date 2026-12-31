// The note-opening lifecycle and the metadata save lifted out of Editor.svelte. Opening a note is
// a gauntlet of awaits where every step must re-check that the user is still looking at the note
// being loaded (the previous note is saved first; a locked note in conflict never opens with its
// passphrase screen; conflict knowledge arrives before the text is shown so a conflicted note
// never opens editable for a moment; backlinks/connections load in parallel). That sequencing —
// request ids, staleness checks, the locked/conflict/error branches, and only the latest request
// clearing the loading state — is here. The fetches and every state write arrive as hooks; the
// pure decisions (raw-mode transition for HTML notes, conflict entry shape, the rebuilt fileInfo
// after a metadata save) are exported and tested directly.

import { parseFrontmatter, upsertFrontmatter } from './frontmatter.js';
import { hasRawHtml } from './raw-html.js';
import { summarizeConflicts } from './conflict-markers.js';
import { isNoteChangedError } from './vault/conflict.js';

export const METADATA_DELAY = 1200;

/**
 * Raw-mode transition for a freshly loaded note: an HTML note opens in source mode (remembering
 * the mode it interrupted); leaving HTML restores that remembered mode exactly once.
 */
export function rawModeTransition({ hasHtml, rawForHtml, rawModeBeforeHtml, rawMode }) {
  if (hasHtml) {
    return { rawMode: true, rawModeBeforeHtml: rawForHtml ? rawModeBeforeHtml : rawMode, rawForHtml: true };
  }
  if (rawForHtml) return { rawMode: rawModeBeforeHtml, rawModeBeforeHtml, rawForHtml: false };
  return { rawMode, rawModeBeforeHtml, rawForHtml: false };
}

/** The conflict view's state from a server conflict entry: its sides, and the deleted-side marker. */
export function conflictStateFrom(entry) {
  return {
    sides: entry?.sides || null,
    deletedConflict: entry && !entry.binary && (!entry.oursExists || !entry.theirsExists)
      ? { deletedHere: !entry.oursExists }
      : null,
  };
}

/** The fileInfo after a metadata save: the returned metadata merged over what was there. */
export function metadataInfoAfterSave(fileInfo, editableTags, meta, fallbackContent) {
  return {
    ...fileInfo,
    metadata: {
      ...(fileInfo.metadata || {}),
      title: meta.title || '',
      category: meta.category || '',
      tags: Array.isArray(meta.tags) ? meta.tags : editableTags,
      pinned: Boolean(parseFrontmatter(meta.content || fallbackContent).pinned),
    },
  };
}

/**
 * @param {object} deps hooks into the editor's state and fetches (see Editor.svelte's wiring)
 * @returns {{load: () => Promise<void>}}
 */
export function createLoadLifecycle(deps) {
  let loadRequestId = 0;
  const isCurrentLoad = (requestId, filePath) =>
    requestId === loadRequestId && deps.getCurrentFile()?.path === filePath;

  return {
    async load() {
      const current = deps.getCurrentFile();
      if (!current || current.isDir) return;
      const filePath = current.path;
      const fileName = current.name;
      const requestId = ++loadRequestId;
      const previousFilePath = deps.getLoadedFilePath();
      deps.setLoadingFilePath(filePath);
      deps.setFailedLoadPath(null);

      try {
        if (previousFilePath && previousFilePath !== filePath) {
          const saved = await deps.savePendingLoadedFile(previousFilePath);
          if (!saved || !isCurrentLoad(requestId, filePath)) {
            if (!saved && isCurrentLoad(requestId, filePath)) deps.setFailedLoadPath(filePath);
            return;
          }
        }
        const syncSnapshot = typeof deps.peekSyncSnapshot === 'function'
          ? deps.peekSyncSnapshot(current.ref ?? current)
          : null;
        if (!syncSnapshot) deps.setIsLoading(true);
        deps.setLockedConflictEntry(null);
        deps.setConflictCheckedFor(deps.isConflicted(filePath) ? filePath : null);

        // Cloud: one readNote snapshot — content, version and info adopted
        // together — and no backlinks/connections/conflict/lock request follows
        // it. The whole ref is the identity; the optional collections stay empty
        // because this vault grants no capability that could fill them.
        if (typeof deps.readNote === 'function') {
          const snapshot = await deps.readNote(current.ref ?? current);
          if (!isCurrentLoad(requestId, filePath)) return;
          const nextContent = snapshot?.content ?? '';
          const nextFileInfo = snapshot?.info ?? null;
          const nextTitle = nextFileInfo?.metadata?.title || fileName.replace('.md', '');
          deps.setDiskVersion(snapshot?.version ?? snapshot?.ref?.version ?? '');
          deps.setFileInfo(nextFileInfo);
          deps.setCurrentNoteColor(nextFileInfo?.color || '');
          deps.setBacklinks([]);
          deps.setUnlinkedMentions([]);
          deps.setNeighborhood({ nodes: [], edges: [] });
          deps.setLinkMentionFailed(false);
          deps.applyConflictEntry(null);
          if (nextFileInfo?.locked && !nextFileInfo?.unlocked) {
            deps.setContent('');
            deps.setEditedContent('');
            deps.setConflictCount(0);
            deps.setTitle(nextTitle);
            deps.setEditedTitle(nextTitle);
            deps.setEditableTags([]);
            deps.setEditableCategory('');
            deps.setLockedFilePath(filePath);
            deps.setLoadedFilePath(null);
            deps.setFailedLoadPath(filePath);
            deps.setDisplayedFile({ ...deps.getCurrentFile() });
            return;
          }
          deps.setContent(nextContent);
          deps.setEditedContent(nextContent);
          deps.setRawModeState(rawModeTransition({
            hasHtml: hasRawHtml(nextContent),
            ...deps.getRawModeState(),
          }));
          deps.setConflictCount(summarizeConflicts(nextContent).count);
          deps.setTitle(nextTitle);
          deps.setEditedTitle(nextTitle);
          deps.setEditableTags(nextFileInfo?.metadata?.tags || []);
          deps.setEditableCategory(nextFileInfo?.metadata?.category || '');
          deps.setLoadedFilePath(filePath);
          deps.setLockedFilePath(null);
          deps.setDisplayedFile({ ...deps.getCurrentFile() });
          deps.dispatchOpened(filePath);
          deps.focusNoteBodyIf(filePath);
          if (typeof deps.loadCloudConnections === 'function') {
            void deps.loadCloudConnections(current.ref ?? current, requestId, filePath);
          }
          return;
        }

        // A locked note in conflict is not opened with its own passphrase screen: that would show
        // this device's version alone and let it be edited, while the other one waits unseen.
        if (deps.isConflicted(filePath)) {
          const entry = await deps.fetchConflictEntry(filePath);
          if (!isCurrentLoad(requestId, filePath)) return;
          if (entry?.locked) {
            deps.setLockedConflictEntry(entry);
            deps.setLockedFilePath(null);
            deps.setLoadedFilePath(filePath);
            deps.setDisplayedFile({ ...deps.getCurrentFile() });
            deps.setTitle(fileName.replace('.md', ''));
            deps.setEditedTitle(fileName.replace('.md', ''));
            deps.setContent('');
            deps.setEditedContent('');
            deps.setConflictCount(0);
            deps.setDeletedConflict(null);
            return;
          }
        }
        const data = await deps.loadFileContent(filePath);
        if (!isCurrentLoad(requestId, filePath)) return;
        const nextContent = data.content;

        const nextFileInfo = await deps.loadFileInfo(filePath);
        if (!isCurrentLoad(requestId, filePath)) return;
        const [nextBacklinks, nextConnections] = await Promise.all([
          deps.fetchBacklinks(filePath),
          deps.fetchConnections(filePath),
        ]);
        if (!isCurrentLoad(requestId, filePath)) return;

        // Known before the text is shown, so a note in conflict never opens editable for a moment.
        const conflictEntry = summarizeConflicts(nextContent).count > 0 || deps.isConflicted(filePath)
          ? await deps.fetchConflictEntry(filePath)
          : null;
        if (!isCurrentLoad(requestId, filePath)) return;

        deps.setContent(nextContent);
        deps.setEditedContent(nextContent);
        deps.setRawModeState(rawModeTransition({
          hasHtml: hasRawHtml(nextContent),
          ...deps.getRawModeState(),
        }));
        deps.setDiskVersion(data.version || '');
        deps.setConflictCount(summarizeConflicts(nextContent).count);
        deps.applyConflictEntry(conflictEntry);
        deps.setFileInfo(nextFileInfo);
        deps.setCurrentNoteColor(nextFileInfo.color || '');
        const nextTitle = nextFileInfo.metadata?.title || fileName.replace('.md', '');
        deps.setTitle(nextTitle);
        deps.setEditedTitle(nextTitle);
        deps.setEditableTags(nextFileInfo.metadata?.tags || []);
        deps.setEditableCategory(nextFileInfo.metadata?.category || '');
        deps.setBacklinks(nextBacklinks);
        deps.setUnlinkedMentions(nextConnections.mentions);
        deps.setNeighborhood(nextConnections.graph);
        deps.setLinkMentionFailed(false);
        deps.setLoadedFilePath(filePath);
        deps.setLockedFilePath(null);
        deps.setDisplayedFile({ ...deps.getCurrentFile() });
        deps.dispatchOpened(filePath);
        deps.focusNoteBodyIf(filePath);
      } catch (error) {
        if (!isCurrentLoad(requestId, filePath)) return;
        if (error?.status === 423) {
          // A locked note shows its passphrase form instead of its text. Nothing is loaded, so nothing is saved.
          deps.setLockedFilePath(filePath);
          deps.setLoadedFilePath(null);
          deps.setFailedLoadPath(filePath);
          return;
        }
        deps.logError('Failed to load file:', error);
        deps.setFailedLoadPath(filePath);
        if (!deps.hasDisplayedFile()) {
          deps.setContent('');
          deps.setEditedContent('');
          deps.setTitle('');
          deps.setEditedTitle('');
          deps.setFileInfo(null);
          deps.setCurrentNoteColor('');
        }
        // Only treat 404/410 as deleted; transient 502/503/network errors must not eject the user.
        if (error?.status === 404 || error?.status === 410) {
          deps.dispatchDeleted();
        } else if (typeof deps.onTransientLoadError === 'function') {
          deps.onTransientLoadError(error);
        } else {
          deps.dispatchDeleted();
        }
      } finally {
        // The last request ends loading even when the person already returned to an open note:
        // without clearing loadingFilePath the next click on that note loads nothing and the
        // panels stay inert.
        if (requestId === loadRequestId) {
          deps.setIsLoading(false);
          deps.setLoadingFilePath(null);
        }
      }
    },
  };
}

/**
 * After a sync pulled changes: re-read the open note's file — unless it holds edits not yet saved
 * (those combine on save instead), and re-checking after the read because typing or a note switch
 * may have landed while it was in flight. A file that is gone (404) while still on screen sends
 * the person home; the conflict entry is re-read before the text counts as settled, and the
 * details refresh is best-effort — the text is what matters.
 *
 * @param {object} deps hooks into the editor's state and fetches
 * @returns {{reloadAfterPull: () => Promise<void>}}
 */
export function createReloadAfterPull(deps) {
  return {
    async reloadAfterPull() {
      const filePath = deps.getLoadedFilePath();
      deps.flushEditor?.();
      if (!filePath || deps.hasUnsavedChanges() || deps.isSaving()) return;
      let data;
      try {
        data = await deps.loadFileContent(filePath);
      } catch (error) {
        if (deps.onLocked?.(filePath, error)) return;
        if (error?.status === 404 && deps.getLoadedFilePath() === filePath) {
          deps.deletedElsewhere();
          deps.goHome();
        }
        return;
      }
      deps.flushEditor?.();
      if (deps.getLoadedFilePath() !== filePath || deps.hasUnsavedChanges() || deps.isSaving() || !data?.version || data.version === deps.getDiskVersion()) return;
      deps.onSnapshot?.(data);
      deps.setContent(data.content);
      deps.setEditedContent(data.content);
      deps.setDiskVersion(data.version);
      deps.showInEditor?.(data.content);
      const count = summarizeConflicts(data.content).count;
      deps.setConflictCount(count);
      deps.applyEntry(count > 0 || deps.isConflicted(filePath) ? await deps.fetchConflictEntry(filePath) : null);
      if (data.info) {
        deps.setFileInfo(data.info);
        deps.setEditableTags(data.info.metadata?.tags || []);
        deps.setEditableCategory(data.info.metadata?.category || '');
        deps.setCurrentNoteColor(data.info.color || '');
        return;
      }
      try {
        const info = await deps.loadFileInfo(filePath);
        deps.setFileInfo(info);
        deps.setEditableTags(info.metadata?.tags || []);
        deps.setEditableCategory(info.metadata?.category || '');
        deps.setCurrentNoteColor(info.color || '');
      } catch { /* the text is what matters; details refresh on the next open */ }
    },
  };
}

/**
 * The debounced metadata save: title/tags/category/pinned ride the frontmatter write, and the
 * server's answer is adopted back (a 409 whose body carries the other side's change is combined
 * through the normal write instead of failing). A note in conflict is never written — the rewrite
 * would drop the merge markers in its properties.
 *
 * @param {object} deps hooks into the editor's state and fetches
 * @param {number} [deps.delay] debounce pause before saving
 * @returns {{schedule: () => void, save: () => Promise<void>, cancel: () => void}}
 */
export function createMetadataSaver(deps) {
  const delay = deps.delay ?? METADATA_DELAY;
  let timer = null;

  const cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  async function save() {
    deps.flushEditor?.();
    if (!deps.getCurrentFilePath() || !deps.getFileInfo() || !deps.hasMetadataChanges() || deps.inConflict()) return;
    cancel();
    deps.cancelAutosave?.();
    if (deps.isSaving?.()) {
      timer = setTimeout(() => { void save(); }, 150);
      return;
    }
    // The due date is not passed: it already stands in the text, and its line is saved as it is.
    const nextContent = upsertFrontmatter(deps.getEditedContent(), {
      title: deps.getEditedTitle(),
      category: deps.getEditableCategory(),
      tags: deps.getEditableTags(),
      pinned: deps.getPinned(),
    });
    if (nextContent !== deps.getEditedContent()) deps.setEditedContent(nextContent);

    const filePath = deps.getCurrentFilePath();
    const payload = {
      title: deps.getEditedTitle(),
      tags: deps.getEditableTags(),
      content: nextContent,
      base_version: deps.baseFor(filePath),
    };
    deps.setSaving?.(true);
    try {
      const meta = await deps.saveFileMetadata(filePath, payload);
      if (deps.getCurrentFilePath() !== filePath) return;

      if (meta.title) deps.setTitle(meta.title);
      if (Array.isArray(meta.tags)) deps.setEditableTags(meta.tags);
      deps.setFileInfo(metadataInfoAfterSave(deps.getFileInfo(), deps.getEditableTags(), meta, nextContent));

      if (meta.content && deps.getEditedContent() === nextContent) {
        deps.setContent(meta.content);
        deps.setEditedContent(meta.content);
      }
      if (meta.version) deps.setDiskVersion(meta.version);
    } catch (error) {
      // Cloud stale write: the note changed elsewhere. Never merged silently —
      // the editor suspends the save lifecycle and asks the person. This branch
      // runs before the Local combine, whose 409 shape (body.changed) is a
      // different conflict entirely.
      if (typeof deps.onNoteChanged === 'function' && isNoteChangedError(error)) {
        deps.onNoteChanged(error);
        return;
      }
      // A sync changed the note since it was read: the property change is combined with it like any edit.
      if (error?.status === 409 && error.body?.changed) {
        try {
          deps.markFileSaved(filePath, await deps.saveOrCombine(filePath, nextContent));
        } catch (combineError) {
          deps.logError('Metadata save failed:', combineError);
        }
        return;
      }
      deps.logError('Metadata save failed:', error);
    } finally {
      deps.setSaving?.(false);
    }
  }

  return {
    schedule() {
      if (!deps.getFileInfo() || !deps.hasMetadataChanges()) return;
      cancel();
      timer = setTimeout(() => { void save(); }, delay);
    },
    save,
    cancel,
  };
}
