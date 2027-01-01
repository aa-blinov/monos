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
/** True while a cold (uncached) folder switch is loading its target contents. */
export const boardFolderSwitching = writable(false);
/** Cached vault tree used to render folder tiles and counts on the board. */
export const boardTree = writable(null);
export const boardTreeLoaded = writable(false);
/** Synced from persisted UI stores (boardBrowseFolders && !boardGroupByColor && !boardGroupByFolder). */
export const boardFolderBrowseMode = writable(false);
// The board's order: 'modified' | 'opened' | 'title'. The tag is not kept: it is a look at one topic, not a setting.
export const boardSort = persisted('boardSort', 'modified', { server: true });
export const homeRecentTotal = writable(null);
export const homeTags = writable([]);

const FOLDER_CACHE_FRESH_MS = 10_000;
const TAGS_CACHE_FRESH_MS = 15_000;
export const MAX_FOLDER_CACHE_ENTRIES = 24;
const folderPageCache = new Map();
const folderPrefetchInFlight = new Map();

function readFolderCache(key) {
  if (!folderPageCache.has(key)) return undefined;
  const entry = folderPageCache.get(key);
  folderPageCache.delete(key);
  folderPageCache.set(key, entry);
  return entry;
}

function writeFolderCache(key, entry) {
  if (folderPageCache.has(key)) folderPageCache.delete(key);
  folderPageCache.set(key, entry);
  while (folderPageCache.size > MAX_FOLDER_CACHE_ENTRIES) {
    const oldest = folderPageCache.keys().next().value;
    folderPageCache.delete(oldest);
  }
}

export function trimBoardFolderCache(maxEntries = 4) {
  const limit = Math.max(0, Number(maxEntries) || 0);
  while (folderPageCache.size > limit) {
    const oldest = folderPageCache.keys().next().value;
    folderPageCache.delete(oldest);
  }
}
let tagsRequestId = 0;
let tagsInFlight = null;
let tagsLoadedAt = 0;
let boardTreeRequestId = 0;
let folderNavSeq = 0;

function boardCacheKey({ folder = '', sort = 'modified', tag = '', direct = false } = {}) {
  return `${direct ? 'd' : 'a'}|${sort}|${tag}|${normalizeBoardFolder(folder)}`;
}

export function invalidateBoardFolderCache() {
  folderPageCache.clear();
  folderPrefetchInFlight.clear();
}

async function fetchBoardPage({ folder = '', sort = 'modified', tag = '', direct = false, offset = 0 } = {}) {
  const cleanFolder = normalizeBoardFolder(folder);
  const page = await getVaultRuntime().adapter.listNotes({
    limit: BOARD_PAGE_SIZE,
    offset,
    sort,
    tag: tag || undefined,
    ...(direct ? { folder: cleanFolder || undefined, direct: true } : {}),
  });
  const normalized = {
    notes: Array.isArray(page?.notes) ? page.notes : [],
    total: typeof page?.total === 'number' ? page.total : null,
    hasMore: Boolean(page?.hasMore),
  };
  if (offset === 0) {
    writeFolderCache(
      boardCacheKey({ folder: cleanFolder, sort, tag, direct }),
      { ...normalized, cachedAt: Date.now() },
    );
  }
  return normalized;
}

export function prefetchBoardFolder(targetFolder) {
  if (!hasCapability('tree.read') || !get(boardFolderBrowseMode) || get(boardTag)) return;
  const clean = normalizeBoardFolder(targetFolder);
  const sort = get(boardSort);
  const key = boardCacheKey({ folder: clean, sort, tag: '', direct: true });
  const cached = readFolderCache(key);
  if (cached && Date.now() - cached.cachedAt <= FOLDER_CACHE_FRESH_MS) return;
  if (folderPrefetchInFlight.has(key)) return;
  const promise = fetchBoardPage({ folder: clean, sort, tag: '', direct: true })
    .catch(() => null)
    .finally(() => {
      if (folderPrefetchInFlight.get(key) === promise) folderPrefetchInFlight.delete(key);
    });
  folderPrefetchInFlight.set(key, promise);
}

