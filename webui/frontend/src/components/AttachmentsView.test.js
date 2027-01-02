import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import AttachmentsView from './AttachmentsView.svelte';
import { clearViewCache } from '../lib/cloud/view-cache.js';
import { attachmentsKind, attachmentsSort } from '../stores.js';
import { locale, uiText } from '../lib/strings.js';
import { refuse, serve } from '../test/serve.js';

const ALL = 'GET /api/cloud/attachments/all';
const DELETE = 'POST /api/cloud/attachments/delete';
const RESTORE = 'POST /api/cloud/attachments/restore';
const TRASH = 'GET /api/cloud/attachments/trash';
const text = uiText.attachments;
const file = (name, extra) => ({ path: `Work/_attachments/${name}`, name, folder: 'Work', kind: 'image', size: 1000, modified: 1, usedBy: [], ...extra });
const note = (title) => ({ id: title, path: `${title}.md`, title });
let items;

const shown = () => screen.queryAllByTestId('attachment-open').map((card) => card.getAttribute('aria-label').replace(`${text.preview}: `, ''));
const press = (id) => fireEvent.click(screen.getByTestId(id));

beforeEach(() => {
  locale.set('en');
  clearViewCache();
  attachmentsKind.set('all');
  attachmentsSort.set('name');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  items = [
    file('a.png', { usedBy: [note('Plan'), note('Idea'), note('Third')] }),
    file('b.pdf', { kind: 'pdf' }),
    file('c.zip', { kind: 'file', folder: 'Home', path: 'Home/_attachments/c.zip' }),
  ];
});
// The page keeps how it was left: every test leaves it as it found it.
afterEach(async () => {
  const all = screen.queryByTestId('attachments-filter-all');
  if (all) await fireEvent.click(all);
  const field = screen.queryByLabelText(text.search);
  if (field) await fireEvent.input(field, { target: { value: '' } });
  clearViewCache();
});

test('files are narrowed by words and by use, a note of a file opens', async () => {
  serve({ [ALL]: () => ({ items, lockedNotes: 0 }) });
  const navigate = vi.fn();
  render(AttachmentsView, { events: { navigate: (event) => navigate(event.detail) } });
  await waitFor(() => expect(shown()).toEqual(['a.png', 'b.pdf', 'c.zip']));
  await press('attachments-filter-unused');
  expect(shown()).toEqual(['b.pdf', 'c.zip']);
  await press('attachments-filter-all');
  await fireEvent.input(screen.getByLabelText(text.search), { target: { value: 'a.p' } });
  expect(shown()).toEqual(['a.png']);
  const notes = screen.getByTestId('attachment-notes');
  expect(within(notes).queryByText('Third')).toBeNull();
  await press('attachment-more-notes');
  await fireEvent.click(within(notes).getByText('Third'));
  expect(navigate).toHaveBeenCalledWith({ id: 'Third', path: 'Third.md', name: 'Third', isDir: false });
});

test('the unused ones go to the trash after the question, and the undo brings them back', async () => {
  const everything = items;
  const calls = serve({
    [ALL]: () => ({ items, lockedNotes: 0 }),
    [DELETE]: ({ body }) => { items = items.filter((item) => !body.paths.includes(item.path)); return { trashed: body.paths, deleted: body.paths.length, bytes: 2000, batch: 'b1' }; },
    [RESTORE]: () => { items = everything; return { restored: 2 }; },
  });
  render(AttachmentsView);
  await waitFor(() => expect(shown()).toHaveLength(3));
  await press('attachments-review-unused');
  await press('attachments-trash');
  expect(calls.of(DELETE)).toHaveLength(0);
  await press('attachments-confirm');
  await waitFor(() => expect(shown()).toEqual(['a.png']));
  expect(calls.of(DELETE)[0].body.paths.sort()).toEqual(['Home/_attachments/c.zip', 'Work/_attachments/b.pdf']);
  await press('attachments-undo');
  await waitFor(() => expect(shown()).toHaveLength(3));
  expect(calls.of(RESTORE)[0].body).toEqual({ batchId: 'b1' });
});

