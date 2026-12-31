import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import LockPanel from './LockPanel.svelte';
import { locale, uiText } from '../lib/strings.js';
import { getVaultRuntime } from '../lib/vault/runtime.js';

const UUID = '123e4567-e89b-42d3-a456-426614174000';

beforeEach(() => {
  locale.set('en');
  getVaultRuntime().adapter.registerNoteRef({ id: UUID, path: 'notes/Doc.md' });
  globalThis.fetch = vi.fn(async () => ({
    ok: true,
    status: 200,
    async json() { return {}; },
    async text() { return '{}'; },
  }));
});

function mount(props = {}) {
  const changes = [];
  const result = render(LockPanel, {
    props: {
      filePath: 'notes/Doc.md',
      locked: false,
      unlocked: false,
      panelClass: 'panel',
      focusAction: () => {},
      ...props,
    },
    events: {
      changed: () => changes.push(true),
    },
  });
  return { ...result, changes };
}

test('панель показывает форму замка: фраза дважды и кнопка', () => {
  mount();
  expect(screen.getByTestId('property-panel').dataset.panel).toBe('lock');
  expect(screen.getByLabelText(uiText.lock.passphrase)).toBeTruthy();
  expect(screen.getByLabelText(uiText.lock.repeatPassphrase)).toBeTruthy();
  expect(screen.getByRole('button', { name: uiText.lock.lockButton })).toBeTruthy();
});

test('успешный замок пробрасывает changed родителю', async () => {
  const { changes } = mount();
  await fireEvent.input(screen.getByLabelText(uiText.lock.passphrase), { target: { value: 'secret' } });
  await fireEvent.input(screen.getByLabelText(uiText.lock.repeatPassphrase), { target: { value: 'secret' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.lock.lockButton }));
  await waitFor(() => expect(changes).toHaveLength(1));
});

test('фокусное действие применяется к корню панели', () => {
  const focusAction = vi.fn();
  mount({ focusAction });
  expect(focusAction.mock.calls[0][0]).toBe(screen.getByTestId('property-panel'));
});
