import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import SavedSearchesPanel from './SavedSearchesPanel.svelte';
import { savedSearches } from '../lib/saved-searches.js';
import { locale, uiText } from '../lib/strings.js';
import { refuse, serve } from '../test/serve.js';

const text = uiText.savedSearches;
const GET = 'GET /api/cloud/saved-searches';
const PUT = 'PUT /api/cloud/saved-searches';
const entry = { id: 's1', name: 'Open', query: 'tag:open' };

beforeEach(() => { locale.set('en'); savedSearches.set([]); });

test('a typed query is saved under a name, and saving it again only renames it', async () => {
  const calls = serve({ [GET]: [], [PUT]: {} });
  render(SavedSearchesPanel, { open: true, currentQuery: ' tag:open ' });
  expect(await screen.findByText(text.empty)).toBeTruthy();
  await fireEvent.input(screen.getByTestId('saved-search-name'), { target: { value: 'Open' } });
  await fireEvent.click(screen.getByTestId('saved-search-save'));
  await waitFor(() => expect(screen.getByTestId('saved-search-run').textContent).toContain('tag:open'));
  expect(calls.of(PUT)[0].body).toMatchObject([{ name: 'Open', query: 'tag:open' }]);
  expect(screen.getByTestId('saved-search-save').textContent).toContain(text.renameHint);
});

test('opened without a query it says how to save one, and a saved search runs by a click', async () => {
  serve({ [GET]: [entry] });
  const run = vi.fn();
  render(SavedSearchesPanel, { props: { open: true }, events: { run: (event) => run(event.detail) } });
  expect(screen.getByTestId('saved-search-howto')).toBeTruthy();
  await fireEvent.click(await screen.findByTestId('saved-search-run'));
  expect(run).toHaveBeenCalledWith(entry);
  await waitFor(() => expect(screen.queryByTestId('saved-search-run')).toBeNull());
});

test('a rename and a removal reach the server, a refused one puts the list back', async () => {
  let refused = false;
  const calls = serve({ [GET]: [entry], [PUT]: () => (refused ? refuse(500, 'Not now') : {}) });
  render(SavedSearchesPanel, { open: true });
  await fireEvent.click(await screen.findByTestId('saved-search-rename'));
  await fireEvent.input(screen.getByTestId('saved-search-rename-input'), { target: { value: 'Todo' } });
  await fireEvent.keyDown(screen.getByTestId('saved-search-rename-input'), { key: 'Enter' });
  await waitFor(() => expect(calls.of(PUT)[0]?.body[0].name).toBe('Todo'));
  refused = true;
  // A click while the rename is still on its way is ignored, so it is pressed until it is taken.
  await waitFor(async () => {
    await fireEvent.click(screen.getByTestId('saved-search-delete'));
    expect(screen.getByText('Not now')).toBeTruthy();
  });
  expect(screen.getByText('Todo')).toBeTruthy();
  refused = false;
  await fireEvent.click(screen.getByTestId('saved-search-delete'));
  expect(await screen.findByText(text.empty)).toBeTruthy();
});
