import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import SharedFoldersView from './SharedFoldersView.svelte';
import { clearViewCache } from '../lib/cloud/view-cache.js';
import { cloudSession } from '../lib/cloud/session.js';
import { locale, uiText } from '../lib/strings.js';
import { refuse, serve } from '../test/serve.js';

// The note itself is the editor's and the socket's business; here they are a page that says what it was given.
const collab = vi.hoisted(() => ({ options: null, session: null }));
vi.mock('./RichEditor.svelte', async () => ({ default: (await import('./__mocks__/RichEditorStub.svelte')).default }));
vi.mock('../lib/cloud/collab.js', () => ({
  createCollabSession: (options) => {
    collab.options = options;
    collab.session = { roomKey: 'r', markSeeded: vi.fn(), sendTitle: vi.fn(), flushCheckpoint: vi.fn(), destroy: vi.fn() };
    return collab.session;
  },
}));

const text = uiText.cloud.sharing;
const FOLDERS = '/api/cloud/shares/folders';
const NOTES = '/api/cloud/shares/notes';
const PUBLIC = '/api/cloud/shares/public-folders';
let server;

const answers = (extra = {}) => ({
  [`GET ${FOLDERS}`]: () => ({ outgoing: server.outgoing, incoming: server.incoming }),
  [`GET ${NOTES}`]: () => ({ outgoing: server.outgoingNotes, incoming: server.incomingNotes }),
  [`GET ${PUBLIC}`]: () => ({ shares: server.published }),
  'GET /api/cloud/directories': ['notes', 'notes/Work', 'notes/Home'],
  ...extra,
});
const path = () => window.location.pathname;
const settled = () => waitFor(() => expect(screen.getByLabelText(text.emailLabel)).toBeTruthy());

beforeEach(() => {
  locale.set('en');
  clearViewCache();
  cloudSession.set({ status: 'verified', user: { id: 'u', email: 'me@example.com', role: 'owner' } });
  server = { outgoing: [], incoming: [], outgoingNotes: [], incomingNotes: [], published: [] };
});
afterEach(() => { clearViewCache(); cloudSession.set({ status: 'signed-out', user: null }); });

test('a folder is shared with a person, and the list shows it', async () => {
  const calls = serve(answers({ [`POST ${FOLDERS}`]: ({ body }) => { server.outgoing = [{ id: 's1', folderPath: body.folderPath, targetEmail: body.email, permission: body.permission }]; return {}; } }));
  const changed = vi.fn();
  render(SharedFoldersView, { props: { showCloudAccount: false }, events: { sharesChanged: changed } });
  expect(await screen.findByTestId('shared-empty')).toBeTruthy();
  const email = screen.getByLabelText(text.emailLabel);
  await fireEvent.input(email, { target: { value: ' ann@example.com ' } });
  await fireEvent.submit(email.closest('form'));
  expect(await screen.findByText('(ann@example.com)')).toBeTruthy();
  expect(calls.of(`POST ${FOLDERS}`)[0].body).toEqual({ folderPath: 'Work', email: 'ann@example.com', permission: 'write' });
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(screen.getByLabelText(text.emailLabel).value).toBe('');
});

test('a person without an account can be invited by the owner right there', async () => {
  const calls = serve(answers({ [`POST ${FOLDERS}`]: () => refuse(404, 'No such user', 'user_not_found'), 'POST /api/cloud/invites': {} }));
  render(SharedFoldersView, { showCloudAccount: false });
  await settled();
  const email = screen.getByLabelText(text.emailLabel);
  await fireEvent.input(email, { target: { value: 'new@example.com' } });
  await fireEvent.submit(email.closest('form'));
  expect((await screen.findByRole('alert')).textContent).toContain(uiText.cloud.errors.user_not_found);
  await fireEvent.click(screen.getByTestId('shared-invite-fallback'));
  await waitFor(() => expect(calls.some((call) => call.body?.email === 'new@example.com' && call.key !== `POST ${FOLDERS}`)).toBe(true));
});

