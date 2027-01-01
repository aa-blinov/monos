// The note writer lifted out of Editor.svelte: saveContent's guard ordering, tab normalisation,
// snapshot-and-adopt, and the destroy-time final save that repeats its tail. Both paths write the
// same way — snapshot the editor text and title, write, then adopt the saved values back only if
// the note on screen is still that note with still that text (typing or switching notes mid-save
// must not be overwritten by the older snapshot) — so the adoption lives once, here. What stays in
// the component is the state itself and the server round-trip; both arrive as hooks, along with
// the clock, so the whole writer tests headlessly with a fake write and a fixed now.
//
// Guard order in saveContent is behaviour, not accident: the file path first (nothing to write
// to), then flush the editor's Markdown (even a clean check must see fresh text), then dirty →
// saving → conflict. A note with conflict markers is refused outright: it cannot survive the
// editor round-trip (`marked` turns the `=======` separator into a setext underline and the
// markers are gone), and writing would put that damage over the file.
//
// saveImageRename shares the write tail (saving → write → adopt → mark → stamp → noteSaved) but
// adopts differently: it has just rewritten the editor text itself, so for the same loaded note
// the saved text becomes the file content unconditionally — exactly as the inline version did.

/**
 * @param {object} deps
 * @param {() => string} deps.getFilePath path to save to (loaded note, else the requested file)
 * @param {() => string} deps.getLoadedFilePath the note currently loaded in the editor
 * @param {() => string} deps.getEditedContent editor text
 * @param {() => string} deps.getEditedTitle editor title
 * @param {(text: string) => void} deps.setEditedContent writes normalised text back to the editor
 * @param {(text: string) => void} deps.setContent adopts saved text as the file's content
 * @param {(title: string) => void} deps.setTitle adopts saved title as the file's title
 * @param {() => boolean} deps.hasUnsavedChanges editor text differs from the file
 * @param {() => boolean} deps.isSaving a save is in flight
 * @param {(saving: boolean) => void} deps.setSaving flips the in-flight flag
 * @param {() => boolean} deps.inConflict a conflict is being resolved (nothing may be written)
 * @param {() => void} deps.flushEditor hands the editor's pending Markdown over
 * @param {(text: string) => string} deps.normalizeTabs tab normalisation for the editor text
 * @param {(filePath: string, text: string) => Promise<object>} deps.write the server round-trip
 * @param {(filePath: string, saved: object) => void} deps.markFileSaved records the saved version
 * @param {() => void} deps.beginSave shows «saving» and clears the failure flag
 * @param {() => void} deps.showSaved shows «saved»
 * @param {(error) => void} deps.showFailure shows the failure message and sets the failure flag
 * @param {(stamp: number) => void} deps.stampSaved records when the text last reached the file
 * @param {() => number} [deps.now] clock for the saved stamp
 * @param {() => void} deps.noteSaved (re)starts the «saved» message's fade
 * @param {() => void} deps.cancelTimers cancels autosave and the saved-message fade
 * @param {() => void} deps.scheduleAutosave re-arms autosave when text remains unsaved
 * @param {(message: string, error) => void} deps.logError reports a failed write
 * @param {() => Promise<void>} deps.flushPending flushes pending edits before a rename
 * @param {(filePath: string, imagePath: string, newName: string) => Promise<object>} deps.renameAttachment the server rename
 * @param {(filePath: string) => Promise<{content: string, version: string}>} deps.loadFileContent reads the note back
 * @param {(text: string, oldPath: string, newPath: string) => string} deps.replaceImagePath rewrites the link locally
 * @param {(version: string) => void} deps.setDiskVersion records the read-back version
 * @param {(text: string) => void} deps.showInEditor puts text into the editor view
 * @param {() => void} deps.clearRename closes the rename dialog state
 * @param {() => void} deps.cancelAutosave cancels a pending autosave
 * @param {(error) => void} deps.renameFailed reports a failed rename (log + toast)
 */
function isUnloadAbort(error, deps) {
  if (!deps.isUnloading?.()) return false;
  return error?.status === 0 || error?.name === 'AbortError';
}

