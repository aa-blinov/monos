import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import TagPanel from './TagPanel.svelte';
import { locale, uiText } from '../lib/strings.js';
import { refuse, serve } from '../test/serve.js';

const text = uiText.tags;
const STATS = 'GET /api/cloud/tags/stats';
const RENAME = 'POST /api/cloud/tags/rename';
const DELETE = 'POST /api/cloud/tags/delete';
let stats;

beforeEach(() => { locale.set('en'); stats = [{ tag: 'work', count: 3 }, { tag: 'home', count: 1 }]; });

test('the filter narrows the tags, and a tag opens its notes', async () => {
  serve({ [STATS]: () => stats });
  const select = vi.fn();
  render(TagPanel, { props: { open: true }, events: { select: (event) => select(event.detail) } });
  await screen.findByText('work');
  await fireEvent.input(screen.getByTestId('tag-filter'), { target: { value: 'zzz' } });
  expect(screen.getByText(text.emptyFiltered)).toBeTruthy();
  await fireEvent.input(screen.getByTestId('tag-filter'), { target: { value: 'hom' } });
  expect(screen.queryByText('work')).toBeNull();
  await fireEvent.click(screen.getByText('home'));
  expect(select).toHaveBeenCalledWith({ tag: 'home' });
  await waitFor(() => expect(screen.queryByText('home')).toBeNull());
});

test('a rename by Enter reaches the server and the list is read again; the same name asks for nothing', async () => {
  const calls = serve({ [STATS]: () => stats, [RENAME]: () => { stats = [{ tag: 'job', count: 3 }]; return { changed: ['a', 'b'] }; } });
  const changed = vi.fn();
  render(TagPanel, { props: { open: true }, events: { changed: (event) => changed(event.detail) } });
  await screen.findByText('work');
  await fireEvent.click(screen.getByRole('button', { name: text.rename('work') }));
  await fireEvent.click(screen.getByTestId('tag-rename-save'));
  expect(calls.of(RENAME)).toHaveLength(0);
  await fireEvent.click(screen.getByRole('button', { name: text.rename('work') }));
  await fireEvent.keyDown(screen.getByTestId('tag-rename-input'), { key: 'Escape' });
  expect(screen.queryByTestId('tag-rename-input')).toBeNull();
  await fireEvent.click(screen.getByRole('button', { name: text.rename('work') }));
  await fireEvent.input(screen.getByTestId('tag-rename-input'), { target: { value: ' job ' } });
  await fireEvent.keyDown(screen.getByTestId('tag-rename-input'), { key: 'Enter' });
  expect(await screen.findByText('job')).toBeTruthy();
  expect(calls.of(RENAME)[0].body).toEqual({ from: 'work', to: 'job' });
  expect(changed).toHaveBeenCalledWith({ kind: 'rename', from: 'work', to: 'job', changed: 2 });
});

test('a tag goes away only after the question, and a refusal keeps it', async () => {
  let refused = true;
  const calls = serve({ [STATS]: () => stats, [DELETE]: () => { if (refused) return refuse(500, 'Not now'); stats = stats.slice(1); return { changed: [1, 2, 3] }; } });
  render(TagPanel, { open: true });
  await screen.findByText('work');
  const ask = () => fireEvent.click(screen.getByRole('button', { name: text.drop('work') }));
  await ask();
  expect(screen.getByText(text.dropConfirm('work', 3))).toBeTruthy();
  expect(calls.of(DELETE)).toHaveLength(0);
  await fireEvent.click(screen.getByRole('button', { name: text.dropConfirmAction }));
  expect(await screen.findByText(/Not now/)).toBeTruthy();
  expect(screen.getByText('work')).toBeTruthy();
  refused = false;
  await ask();
  await fireEvent.click(screen.getByRole('button', { name: text.dropConfirmAction }));
  await waitFor(() => expect(screen.queryByText('work')).toBeNull());
});