test('roles change and shares end, for folders and for single notes', async () => {
  server.outgoing = [{ id: 's1', folderPath: 'Work', targetEmail: 'ann@example.com', permission: 'read' }];
  server.outgoingNotes = [{ id: 'n1', noteId: 'note', noteTitle: 'Plan', targetEmail: 'bob@example.com', permission: 'read' }];
  server.incoming = [{ id: 's2', folderPath: 'Theirs', ownerEmail: 'eve@example.com', permission: 'comment' }];
  server.incomingNotes = [{ id: 'n2', noteTitle: 'Memo', ownerEmail: 'eve@example.com', permission: 'write' }];
  const calls = serve(answers({
    [`PATCH ${FOLDERS}/s1`]: {}, 'PATCH /api/cloud/notes/note/collaborators/n1': {},
    [`DELETE ${FOLDERS}/s1`]: () => { server.outgoing = []; return {}; }, [`DELETE ${NOTES}/n1`]: () => { server.outgoingNotes = []; return {}; },
    [`DELETE ${FOLDERS}/s2`]: () => { server.incoming = []; return {}; }, [`DELETE ${NOTES}/n2`]: () => { server.incomingNotes = []; return {}; },
  }));
  render(SharedFoldersView, { showCloudAccount: false });
  expect((await screen.findByText('Theirs')).parentElement.textContent).toContain(text.commentOnly);
  await fireEvent.change(screen.getByLabelText('ann@example.com'), { target: { value: 'comment' } });
  await fireEvent.change(screen.getByLabelText('bob@example.com'), { target: { value: 'write' } });
  await waitFor(() => expect(calls.of('PATCH /api/cloud/notes/note/collaborators/n1')[0]?.body).toEqual({ permission: 'write' }));
  expect(calls.of(`PATCH ${FOLDERS}/s1`)[0].body).toEqual({ permission: 'comment' });
  for (const name of [text.leave, text.revokeShort]) {
    for (let left = 2; left > 0; left -= 1) {
      await fireEvent.click(screen.getAllByRole('button', { name })[0]);
      await waitFor(() => expect(screen.queryAllByRole('button', { name })).toHaveLength(left - 1));
    }
  }
  expect(screen.getByTestId('shared-empty')).toBeTruthy();
});

