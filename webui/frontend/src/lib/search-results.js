import { get } from 'svelte/store';
import { post } from './api/client.js';
import { searchQuery, searchResults, searchHasMore, searchTotal, searchLoadingMore, isSearching } from '../stores.js';

export const SEARCH_PAGE_SIZE = 50;
let searchRequestId = 0;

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

export async function fetchSearchPage(query, { limit = SEARCH_PAGE_SIZE, offset = 0 } = {}) {
  const payload = await post('/api/search', {
    query,
    search_content: true,
    limit,
    offset,
  });
  return normalizePage(payload, offset);
}

export function clearSearchResults() {
  searchRequestId += 1;
  searchResults.set([]);
  searchHasMore.set(false);
  searchTotal.set(0);
  searchLoadingMore.set(false);
  isSearching.set(false);
}

/** Run the first page of a search and replace the visible results. */
export async function runSearch(query) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) {
    clearSearchResults();
    return;
  }

  const requestId = ++searchRequestId;
  isSearching.set(true);
  searchLoadingMore.set(false);
  try {
    const page = await fetchSearchPage(cleanQuery);
    if (requestId === searchRequestId && get(searchQuery) === cleanQuery) {
      searchResults.set(page.results);
      searchHasMore.set(page.hasMore);
      searchTotal.set(page.total);
    }
  } catch {
    if (requestId === searchRequestId && get(searchQuery) === cleanQuery) {
      searchResults.set([]);
      searchHasMore.set(false);
      searchTotal.set(0);
    }
  } finally {
    if (requestId === searchRequestId) isSearching.set(false);
  }
}

/** Append the next page without letting an older request overwrite a newer search. */
export async function loadMoreSearch() {
  if (get(searchLoadingMore) || !get(searchHasMore)) return;
  const query = get(searchQuery).trim();
  if (!query) return;

  const requestId = ++searchRequestId;
  const offset = get(searchResults).length;
  searchLoadingMore.set(true);
  try {
    const page = await fetchSearchPage(query, { offset });
    if (requestId !== searchRequestId || get(searchQuery) !== query) return;
    const seen = new Set(get(searchResults).map((note) => note.path));
    searchResults.set([...get(searchResults), ...page.results.filter((note) => !seen.has(note.path))]);
    searchHasMore.set(page.hasMore);
    searchTotal.set(page.total);
  } catch {
    // Keep the loaded page visible; the next press can retry the same offset.
  } finally {
    if (requestId === searchRequestId) searchLoadingMore.set(false);
  }
}
