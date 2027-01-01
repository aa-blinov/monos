import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import CommentsPanel from './CommentsPanel.svelte';
import { locale } from '../lib/strings.js';
import { clearViewCache } from '../lib/cloud/view-cache.js';

const NOTE_ID = '123e4567-e89b-42d3-a456-426614174011';

function jsonRes(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; },
    async text() { return JSON.stringify(body); },
  };
}

beforeEach(() => {
  locale.set('en');
  clearViewCache();
});

test('CommentsPanel loads comments, filters open/resolved tabs, and posts a new comment', async () => {
  const comments = [
    {
      id: 'c1',
      parentId: null,
      authorId: 'u1',
      authorEmail: 'alice@example.com',
      body: 'Open note feedback',
      quote: 'Important paragraph',
      createdAt: '2026-12-01T10:00:00.000Z',
      resolvedAt: null,
    },
    {
      id: 'c2',
      parentId: null,
      authorId: 'u2',
      authorEmail: 'bob@example.com',
      body: 'Already handled',
      quote: '',
      createdAt: '2026-12-01T09:00:00.000Z',
      resolvedAt: '2026-12-01T11:00:00.000Z',
    },
  ];
  const calls = [];
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', body: init.body });
    if ((init.method || 'GET') === 'POST') {
      comments.push({
        id: 'c3',
        parentId: null,
        authorId: 'u1',
        authorEmail: 'alice@example.com',
        body: 'Fresh comment',
        quote: '',
        createdAt: '2026-12-01T12:00:00.000Z',
        resolvedAt: null,
      });
      return jsonRes({ comment: comments[comments.length - 1] }, 201);
    }
    return jsonRes({
      comments: [...comments],
      collaborators: [{ email: 'bob@example.com' }],
      canWrite: true,
    });
  });

  const onClose = vi.fn();
  render(CommentsPanel, { props: { noteId: NOTE_ID, canWrite: true, onClose } });

  await waitFor(() => expect(screen.getByText('Open note feedback')).toBeTruthy());
  expect(screen.queryByText('Already handled')).toBeNull();

  await fireEvent.click(screen.getByRole('tab', { name: /Resolved/i }));
  expect(screen.getByText('Already handled')).toBeTruthy();

  await fireEvent.click(screen.getByRole('tab', { name: /Open/i }));
  const box = screen.getByPlaceholderText(/Add a comment/i);
  await fireEvent.input(box, { target: { value: 'Fresh comment' } });
  await fireEvent.click(screen.getByRole('button', { name: /^Send$/i }));
  await waitFor(() => expect(screen.getByText('Fresh comment')).toBeTruthy());
  expect(calls.some((c) => c.method === 'POST')).toBe(true);

  await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(onClose).toHaveBeenCalledTimes(1);
});