test('a section is published with its terms, copied and taken down', async () => {
  const calls = serve(answers({
    [`POST ${PUBLIC}`]: ({ body }) => { server.published = [{ token: 't', title: body.title, folderPath: body.folderPath, url: '/s/t', hasPassword: true }]; return {}; },
    [`DELETE ${PUBLIC}`]: () => { server.published = []; return {}; },
  }));
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  render(SharedFoldersView, { showCloudAccount: false });
  await settled();
  await fireEvent.click(screen.getByTestId('tab-publish-sections'));
  const form = screen.getByTestId('publish-section-form');
  const type = (placeholder, value) => fireEvent.input(within(form).getByPlaceholderText(placeholder), { target: { value } });
  await type(text.publishTitle, ' Docs ');
  await type(text.passwordPlaceholder, 'secret');
  await type(text.daysPlaceholder, '7');
  await fireEvent.submit(form);
  await fireEvent.click(await screen.findByRole('button', { name: text.copy }));
  expect(calls.of(`POST ${PUBLIC}`)[0].body).toEqual({ folderPath: 'Work', title: 'Docs', password: 'secret', expiresInDays: 7, allowCopy: true, lang: 'en', customDomain: null });
  expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/s/t`);
  await fireEvent.click(screen.getByRole('button', { name: text.revokeShort }));
  expect(await screen.findByText(text.emptyPub)).toBeTruthy();
  expect(calls.of(`DELETE ${PUBLIC}`)[0].query).toEqual({ path: 'Work' });
});

test('lists that failed to load offer a retry', async () => {
  let down = true;
  serve(answers({ [`GET ${FOLDERS}`]: () => (down ? refuse(500, 'Sharing is down') : { outgoing: [], incoming: [] }) }));
  render(SharedFoldersView, { showCloudAccount: false });
  expect((await screen.findByRole('alert')).textContent).toContain('Sharing is down');
  down = false;
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.retry }));
  expect(await screen.findByTestId('shared-empty')).toBeTruthy();
});

const share = (permission) => ({ id: 's', folderPath: 'Theirs', ownerEmail: 'eve@example.com', permission });
const NOTE = { id: 'n', path: 'Theirs/Memo.md', name: 'Memo', content: 'the memo', version: 'v1' };

test('a folder shared for reading shows its notes and no way to add one; for writing a note is made in it', async () => {
  let permission = 'read';
  let notes = [{ id: 'n', name: 'Memo', excerpt: 'first line' }];
  const calls = serve(answers({
    'GET /api/cloud/shared/s/notes': () => ({ share: share(permission), notes }),
    'POST /api/cloud/shared/s/notes': ({ body }) => { notes = [...notes, { id: 'n2', name: body.title }]; return { note: { id: 'n2' } }; },
  }));
  const reading = render(SharedFoldersView, { routePath: '/shared/s', showCloudAccount: false });
  await fireEvent.click(await screen.findByText('Memo'));
  expect(path()).toBe('/shared/s/n');
  expect(screen.queryByPlaceholderText(text.newNotePlaceholder)).toBeNull();
  reading.unmount();

  permission = 'write';
  render(SharedFoldersView, { routePath: '/shared/s', showCloudAccount: false });
  const title = await screen.findByPlaceholderText(text.newNotePlaceholder);
  await fireEvent.input(title, { target: { value: 'Agenda' } });
  await fireEvent.submit(title.closest('form'));
  await waitFor(() => expect(path()).toBe('/shared/s/n2'));
  expect(calls.of('POST /api/cloud/shared/s/notes')).toHaveLength(1);
});

test('a note opens with a live session: the title goes over it, its link is copied, back returns to the folder', async () => {
  serve(answers({
    'GET /api/cloud/shared/s/notes': { share: share('write'), notes: [{ id: 'n', name: 'Memo' }] },
    'GET /api/cloud/shared/s/notes/n': { note: NOTE },
  }));
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  render(SharedFoldersView, { routePath: '/shared/s/n', showCloudAccount: false });
  const title = () => screen.getByTestId('shared-note-title');
  await waitFor(() => expect(title().value).toBe('Memo'));
  expect(collab.options).toMatchObject({ shareId: 's', noteId: 'n' });
  await fireEvent.input(title(), { target: { value: 'Minutes' } });
  await fireEvent.blur(title());
  expect(collab.session.sendTitle).toHaveBeenCalledWith('Minutes');
  collab.options.onTitleChange({ title: 'Renamed elsewhere', version: 'v2' });
  await waitFor(() => expect(title().value).toBe('Renamed elsewhere'));
  await fireEvent.click(screen.getByTestId('shared-copy-link'));
  expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/shared/s/n`);
  await fireEvent.keyDown(window, { key: 's', ctrlKey: true });
  expect(collab.session.flushCheckpoint).toHaveBeenCalledTimes(1);
  await fireEvent.click(screen.getByRole('button', { name: text.back }));
  expect(path()).toBe('/shared/s');
});

test('a single note shared for reading has a title nobody can type in', async () => {
  serve(answers({ 'GET /api/cloud/shared-notes/ns': { share: { id: 'ns', noteTitle: 'Memo', ownerEmail: 'eve@example.com', permission: 'read' }, note: NOTE } }));
  render(SharedFoldersView, { routePath: '/shared/note/ns', showCloudAccount: false });
  const title = await screen.findByTestId('shared-note-title');
  expect(title.tagName).toBe('H2');
  expect(screen.queryByTestId('shared-format-toolbar-toggle')).toBeNull();
});

test('a note that is no longer shared says why', async () => {
  serve(answers({ 'GET /api/cloud/shared-notes/gone': () => refuse(404, 'This note is not shared with you') }));
  render(SharedFoldersView, { routePath: '/shared/note/gone', showCloudAccount: false });
  expect((await screen.findByRole('alert')).textContent).toContain('This note is not shared with you');
});
