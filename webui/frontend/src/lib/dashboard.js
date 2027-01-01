import { writable, get } from 'svelte/store';
import { ApiError } from './api/client.js';
import { persisted } from './stores/persisted.js';
import { hasAnyFolders, normalizeBoardFolder } from './board-groups.js';
import { loadTreeData } from './sidebar-api.js';
import { getVaultRuntime, hasCapability } from './vault/runtime.js';

export const BOARD_PAGE_SIZE = 36;

/**
 * The identity a board row keys by — dedupe, hydration, each-blocks. The ref id
 * wins; a legacy path-only Local object falls back to its path, which in Local
 * IS the identity (id === path). Never the display name.
 */
export function noteKey(note) {
  return note?.id ?? note?.path ?? '';
}

export const homeRecentNotes = writable([]);
export const homeRecentHasMore = writable(true);
export const homeRecentLoading = writable(false);
export const homeRecentAppending = writable(false);
export const homeRecentLoaded = writable(false);
export const homeRecentError = writable(null);
/** The tag the board is narrowed to ('' for all notes) and how many notes it holds in all. */
export const boardTag = writable('');
/** Currently open folder path on the board ('' for root). */
export const boardFolder = writable('');
/** Cached vault tree used to render folder tiles and counts on the board. */
export const boardTree = writable(null);
export const boardTreeLoaded = writable(false);
/** Synced from persisted UI stores (boardBrowseFolders && !boardGroupByColor && !boardGroupByFolder). */
export const boardFolderBrowseMode = writable(false);
// The board's order: 'modified' | 'opened' | 'title'. The tag is not kept: it is a look at one topic, not a setting.
export const boardSort = persisted('boardSort', 'modified', { server: true });
export const homeRecentTotal = writable(null);
export const homeTags = writable([]);

let tagsRequestId = 0;
let boardTreeRequestId = 0;

export function isBoardFolderBrowseActive() {
  return hasCapability('tree.read')
    && !get(boardTag)
    && get(boardFolderBrowseMode)
    && (Boolean(normalizeBoardFolder(get(boardFolder))) || hasAnyFolders(get(boardTree)));
}

export async function loadBoardTree() {
  if (!hasCapability('tree.read')) {
    boardTree.set(null);
    boardTreeLoaded.set(true);
    return null;
  }
  const reqId = ++boardTreeRequestId;
  try {
    const data = await loadTreeData();
    if (reqId !== boardTreeRequestId) return get(boardTree);
    boardTree.set(data && typeof data === 'object' ? data : null);
    return data;
  } catch {
    // Keep existing folder tiles on transient error.
    return get(boardTree);
  } finally {
    if (reqId === boardTreeRequestId) boardTreeLoaded.set(true);
  }
}

/** Every tag with its count, busiest first: the strip shows the top few and the list behind "more" all of them. Failing to load them keeps the prior list instead of wiping the strip. */
export async function loadHomeTags() {
  if (!hasCapability('tags.list')) {
    homeTags.set([]);
    return;
  }
  const reqId = ++tagsRequestId;
  try {
    const runtime = getVaultRuntime();
    if (runtime.mode !== 'cloud') return;
    const stats = await runtime.adapter.cloudGet('/api/cloud/tags/stats');
    if (reqId !== tagsRequestId) return;
    const list = Array.isArray(stats) ? stats : stats?.tags;
    homeTags.set(Array.isArray(list) ? list : []);
  } catch {
    // keep existing tags on transient error
  }
}

// A new order or tag chosen while a page is still loading is not dropped: it loads once that page is done.
let reloadQueued = false;

