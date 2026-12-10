// The editor-creation callbacks' sequencing lifted out of RichEditor.svelte: what a document
// update, a selection change, and a transaction/focus/blur each refresh, in what order. The
// distinction that matters is documented behaviour, not accident: a content update marks the note
// dirty (its Markdown will be re-serialized for the parent), a selection-only change never does —
// moving the caret is not an edit — and nothing at all is marked while the note is not editable
// (a locked note's transactions must not reach the parent). The slash filter query is re-read from
// the document on both paths because an IME commit or an inserted-text burst (a Cyrillic layout
// through CDP, dictation) changes the doc with no keyup to read it from. The component supplies the
// refreshes themselves; the order and the guard are here, so they test headlessly.

/**
 * @param {object} options
 * @param {() => boolean} options.isEditable whether the note currently accepts edits
 * @param {() => void} options.noteDirty marks the document changed for serialization
 * @param {(editor) => void} options.updateActive refreshes toolbar state from the editor
 * @param {() => void} options.updateFindState refreshes find-in-note counts
 * @param {() => void} options.updateSlashQuery re-reads the slash filter query from the document
 * @param {() => void} options.updateWikiBar re-reads the link under the caret
 * @returns {{onUpdate: Function, onSelectionUpdate: Function, onTransaction: Function, onFocus: Function, onBlur: Function}}
 *   TipTap-shaped callbacks ready to hand to the editor factory
 */
export function createEditorCallbacks({ isEditable, noteDirty, updateActive, updateFindState, updateSlashQuery, updateWikiBar }) {
  return {
    onUpdate({ editor }) {
      if (!isEditable()) return;
      noteDirty();
      updateActive(editor);
      updateFindState();
      updateSlashQuery();
    },
    onSelectionUpdate({ editor }) {
      updateActive(editor);
      updateFindState();
      updateSlashQuery();
    },
    onTransaction() {
      updateWikiBar();
    },
    onFocus() {
      updateWikiBar();
    },
    onBlur() {
      updateWikiBar();
    },
  };
}

/**
 * The trigger position for a slash menu opened on the tick after '/': the slash landed just before
 * the caret, so its position is one back — when the typist is already past it, the query refresh
 * recovers the trigger from the caret instead (updateSlashQuery). Null when the character before
 * the caret is not the slash (or there is no caret-1).
 *
 * @param {number} caretFrom selection.from
 * @param {string} charBeforeCaret the single character before the caret ('' at position 0)
 * @returns {number|null}
 */
export function slashTriggerPos(caretFrom, charBeforeCaret) {
  return caretFrom > 0 && charBeforeCaret === '/' ? caretFrom - 1 : null;
}

/**
 * The slash menu's opening order: open at the recovered trigger, refresh the filter query from the
 * document (the typist may already be letters past the slash), then settle — the component's tick
 * plus placement, which needs the menu drawn.
 *
 * @param {object} options
 * @param {number} options.caretFrom selection.from (0 when there is no editor)
 * @param {string} options.charBeforeCaret
 * @param {(trigger: number|null) => void} options.open opens the menu at the trigger
 * @param {() => void} options.refreshQuery re-reads the filter query from the document
 * @param {() => Promise<void>} options.settle waits a tick and places the menu
 */
export async function openSlashMenuSequence({ caretFrom, charBeforeCaret, open, refreshQuery, settle }) {
  open(slashTriggerPos(caretFrom, charBeforeCaret));
  refreshQuery();
  await settle();
}
