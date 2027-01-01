import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import TasksView from './TasksView.svelte';
import { configureVaultRuntime, createCloudRuntime } from '../lib/vault/runtime.js';
import { clearViewCache } from '../lib/cloud/view-cache.js';
import { locale } from '../lib/strings.js';

const origFetch = globalThis.fetch;

beforeEach(() => {
  locale.set('en');
  clearViewCache();
  configureVaultRuntime(createCloudRuntime({
    user: { id: 'u-task', email: 't@test.dev', role: 'owner', verifiedAt: 1 },
    vaultId: 'v-task',
    capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update', 'cloud.session'],
  }));
});

afterEach(() => {
  globalThis.fetch = origFetch;
  clearViewCache();
});

test('TasksView loads tasks, displays recurring badge, filters, and toggles checklist', async () => {
  const toggleCalls = [];
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const s = String(url);
    if (s.includes('/toggle-task')) {
      toggleCalls.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(JSON.stringify({
      items: [
        {
          id: 'n-1',
          title: 'Pay rent',
          name: 'Pay rent',
          path: 'notes/Finance/Pay rent.md',
          due: '2027-01-01',
          dueStatus: 'today',
          repeat: 'monthly',
          todoCompleted: false,
          tasks: [{ lineIndex: 3, text: 'Send transfer', checked: false }],
        },
        {
          id: 'n-2',
          title: 'Done note',
          name: 'Done note',
          path: 'notes/Done note.md',
          due: '2026-12-20',
          dueStatus: 'completed',
          todoCompleted: true,
          tasks: [],
        },
      ],
      counts: { overdue: 0, today: 1, upcoming: 0, openChecklists: 1, completed: 1 },
    }), { status: 200 });
  });

  render(TasksView);
  expect(await screen.findByText('Pay rent')).toBeTruthy();
  expect(screen.getByText('Send transfer')).toBeTruthy();
  expect(screen.getByLabelText('monthly')).toBeTruthy();

  await fireEvent.click(screen.getByRole('button', { name: 'Check task' }));
  await waitFor(() => expect(toggleCalls).toEqual([{ lineIndex: 3, checked: true }]));

  await fireEvent.click(screen.getByRole('tab', { name: /Completed/ }));
  expect(screen.getByText('Done note')).toBeTruthy();
});
