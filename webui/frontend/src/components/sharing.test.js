import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import CollabPresenceBar from './CollabPresenceBar.svelte';
import FolderShareModal from './FolderShareModal.svelte';
import SharePanel from './SharePanel.svelte';
import { cloudSession } from '../lib/cloud/session.js';
import { locale, uiText } from '../lib/strings.js';
import { refuse, serve } from '../test/serve.js';

// The two doors to sharing, one note and one folder, and the people who came through them.
const text = uiText.cloud.sharing;
const button = (name) => screen.getByRole('button', { name });
const person = (id, targetEmail, permission = 'read', extra = {}) => ({ id, targetEmail, permission, ...extra });
let writeText;

beforeEach(() => {
  locale.set('en');
  cloudSession.set({ status: 'verified', user: { id: 'me', email: 'me@example.com', role: 'owner' } });
  writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
});
afterEach(() => cloudSession.set({ status: 'signed-out', user: null }));

async function add(email) {
  const field = await screen.findByPlaceholderText(text.emailPlaceholder);
  await fireEvent.input(field, { target: { value: email } });
  await fireEvent.submit(field.closest('form'));
}

const NOTE = '/api/cloud/notes/n';
const panel = (events = {}) => render(SharePanel, { props: { noteId: 'n', folderPath: 'Work', focusAction: () => {} }, events });

test('a note: a person is added, given another role and removed', async () => {
  let people = [];
  const calls = serve({
    [`GET ${NOTE}/share`]: { shared: false },
    [`GET ${NOTE}/collaborators`]: () => ({ collaborators: people }),
    [`POST ${NOTE}/collaborators`]: ({ body }) => { people = [person('c', body.email, body.permission)]; return {}; },
    [`PATCH ${NOTE}/collaborators/c`]: {},
    [`DELETE ${NOTE}/collaborators/c`]: {},
  });
  const openFolder = vi.fn();
  panel({ openFolderShare: (event) => openFolder(event.detail) });
  expect(await screen.findByText(text.emptyAccess)).toBeTruthy();
  await add('ann@example.com');
  const role = await screen.findByLabelText('ann@example.com');
  expect(role.value).toBe('comment');
  await waitFor(() => expect(role.disabled).toBe(false));
  await fireEvent.change(role, { target: { value: 'write' } });
  await waitFor(() => expect(calls.of(`PATCH ${NOTE}/collaborators/c`)[0]?.body).toEqual({ permission: 'write' }));
  await waitFor(() => expect(button(text.revoke).disabled).toBe(false));
  await fireEvent.click(button(text.revoke));
  expect(await screen.findByText(text.emptyAccess)).toBeTruthy();
  await fireEvent.click(screen.getByTestId('share-panel-publish-folder'));
  expect(openFolder).toHaveBeenCalledWith({ folderPath: 'Work', tab: 'publish' });
});

test('a note: someone without an account is invited from the refusal', async () => {
  const calls = serve({
    [`GET ${NOTE}/share`]: { shared: false },
    [`GET ${NOTE}/collaborators`]: { collaborators: [] },
    [`POST ${NOTE}/collaborators`]: () => refuse(404, 'No such user', 'user_not_found'),
    'POST /api/cloud/auth/invitations': {},
  });
  panel();
  await add('new@example.com');
  await fireEvent.click(await screen.findByTestId('note-share-invite-fallback'));
  expect(await screen.findByText(text.invited('new@example.com'))).toBeTruthy();
  expect(calls.of('POST /api/cloud/auth/invitations')[0].body).toEqual({ email: 'new@example.com' });
});

