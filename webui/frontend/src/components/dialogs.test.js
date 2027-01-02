// The small windows and banners that carry no logic of their own: what they show and what they answer.
import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import ContinueWorkModal from './ContinueWorkModal.svelte';
import ErrorBanner from './ErrorBanner.svelte';
import InfoModal from './InfoModal.svelte';
import { locale, uiText } from '../lib/strings.js';

beforeEach(() => locale.set('en'));

test('InfoModal shows what it was given and answers with the button pressed', async () => {
  const primary = vi.fn();
  const secondary = vi.fn();
  const close = vi.fn();
  render(InfoModal, {
    props: { title: 'Exists', hint: 'A hint', message: 'A message', detail: { name: 'Plan', path: 'notes/Work/Plan.md' }, primaryLabel: 'Open', secondaryLabel: 'Later' },
    events: { primary, secondary, close },
  });
  const dialog = screen.getByRole('dialog');
  for (const part of ['Exists', 'A hint', 'A message', 'Plan']) expect(dialog.textContent).toContain(part);
  expect(screen.getByText('Work/Plan.md')).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: 'Open' }));
  await fireEvent.click(screen.getByRole('button', { name: 'Later' }));
  await fireEvent.click(screen.getAllByRole('button', { name: uiText.modal.close }).at(-1));
  expect([primary, secondary, close].map((fn) => fn.mock.calls.length)).toEqual([1, 1, 1]);
});

test('ContinueWorkModal offers six recent notes at most', async () => {
  const onOpenNote = vi.fn();
  const onOpenAll = vi.fn();
  const notes = Array.from({ length: 8 }, (_, i) => ({ path: `notes/N${i}.md`, name: `N${i}` }));
  render(ContinueWorkModal, { open: true, notes, onOpenNote, onOpenAll });
  expect(screen.queryByText('N6')).toBeNull();
  await fireEvent.click(screen.getByText('N5'));
  expect(onOpenNote).toHaveBeenCalledWith(notes[5]);
  await fireEvent.click(screen.getByRole('button', { name: uiText.app.continueWork.all }));
  expect(onOpenAll).toHaveBeenCalledTimes(1);
});

test('ErrorBanner is silent without a message and offers a retry only when there is one', async () => {
  const onRetry = vi.fn();
  const view = render(ErrorBanner, { message: '' });
  expect(screen.queryByRole('alert')).toBeNull();
  await view.rerender({ message: 'Failed' });
  expect(screen.getByRole('alert').textContent).toContain('Failed');
  expect(screen.queryByRole('button')).toBeNull();
  await view.rerender({ retryLabel: 'Again', onRetry });
  await fireEvent.click(screen.getByRole('button', { name: 'Again' }));
  expect(onRetry).toHaveBeenCalledTimes(1);
});
