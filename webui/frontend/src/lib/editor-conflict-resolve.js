// The editor's conflict fetch/resolve sequencing lifted out of Editor.svelte: finding this note's
// conflict entry, applying its sides, and the three ways a conflict gets resolved (keep a sealed
// side of a locked note, keep/delete a deleted-side note, merge regions in the text) plus the
// send-out that follows a resolution. The order is the behaviour: a resolution is only half done
// until the other devices have it, so sendResolution refreshes the conflict list first and says
// how many are left instead of syncing under them; the per-region merge resolves from the last
// part back (resolving a part moves the following ones); and the two git-less answers (409, or
// 400 "Git not initialized") fall through to saving the resolved text as an ordinary edit. HTTP
// and the editor's state arrive as hooks; the sequencing tests headlessly with a fake transport.

import { conflictNotePath } from './git-conflicts.js';
import { resolveRegion, summarizeConflicts } from './conflict-markers.js';

/**
 * @param {object} deps
 * @param {() => string} deps.getFilePath loaded note's path, else the requested file's
 * @param {(filePath: string) => boolean} deps.sameNote whether that path is the note on screen
 * @param {(entry: object|null) => void} deps.applyEntry applies a conflict entry to the view state
 * @param {() => boolean} deps.isResolving a resolution is already running
 * @param {(resolving: boolean) => void} deps.setResolving flips the resolving flag
 * @param {(entry: object|null) => void} deps.setLockedConflictEntry clears the locked screen
 * @param {(value: object|null) => void} deps.setDeletedConflict clears the deleted-side view
 * @param {(url: string) => Promise<any>} deps.fetchJson GET + parsed JSON
 * @param {(url: string, payload: object) => Promise<{ok: boolean, status: number, body: object}>} deps.postJson
 * @param {() => Promise<object>} deps.syncNow POSTs the git sync
 * @param {() => Promise<void>} deps.refreshConflicts re-reads the conflict list
 * @param {() => number} deps.conflictsLeft conflicted notes + files count
 * @param {() => boolean} deps.uploadsChanges whether sync uploads on its own
 * @param {() => void} deps.reloadAfterPull void reload once a sync landed
 * @param {() => Promise<void>} deps.reloadNote reloads the current note
 * @param {(filePath: string, text: string) => Promise<void>} deps.saveText saves resolved text plainly
 * @param {() => string} deps.getEditedContent current editor text
 * @param {(text: string) => void} deps.setEditedContent replaces editor text
 * @param {(text: string) => void} deps.setContent adopts text as the file content
 * @param {(count: number) => void} deps.setConflictCount remaining marker count
 * @param {(message: string) => void} deps.setNotice conflict notice line
 * @param {(message: string, ms?: number) => void} deps.toast shows a toast
 * @param {() => void} deps.goHome leaves to the board
 * @param {() => object} deps.texts localized editor strings, read live
 * @param {(error) => void} deps.failToast reports a failed resolution as a toast (7000 ms in the editor)
 */
