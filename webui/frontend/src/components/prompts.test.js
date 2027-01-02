import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import PromptModal from './PromptModal.svelte';
import UrlPromptModal from './UrlPromptModal.svelte';
import { locale, uiText } from '../lib/strings.js';

beforeEach(() => locale.set('en'));

test('an address is asked for, trimmed, and an empty one is not sent', async () => {
  const submit = vi.fn();
  const cancel = vi.fn();
  render(UrlPromptModal, { props: { title: 'Link', label: 'Address', submitLabel: 'Insert' }, events: { submit: (event) => submit(event.detail), cancel } });
  const field = screen.getByLabelText('Address');
  expect(document.activeElement).toBe(field);
  expect(screen.getByRole('button', { name: 'Insert' }).disabled).toBe(true);
  await fireEvent.submit(field.closest('form'));
  expect(submit).not.toHaveBeenCalled();
  await fireEvent.input(field, { target: { value: ' https://example.com ' } });
  await fireEvent.submit(field.closest('form'));
  expect(submit).toHaveBeenCalledWith('https://example.com');
  await fireEvent.click(screen.getByRole('button', { name: uiText.modal.cancel }));
  expect(cancel).toHaveBeenCalledTimes(1);
});

test('a prompt answers Enter and Escape, and neither while it is busy', async () => {
  const submit = vi.fn();
  const close = vi.fn();
  const view = render(PromptModal, { props: { open: true, title: 'Name', label: 'New name', inputId: 'name', value: 'Plan', busy: true }, events: { submit: (event) => submit(event.detail), close } });
  const field = screen.getByLabelText('New name');
  await fireEvent.keyDown(field, { key: 'Enter' });
  await fireEvent.keyDown(field, { key: 'Escape' });
  expect([submit, close].map((fn) => fn.mock.calls.length)).toEqual([0, 0]);
  await view.rerender({ busy: false });
  await fireEvent.keyDown(field, { key: 'Enter' });
  await fireEvent.keyDown(field, { key: 'Escape' });
  expect(submit.mock.calls).toEqual([['Plan']]);
  expect(close).toHaveBeenCalledTimes(1);
});