let warmQueueRunning = false;
let warmPending = [];

export function warmVisibleBoardFolders(folderPaths, { limit = 6 } = {}) {
  if (!hasCapability('tree.read') || !get(boardFolderBrowseMode) || get(boardTag)) return;
  const sort = get(boardSort);
  const unique = [];
  const seen = new Set();
  for (const raw of folderPaths || []) {
    const clean = normalizeBoardFolder(raw);
    if (seen.has(clean)) continue;
    seen.add(clean);
    const key = boardCacheKey({ folder: clean, sort, tag: '', direct: true });
    const cached = folderPageCache.get(key);
    if (cached && Date.now() - cached.cachedAt <= FOLDER_CACHE_FRESH_MS) continue;
    if (folderPrefetchInFlight.has(key)) continue;
    unique.push(clean);
    if (unique.length >= limit) break;
  }
  if (!unique.length) return;
  warmPending = unique;
  if (warmQueueRunning) return;
  warmQueueRunning = true;
  const run = async () => {
    try {
      while (warmPending.length > 0) {
        const batch = warmPending.splice(0, 2);
        await Promise.all(batch.map((folderPath) => {
          const batchSort = get(boardSort);
          const batchKey = boardCacheKey({ folder: folderPath, sort: batchSort, tag: '', direct: true });
          const cached = folderPageCache.get(batchKey);
          if (cached && Date.now() - cached.cachedAt <= FOLDER_CACHE_FRESH_MS) return null;
          if (folderPrefetchInFlight.has(batchKey)) return folderPrefetchInFlight.get(batchKey);
          if (!hasCapability('tree.read') || !get(boardFolderBrowseMode) || get(boardTag)) return null;
          const p = fetchBoardPage({ folder: folderPath, sort: batchSort, tag: '', direct: true })
            .catch(() => null)
            .finally(() => {
              if (folderPrefetchInFlight.get(batchKey) === p) folderPrefetchInFlight.delete(batchKey);
            });
          folderPrefetchInFlight.set(batchKey, p);
          return p;
        }));
      }
    } finally {
      warmQueueRunning = false;
    }
  };
  void run();
}

export async function openBoardFolderAtomic(targetFolder, { onCommit } = {}) {
  const seq = ++folderNavSeq;
  const clean = normalizeBoardFolder(targetFolder);
  const sort = get(boardSort);
  const tag = get(boardTag);
  const direct = hasCapability('tree.read') && !tag && get(boardFolderBrowseMode);
  const key = boardCacheKey({ folder: clean, sort, tag, direct });

  const commitPage = (page) => {
    boardFolder.set(clean);
    homeRecentNotes.set(page.notes);
    homeRecentTotal.set(typeof page.total === 'number' ? page.total : null);
    homeRecentHasMore.set(Boolean(page.hasMore));
    homeRecentError.set(null);
    homeRecentLoaded.set(true);
    onCommit?.(clean);
  };

  const cached = readFolderCache(key);
  if (cached) {
    boardFolderSwitching.set(false);
    commitPage(cached);
    if (Date.now() - cached.cachedAt > FOLDER_CACHE_FRESH_MS) {
      const existing = folderPrefetchInFlight.get(key);
      const revalidate = existing || fetchBoardPage({ folder: clean, sort, tag, direct })
        .catch(() => null)
        .finally(() => {
          if (folderPrefetchInFlight.get(key) === revalidate) folderPrefetchInFlight.delete(key);
        });
      if (!existing) folderPrefetchInFlight.set(key, revalidate);
      void revalidate.then((fresh) => {
        if (!fresh || seq !== folderNavSeq) return;
        if (normalizeBoardFolder(get(boardFolder)) !== clean) return;
        homeRecentNotes.set(fresh.notes);
        homeRecentTotal.set(typeof fresh.total === 'number' ? fresh.total : null);
        homeRecentHasMore.set(Boolean(fresh.hasMore));
      });
    }
    return { switched: true, fromCache: true };
  }

  boardFolderSwitching.set(true);
  try {
    const needsTree = !get(boardTreeLoaded) && hasCapability('tree.read');
    const existing = folderPrefetchInFlight.get(key);
    const pagePromise = existing || fetchBoardPage({ folder: clean, sort, tag, direct })
      .finally(() => {
        if (folderPrefetchInFlight.get(key) === pagePromise) folderPrefetchInFlight.delete(key);
      });
    if (!existing) folderPrefetchInFlight.set(key, pagePromise);
    const [, page] = await Promise.all([needsTree ? loadBoardTree() : null, pagePromise]);
    if (seq !== folderNavSeq || !page) return { switched: false, stale: seq !== folderNavSeq };
    commitPage(page);
    return { switched: true, fromCache: false };
  } catch (err) {
    if (seq !== folderNavSeq) return { switched: false, stale: true };
    if (err instanceof ApiError) {
      homeRecentError.set(err.message || `HTTP ${err.status}`);
    } else {
      homeRecentError.set(err?.message || String(err));
    }
    return { switched: false, error: err };
  } finally {
    if (seq === folderNavSeq) boardFolderSwitching.set(false);
  }
}

