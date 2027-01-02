// The note-opening lifecycle and the metadata save lifted out of Editor.svelte. Opening a note is
// a gauntlet of awaits where every step must re-check that the user is still looking at the note
// being loaded: the previous note is saved first, then one readNote snapshot brings the text, the
// version and the details together. That sequencing (request ids, staleness checks, the locked and
// error branches, and only the latest request clearing the loading state) is here. The fetches and
// every state write arrive as hooks; the pure decisions (raw-mode transition for HTML notes, the
// rebuilt fileInfo after a metadata save) are exported and tested directly.

import { parseFrontmatter, upsertFrontmatter } from './frontmatter.js';
import { hasRawHtml } from './raw-html.js';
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

        // One snapshot: content, version and info are adopted together. The whole ref is the identity;
        // links and mentions start empty and arrive later through loadCloudConnections.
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
        if (nextFileInfo?.locked && !nextFileInfo?.unlocked) {
          deps.setContent('');
          deps.setEditedContent('');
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
 * The note changed on another device: read the open one again, unless it holds edits not yet saved
 * (the save then meets the newer version and asks the person). Checked again after the read, because
 * typing or a note switch may have landed while it was in flight. A note that is gone (404) while
 * still on screen sends the person home.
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
      if (!data.info) return;
      deps.setFileInfo(data.info);
      deps.setEditableTags(data.info.metadata?.tags || []);
      deps.setEditableCategory(data.info.metadata?.category || '');
      deps.setCurrentNoteColor(data.info.color || '');
    },
  };
}

/**
 * The debounced metadata save: title/tags/category/pinned ride the frontmatter write, and the
 * server's answer is adopted back. While the conflict modal is open nothing is written.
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
      // The note changed elsewhere. Never merged silently: the editor suspends saving and asks the person.
      if (typeof deps.onNoteChanged === 'function' && isNoteChangedError(error)) {
        deps.onNoteChanged(error);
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
