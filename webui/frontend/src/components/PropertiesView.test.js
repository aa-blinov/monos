import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import PropertiesView from './PropertiesView.svelte';
import { clearViewCache } from '../lib/cloud/view-cache.js';
import { locale, uiText } from '../lib/strings.js';
import { refuse, serve } from '../test/serve.js';

const A = '123e4567-e89b-42d3-a456-426614174000';
const B = '123e4567-e89b-42d3-a456-426614174001';
const TABLE = 'GET /api/cloud/notes/table';
const text = uiText.properties;
const data = () => ({
  total: 5,
  keys: [
    { key: 'status', count: 2, type: 'text' }, { key: 'due', count: 1, type: 'date' }, { key: 'done', count: 1, type: 'checkbox' },
    { key: 'rating', count: 1, type: 'number' }, { key: 'monos-favorite', count: 1, type: 'checkbox' },
  ],
  rows: [
    { id: A, path: 'Plan.md', title: 'Plan', modified: '2026-12-01T10:00:00Z', properties: [{ key: 'status', type: 'text', value: 'open' }, { key: 'due', type: 'date', value: '2026-12-31' }] },
    { id: B, path: 'Idea.md', title: 'Idea', modified: '', properties: [{ key: 'status', type: 'text', value: 'done' }, { key: 'done', type: 'checkbox', value: true }, { key: 'rating', type: 'number', value: 4 }] },
  ],
});
const headers = () => screen.getAllByRole('columnheader').map((cell) => cell.textContent.trim());
const cells = (row) => [...screen.getAllByRole('row')[row].querySelectorAll('td')].map((cell) => cell.textContent.trim());
const cell = (row, column) => screen.getAllByRole('row')[row].querySelectorAll('[data-testid="properties-cell"]')[column];