test('a file a note began to use meanwhile stays, and the page says so', async () => {
  serve({ [ALL]: () => ({ items, lockedNotes: 0 }), [DELETE]: { trashed: [], deleted: 0, bytes: 0 } });
  render(AttachmentsView);
  await waitFor(() => expect(shown()).toHaveLength(3));
  await press('attachments-review-unused');
  await press('attachments-trash');
  await press('attachments-confirm');
  expect((await screen.findByTestId('attachments-notice')).textContent).toContain(text.nothingMoved);
  expect(shown()).toContain('b.pdf');
});

test('while a note is locked nothing is called unused', async () => {
  serve({ [ALL]: () => ({ items, lockedNotes: 1 }) });
  render(AttachmentsView);
  await waitFor(() => expect(shown()).toHaveLength(3));
  expect(screen.queryByTestId('attachments-review-unused')).toBeNull();
  expect(screen.getAllByTestId('attachment-unused').map((mark) => mark.textContent)).toEqual(['', '']);
});

test('the large view walks by the arrows, copies the embed and opens a file it cannot show', async () => {
  serve({ [ALL]: () => ({ items, lockedNotes: 0 }) });
  const open = vi.spyOn(window, 'open').mockImplementation(() => null);
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  render(AttachmentsView);
  await waitFor(() => expect(shown()).toHaveLength(3));
  await fireEvent.click(screen.getAllByTestId('attachment-open')[0]);
  const viewer = screen.getByTestId('attachment-viewer');
  await press('attachment-copy');
  expect(writeText.mock.calls[0][0]).toContain('a.png');
  expect(screen.queryByTestId('attachment-trash')).toBeNull();
  await fireEvent.keyDown(viewer, { key: 'ArrowRight' });
  expect(screen.getByTestId('attachment-pdf-page')).toBeTruthy();
  await press('attachment-next');
  await press('attachment-open-file');
  expect(open.mock.calls[0][0]).toBe('/api/cloud/attachments/raw?path=Home%2F_attachments%2Fc.zip');
  await fireEvent.keyDown(screen.getByTestId('attachment-viewer'), { key: 'ArrowLeft' });
  expect(screen.getByTestId('attachment-pdf-page')).toBeTruthy();
});

test('the folder is picked from a list that can be searched', async () => {
  serve({ [ALL]: () => ({ items, lockedNotes: 0 }) });
  render(AttachmentsView);
  await waitFor(() => expect(shown()).toHaveLength(3));
  await press('attachments-folder');
  await fireEvent.input(screen.getByLabelText(text.folderSearch), { target: { value: 'hom' } });
  await press('attachments-folder-option');
  expect(shown()).toEqual(['c.zip']);
  await press('attachments-folder');
  await press('attachments-folder-all');
  expect(shown()).toHaveLength(3);
});

test('the trash lists what was moved and gives back one file', async () => {
  let batches = [{ batch: 'b1', deletedAt: 1, files: [{ path: 'Work/_attachments/old.png', name: 'old.png', size: 10 }] }];
  const calls = serve({ [ALL]: () => ({ items, lockedNotes: 0 }), [TRASH]: () => ({ batches }), [RESTORE]: () => { batches = []; return { renamed: 1 }; } });
  render(AttachmentsView);
  await waitFor(() => expect(shown()).toHaveLength(3));
  await press('attachments-trash-open');
  await fireEvent.click(await screen.findByTestId('attachments-restore-one'));
  await waitFor(() => expect(screen.queryByTestId('attachments-restore-one')).toBeNull());
  expect(calls.of(RESTORE)[0].body).toEqual({ batchId: 'b1', paths: ['Work/_attachments/old.png'] });
  expect((await screen.findByTestId('attachments-notice')).textContent).toContain(text.restoredRenamed(1));
});

test('a list that failed to load offers a retry, an empty one says so', async () => {
  let down = true;
  serve({ [ALL]: () => (down ? refuse(500, 'no') : { items: [] }) });
  render(AttachmentsView);
  await screen.findByRole('alert');
  down = false;
  await press('attachments-retry');
  expect(await screen.findByText(text.emptyTitle)).toBeTruthy();
});
