// The wiki-link bar's sequencing lifted out of RichEditor.svelte: which link (if any) the caret is
// in, where the bar under it stands, and what activating a link does — open the note it leads to,
// offer to create the missing one, or place the caret in an ambiguous link so the bar can list the
// candidates. The link/position decisions themselves (wikiLinkHereFor, wikiBarPositionFor) already
// lived in rich-editor-suggestions.js; what remained inline was the order they are driven in and the
// pending-status resolution, which is here. Reads of the editor and the DOM arrive as dependencies
// (the editor instance itself is passed to update/activate), so the sequencing tests headlessly with
// a fake editor; the component mirrors the state and performs the dispatches.

import { wikiLinkHereFor, wikiBarPositionFor } from './rich-editor-suggestions.js';

/**
 * @param {object} options
 * @param {(editor) => object|null} options.readLink the wiki link under the caret, if any
 * @param {(editor, caret: number) => object|null} options.readExternal the web link under the caret
 * @param {(editor, target: string) => {kind: string}} options.statusOf a link target's known status
 * @param {(target: string) => Promise<{kind: string}>} options.resolveStatus fresh status lookup
 * @param {(editor, target: string) => void} options.focusAmbiguous places the caret in an ambiguous link
 * @param {() => {rect: object, coordsAtPos: (pos: number) => object, barWidth: number}|null} options.measure
 *   surface geometry for placement, or null when there is no layout to measure
 * @param {(status: object) => void} [options.onOpen] a found note was chosen
 * @param {(target: string) => void} [options.onCreate] a missing note was chosen
 */
export function createWikiBarController({
  readLink,
  readExternal,
  statusOf,
  resolveStatus,
  focusAmbiguous,
  measure,
  onOpen = () => {},
  onCreate = () => {},
}) {
  let state = { link: null, position: { left: 0, top: 0 } };
  const listeners = new Set();
  const set = (next) => {
    state = next;
    listeners.forEach((run) => run(state));
  };

  function place(link) {
    const geometry = measure?.();
    if (!geometry) return;
    try {
      const position = wikiBarPositionFor(
        geometry.rect,
        geometry.coordsAtPos(link.from),
        geometry.coordsAtPos(link.to),
        geometry.barWidth,
        geometry.barHeight,
      );
      set({ ...state, position });
    } catch {
      // No layout to measure: the bar keeps its last place.
    }
  }

  return {
    subscribe(run) {
      listeners.add(run);
      run(state);
      return () => listeners.delete(run);
    },
    get state() {
      return state;
    },
    clear() {
      if (state.link) set({ ...state, link: null });
    },
    /** Re-reads the link under the caret for the current editor (or clears when there is none). */
    update(editor, editable) {
      if (!editor) {
        if (state.link) set({ ...state, link: null });
        return null;
      }
      const caret = editor.state.selection.from;
      const link = readLink(editor);
      const next = wikiLinkHereFor({
        editable,
        hasFocus: editor.view.hasFocus(),
        selectionEmpty: editor.state.selection.empty,
        link,
        // A web address under the caret gets the same bar, with one action: open it in the browser.
        external: link ? null : readExternal(editor, caret),
        statusOf: (target) => statusOf(editor, target),
        caret,
      });
      set({ ...state, link: next });
      if (next) place(next);
      return next;
    },
    /**
     * Opens what a link target leads to. A target whose status is not known yet is resolved first;
     * a failed lookup leaves everything untouched, as the inline version did.
     */
    async activate(editor, target) {
      let status = statusOf(editor, target);
      if (status.kind === 'pending' || status.kind === 'unknown') {
        try {
          status = await resolveStatus(target);
        } catch {
          return;
        }
      }
      if (status.kind === 'found') {
        if (state.link) set({ ...state, link: null });
        onOpen(status);
      } else if (status.kind === 'missing') {
        if (state.link) set({ ...state, link: null });
        onCreate(target);
      } else if (status.kind === 'ambiguous') {
        // Several notes answer: the caret goes into the link, and the bar under it lists them.
        focusAmbiguous(editor, target);
      }
    },
  };
}
