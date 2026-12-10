// The editor menus' placement sequencing lifted out of RichEditor.svelte: where the slash menu and
// the wiki suggestions stand, and keeping the last place when there is no layout to measure. The
// geometry itself (below the caret, or above when the surface has no room) is computeMenuPosition in
// rich-editor-suggestions.js; what remained inline was which anchor each menu hangs from — the slash
// itself, the `[[` that opened the list — and the menu-size reads, which are here. The component
// supplies the DOM/editor measurements and mirrors the two positions; the sequencing tests
// headlessly with fake measurements.

import { computeMenuPosition } from './rich-editor-suggestions.js';

/** The menu's width: its drawn width, or the caller's fallback before it is drawn. */
export function menuWidthOf(offsetWidth, fallbackWidth) {
  return offsetWidth || fallbackWidth;
}

/**
 * The menu's height for placement. The list's own height, not the capped one: a menu that scrolls
 * today must not be taken for a short one tomorrow, or the cap would be lifted on the next scroll
 * and put back on the one after.
 */
export function menuHeightOf(menuEl) {
  return Math.max(menuEl?.offsetHeight || 0, menuEl?.scrollHeight || 0);
}

/**
 * The position for a menu anchored at `anchorPos`, measured against the caret. The anchor is
 * clamped into the text before the caret (a trigger recovered late can sit ahead of it), and a
 * measurement that throws — a detached or hidden editor — yields null, so the menu keeps its place.
 *
 * @returns {{left: number, top: number, maxHeight: number|null}|null}
 */
export function menuPositionFrom({ caretFrom, anchorPos, surface, coordsAtPos, menuWidth, menuHeight }) {
  let anchor;
  let caret;
  try {
    anchor = coordsAtPos(Math.max(0, Math.min(anchorPos, caretFrom)));
    caret = coordsAtPos(caretFrom);
  } catch {
    return null;
  }
  return computeMenuPosition({ surface, anchor, caret, menuWidth, menuHeight });
}

/**
 * Both typing menus' positions in one small controller (the subscribe contract the other editor
 * controllers use, no Svelte import). `placeSlash` hangs the menu from the slash before the caret;
 * `placeWiki` from the `[[` that opened the list. A null measurement, or one that yields no
 * position, leaves the menu where it was.
 */
export function createMenuPlacementController() {
  let state = { slash: { left: 0, top: 0 }, wiki: { left: 16, top: 56 } };
  const listeners = new Set();
  const set = (patch) => {
    state = { ...state, ...patch };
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
    placeSlash(geometry) {
      if (!geometry) return state.slash;
      const position = menuPositionFrom({ ...geometry, anchorPos: geometry.caretFrom - 1 });
      if (position) set({ slash: position });
      return state.slash;
    },
    placeWiki(range, geometry) {
      if (!range || !geometry) return state.wiki;
      const position = menuPositionFrom({ ...geometry, anchorPos: range.from - 2 });
      if (position) set({ wiki: position });
      return state.wiki;
    },
  };
}