export function createConflictResolver(deps) {
  async function fetchConflictEntry(filePath) {
    try {
      const list = await deps.fetchJson('/api/git/conflicts');
      return (Array.isArray(list) ? list : []).find((entry) => conflictNotePath(entry?.path) === filePath) || null;
    } catch {
      return null;
    }
  }

  async function loadConflictSides(filePath) {
    const entry = await fetchConflictEntry(filePath);
    if (deps.sameNote(filePath)) deps.applyEntry(entry);
  }

  /**
   * A resolved conflict is only half done until the other devices have it. When sync sends changes
   * on its own, the result goes out now; otherwise the person is told when it will.
   */
  async function sendResolution(whole) {
    const texts = deps.texts();
    const kept = whole ? ` ${texts.conflictWholeKeptDone}` : '';
    // Nothing goes out while another note is still in conflict: say how many are left instead.
    await deps.refreshConflicts();
    const left = deps.conflictsLeft();
    if (left > 0) {
      deps.toast(texts.conflictResolvedWaiting(left) + kept, 7000);
      return;
    }
    if (!deps.uploadsChanges()) {
      deps.toast(texts.conflictResolvedManual + kept, 7000);
      return;
    }
    let sent = false;
    let newConflict = false;
    try {
      const response = await deps.syncNow();
      sent = response.ok && !response.body?.conflicts;
      newConflict = response.ok && Boolean(response.body?.conflicts);
    } catch {
      sent = false;
    }
    await deps.refreshConflicts();
    if (newConflict) {
      // The sync brought another conflict along: that is the news, not "it goes out later".
      deps.toast(texts.conflictResolvedNewConflict + kept, 7000);
      return;
    }
    if (sent) void deps.reloadAfterPull();
    deps.toast((sent ? texts.conflictResolvedSent : texts.conflictResolvedLater) + kept, 7000);
  }

  const failure = (response) => new Error(response.body?.detail || `HTTP ${response.status}`);

  /** A locked note's conflict: keep one sealed side whole, or save the merged text (sealed by the server). */
  async function resolveLocked(body) {
    const filePath = deps.getFilePath();
    if (!filePath || deps.isResolving()) return;
    deps.setResolving(true);
    try {
      const response = await deps.postJson('/api/git/resolve-note', { path: filePath, ...body });
      if (!response.ok) throw failure(response);
      deps.setLockedConflictEntry(null);
      await sendResolution(Boolean(body.keep));
      await deps.reloadNote();
    } catch (error) {
      deps.failToast(error);
    } finally {
      deps.setResolving(false);
    }
  }

  /** Keep the note or let the deletion stand, then send the result. */
  async function resolveDeleted(side) {
    const filePath = deps.getFilePath();
    if (!filePath || deps.isResolving()) return;
    deps.setResolving(true);
    try {
      const response = await deps.postJson('/api/git/resolve-note', { path: filePath, keep: side });
      if (!response.ok) throw failure(response);
      deps.setDeletedConflict(null);
      void deps.refreshConflicts();
      if (response.body?.removed) {
        deps.goHome();
        await sendResolution(false);
        deps.toast(deps.texts().conflictDeletedDone, 7000);
        return;
      }
      await sendResolution(false);
      await deps.reloadAfterPull();
    } catch (error) {
      deps.failToast(error);
    } finally {
      deps.setResolving(false);
    }
  }

  /** Merges per-region choices into the text and saves it (through git when git has the conflict). */
  async function applyResolution({ choices = {}, whole }) {
    const filePath = deps.getFilePath();
    if (!filePath) return;
    let next = deps.getEditedContent();
    // From the last part back: resolving a part removes it, so the parts after it would move up one
    // place and a choice made for them would land on the wrong part, or on none.
    const ordered = Object.entries(choices).map(([index, choice]) => [Number(index), choice]).sort((a, b) => b[0] - a[0]);
    for (const [index, choice] of ordered) {
      next = resolveRegion(next, index, choice);
    }
    if (next === deps.getEditedContent()) return;

    const texts = deps.texts();
    deps.setNotice(texts.conflictSaving);
    try {
      const response = await deps.postJson('/api/git/resolve-note', { path: filePath, content: next });
      // Git has no say over this note in two cases, and then the resolved text is saved as an ordinary edit.
      // 409: git has no conflict for this note, but its text still holds markers (left over from an earlier
      // merge). 400 "Git not initialized": there is no repository at all, the default for a local vault; the
      // markers were then written by the app itself, when the file changed on disk between reading and saving.
      const noGitConflict = response.status === 409 || (response.status === 400 && response.body?.detail === 'Git not initialized');
      if (!response.ok && !noGitConflict) throw failure(response);
      void deps.refreshConflicts();
      await deps.saveText(filePath, next);
      deps.setEditedContent(next);
      deps.setContent(next);
      const count = summarizeConflicts(next).count;
      deps.setConflictCount(count);
      if (count > 0) {
        deps.setNotice(texts.conflictPartlyResolved(count));
      } else {
        deps.setNotice('');
        await sendResolution(Boolean(whole));
      }
    } catch (error) {
      deps.setNotice(texts.conflictFailed(error?.message || String(error)));
    }
  }

  return { fetchConflictEntry, loadConflictSides, sendResolution, resolveLocked, resolveDeleted, applyResolution };
}
