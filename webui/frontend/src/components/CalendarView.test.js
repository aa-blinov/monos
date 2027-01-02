import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { expect, test, vi } from 'vitest';
import CalendarView from './CalendarView.svelte';
import { isoDate } from '../lib/date-format.js';
import { configureVaultRuntime, createCloudRuntime, getVaultRuntime } from '../lib/vault/runtime.js';

test('CalendarView loads Daily notes and tasks into the monthly grid', async () => {
  configureVaultRuntime(createCloudRuntime({
    user: { id: 'u-cal', email: 'c@test.dev', role: 'owner', verifiedAt: 1 },
    vaultId: 'v-cal',
    capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update', 'cloud.session'],
  }));
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes('/api/cloud/tasks')) {
      return new Response(JSON.stringify({ items: [{ id: 't1', title: 'Demo task', path: 'notes/Demo.md', due: isoDate(new Date()), dueStatus: 'today', repeat: 'daily' }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ notes: [], total: 0 }), { status: 200 });
  };
  try {
    render(CalendarView);
    expect(await screen.findByTestId('calendar-open-daily')).toBeTruthy();
    expect(screen.getByText('Demo task')).toBeTruthy();
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('CalendarView creates the daily note through the adapter, which encrypts it, never by a raw POST', async () => {
  configureVaultRuntime(createCloudRuntime({
    user: { id: 'u-cal', email: 'c@test.dev', role: 'owner', verifiedAt: 1 },
    vaultId: 'v-cal',
    capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update', 'cloud.session'],
  }));
  const createNote = vi.spyOn(getVaultRuntime().adapter, 'createNote').mockResolvedValue({ id: 'n1', path: 'notes/Daily/x.md', name: 'x' });
  const origFetch = globalThis.fetch;
  const methods = [];
  globalThis.fetch = async (url, init) => {
    methods.push(init?.method || 'GET');
    return new Response(JSON.stringify({ items: [], notes: [], total: 0 }), { status: 200 });
  };
  try {
    render(CalendarView);
    await fireEvent.click(await screen.findByTestId('calendar-open-daily'));
    await waitFor(() => expect(createNote).toHaveBeenCalledTimes(1));
    expect(createNote.mock.calls[0][0]).toMatchObject({ category: 'Daily', openIfExists: true });
    expect(methods).not.toContain('POST');
  } finally {
    globalThis.fetch = origFetch;
  }
});
