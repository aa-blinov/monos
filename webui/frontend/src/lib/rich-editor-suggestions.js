// The pure cores of the editor's two typing menus — the slash commands and the `[[…]]` wiki
// suggestions: query matching and trigger recovery over the document text, the wiki-link context
// parse, the shared menu-placement maths, suggestion stepping, and the latest-only fetch guard.
// RichEditor keeps the state and the editor; everything here takes plain values (a doc-like
// textBetween, rects, the localized label) so it can be tested without a mounted editor.

import { isOpenableUrl } from './wiki-link-decorations.js';

/** The text a slash command is matched against: id, its Markdown shortcut, and its localized label. */
export function slashSearchText(command, label) {
  return `${command.id} ${command.markdown} ${label || ''}`.toLowerCase();
}

/** Whether a `/` may open the slash menu given the text immediately before it inside the block. */
export function isValidSlashTriggerContext(textBeforeSlash) {
  const before = String(textBeforeSlash ?? '');
  if (!before) return true;
  const prev = before[before.length - 1];
  return /\s/.test(prev);
}

/**
 * Whether a typed slash query selects this command: substring match first, then compact word-start
 * matching ('h3' finds 'Heading 3', while 'cd' inside 'CI/CD' does not accidentally match 'codeBlock').
 */
export function matchesSlashQuery(command, query, label) {
  const needle = String(query || '').toLowerCase();
  if (!needle) return true;
  const parts = [String(command.id || ''), String(command.markdown || ''), String(label || '')]
    .map((s) => s.toLowerCase())
    .filter(Boolean);
  if (parts.some((p) => p.includes(needle))) return true;
  // Compact shorthand: match first letter of each word/token plus trailing digits/letters (e.g. 'h3' -> 'heading 3').
  for (const part of parts) {
    const words = part.split(/[\s_-]+|(?=[0-9])/).filter(Boolean);
    const initials = words.map((w) => w[0]).join('');
    if (initials && initials.startsWith(needle)) return true;
    const stripped = part.replace(/[\s_-]+/g, '');
    if (stripped.startsWith(needle)) return true;
  }
  return false;
}

/**
 * Recovers the '/' that opened the menu by walking back from the caret over query characters only.
 * The trigger is captured when the menu opens, on a tick after the '/' lands — a fast typist can be
 * letters past it by then, and the capture misses; this cannot drift from what is on the page.
 * Only a '/' at the start of a block or immediately after whitespace is accepted (never CI/CD or URLs).
 *
 * @param {{ textBetween(from: number, to: number): string }} doc
 * @returns {number|null} document position of the '/', or null when the caret is not in a slash query
 */
export function findSlashTrigger(doc, caret) {
  let pos = caret;
  while (pos > 0) {
    const ch = doc.textBetween(pos - 1, pos);
    if (ch === '/') {
      const prev = pos - 1 > 0 ? doc.textBetween(pos - 2, pos - 1) : '';
      return isValidSlashTriggerContext(prev) ? pos - 1 : null;
    }
    if (!ch || /\s/.test(ch)) return null;
    pos -= 1;
  }
  return null;
}

/** The typed slash query between the trigger and the caret. */
export function slashQueryBetween(doc, slashFrom, caret) {
  return doc.textBetween(slashFrom + 1, caret);
}

/**
 * The open `[[…` before the caret, as a range plus query — or null when the caret is not typing a
 * link (closed, malformed, or spanning lines/blocks). `textBeforeCaret` is the current block's text
 * up to the caret, with block boundaries already joined as '\n'.
 */
export function wikiLinkContextAt(textBeforeCaret, caret) {
  const beforeCursor = String(textBeforeCaret || '');
  const openIndex = beforeCursor.lastIndexOf('[[');
  if (openIndex === -1) return null;
  const query = beforeCursor.slice(openIndex + 2);
  if (query.includes(']]') || query.includes('\n') || query.includes('[') || query.includes('|')) return null;
  return { from: caret - query.length, to: caret, query };
}

/**
 * Where a menu that belongs to what is being typed stands inside the editor surface: left edge at the
 * trigger, top just below the caret line, or above it when the surface has no room below; a long list
 * under the last line keeps its place and scrolls instead of sliding up over its text.
 *
 * @param {{surface: object, anchor: object, caret: object, menuWidth: number, menuHeight: number}} measured rects
 * @returns {{left: number, top: number, maxHeight: number|null}}
 */
export function computeMenuPosition({ surface, anchor, caret, menuWidth, menuHeight }) {
  const edge = 8;
  const gap = 6;
  const left = anchor.left - surface.left;
  const below = caret.bottom - surface.top + gap;
  const above = caret.top - surface.top - menuHeight - gap;
  const fitsBelow = below + menuHeight <= surface.height - edge;
  const roomBelow = surface.height - edge - below;
  const roomAbove = caret.top - surface.top - gap - edge;
  const openAbove = !fitsBelow && (above >= edge || roomAbove > roomBelow);
  const top = openAbove ? above : below;
  // A long list under the last line it can fit: rather than slide up over the text it belongs to, the menu
  // keeps its place and scrolls what does not fit.
  const maxHeight = !openAbove && menuHeight > roomBelow
    ? Math.max(0, roomBelow)
    : openAbove && menuHeight > roomAbove
      ? Math.max(0, roomAbove)
      : null;
  // A capped menu stays where it is; one that fits is only pulled up when it would leave the surface.
  const clampedTop = maxHeight === null
    ? Math.min(Math.max(edge, top), Math.max(edge, surface.height - menuHeight - edge))
    : Math.max(edge, top);
  return {
    left: Math.min(Math.max(edge, left), Math.max(edge, surface.width - menuWidth - edge)),
    top: clampedTop,
    maxHeight,
  };
}