export function isBoardFolderBrowseActive() {
  return hasCapability('tree.read')
    && !get(boardTag)
    && get(boardFolderBrowseMode)
    && (Boolean(normalizeBoardFolder(get(boardFolder))) || hasAnyFolders(get(boardTree)));
}

export function seedBoardTree(tree) {
  if (!tree || typeof tree !== 'object') return;
  boardTree.set(tree);
  boardTreeLoaded.set(true);
}

export function seedHomeTags(tags) {
  if (!Array.isArray(tags)) return;
  homeTags.set(tags);
  tagsLoadedAt = Date.now();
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
export async function loadHomeTags({ force = false } = {}) {
  if (!hasCapability('tags.list')) {
    homeTags.set([]);
    return;
  }
  if (!force && tagsInFlight) return tagsInFlight;
  if (!force && tagsLoadedAt > 0 && Date.now() - tagsLoadedAt < TAGS_CACHE_FRESH_MS) return;
  const reqId = ++tagsRequestId;
  const flight = (async () => {
    try {
      const runtime = getVaultRuntime();
      if (runtime.mode !== 'cloud') return;
      const stats = await runtime.adapter.cloudGet('/api/cloud/tags/stats');
      if (reqId !== tagsRequestId) return;
      const list = Array.isArray(stats) ? stats : stats?.tags;
      homeTags.set(Array.isArray(list) ? list : []);
      tagsLoadedAt = Date.now();
    } catch {
      // keep existing tags on transient error
    } finally {
      if (tagsInFlight === flight) tagsInFlight = null;
    }
  })();
  tagsInFlight = flight;
  return flight;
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
    const wantsTree = !append && hasCapability('tree.read') && get(boardFolderBrowseMode) && !get(boardTreeLoaded);
    if (wantsTree && !reqFolder) {
      await loadBoardTree();
    }
    const reqDirect = wantsTree && reqFolder ? true : isBoardFolderBrowseActive();
    const listPromise = getVaultRuntime().adapter.listNotes({
      limit: BOARD_PAGE_SIZE,
      offset,
      sort: reqSort,
      tag: reqTag || undefined,
      ...(reqDirect ? { folder: reqFolder || undefined, direct: true } : {}),
    });
    const page = wantsTree && reqFolder
      ? (await Promise.all([loadBoardTree(), listPromise]))[1]
      : await listPromise;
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
    const nextTotal = typeof page?.total === 'number' ? page.total : null;
    const nextHasMore = Boolean(page?.hasMore);
    if (!append) {
      writeFolderCache(
        boardCacheKey({ folder: reqFolder, sort: reqSort, tag: reqTag, direct: reqDirect }),
        { notes: nextNotes, total: nextTotal, hasMore: nextHasMore, cachedAt: Date.now() },
      );
    }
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
      homeRecentTotal.set(nextTotal);
    }
    homeRecentHasMore.set(nextHasMore);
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
