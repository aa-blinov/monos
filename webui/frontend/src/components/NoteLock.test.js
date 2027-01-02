import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import NoteLock from './NoteLock.svelte';
import { FLUSH_OPEN_NOTE_EVENT } from '../lib/note-refresh.js';
import { locale, uiText } from '../lib/strings.js';
import { refuse, serve } from '../test/serve.js';

const text = uiText.lock;
const ID = '123e4567-e89b-42d3-a456-426614174000';
const at = (action) => `POST /api/cloud/notes/${ID}/${action}`;
const press = (name) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label, value) => fireEvent.input(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  locale.set('en');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

test('a note is locked only with the same passphrase twice', async () => {
  const calls = serve({ [at('lock')]: {} });
  const changed = vi.fn();
  render(NoteLock, { props: { filePath: { id: ID } }, events: { changed } });
  await press(text.lockButton);
  expect(screen.getByRole('alert').textContent).toBe(text.passphraseRequired);
  await type(text.passphrase, 'secret');
  await type(text.repeatPassphrase, 'secert');
  await press(text.lockButton);
  expect(screen.getByRole('alert').textContent).toBe(text.passphraseMismatch);
  expect(calls).toHaveLength(0);
  await type(text.repeatPassphrase, 'secret');
  await press(text.lockButton);
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(calls.of(at('lock'))[0].body).toEqual({ passphrase: 'secret' });
  await waitFor(() => expect(screen.getByLabelText(text.passphrase).value).toBe(''));
});

test('an open locked note is closed again, or its lock is removed, and a wrong passphrase is named', async () => {
  let wrong = true;
  const calls = serve({ [at('relock')]: {}, [at('unprotect')]: () => (wrong ? refuse(403, 'no') : {}) });
  const changed = vi.fn();
  render(NoteLock, { props: { filePath: { id: ID }, locked: true, unlocked: true }, events: { changed } });
  await press(text.relock);
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  await press(text.removeLock);
  expect(screen.getByRole('alert').textContent).toBe(text.passphraseRequired);
  await type(text.passphrase, 'guess');
  await press(text.removeLock);
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(text.wrongPassphrase));
  wrong = false;
  await press(text.removeLock);
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
  expect(calls.of(at('unprotect'))).toHaveLength(2);
});

test('typing that could not be saved stops the lock: it would be sealed out of the note', async () => {
  const calls = serve({ [at('relock')]: {} });
  const refuseFlush = (event) => event.detail.pending.push(false);
  window.addEventListener(FLUSH_OPEN_NOTE_EVENT, refuseFlush);
  render(NoteLock, { filePath: { id: ID }, locked: true, unlocked: true });
  await press(text.relock);
  await waitFor(() => expect(screen.getByRole('button', { name: text.relock }).disabled).toBe(false));
  window.removeEventListener(FLUSH_OPEN_NOTE_EVENT, refuseFlush);
  expect(calls).toHaveLength(0);
});