/** One step through a suggestion list, wrapping at both ends; an empty list keeps the index. */
export function stepSuggestionIndex(current, delta, length) {
  if (!length) return current;
  return (((current + delta) % length) + length) % length;
}

/**
 * Latest-only guard for the suggestions fetch: each call supersedes the previous one, a superseded
 * response resolves null (the caller leaves its state alone), and a failed latest call resolves [].
 *
 * @param {(query: string) => Promise<Array>} load
 * @returns {(query: string) => Promise<Array|null>}
 */
export function createLatestSuggestionFetcher(load) {
  let requestId = 0;
  return async (query) => {
    const id = ++requestId;
    try {
      const suggestions = await load(query);
      return id === requestId ? suggestions : null;
    } catch {
      return id === requestId ? [] : null;
    }
  };
}

/**
 * Which link (if any) the floating bar shows for the caret: the wiki link under it with its resolved
 * status, or — failing that — a web address, which gets the same bar with one action: open it.
 * No bar while the note is read-only, the editor is unfocused, or the selection spans text.
 *
 * @returns {object|null} the link to show, or null for no bar
 */
export function wikiLinkHereFor({ editable, hasFocus, selectionEmpty, link, external, statusOf, caret }) {
  if (!editable || !hasFocus || !selectionEmpty) return null;
  if (link) return { ...link, status: statusOf(link.target) };
  if (external && isOpenableUrl(external.href)) {
    return { from: external.from ?? caret, to: external.to ?? caret, target: external.href, status: { kind: 'external', href: external.href } };
  }
  return null;
}

/**
 * Whether a keyup should re-read the wiki suggestions: always while the list is closed (typing opens
 * it), and while open only for keys that are not the list's own navigation — placing the caret in a
 * finished link by arrows must not reopen a list of other notes.
 */
export function shouldRefreshWikiSuggestions(isOpen, key) {
  if (!isOpen) return true;
  return !['ArrowDown', 'ArrowUp', 'Escape', 'Enter', 'Tab'].includes(key);
}

/**
 * The replacement a picked wiki suggestion makes: the typed `[[query` range (plus a closing `]]`
 * already present in the text) becomes `[[insertText]]`. Null when there is nothing to insert.
 */
export function wikiSelectionFor(suggestion, range, doc) {
  const insertText = suggestion?.insertText || suggestion?.name || '';
  if (!insertText || !range) return null;
  // `[[` at the end of a paragraph: reading 2 chars further would leave the document — the picker
  // once crashed on "nodeSize of undefined" there and the link was never inserted.
  const hasClosing = range.to + 2 <= doc.content.size && doc.textBetween(range.to, range.to + 2) === ']]';
  return { from: range.from, to: hasClosing ? range.to + 2 : range.to, text: `${insertText}]]` };
}

/**
 * The slash menu's next state after the typed query changes: the highlight restarts at the first
 * command, and a query nothing matches closes the menu (so Enter can never fall through to the
 * first command as if it had been chosen). Null when the query did not change.
 *
 * @returns {{open: boolean, query: string, activeIndex: number}|null}
 */
export function advanceSlashQuery(currentQuery, nextQuery, hasMatches) {
  if (nextQuery === currentQuery) return null;
  if (nextQuery && !hasMatches) return { open: false, query: '', activeIndex: 0 };
  return { open: true, query: nextQuery, activeIndex: 0 };
}

/** The active suggestion index after a fetch: kept (clamped) while typing in the same context, else reset. */
export function clampWikiSuggestionIndex(previousIndex, sameKey, length) {
  return sameKey ? Math.min(previousIndex, Math.max(0, length - 1)) : 0;
}

/**
 * The slash menu's open/close/query/index state as one small controller (a Svelte-store-shaped
 * subscribe contract with no Svelte import, so it tests headlessly). The editor component mirrors
 * the state into its reactives and performs the side effects (placement, execution); every state
 * transition itself — open with a recovered trigger, advance on typed query, step, close — is here.
 * `close()` deliberately keeps the active index, as the inline version did: opening resets it anyway.
 */