beforeEach(() => { locale.set('en'); clearViewCache(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
// The filter is kept between visits, so it is cleared here through the page itself.
afterEach(async () => {
  const field = screen.queryByTestId('properties-query');
  if (field) await fireEvent.input(field, { target: { value: '' } });
  clearViewCache();
});

test('the well-known fields stand first, the service ones are hidden, and a row opens its note', async () => {
  serve({ [TABLE]: data() });
  const navigate = vi.fn();
  render(PropertiesView, { events: { navigate: (event) => navigate(event.detail) } });
  await screen.findByText('Plan');
  expect(headers()).toEqual([text.noteColumn, 'status', uiText.editor.due, 'rating', text.modified]);
  expect(cells(1)).toEqual(['Plan', 'open', '2026-12-31', '', '2026-12-01']);
  expect(screen.getByTestId('properties-total').textContent).toBe(text.shownOf(2, 5));
  await fireEvent.click(screen.getByRole('button', { name: 'Plan' }));
  expect(navigate).toHaveBeenCalledWith({ id: A, path: 'Plan.md', name: 'Plan', isDir: false });
});

test('a header sorts, the second click turns the order, and both are remembered', async () => {
  const calls = serve({ [TABLE]: data() });
  const view = render(PropertiesView);
  await screen.findByText('Plan');
  const status = () => screen.getAllByRole('columnheader')[1];
  await fireEvent.click(status().querySelector('button'));
  expect(status().getAttribute('aria-sort')).toBe('ascending');
  await fireEvent.click(status().querySelector('button'));
  expect(status().getAttribute('aria-sort')).toBe('descending');
  await waitFor(() => expect(calls.at(-1).query).toMatchObject({ sort: 'status', dir: 'desc' }));
  view.unmount();
  render(PropertiesView);
  await waitFor(() => expect(calls.at(-1).query).toMatchObject({ sort: 'status', dir: 'desc' }));
});

test('columns are added and taken away, Escape closes the list', async () => {
  serve({ [TABLE]: data() });
  render(PropertiesView);
  await screen.findByText('Plan');
  await fireEvent.click(screen.getByTestId('properties-columns-trigger'));
  const column = (name) => within(screen.getByRole('dialog')).getByRole('button', { name });
  await fireEvent.click(column(/^done/));
  await fireEvent.click(column(/^rating/));
  expect(headers()).toEqual([text.noteColumn, 'status', uiText.editor.due, 'done', text.modified]);
  expect(cells(2)[3]).toBe(text.yes);
  await fireEvent.keyDown(window, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('a cell is edited in place: saved by Enter, left by Escape, emptied to remove the property', async () => {
  const PUT = `PUT /api/cloud/notes/${A}/property`;
  const calls = serve({ [TABLE]: data(), [PUT]: ({ body }) => ({ properties: body.remove ? [] : [{ key: body.key, type: body.type, value: body.value }] }) });
  render(PropertiesView);
  await screen.findByText('Plan');
  const edit = async (value, key) => {
    await fireEvent.click(cell(1, 0));
    const input = screen.getByTestId('properties-cell-input');
    await fireEvent.input(input, { target: { value } });
    await fireEvent.keyDown(input, { key });
  };
  await edit('closed', 'Escape');
  await edit('open', 'Enter');
  expect(calls.of(PUT)).toHaveLength(0);
  await edit('closed', 'Enter');
  await waitFor(() => expect(cells(1)[1]).toBe('closed'));
  expect(calls.of(PUT)[0].body).toEqual({ key: 'status', type: 'text', value: 'closed' });
  await edit('', 'Enter');
  await waitFor(() => expect(cells(1)[1]).toBe(''));
  expect(calls.of(PUT)[1].body).toEqual({ key: 'status', remove: true });
});

test('a refused save stays in the cell with the reason', async () => {
  const calls = serve({ [TABLE]: data(), [`PUT /api/cloud/notes/${B}/property`]: () => refuse(500, 'no') });
  render(PropertiesView);
  await screen.findByText('Plan');
  await fireEvent.click(cell(2, 2));
  const input = screen.getByTestId('properties-cell-input');
  await fireEvent.input(input, { target: { value: '7' } });
  await fireEvent.keyDown(input, { key: 'Enter' });
  expect((await screen.findByRole('alert')).textContent).toBe(text.saveFailed);
  expect(screen.getByTestId('properties-cell-input')).toBeTruthy();
  expect(calls.at(-1).body).toEqual({ key: 'rating', type: 'number', value: 7 });
});

test('a checkbox is turned by one click', async () => {
  const PUT = `PUT /api/cloud/notes/${A}/property`;
  localStorage.setItem('propertiesTable', JSON.stringify({ columns: ['done'] }));
  const calls = serve({ [TABLE]: data(), [PUT]: { properties: [{ key: 'done', type: 'checkbox', value: true }] } });
  render(PropertiesView);
  await screen.findByText('Plan');
  await fireEvent.click(cell(1, 0));
  await waitFor(() => expect(cells(1)[1]).toBe(text.yes));
  expect(calls.of(PUT)[0].body).toEqual({ key: 'done', type: 'checkbox', value: true });
});

test('the filter offers the fields and then their values', async () => {
  const calls = serve({ [TABLE]: data() });
  render(PropertiesView);
  await screen.findByText('Plan');
  const field = screen.getByTestId('properties-query');
  const offered = () => screen.queryAllByTestId('properties-suggestion').map((item) => item.textContent.trim());
  await fireEvent.focusIn(field);
  expect(offered()).toContain('prop:status');
  await fireEvent.input(field, { target: { value: 'prop:sta' } });
  expect(offered()).toEqual(['status (2)']);
  await fireEvent.click(screen.getByTestId('properties-suggestion'));
  expect(field.value).toBe('prop:status=');
  expect(offered()).toEqual(['open (1)', 'done (1)']);
  await fireEvent.click(screen.getAllByTestId('properties-suggestion')[0]);
  await waitFor(() => expect(calls.at(-1).query.query).toBe('prop:status=open'));
});

test('a table that failed to load offers a retry, an empty vault says so', async () => {
  let down = true;
  serve({ [TABLE]: () => (down ? refuse(500, 'no') : { rows: [], keys: [] }) });
  render(PropertiesView);
  expect((await screen.findByRole('alert')).textContent).toContain(text.loadFailed);
  down = false;
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.retry }));
  expect(await screen.findByText(text.noProperties)).toBeTruthy();
});
