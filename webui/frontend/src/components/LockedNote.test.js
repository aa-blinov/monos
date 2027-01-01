import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import LockedNote from './LockedNote.svelte';
import { locale, uiText } from '../lib/strings.js';
import { getVaultRuntime } from '../lib/vault/runtime.js';

const UUID = '123e4567-e89b-42d3-a456-426614174000';

beforeEach(() => {
  locale.set('en');
  getVaultRuntime().adapter.registerNoteRef({ id: UUID, path: 'notes/Secret.md' });
});

test('LockedNote unlocks via passphrase and dispatches unlocked', async () => {
  globalThis.fetch = vi.fn(async () => ({
    ok: true,
    status: 200,
    async json() { return { unlocked: true }; },
    async text() { return '{"unlocked":true}'; },
  }));
  const unlocked = vi.fn();
  const onBack = vi.fn();
  render(LockedNote, {
    props: {
      filePath: 'notes/Secret.md',
      fileRef: { id: UUID, path: 'notes/Secret.md' },
      onBack,
    },
    events: { unlocked },
  });

  expect(screen.getByTestId('locked-note')).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: uiText.header.back }));
  expect(onBack).toHaveBeenCalledTimes(1);

  const input = screen.getByLabelText(uiText.lock.passphrase);
  await fireEvent.input(input, { target: { value: 'pass123' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.lock.unlock }));
  await waitFor(() => expect(unlocked).toHaveBeenCalledTimes(1));
});

test('LockedNote shows wrongPassphrase error on 403', async () => {
  globalThis.fetch = vi.fn(async () => ({
    ok: false,
    status: 403,
    async json() { return { code: 'wrong_passphrase', detail: 'Wrong passphrase' }; },
    async text() { return '{"code":"wrong_passphrase"}'; },
  }));
  render(LockedNote, {
    props: { filePath: 'notes/Secret.md', fileRef: { id: UUID, path: 'notes/Secret.md' } },
  });

  await fireEvent.input(screen.getByLabelText(uiText.lock.passphrase), { target: { value: 'bad' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.lock.unlock }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(uiText.lock.wrongPassphrase));
});
