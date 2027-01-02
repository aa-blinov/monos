import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import CreateNoteModal from './CreateNoteModal.svelte';
import { ApiError } from '../lib/api/client.js';
import { locale, uiText } from '../lib/strings.js';
import { configureVaultRuntime, createCloudRuntime } from '../lib/vault/runtime.js';

const createNoteRequest = vi.fn();

vi.mock('../lib/sidebar-api.js', () => ({
  createNoteRequest: (...args) => createNoteRequest(...args),
}));

beforeEach(() => {
  locale.set('en');
  createNoteRequest.mockReset();
});

test('занятое имя не перезаписывает заметку: причина показана, текст остаётся в поле', async () => {
  createNoteRequest.mockRejectedValue(new ApiError(409, { detail: 'taken' }, 'taken'));
  const onCreated = vi.fn();
  render(CreateNoteModal, { open: true, onCreated });

  const input = screen.getByLabelText(uiText.sidebar.modals.title);
  await fireEvent.input(input, { target: { value: 'Plan' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.sidebar.modals.create }));

  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(uiText.sidebar.errors.duplicateNote));
  expect(onCreated).not.toHaveBeenCalled();
  expect(input.value).toBe('Plan');

  // The refusal is not a dead end: the note that has the name opens, or this one takes a number.
  const existing = { id: 'n', path: 'notes/Plan.md', name: 'Plan' };
  createNoteRequest.mockResolvedValue(existing);
  await fireEvent.click(screen.getByRole('button', { name: uiText.sidebar.modals.openExisting }));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(existing, 'Plan'));
  expect(createNoteRequest).toHaveBeenLastCalledWith({ title: 'Plan', category: '', tags: [], content: '', openIfExists: true });
});

test('a taken name offers the first free number', async () => {
  const onCreated = vi.fn();
  createNoteRequest.mockImplementation(async ({ title }) => {
    if (title !== 'Plan 3') throw new ApiError(409, { detail: 'taken' }, 'taken');
    return { id: 'n3', path: 'notes/Plan 3.md' };
  });
  render(CreateNoteModal, { open: true, onCreated });
  await fireEvent.input(screen.getByLabelText(uiText.sidebar.modals.title), { target: { value: 'Plan' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.sidebar.modals.create }));
  await fireEvent.click(await screen.findByRole('button', { name: uiText.sidebar.modals.createNumbered('Plan 2') }));
  await waitFor(() => expect(onCreated.mock.calls[0]?.[1]).toBe('Plan 3'));
});

test('Cloud: шаблон скрыт без права templates, создание отдаёт ref с UUID-идентичностью', async () => {
  configureVaultRuntime(createCloudRuntime({
    user: { id: 'user-1' },
    vaultId: 'vault-1',
    capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'],
  }));
  const UUID = '123e4567-e89b-42d3-a456-426614174000';
  createNoteRequest.mockResolvedValue({
    id: UUID,
    path: 'notes/Idea.md',
    portablePath: 'Idea.md',
    name: 'Idea',
    isDir: false,
  });
  const onCreated = vi.fn();
  render(CreateNoteModal, { open: true, onCreated });

  expect(screen.queryByText(uiText.sidebar.modals.fromTemplate)).toBeNull();

  await fireEvent.input(screen.getByLabelText(uiText.sidebar.modals.title), { target: { value: 'Idea' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.sidebar.modals.create }));

  await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
  expect(createNoteRequest).toHaveBeenCalledWith({ title: 'Idea', category: '', tags: [], content: '' });
  const [created] = onCreated.mock.calls[0];
  expect(created.id).toBe(UUID);
  expect(created.portablePath).toBe('Idea.md');
  expect(screen.queryByTestId('restore-trashed-note')).toBeNull();
});
