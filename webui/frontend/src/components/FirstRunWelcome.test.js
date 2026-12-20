import { fireEvent, render, screen } from '@testing-library/svelte';
import { expect, test, vi } from 'vitest';
import { translations } from '../lib/strings.js';
import { configureVaultRuntime, createCloudRuntime } from '../lib/vault/runtime.js';
import FirstRunWelcome from './FirstRunWelcome.svelte';

const text = translations.en.app.welcome;

test('первый запуск: три пути, и каждый ведёт туда, где это делается', async () => {
  const { component } = render(FirstRunWelcome, { terminal: true });
  const events = {};
  for (const name of ['newNote', 'chooseFolder', 'importArchive', 'connectSync', 'openHelp']) {
    events[name] = vi.fn();
    component.$on(name, events[name]);
  }
  expect(screen.getByRole('heading', { name: text.title })).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: text.writeAction }));
  await fireEvent.click(screen.getByRole('button', { name: text.folderAction }));
  await fireEvent.click(screen.getByRole('button', { name: text.importAction }));
  await fireEvent.click(screen.getByRole('button', { name: text.syncAction }));
  await fireEvent.click(screen.getByRole('button', { name: text.help }));
  for (const fn of Object.values(events)) expect(fn).toHaveBeenCalledTimes(1);
  expect(screen.getByText(text.tipAgent)).toBeTruthy();
});

test('телефон, открывший заметки компьютера: только «начать писать», без папки, GitHub и терминала', () => {
  render(FirstRunWelcome, { thisComputer: false, mobile: true });
  expect(screen.getByRole('button', { name: text.writeAction })).toBeTruthy();
  expect(screen.queryByRole('button', { name: text.folderAction })).toBeNull();
  expect(screen.queryByRole('button', { name: text.syncAction })).toBeNull();
  expect(screen.queryByText(text.tipAgent)).toBeNull();
});

test('Cloud: пустая доска предлагает только создание заметки и никогда Local-фолбэк', () => {
  configureVaultRuntime(createCloudRuntime({
    user: { id: 'user-1' },
    vaultId: 'vault-1',
    capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'],
  }));

  render(FirstRunWelcome, { thisComputer: true, terminal: false });

  expect(screen.getByRole('button', { name: text.writeAction })).toBeTruthy();
  expect(screen.getByText(text.cloudLead)).toBeTruthy(), 'the Cloud lead names the vault, not the disk';
  expect(screen.queryByText(text.lead)).toBeNull(), 'the Local lead (files on this computer, GitHub) is not shown';
  expect(screen.getByText(text.cloudWriteText)).toBeTruthy();
  expect(screen.queryByRole('button', { name: text.folderAction })).toBeNull();
  expect(screen.queryByRole('button', { name: text.importAction })).toBeNull();
  expect(screen.queryByRole('button', { name: text.syncAction })).toBeNull();
  expect(screen.queryByRole('button', { name: text.help })).toBeNull(), 'no help screen in the Cloud capability set';
  expect(screen.queryByText(text.tipSearch)).toBeNull(), 'no search tip without the search capability';
});