export function createSlashMenuController() {
  let state = { open: false, from: null, query: '', activeIndex: 0 };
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
    open(from) {
      set({ open: true, from: from ?? null, query: '', activeIndex: 0 });
    },
    close() {
      set({ ...state, open: false, from: null, query: '' });
    },
    setFrom(from) {
      if (state.from !== from) set({ ...state, from });
    },
    setActiveIndex(activeIndex) {
      if (state.activeIndex !== activeIndex) set({ ...state, activeIndex });
    },
    /** Applies a typed query via advanceSlashQuery; returns false when nothing changed. */
    advance(query, hasMatches) {
      const next = advanceSlashQuery(state.query, query, hasMatches);
      if (!next) return false;
      set({ open: next.open, from: next.open ? state.from : null, query: next.query, activeIndex: next.activeIndex });
      return true;
    },
    step(delta, length) {
      const activeIndex = stepSuggestionIndex(state.activeIndex, delta, length);
      if (activeIndex !== state.activeIndex) set({ ...state, activeIndex });
    },
  };
}

/**
 * The wiki suggestions' open/fetch/assign sequencing as one small controller (same subscribe
 * contract as the slash controller, no Svelte import): `begin` opens a fetch cycle for a context
 * (null clears), `apply` stores its result unless a newer cycle superseded it, `close` forgets all.
 * The previous list stays visible while the fetch is in flight, exactly as the inline version did.
 */
export function createWikiSuggestionController() {
  let state = { range: null, suggestions: [], activeIndex: 0, lastKey: '' };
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
    /**
     * Opens a fetch cycle for a context ({from,to,query}), or clears everything when there is none.
     * Returns the snapshot `apply` needs (context key + previous index), or null when cleared.
     */
    begin(context) {
      if (!context) {
        set({ range: null, suggestions: [], activeIndex: 0, lastKey: '' });
        return null;
      }
      const snapshot = {
        contextKey: `${context.from}:${context.to}:${context.query}`,
        previousKey: state.lastKey,
        previousIndex: state.activeIndex,
      };
      set({ ...state, range: context });
      return snapshot;
    },
    /** Stores a fetch result unless it was superseded (null from the latest-only fetcher). */
    apply(suggestions, snapshot) {
      if (suggestions === null) return false;
      const list = Array.isArray(suggestions) ? suggestions : [];
      set({
        ...state,
        suggestions: list,
        lastKey: snapshot.contextKey,
        activeIndex: clampWikiSuggestionIndex(snapshot.previousIndex, snapshot.contextKey === snapshot.previousKey, list.length),
      });
      return true;
    },
    close() {
      set({ range: null, suggestions: [], activeIndex: 0, lastKey: '' });
    },
    /** Hides the list without forgetting the range (the URL prompt opening over a half-typed link). */
    emptyList() {
      if (state.suggestions.length) set({ ...state, suggestions: [] });
    },
    setActiveIndex(activeIndex) {
      if (state.activeIndex !== activeIndex) set({ ...state, activeIndex });
    },
    step(delta) {
      const activeIndex = stepSuggestionIndex(state.activeIndex, delta, state.suggestions.length);
      if (activeIndex !== state.activeIndex) set({ ...state, activeIndex });
    },
  };
}

/** Where the wiki-link bar stands: its left edge at the link's start (clamped inside the surface), below or above the link line. */
export function wikiBarPositionFor(surface, start, end, barWidth, barHeight = 44) {
  const edge = 8;
  const gap = 6;
  const left = Math.max(edge, Math.min(start.left - surface.left, Math.max(edge, surface.width - barWidth - edge)));
  const below = Math.max(start.bottom, end.bottom) - surface.top + gap;
  if (!Number.isFinite(surface.height)) {
    return { left, top: Math.max(edge, below) };
  }
  const above = Math.min(start.top, end.top) - surface.top - barHeight - gap;
  const roomBelow = surface.height - edge - below;
  const roomAbove = Math.min(start.top, end.top) - surface.top - gap - edge;
  const useAbove = roomBelow < barHeight && roomAbove > roomBelow;
  const rawTop = useAbove ? above : below;
  return {
    left,
    top: Math.max(edge, Math.min(rawTop, Math.max(edge, surface.height - barHeight - edge))),
  };
}

/**
 * Re-reads the slash menu's filter query from the document and advances the menu — the sequencing
 * RichEditor drove inline around findSlashTrigger/slashQueryBetween. The trigger is recovered from
 * the caret when the opening capture missed it (a fast typist is already past the slash); when the
 * caret has moved back to or before the trigger the menu closes; otherwise the query between the
 * trigger and the caret decides, and a query nothing matches advances into a close so Enter can
 * never fall through to the first command. The menu is the slash controller's own surface
 * ({open, from, setFrom, close, advance}); `textBetween` stands in for the ProseMirror doc.
 *
 * @returns {boolean} whether anything was done (false for a closed menu or an unrecoverable trigger)
 */
export function refreshSlashQuery({ menu, caretFrom, textBetween, commands, labelFor }) {
  if (!menu.open) return false;
  if (menu.from == null) menu.setFrom(findSlashTrigger({ textBetween }, caretFrom));
  if (menu.from == null) return false;
  if (caretFrom <= menu.from) {
    menu.close();
    return true;
  }
  const query = slashQueryBetween({ textBetween }, menu.from, caretFrom);
  const hasMatches = !query || commands.some((command) => matchesSlashQuery(command, query, labelFor(command)));
  menu.advance(query, hasMatches);
  return true;
}