export function createSaveWriter(deps) {
  const now = deps.now || (() => Date.now());

  function adoptSaved(filePath, savedContent, savedTitle) {
    if (deps.getLoadedFilePath() === filePath && deps.getEditedContent() === savedContent) deps.setContent(savedContent);
    if (deps.getLoadedFilePath() === filePath && deps.getEditedTitle() === savedTitle) deps.setTitle(savedTitle);
  }

  return {
    /**
     * The guarded save autosave, ⌘S and flush-before-leave all go through. Returns whether the
     * text reached the file; with `rethrow`, a failed write throws instead of returning false.
     */
    async saveContent({ rethrow = false } = {}) {
      const filePath = deps.getFilePath();
      if (!filePath) return false;
      deps.flushEditor();
      if (!deps.hasUnsavedChanges()) return true;
      if (deps.isSaving()) return false;
      if (deps.inConflict()) return false;

      deps.cancelTimers();
      // With "tabs to spaces" on, the editor's text is normalised first, so what it holds is what the file holds.
      const normalized = deps.normalizeTabs(deps.getEditedContent());
      if (normalized !== deps.getEditedContent()) deps.setEditedContent(normalized);
      const savedContent = deps.getEditedContent();
      const savedTitle = deps.getEditedTitle();

      try {
        deps.setSaving(true);
        deps.beginSave();
        const saved = await deps.write(filePath, savedContent);

        adoptSaved(filePath, savedContent, savedTitle);
        deps.markFileSaved(filePath, saved);
        deps.recordSaveSuccess?.();
        deps.showSaved(saved);
        deps.stampSaved(now());
        deps.noteSaved();
        return true;
      } catch (error) {
        if (deps.onLocked?.(filePath, error)) return false;
        if (isUnloadAbort(error, deps)) return false;
        deps.recordSaveFailure?.();
        // Stays on screen until the next save succeeds; the text is still in the editor.
        deps.showFailure(error);
        deps.logError('Save failed:', error);
        if (rethrow) throw error;
        return false;
      } finally {
        deps.setSaving(false);
        if (deps.hasUnsavedChanges()) deps.scheduleAutosave();
      }
    },

    /**
     * The final write as the component goes away: same guards and adoption as saveContent, but no
     * messages, no tab normalisation and no rescheduling — there is no editor left to save from.
     * Returns whether a write was started; it settles in the background.
     */
    saveOnDestroy() {
      // Same guard as saveContent: a note with conflict markers must not be written back from the
      // editor, where the markers no longer survive the round-trip.
      const filePath = deps.getLoadedFilePath();
      if (!filePath || !deps.hasUnsavedChanges() || deps.isSaving() || deps.inConflict()) return false;
      const savedContent = deps.getEditedContent();
      const savedTitle = deps.getEditedTitle();
      deps.setSaving(true);
      deps.write(filePath, savedContent, { keepalive: true })
        .then((saved) => {
          adoptSaved(filePath, savedContent, savedTitle);
          deps.markFileSaved(filePath, saved);
          deps.stampSaved(now());
        })
        .catch((error) => {
          if (deps.onLocked?.(filePath, error)) return;
          if (isUnloadAbort(error, deps)) return;
          deps.logError('Save on destroy failed:', error);
        })
        .finally(() => deps.setSaving(false));
      return true;
    },

    /**
     * Renames an attachment and rewrites this note's link to it. The server usually rewrites the
     * link in every note itself — then the note is read back rather than rewritten a second time
     * here, which would differ in small ways and look like a conflict. Only when the server did
     * not touch this note is the link replaced locally and written through the shared tail (the
     * two edits combined by the write, not refused). Returns whether the rename completed.
     */
    async saveImageRename({ filePath, imagePath, newName, hasProblem }) {
      if (!filePath || !imagePath || !newName || hasProblem) return false;
      try {
        await deps.flushPending();
        const renamed = await deps.renameAttachment(filePath, imagePath, newName);
        if (deps.getLoadedFilePath() !== filePath) return false;
        if ((renamed.updatedPaths || []).includes(filePath)) {
          const data = await deps.loadFileContent(filePath);
          if (deps.getLoadedFilePath() !== filePath) return false;
          deps.setContent(data.content);
          deps.setEditedContent(data.content);
          deps.setDiskVersion(data.version || '');
          deps.showInEditor(data.content);
          deps.clearRename();
          return true;
        }
        const nextContent = deps.replaceImagePath(deps.getEditedContent(), renamed.oldRelativePath, renamed.relativePath);
        deps.setEditedContent(nextContent);
        deps.showInEditor(nextContent);
        deps.cancelAutosave();
        deps.setSaving(true);
        deps.beginSave();
        // The server rewrites the link in the file as well: the two edits are combined, not refused.
        const saved = await deps.write(filePath, nextContent);
        if (deps.getLoadedFilePath() === filePath) {
          deps.setContent(nextContent);
          deps.markFileSaved(filePath, saved);
          deps.showSaved();
          deps.stampSaved(now());
          deps.noteSaved();
          deps.clearRename();
        }
        return true;
      } catch (error) {
        deps.renameFailed(error);
        return false;
      } finally {
        deps.setSaving(false);
      }
    },
  };
}
