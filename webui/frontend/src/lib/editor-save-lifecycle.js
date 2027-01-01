// The editor's save sequencing lifted out of Editor.svelte: when the autosave timer arms and fires,
// how the «saved» message times out, and how leaving the note flushes whatever the editor still
// holds. The guarded writer itself (conflict refusal, tab normalisation, the server round-trip)
// stays in the editor's saveContent; this module owns the order around it — flush the editor's
// Markdown first, wait briefly for a save already in flight, save through the same guarded path,
// and report whether the text is clean afterwards. State reads and effects arrive as hooks, so the
// sequencing tests headlessly with a fake save and tiny delays.
//
// The autosave delay is 1250 ms because the editor's own Markdown assembly adds its 250 ms pause on
// top: 1500 ms from the last keystroke to the file, as before the debounced serialization existed.
// Without the subtraction the deferred assembly would quietly lengthen the window in which an edit
// is not yet on disk.

export const AUTOSAVE_DELAY = 1250;
export const SAVED_MESSAGE_MS = 3000;
export const FLUSH_WAIT_MS = 3000;
export const FLUSH_POLL_MS = 50;
const FAILURE_BACKOFF_MS = [3000, 6000, 15000];

/**
 * @param {object} options
 * @param {() => boolean} options.hasPath a note file is loaded
 * @param {() => boolean} options.hasUnsavedChanges the editor text differs from the file
 * @param {() => boolean} options.isSaving a save is in flight
 * @param {() => boolean} options.inConflict a conflict is being resolved (nothing may be written)
 * @param {() => void} options.flushEditor hands the editor's pending Markdown over
 * @param {(options?: {rethrow?: boolean}) => Promise<boolean>} options.save the guarded writer
 * @param {() => void} options.clearSavedMessage clears the message if it still says «saved»
 * @param {number} [options.autosaveDelay]
 * @param {number} [options.savedMessageMs]
 * @param {number} [options.flushWaitMs]
 * @param {number} [options.flushPollMs]
 */
export function createSaveLifecycleController({
  hasPath,
  hasUnsavedChanges,
  isSaving,
  inConflict,
  flushEditor,
  save,
  clearSavedMessage,
  autosaveDelay = AUTOSAVE_DELAY,
  savedMessageMs = SAVED_MESSAGE_MS,
  flushWaitMs = FLUSH_WAIT_MS,
  flushPollMs = FLUSH_POLL_MS,
}) {
  let autosaveTimer = null;
  let savedMessageTimer = null;
  let failureCount = 0;
  let disposed = false;

  const cancelAutosave = () => {
    if (autosaveTimer) {
      clearTimeout(autosaveTimer);
      autosaveTimer = null;
    }
  };

  const cancelSavedMessageTimer = () => {
    if (savedMessageTimer) {
      clearTimeout(savedMessageTimer);
      savedMessageTimer = null;
    }
  };

  return {
    /** Arms the autosave once (repeated calls while armed, saving, clean, or file-less are no-ops). */
    scheduleAutosave(delayOverride = null) {
      if (disposed || !hasPath() || !hasUnsavedChanges() || isSaving()) return;
      if (autosaveTimer) return;
      const delay = typeof delayOverride === 'number'
        ? delayOverride
        : failureCount > 0
          ? FAILURE_BACKOFF_MS[Math.min(failureCount - 1, FAILURE_BACKOFF_MS.length - 1)]
          : autosaveDelay;
      autosaveTimer = setTimeout(() => {
        autosaveTimer = null;
        void save();
      }, delay);
    },
    recordSaveFailure() {
      failureCount = Math.min(failureCount + 1, FAILURE_BACKOFF_MS.length);
    },
    recordSaveSuccess() {
      failureCount = 0;
    },
    cancelAutosave,
    /** (Re)starts the «saved» message's fade: it clears itself only if it still says «saved». */
    noteSaved() {
      if (disposed) return;
      failureCount = 0;
      cancelSavedMessageTimer();
      savedMessageTimer = setTimeout(() => {
        savedMessageTimer = null;
        clearSavedMessage();
      }, savedMessageMs);
    },
    cancelSavedMessageTimer,
    /** Both timers, for teardown. */
    dispose() {
      disposed = true;
      cancelAutosave();
      cancelSavedMessageTimer();
    },
    /**
     * Writes whatever the editor still holds before the window goes away. The autosave timer would
     * otherwise be dropped with the page, taking the last edits (up to AUTOSAVE_DELAY old) with it.
     * Waits briefly for a save already in flight, then saves through the same guarded path;
     * returns whether the text is clean afterwards.
     */
    async flushPending() {
      flushEditor();
      const deadline = Date.now() + flushWaitMs;
      while (isSaving() && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, flushPollMs));
      }
      if (isSaving()) return false;
      if (!hasUnsavedChanges()) return true;
      if (inConflict()) return false;
      try {
        await save({ rethrow: true });
        return !hasUnsavedChanges();
      } catch {
        return false;
      }
    },
  };
}