test('a note: the public link is made with its terms, copied and revoked', async () => {
  const calls = serve({
    [`GET ${NOTE}/share`]: { shared: false },
    [`GET ${NOTE}/collaborators`]: { collaborators: [] },
    [`POST ${NOTE}/share`]: { shared: true, url: '/p/abc', hasPassword: true },
    [`DELETE ${NOTE}/share`]: { shared: false },
  });
  panel();
  await screen.findByText(text.emptyAccess);
  await fireEvent.click(screen.getByTestId('share-panel-tab-link'));
  await fireEvent.click(await screen.findByTestId('share-link-options-toggle'));
  await fireEvent.input(screen.getByPlaceholderText(text.passwordPlaceholder), { target: { value: 'pw' } });
  await fireEvent.input(screen.getByPlaceholderText(text.daysPlaceholder), { target: { value: '3' } });
  await fireEvent.click(button(text.createLink));
  await fireEvent.click(await screen.findByRole('button', { name: text.copy }));
  expect(calls.of(`POST ${NOTE}/share`)[0].body).toEqual({ password: 'pw', expiresInDays: 3, lang: 'en' });
  expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/p/abc`);
  expect(await screen.findByRole('button', { name: text.copied })).toBeTruthy();
  await fireEvent.click(button(text.revokeLink));
  expect(await screen.findByRole('button', { name: text.createLink })).toBeTruthy();
});

const FOLDERS = '/api/cloud/shares/folders';
const PUBLIC = '/api/cloud/shares/public-folders';

test('a folder: only its own people are listed, and the list follows what is done to it', async () => {
  let outgoing = [person('x', 'else@example.com', 'read', { folderPath: 'Other' })];
  const calls = serve({
    [`GET ${FOLDERS}`]: () => ({ outgoing }),
    [`GET ${PUBLIC}`]: { shares: [] },
    [`POST ${FOLDERS}`]: ({ body }) => { outgoing = [...outgoing, person('s', body.email, body.permission, { folderPath: body.folderPath })]; return {}; },
    [`PATCH ${FOLDERS}/s`]: {},
    [`DELETE ${FOLDERS}/s`]: () => { outgoing = []; return {}; },
  });
  const changed = vi.fn();
  render(FolderShareModal, { props: { folderPath: 'notes/Work/' }, events: { changed } });
  expect(await screen.findByText(text.emptyAccess)).toBeTruthy();
  const email = screen.getByLabelText(text.emailLabel);
  await fireEvent.input(email, { target: { value: 'ann@example.com' } });
  await fireEvent.submit(email.closest('form'));
  const role = await screen.findByLabelText('ann@example.com');
  expect(calls.of(`POST ${FOLDERS}`)[0].body).toEqual({ folderPath: 'Work', email: 'ann@example.com', permission: 'write' });
  await waitFor(() => expect(role.disabled).toBe(false));
  await fireEvent.change(role, { target: { value: 'read' } });
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(button(text.revoke).disabled).toBe(false));
  await fireEvent.click(button(text.revoke));
  expect(await screen.findByText(text.emptyAccess)).toBeTruthy();
});

test('a folder: published as a section and taken down, and a refusal is shown', async () => {
  let shares = [];
  let refused = true;
  const calls = serve({
    [`GET ${FOLDERS}`]: { outgoing: [] },
    [`GET ${PUBLIC}`]: () => ({ shares }),
    [`POST ${PUBLIC}`]: ({ body }) => {
      if (refused) return refuse(409, 'This domain is taken');
      shares = [{ folderPath: body.folderPath, url: '/s/t', customDomain: body.customDomain }];
      return {};
    },
    [`DELETE ${PUBLIC}`]: () => { shares = []; return {}; },
  });
  render(FolderShareModal, { folderPath: 'Work', initialTab: 'publish' });
  await fireEvent.click(await screen.findByTestId('folder-publish-options-toggle'));
  await fireEvent.input(screen.getByTestId('folder-publish-domain'), { target: { value: ' docs.example.com ' } });
  await fireEvent.click(button(text.publishBtn));
  expect(await screen.findByText('This domain is taken')).toBeTruthy();
  refused = false;
  await fireEvent.click(button(text.publishBtn));
  expect((await screen.findByTestId('folder-share-published-card')).textContent).toContain('docs.example.com');
  expect(calls.of(`POST ${PUBLIC}`)[1].body).toMatchObject({ folderPath: 'Work', customDomain: 'docs.example.com', allowCopy: true, lang: 'en' });
  await fireEvent.click(button(text.copy));
  expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/s/t`);
  await fireEvent.click(button(text.unpublishBtn));
  expect(await screen.findByRole('button', { name: text.publishBtn })).toBeTruthy();
  expect(calls.of(`DELETE ${PUBLIC}`)[0].query).toEqual({ path: 'Work' });
});

test('the others in a note are shown, four at most, and a broken connection is said', async () => {
  const peers = ['me', 'a', 'b', 'c', 'd', 'e'].map((id) => ({ id, email: `${id}@example.com`, permission: id === 'a' ? 'read' : 'write' }));
  const view = render(CollabPresenceBar, { peers, status: 'connected' });
  const bar = screen.getByTestId('collab-presence-bar');
  expect(bar.getAttribute('aria-label')).toBe('5 online');
  expect(bar.textContent).toContain('+1');
  expect(screen.getByTitle('a@example.com (read)')).toBeTruthy();
  expect(screen.queryByTestId('collab-status-label')).toBeNull();
  await view.rerender({ peers: [], status: 'disconnected' });
  expect(screen.getByTestId('collab-status-label').textContent).toBe('Offline');
  await view.rerender({ peers: [], status: 'connected' });
  expect(screen.queryByTestId('collab-presence-bar')).toBeNull();
});
