import { fireEvent, render, screen } from '@testing-library/svelte';
import { expect, test, vi } from 'vitest';
import { translations } from '../lib/strings.js';
import { CLOUD_PARITY_CAPABILITIES } from '../lib/vault/contract.js';
import { configureVaultRuntime, createCloudRuntime } from '../lib/vault/runtime.js';
import FirstRunWelcome from './FirstRunWelcome.svelte';

const text = translations.en.app.welcome;

test('Cloud: пустая доска показывает 3 карточки (писать, импорт, примеры) и справку', async () => {
  configureVaultRuntime(createCloudRuntime({
    user: { id: 'user-1' },
    vaultId: 'vault-1',
    capabilities: CLOUD_PARITY_CAPABILITIES,
  }));
  const events = {
    newNote: vi.fn(),
    todayNote: vi.fn(),
    importNotes: vi.fn(),
    seedStarter: vi.fn(),
    openHelp: vi.fn(),
  };
  render(FirstRunWelcome, { props: { terminal: false }, events });
  expect(screen.getByRole('heading', { name: text.title })).toBeTruthy();
  expect(screen.getByText(text.cloudLead)).toBeTruthy();
  expect(screen.getByText(text.cloudWriteText)).toBeTruthy();
  expect(screen.getByTestId('welcome-write')).toBeTruthy();
  expect(screen.getByTestId('welcome-import')).toBeTruthy();
  expect(screen.getByTestId('welcome-starter')).toBeTruthy();

  await fireEvent.click(screen.getByTestId('welcome-write-action'));
  await fireEvent.click(screen.getByTestId('welcome-today-action'));
  await fireEvent.click(screen.getByTestId('welcome-import-action'));
  await fireEvent.click(screen.getByTestId('welcome-starter-action'));
  await fireEvent.click(screen.getByRole('button', { name: text.help }));
  expect(events.newNote).toHaveBeenCalledTimes(1);
  expect(events.todayNote).toHaveBeenCalledTimes(1);
  expect(events.importNotes).toHaveBeenCalledTimes(1);
  expect(events.seedStarter).toHaveBeenCalledTimes(1);
  expect(events.openHelp).toHaveBeenCalledTimes(1);
});

test('Cloud: seedingStarter блокирует кнопку примеров', () => {
  configureVaultRuntime(createCloudRuntime({
    user: { id: 'user-1' },
    vaultId: 'vault-1',
    capabilities: CLOUD_PARITY_CAPABILITIES,
  }));
  render(FirstRunWelcome, { props: { seedingStarter: true } });
  expect(screen.getByTestId('welcome-starter-action').disabled).toBe(true);
});

test('Cloud: без прав search/help/export скрываются соответствующие карточки и подсказки', () => {
  configureVaultRuntime(createCloudRuntime({
    user: { id: 'user-1' },
    vaultId: 'vault-1',
    capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'],
  }));
  render(FirstRunWelcome, { mobile: true, terminal: false });
  expect(screen.getByRole('button', { name: text.writeAction })).toBeTruthy();
  expect(screen.getByTestId('welcome-starter')).toBeTruthy();
  expect(screen.queryByTestId('welcome-import')).toBeNull();
  expect(screen.queryByRole('button', { name: text.help })).toBeNull();
  expect(screen.queryByText(text.tipSearch)).toBeNull();
});
