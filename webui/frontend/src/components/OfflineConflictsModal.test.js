import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import OfflineConflictsModal from './OfflineConflictsModal.svelte';
import { locale, uiText } from '../lib/strings.js';
import { clearCloudOfflineCache, enqueueOfflineWrite, flushOfflineWrites, listOfflineConflicts } from '../lib/cloud/offline.js';
import { configureVaultRuntime, createCloudRuntime } from '../lib/vault/runtime.js';

const USER_ID = 'u-conflict';
const NOTE_ID = '123e4567-e89b-42d3-a456-426614174099';

beforeEach(async () => {
  locale.set('en');
  await clearCloudOfflineCache();
  await enqueueOfflineWrite(USER_ID, {
    noteId: NOTE_ID,
    content: '---\ntitle: Conflict Note\n---\n\nOffline draft text',
    baseVersion: 'v1',
    path: 'Work/Conflict Note.md',
    title: 'Conflict Note',
  });
  await flushOfflineWrites(USER_ID, async () => {
    throw Object.assign(new Error('conflict'), { status: 409, body: { code: 'note_changed' } });
  });
});

test('OfflineConflictsModal lists conflicts and saves draft as a new copy', async () => {
  const createNoteAt = vi.fn(async ({ portablePath }) => ({
    id: '223e4567-e89b-42d3-a456-426614174099',
    path: `notes/${portablePath}`,
    portablePath,
    name: 'Conflict Note (copy)',
    version: 'v2',
  }));
  configureVaultRuntime({
    ...createCloudRuntime({ user: { id: USER_ID }, vaultId: 'v1', capabilities: ['notes.create', 'notes.read', 'notes.list'] }),
    adapter: { createNoteAt },
  });
  const resolved = vi.fn();
  render(OfflineConflictsModal, {
    props: { open: true, userId: USER_ID },
    events: { resolved },
  });

  await waitFor(() => expect(screen.getByText('Conflict Note')).toBeTruthy());
  expect(screen.getByText(/Offline draft text/)).toBeTruthy();

  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.offline.saveAsCopy }));
  await waitFor(() => expect(createNoteAt).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(resolved).toHaveBeenCalledTimes(1));
  expect((await listOfflineConflicts(USER_ID)).length).toBe(0);
});

test('OfflineConflictsModal discards a conflict cleanly', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: USER_ID }, vaultId: 'v1', capabilities: ['notes.create', 'notes.read', 'notes.list'] }));
  const resolved = vi.fn();
  render(OfflineConflictsModal, {
    props: { open: true, userId: USER_ID },
    events: { resolved },
  });

  await waitFor(() => expect(screen.getByText('Conflict Note')).toBeTruthy());
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.offline.discardDraft }));
  await waitFor(() => expect(resolved).toHaveBeenCalledTimes(1));
  expect((await listOfflineConflicts(USER_ID)).length).toBe(0);
});

test('OfflineConflictsModal retries on note_exists and dispatches openOriginal', async () => {
  let attempt = 0;
  const createNoteAt = vi.fn(async ({ portablePath }) => {
    attempt += 1;
    if (attempt === 1) throw Object.assign(new Error('exists'), { status: 409, body: { code: 'note_exists' } });
    return { id: '323e4567-e89b-42d3-a456-426614174099', path: `notes/${portablePath}`, portablePath, version: 'v2' };
  });
  configureVaultRuntime({
    ...createCloudRuntime({ user: { id: USER_ID }, vaultId: 'v1', capabilities: ['notes.create', 'notes.read', 'notes.list'] }),
    adapter: { createNoteAt },
  });
  const openNote = vi.fn();
  render(OfflineConflictsModal, { props: { open: true, userId: USER_ID }, events: { openNote } });
  await waitFor(() => expect(screen.getByText('Conflict Note')).toBeTruthy());
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.offline.openOriginal }));
  expect(openNote).toHaveBeenCalledWith(expect.objectContaining({ detail: { noteId: NOTE_ID } }));
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.offline.saveAsCopy }));
  await waitFor(() => expect(createNoteAt).toHaveBeenCalledTimes(2));
});
