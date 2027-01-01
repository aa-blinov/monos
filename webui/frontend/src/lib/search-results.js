import { get } from 'svelte/store';
import { searchQuery, searchResults, searchHasMore, searchTotal, searchLoadingMore, searchError, isSearching } from '../stores.js';
import { cloudRuntimeFor, hasCapability } from './vault/runtime.js';
import { noteKey } from './dashboard.js';
import { searchCachedNotes } from './cloud/offline.js';

export const SEARCH_PAGE_SIZE = 50;
let searchRequestId = 0;
let searchAbortController = null;

function cancelInFlightSearch() {
  if (searchAbortController) {
    try { searchAbortController.abort(); } catch { /* ignore */ }
    searchAbortController = null;
  }
}

function normalizePage(payload, offset = 0) {
  if (Array.isArray(payload)) {
    return { results: payload, hasMore: false, total: payload.length, limit: SEARCH_PAGE_SIZE, offset };
  }
  return {
    results: Array.isArray(payload?.results) ? payload.results : [],
    hasMore: Boolean(payload?.hasMore),
    total: Number.isInteger(payload?.total) ? payload.total : Number(payload?.results?.length || 0),
    limit: Number.isInteger(payload?.limit) ? payload.limit : SEARCH_PAGE_SIZE,
    offset: Number.isInteger(payload?.offset) ? payload.offset : offset,
  };
}

export async function fetchSearchPage(query, { limit = SEARCH_PAGE_SIZE, offset = 0, signal } = {}) {
  const runtime = cloudRuntimeFor('search');
  const searchOffline = async () => {
    const local = await searchCachedNotes(runtime.user.id, query, { limit, offset });
    for (const item of local.results) {
      if (item?.id && item?.path) runtime.adapter.registerNoteRef({ id: item.id, path: item.path });
    }
    return local;
  };
  if (runtime.user?.id && typeof navigator !== 'undefined' && navigator.onLine === false) {
    return searchOffline();
  }
  try {
    const payload = await runtime.adapter.cloudPost('/api/cloud/search', {
      query,
      limit,
      offset,
    }, signal ? { signal } : {});
    const page = normalizePage(payload, offset);
    for (const item of page.results) {
      if (item?.id && item?.path) runtime.adapter.registerNoteRef({ id: item.id, path: item.path });
    }
    return page;
  } catch (err) {
    if (err?.aborted || err?.name === 'AbortError') throw err;
    if (runtime.user?.id && (err?.status === 0 || err?.status === 502 || err?.status === 503 || err?.status === 504)) {
      return searchOffline();
    }
    throw err;
  }
}

export function clearSearchResults() {
  cancelInFlightSearch();
  searchRequestId += 1;
  searchResults.set([]);
  searchHasMore.set(false);
  searchTotal.set(0);
  searchLoadingMore.set(false);
  searchError.set('');
  isSearching.set(false);
}

/** Run the first page of a search and replace the visible results. */
export async function runSearch(query) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) {
    clearSearchResults();
    return;
  }
  // Without the capability the search surface clears and stays silent: no request.
  if (!hasCapability('search')) {
    clearSearchResults();
    return;
  }

  cancelInFlightSearch();
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  searchAbortController = controller;
  const requestId = ++searchRequestId;
  isSearching.set(true);
  searchLoadingMore.set(false);
  searchError.set('');
  try {
    const page = await fetchSearchPage(cleanQuery, controller ? { signal: controller.signal } : {});
    if (requestId === searchRequestId && get(searchQuery).trim() === cleanQuery) {
      searchResults.set(page.results);
      searchHasMore.set(page.hasMore);
      searchTotal.set(page.total);
      searchError.set('');
    }
  } catch (err) {
    if (err?.aborted || err?.name === 'AbortError') return;
    if (requestId === searchRequestId && get(searchQuery).trim() === cleanQuery) {
      searchResults.set([]);
      searchHasMore.set(false);
      searchTotal.set(0);
      searchError.set(err?.body?.detail || err?.message || 'search_failed');
    }
  } finally {
    if (searchAbortController === controller) searchAbortController = null;
    if (requestId === searchRequestId) isSearching.set(false);
  }
}

/** Append the next page without letting an older request overwrite a newer search. */
export async function loadMoreSearch() {
  if (!hasCapability('search')) return;
  if (get(searchLoadingMore) || !get(searchHasMore)) return;
  const query = get(searchQuery).trim();
  if (!query) return;

  const requestId = ++searchRequestId;
  const offset = get(searchResults).length;
  searchLoadingMore.set(true);
  try {
    const page = await fetchSearchPage(query, { offset });
    if (requestId !== searchRequestId || get(searchQuery).trim() !== query) return;
    const seen = new Set(get(searchResults).map(noteKey));
    searchResults.set([...get(searchResults), ...page.results.filter((note) => !seen.has(noteKey(note)))]);
    searchHasMore.set(page.hasMore);
    searchTotal.set(page.total);
  } catch {
    // Keep the loaded page visible; the next press can retry the same offset.
  } finally {
    if (requestId === searchRequestId) searchLoadingMore.set(false);
  }
}
