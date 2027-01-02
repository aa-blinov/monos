import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import SearchResults from './SearchResults.svelte';
import { searchMode } from '../lib/search-results.js';
import { locale, uiText } from '../lib/strings.js';
import { serve } from '../test/serve.js';

const note = { id: '123e4567-e89b-42d3-a456-426614174000', path: 'notes/Plan.md', name: 'Plan', excerpt: 'the plan', tags: [] };

beforeEach(() => { locale.set('en'); searchMode.set('hybrid'); serve({}); });
afterEach(() => searchMode.set('hybrid'));

test('the results say how many there are and the rest are asked for', async () => {
  const loadMore = vi.fn();
  const openResult = vi.fn();
  const view = render(SearchResults, { props: { query: 'plan', results: [note], total: 7, hasMore: true }, events: { loadMore, openResult } });
  expect(screen.getByRole('status').textContent).toBe(uiText.searchResults.matches(7, 'plan'));
  await fireEvent.click(screen.getByTestId('search-more'));
  expect(loadMore).toHaveBeenCalledTimes(1);
  await fireEvent.click(screen.getByRole('button', { name: /Plan/ }));
  await waitFor(() => expect(openResult).toHaveBeenCalledTimes(1));
  await view.rerender({ loadingMore: true });
  expect(screen.getByTestId('search-more').disabled).toBe(true);
});

test('changing the mode searches again in that mode, the chosen one does nothing', async () => {
  const calls = serve({ 'POST /api/cloud/search': { results: [], total: 0 } });
  render(SearchResults, { query: 'plan' });
  await fireEvent.click(screen.getByTestId('search-mode-hybrid'));
  expect(calls).toHaveLength(0);
  await fireEvent.click(screen.getByTestId('search-mode-exact'));
  expect(screen.getByTestId('search-mode-exact').getAttribute('aria-pressed')).toBe('true');
  await waitFor(() => expect(calls.of('POST /api/cloud/search')[0]?.body).toMatchObject({ query: 'plan', mode: 'exact' }));
});

test('searching, a failure and nothing found are three different screens', async () => {
  const retry = vi.fn();
  const clear = vi.fn();
  const view = render(SearchResults, { props: { query: 'x', isSearching: true }, events: { retry, clear } });
  expect(screen.queryByText(uiText.searchResults.noResults)).toBeNull();
  await view.rerender({ isSearching: false, error: 'search_failed' });
  expect(screen.getByTestId('search-error').textContent).toContain(uiText.cloud.errors.network);
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.retry }));
  expect(retry).toHaveBeenCalledTimes(1);
  await view.rerender({ error: '' });
  expect(screen.getByText(uiText.searchResults.noResults)).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: uiText.searchResults.clear }));
  expect(clear).toHaveBeenCalledTimes(1);
});
