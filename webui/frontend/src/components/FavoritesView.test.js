import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import FavoritesView from './FavoritesView.svelte';
import { clearViewCache } from '../lib/cloud/view-cache.js';
import { locale, uiText } from '../lib/strings.js';
import { refuse, serve } from '../test/serve.js';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const TABLE = 'GET /api/cloud/notes/table';
const PROPERTY = `PUT /api/cloud/notes/${ID}/property`;
const row = { id: ID, path: 'Work/Plan.md', title: 'Plan', category: 'Work', modified: new Date().toISOString(), properties: [] };

beforeEach(() => { locale.set('en'); clearViewCache(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(clearViewCache);

test('a favourite opens by a click, and the star takes it off the list', async () => {
  const calls = serve({ [TABLE]: { rows: [row] }, [PROPERTY]: { properties: [] } });
  const navigate = vi.fn();
  render(FavoritesView, { events: { navigate: (event) => navigate(event.detail) } });
  const item = await screen.findByTestId('favorite-row');
  expect(calls[0].query.query).toBe('prop:monos-favorite=true');
  expect(item.textContent).toContain(`Work, ${uiText.app.board.today}`);
  await fireEvent.click(item.querySelector('button'));
  expect(navigate).toHaveBeenCalledWith({ id: ID, path: 'Work/Plan.md', name: 'Plan', isDir: false });
  await fireEvent.click(screen.getByTestId('favorite-remove'));
  await waitFor(() => expect(screen.queryByTestId('favorite-row')).toBeNull());
  expect(calls.of(PROPERTY)[0].body).toEqual({ key: 'monos-favorite', remove: true });
  expect(screen.getByText(uiText.favorites.emptyTitle)).toBeTruthy();
});

test('a star the server refused comes back with the reason', async () => {
  serve({ [TABLE]: { rows: [row] }, [PROPERTY]: () => refuse(500, 'no') });
  render(FavoritesView);
  await fireEvent.click(await screen.findByTestId('favorite-remove'));
  expect((await screen.findByRole('alert')).textContent).toContain(uiText.favorites.removeFailed);
  expect(screen.getByTestId('favorite-row')).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: uiText.modal.close }));
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a list that failed to load offers a retry', async () => {
  let down = true;
  serve({ [TABLE]: () => (down ? refuse(500, 'no') : { rows: [row] }) });
  render(FavoritesView);
  expect((await screen.findByRole('alert')).textContent).toContain(uiText.favorites.loadFailed);
  down = false;
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.retry }));
  expect(await screen.findByTestId('favorite-row')).toBeTruthy();
});
