import { fireEvent, render, screen } from '@testing-library/svelte';
import { expect, test, vi } from 'vitest';
import { translations } from '../lib/strings.js';
import { configureVaultRuntime, createCloudRuntime } from '../lib/vault/runtime.js';
import FirstRunWelcome from './FirstRunWelcome.svelte';

const text = translations.en.app.welcome;

test('Cloud: пустая доска предлагает создание заметки и справку при наличии права help', async () => {
  const events = { newNote: vi.fn(), openHelp: vi.fn() };
  render(FirstRunWelcome, { props: { terminal: false }, events });
  expect(screen.getByRole('heading', { name: text.title })).toBeTruthy();
  expect(screen.getByText(text.cloudLead)).toBeTruthy();
  expect(screen.getByText(text.cloudWriteText)).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: text.writeAction }));
  await fireEvent.click(screen.getByRole('button', { name: text.help }));
  expect(events.newNote).toHaveBeenCalledTimes(1);
  expect(events.openHelp).toHaveBeenCalledTimes(1);
});

test('Cloud: без прав search/help подсказки скрываются', () => {
  configureVaultRuntime(createCloudRuntime({
    user: { id: 'user-1' },
    vaultId: 'vault-1',
    capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'],
  }));
  render(FirstRunWelcome, { mobile: true, terminal: false });
  expect(screen.getByRole('button', { name: text.writeAction })).toBeTruthy();
  expect(screen.queryByRole('button', { name: text.help })).toBeNull();
  expect(screen.queryByText(text.tipSearch)).toBeNull();
});
