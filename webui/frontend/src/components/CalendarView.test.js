import { render, screen } from '@testing-library/svelte';
import { expect, test } from 'vitest';
import CalendarView from './CalendarView.svelte';
import { configureVaultRuntime, createCloudRuntime } from '../lib/vault/runtime.js';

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
      return new Response(JSON.stringify({ items: [{ id: 't1', title: 'Demo task', path: 'notes/Demo.md', due: '2027-01-01', dueStatus: 'today', repeat: 'daily' }] }), { status: 200 });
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