export async function loadHomeRecentNotes({ append = false, queueIfBusy = false } = {}) {
  if (get(homeRecentLoading)) {
    if (queueIfBusy) reloadQueued = true;
    return;
  }
  const reqSort = get(boardSort);
  const reqTag = get(boardTag);
  const reqFolder = normalizeBoardFolder(get(boardFolder));
  const offset = append ? get(homeRecentNotes).length : 0;
  homeRecentLoading.set(true);
  if (append) homeRecentAppending.set(true);
  try {
    if (!append && hasCapability('tree.read') && get(boardFolderBrowseMode) && !get(boardTreeLoaded)) {
      await loadBoardTree();
    }
    const reqDirect = isBoardFolderBrowseActive();
    // The runtime adapter owns the request and its semantics. Local keeps the
    // recent+count pair with the persisted sort/tag; Cloud forwards sort/tag/folder/direct
    // only when full parity tags.list is granted and omits default 'recent'.
    const page = await getVaultRuntime().adapter.listNotes({
      limit: BOARD_PAGE_SIZE,
      offset,
      sort: reqSort,
      tag: reqTag || undefined,
      ...(reqDirect ? { folder: reqFolder || undefined, direct: true } : {}),
    });
    // A sort/tag/folder change arrived while this page was in flight: discard the stale
    // answer and let the queued reload fetch the current filter.
    if (
      get(boardSort) !== reqSort
      || get(boardTag) !== reqTag
      || normalizeBoardFolder(get(boardFolder)) !== reqFolder
      || isBoardFolderBrowseActive() !== reqDirect
    ) {
      reloadQueued = true;
      return;
    }
    const nextNotes = Array.isArray(page?.notes) ? page.notes : [];
    if (append) {
      // Read the live store after await so deletes, pins, and recolors during pagination survive.
      const live = get(homeRecentNotes);
      const seen = new Set(live.map(noteKey));
      homeRecentNotes.set([
        ...live,
        ...nextNotes.filter((note) => noteKey(note) && !seen.has(noteKey(note))),
      ]);
      if (typeof page?.total === 'number') homeRecentTotal.set(page.total);
    } else {
      homeRecentNotes.set(nextNotes);
      homeRecentTotal.set(typeof page?.total === 'number' ? page.total : null);
    }
    homeRecentHasMore.set(Boolean(page?.hasMore));
    homeRecentError.set(null);
  } catch (err) {
    if (get(boardSort) !== reqSort || get(boardTag) !== reqTag) {
      reloadQueued = true;
      return;
    }
    if (err instanceof ApiError) {
      homeRecentError.set(err.message || `HTTP ${err.status}`);
      console.error(`Failed to load recent notes: HTTP ${err.status}`);
    } else {
      homeRecentError.set(err?.message || String(err));
      console.error('Failed to load recent notes:', err);
    }
  } finally {
    homeRecentLoaded.set(true);
    homeRecentLoading.set(false);
    if (append) homeRecentAppending.set(false);
    if (reloadQueued) {
      reloadQueued = false;
      void loadHomeRecentNotes();
    }
  }
}

/** The narrowest a board card may get before its title and excerpt stop reading. */
export const BOARD_CARD_MIN_WIDTH = 280;
const BOARD_GAP = 16;

/**
 * How many columns of cards fit in a board this wide: the choices offered are only these, so a "4" never
 * shows where four cards would be squeezed (the sidebar open, a narrow window). One column offers no choice.
 * @returns {number[]} the counts from [2, 3, 4] that fit; empty when even two do not
 */
export function fittingColumnCounts(width, { minWidth = BOARD_CARD_MIN_WIDTH, gap = BOARD_GAP } = {}) {
  if (!(width > 0)) return [];
  return [2, 3, 4].filter((count) => count * minWidth + (count - 1) * gap <= width);
}

/** The columns the board actually draws: the chosen count, or the most that fit when it does not. */
export function boardColumnCount(chosen, fitting) {
  const wanted = Number(chosen) || 3;
  if (!fitting.length) return 1;
  return fitting.includes(wanted) ? wanted : Math.max(...fitting.filter((count) => count <= wanted), fitting[0]);
}
