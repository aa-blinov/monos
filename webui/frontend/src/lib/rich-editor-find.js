// The find-in-note core lifted out of RichEditor.svelte: reading the match count and position from
// the prosemirror-search decorations, applying a term, and stepping between matches. The editor
// instance arrives as an argument (like rich-editor-clipboard), so the rules test against a plain
// EditorState without a mounted editor. Panel open/close state and focus stay in the component.

import { SearchQuery, setSearchState, getSearchState, findNext as searchNextMatch, findPrev as searchPrevMatch } from 'prosemirror-search';

/**
 * Count and 1-based position of the match the selection sits on (0 when it sits on none).
 *
 * @param {Array<{from: number, to: number}>} matches decorations from the search plugin
 * @param {{from: number, to: number}} selection
 * @returns {{total: number, at: number}}
 */
export function findStateFromMatches(matches, selection) {
  const list = matches || [];
  const index = list.findIndex((match) => match.from === selection.from && match.to === selection.to);
  return { total: list.length, at: index < 0 ? 0 : index + 1 };
}

/** The current find state of a view, or null when there is no view to read. */
export function findStateOf(view) {
  if (!view) return null;
  const matches = getSearchState(view.state)?.deco?.find() || [];
  return findStateFromMatches(matches, view.state.selection);
}

/** Sets the search term (dispatching into the view) and returns the fresh state; null without a view. */
export function applyFindTermTo(view, term) {
  if (!view) return null;
  view.dispatch(setSearchState(view.state.tr, new SearchQuery({ search: term })));
  return findStateOf(view);
}

/** Steps to the next/previous match and returns the fresh state; null without a view or a term. */
export function stepFindIn(view, backwards, term) {
  if (!view || !term) return null;
  (backwards ? searchPrevMatch : searchNextMatch)(view.state, view.dispatch);
  return findStateOf(view);
}

/**
 * The find panel's open/term/count state as one small controller (a Svelte-store-shaped subscribe
 * contract with no Svelte import, like the slash/wiki controllers). The component mirrors the fields
 * into its reactives and performs the side effects (focusing the input, clearing the search on
 * close, closing when the note changes); every state transition itself is here.
 */
export function createFindPanelController() {
  let state = { open: false, term: '', total: 0, at: 0, notePath: '' };
  const listeners = new Set();
  const set = (next) => {
    state = next;
    listeners.forEach((run) => run(state));
  };
  return {
    subscribe(run) {
      listeners.add(run);
      run(state);
      return () => listeners.delete(run);
    },
    get state() {
      return state;
    },
    open() {
      if (!state.open) set({ ...state, open: true });
    },
    close() {
      set({ ...state, open: false, term: '', total: 0, at: 0 });
    },
    setTerm(term) {
      if (state.term !== term) set({ ...state, term });
    },
    applyState({ total, at }) {
      if (state.total !== total || state.at !== at) set({ ...state, total, at });
    },
    /** Marks the current note; true only when it changed (the caller then closes the panel). */
    syncNotePath(path) {
      if (state.notePath === path) return false;
      set({ ...state, notePath: path });
      return true;
    },
  };
}

/** The counter label, formatted by the caller's localized findCount(at, total). */
export function findPositionLabel(at, total, formatCount) {
  return formatCount(at, total);
}
