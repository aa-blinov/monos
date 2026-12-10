// The two menu picks' execution sequencing lifted out of RichEditor.svelte: what happens between
// «the person chose this» and the document changing. For the slash menu the order is load-bearing:
// the trigger position is captured before the menu closes (closing forgets it), the whole trigger —
// the slash plus whatever was typed filtering the list ('/tab') — is deleted, not only the slash
// (the old single-character delete left the query in the text once anything followed the '/'), and
// only then does the command run. For a wiki suggestion the replacement range comes from
// wikiSelectionFor (rich-editor-suggestions.js), and the list closes only after a replacement
// actually happened — a pick with nothing to insert leaves the menu as it was. The editor writes
// arrive as hooks; the sequencing tests headlessly with recording fakes.

import { wikiSelectionFor } from './rich-editor-suggestions.js';

/**
 * Runs a picked slash command: close the menu (capturing the trigger first), reset the highlight,
 * delete the whole trigger, then run the command against the editor. Without a command nothing
 * happens — the menu stays open; without an editor the menu still closes and resets.
 *
 * @param {object} options
 * @param {{id: string, run: () => void}|null} options.command the picked command
 * @param {{from: number|null, close: () => void, setActiveIndex: (index: number) => void}} options.menu
 *   the slash menu's surface (the editor's slash controller adapter)
 * @param {number} options.caretFrom selection.from at pick time
 * @param {boolean} options.hasEditor an editor is mounted
 * @param {(from: number, to: number) => void} options.deleteRange removes the whole trigger range
 * @param {() => void} options.deleteSlashTrigger removes just the '/' before the caret (fallback)
 * @returns {boolean} whether a command was handled (the menu closed)
 */
export function executeSlashCommandWith({ command, menu, caretFrom, hasEditor, deleteRange, deleteSlashTrigger }) {
  if (!command) return false;
  const from = menu.from;
  menu.close();
  menu.setActiveIndex(0);
  if (!hasEditor) return true;
  if (from != null && caretFrom > from) {
    deleteRange(from, caretFrom);
  } else {
    deleteSlashTrigger();
  }
  command.run();
  return true;
}

/**
 * Applies a picked wiki suggestion: replaces the typed `[[query` range (plus a closing `]]` already
 * present) with the inserted link text, then closes the suggestions. No editor, no range, or
 * nothing to insert leaves everything untouched.
 *
 * @param {object} options
 * @param {object|null} options.suggestion the picked suggestion
 * @param {{from: number, to: number}|null} options.range the typed range being replaced
 * @param {object} options.doc the editor document (wikiSelectionFor reads it)
 * @param {boolean} options.hasEditor an editor is mounted
 * @param {(selection: {from: number, to: number, text: string}) => void} options.replaceRange performs the edit
 * @param {() => void} options.closeSuggestions closes the suggestion list
 * @returns {boolean} whether a replacement happened
 */
export function selectWikiSuggestionWith({ suggestion, range, doc, hasEditor, replaceRange, closeSuggestions }) {
  if (!hasEditor || !range) return false;
  const selection = wikiSelectionFor(suggestion, range, doc);
  if (!selection) return false;
  replaceRange(selection);
  closeSuggestions();
  return true;
}
