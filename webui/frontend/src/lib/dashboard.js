import { writable, get } from 'svelte/store';
import { ApiError, get as apiGet } from './api/client.js';
import { persisted } from './stores/persisted.js';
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
export const homeRecentLoaded = writable(false);
export const homeRecentError = writable(null);
/** The tag the board is narrowed to ('' for all notes) and how many notes it holds in all. */
export const boardTag = writable('');
// The board's order: 'modified' | 'opened' | 'title'. The tag is not kept: it is a look at one topic, not a setting.
export const boardSort = persisted('boardSort', 'modified', { server: true });
export const homeRecentTotal = writable(null);
export const homeTags = writable([]);

/** Every tag with its count, busiest first: the strip shows the top few and the list behind "more" all of them. Failing to load them only hides the strip. */
export async function loadHomeTags() {
  if (!hasCapability('tags.list')) {
    homeTags.set([]);
    return;
  }
  try {
    const runtime = getVaultRuntime();
    const stats = runtime.mode === 'cloud'
      ? await runtime.adapter.cloudGet('/api/cloud/tags/stats')
      : await apiGet('/api/tags/stats');
    const list = Array.isArray(stats) ? stats : stats?.tags;
    homeTags.set(Array.isArray(list) ? list : []);
  } catch {
    homeTags.set([]);
  }
}

// A new order or tag chosen while a page is still loading is not dropped: it loads once that page is done.
let reloadQueued = false;

export async function loadHomeRecentNotes({ append = false, queueIfBusy = false } = {}) {
  if (get(homeRecentLoading)) {
    if (queueIfBusy) reloadQueued = true;
    return;
  }
  const current = get(homeRecentNotes);
  const offset = append ? current.length : 0;
  homeRecentLoading.set(true);
  try {
    // The runtime adapter owns the request and its semantics. Local keeps the
    // recent+count pair with the persisted sort/tag (count only on the first
    // page, a count failure answering total null without rejecting the list,
    // append skipping the count); Cloud sends only limit/offset to
    // /api/cloud/notes — the persisted Local sort and tag never leak across.
    const page = await getVaultRuntime().adapter.listNotes({ limit: BOARD_PAGE_SIZE, offset });
    const nextNotes = Array.isArray(page?.notes) ? page.notes : [];
    if (append) {
      // Dedupe by the ref identity, never the display path or name.
      const seen = new Set(current.map(noteKey));
      homeRecentNotes.set([
        ...current,
        ...nextNotes.filter((note) => noteKey(note) && !seen.has(noteKey(note))),
      ]);
      // An append answer carries no total of its own (Local skips the count):
      // the caller keeps its prior total unless the page answered one.
      if (typeof page?.total === 'number') homeRecentTotal.set(page.total);
    } else {
      homeRecentNotes.set(nextNotes);
      homeRecentTotal.set(typeof page?.total === 'number' ? page.total : null);
    }
    homeRecentHasMore.set(Boolean(page?.hasMore));
    homeRecentError.set(null);
  } catch (err) {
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
