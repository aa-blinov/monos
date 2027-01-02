import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, test } from 'vitest';
import InboxView from './InboxView.svelte';
import { clearCloudNotifications } from '../lib/cloud/notifications.js';
import { locale } from '../lib/strings.js';
import { refuse, serve } from '../test/serve.js';

const LIST = 'GET /api/cloud/notifications';
const notice = (id, extra) => ({ id, kind: 'mention', actorEmail: 'ann@example.com', noteTitle: 'Plan', createdAt: '2026-12-01T10:00:00Z', readAt: null, ...extra });

beforeEach(() => { locale.set('en'); clearCloudNotifications(); });
afterEach(() => clearCloudNotifications());

const rows = () => screen.queryAllByTestId('inbox-item');

test('every kind of notification says who did what, and a shared thing says the permission in words', async () => {
  serve({ [LIST]: { unreadCount: 5, notifications: [
    notice('1', { excerpt: 'look here' }),
    notice('2', { kind: 'comment_reply', noteTitle: '' }),
    notice('3', { kind: 'folder_shared', folderPath: 'Work', excerpt: 'write' }),
    notice('4', { kind: 'note_shared', excerpt: 'comment' }),
    notice('5', { kind: 'folder_shared', folderPath: 'Old', excerpt: 'read', actorEmail: '' }),
  ] } });
  render(InboxView);
  await waitFor(() => expect(rows()).toHaveLength(5));
  const text = rows().map((row) => row.textContent);
  expect(text[0]).toContain('ann@example.com mentioned you in "Plan"');
  expect(text[0]).toContain('look here');
  expect(text[1]).toContain('ann@example.com commented');
  expect(text[1]).not.toContain('""');
  expect(text[2]).toContain('shared section "Work"');
  expect(text[2]).toContain('Can edit');
  expect(text[3]).toContain('Can comment');
  expect(text[4]).toContain('Someone shared section "Old"');
  expect(text[4]).toContain('Read only');
});

test('a click reads the notification and opens the place it names, comments included', async () => {
  const cases = [
    [{ noteShareId: 'ns' }, '/shared/note/ns?comments=1'],
    [{ shareId: 's', noteId: 'n' }, '/shared/s/n?comments=1'],
    [{ kind: 'folder_shared', shareId: 's' }, '/shared/s'],
    [{ noteId: 'n' }, '/notes/n?comments=1'],
    [{}, '/shared'],
  ];
  for (const [extra, url] of cases) {
    clearCloudNotifications();
    const calls = serve({ [LIST]: { unreadCount: 1, notifications: [notice('1', extra)] }, 'POST /api/cloud/notifications/1/read': { unreadCount: 0 } });
    const view = render(InboxView);
    await waitFor(() => expect(rows()).toHaveLength(1));
    await fireEvent.click(rows()[0].querySelector('button'));
    await waitFor(() => expect(window.location.pathname + window.location.search).toBe(url));
    expect(calls.of('POST /api/cloud/notifications/1/read')).toHaveLength(1);
    view.unmount();
  }
});

test('one and then all are marked read, and the unread tab empties', async () => {
  const calls = serve({
    [LIST]: { unreadCount: 2, notifications: [notice('1'), notice('2')] },
    'POST /api/cloud/notifications/1/read': { unreadCount: 1 },
    'POST /api/cloud/notifications/read-all': {},
  });
  render(InboxView);
  await waitFor(() => expect(rows()).toHaveLength(2));
  await fireEvent.click(screen.getAllByRole('button', { name: 'Mark as read' })[0]);
  await waitFor(() => expect(rows()).toHaveLength(1));
  await fireEvent.click(screen.getByTestId('inbox-mark-all-read'));
  expect((await screen.findByTestId('inbox-empty')).textContent).toContain('No unread notifications');
  expect(calls.of('POST /api/cloud/notifications/read-all')).toHaveLength(1);
  await fireEvent.click(screen.getByTestId('inbox-tab-all'));
  await waitFor(() => expect(rows().map((row) => row.dataset.unread)).toEqual(['false', 'false']));
});

test('a refusal is shown and the retry brings the list', async () => {
  let down = true;
  serve({ [LIST]: () => (down ? refuse(500, 'Inbox is down') : { unreadCount: 0, notifications: [notice('1', { readAt: 1 })] }) });
  render(InboxView);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('Inbox is down');
  down = false;
  await fireEvent.click(alert.querySelector('button'));
  // Nothing unread: the full list opens instead of an empty tab.
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(screen.queryByRole('alert')).toBeNull();
});
