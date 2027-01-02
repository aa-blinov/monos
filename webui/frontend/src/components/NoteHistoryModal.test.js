import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import NoteHistoryModal from './NoteHistoryModal.svelte';
import { locale, uiText } from '../lib/strings.js';
import { configureVaultRuntime, createCloudRuntime } from '../lib/vault/runtime.js';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const text = uiText.history;
const realFetch = globalThis.fetch;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const revisions = [
  { sha: 'bbbbbbbb2222', date: new Date().toISOString(), message: 'edited', author: 'Cloud' },
  { sha: 'aaaaaaaa1111', date: new Date(2026, 2, 3, 10).toISOString(), message: 'created', author: 'Cloud' },
];

// Answers by "METHOD tail", where the tail is what follows /history.
function serve(answers) {
  const calls = [];
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const key = `${init.method || 'GET'} ${String(url).split('/history')[1]}`;
    calls.push(key);
    return answers[key]();
  });
  return calls;
}

const open = (props = {}) => render(NoteHistoryModal, { props: { notePath: 'notes/A.md', noteRef: { id: ID, path: 'notes/A.md' }, ...props } });

beforeEach(() => {
  locale.set('en');
  configureVaultRuntime(createCloudRuntime({ user: { id: 'u1' }, vaultId: 'v1', capabilities: ['notes.read', 'history'] }));
});

afterEach(() => {
  configureVaultRuntime(null);
  globalThis.fetch = realFetch;
});

test('versions stand under their days, a picked one shows its difference and can be restored', async () => {
  const calls = serve({
    'GET ': () => json({ revisions }),
    'GET /aaaaaaaa1111': () => json({ content: 'old', diff: '--- a\n+++ b\n@@ -1 +1 @@\n-new\n+old\n same', changed: true }),
    'POST /aaaaaaaa1111/restore': () => json({ message: 'Restored' }),
  });
  const onRestored = vi.fn();
  open({ onRestored });

  const rows = await screen.findAllByTestId('history-revision');
  expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining(text.messages.edited), expect.stringContaining(text.messages.created)]);
  expect(screen.getAllByTestId('history-day')[0].textContent).toBe(text.today);
  expect(screen.getByText(text.pickRevision)).toBeTruthy();

  await fireEvent.click(rows[1]);
  expect((await screen.findByText('-new')).className).toContain('--red-text');
  await fireEvent.click(screen.getByRole('button', { name: text.restore }));
  await waitFor(() => expect(onRestored).toHaveBeenCalledTimes(1));
  expect(calls).toEqual(['GET ', 'GET /aaaaaaaa1111', 'POST /aaaaaaaa1111/restore', 'GET ']);
});

test('the version the note already has cannot be restored', async () => {
  serve({
    'GET ': () => json({ revisions }),
    'GET /bbbbbbbb2222': () => json({ content: 'same', changed: false }),
  });
  open();
  await fireEvent.click((await screen.findAllByTestId('history-revision'))[0]);
  expect(await screen.findByText(text.unchanged)).toBeTruthy();
  expect(screen.getByRole('button', { name: text.restore }).disabled).toBe(true);
});

test('no versions and a refused request both say so', async () => {
  serve({ 'GET ': () => json({ revisions: [] }) });
  const empty = open();
  expect(await screen.findByText(text.empty)).toBeTruthy();
  empty.unmount();

  serve({ 'GET ': () => json({ detail: 'History is unavailable', code: 'x' }, 500) });
  open();
  expect((await screen.findByRole('alert')).textContent).toBeTruthy();
});
