import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import ConflictCopyMergeModal from './ConflictCopyMergeModal.svelte';
import { applyConflictCopyMerge, loadConflictCopyPreview } from '../lib/editor-api.js';
import { locale, uiText } from '../lib/strings.js';

vi.mock('../lib/editor-api.js', () => ({
  loadConflictCopyPreview: vi.fn(),
  applyConflictCopyMerge: vi.fn(),
}));

const item = {
  path: 'notes/Plan (conflicted copy 2026-10-15 MacBook).md',
  original: 'notes/Plan.md',
  kind: 'conflict',
};

beforeEach(() => {
  vi.clearAllMocks();
  locale.set('en');
});

test('чистый merge показывает предпросмотр и отправляет его с версиями', async () => {
  loadConflictCopyPreview.mockResolvedValue({
    original: item.original,
    copy: item.path,
    text: '# Plan\n\nzero\none\ntwo\nthree\nfour',
    conflicts: 0,
    originalVersion: 'original-v',
    copyVersion: 'copy-v',
  });
  applyConflictCopyMerge.mockResolvedValue({ copyTrashed: true });
  const { component } = render(ConflictCopyMergeModal, { item });
  const applied = vi.fn();
  component.$on('applied', applied);

  const preview = await screen.findByTestId('conflict-merge-preview');
  expect(preview.textContent).toContain('zero');
  expect(preview.textContent).toContain('four');
  await fireEvent.click(screen.getByTestId('conflict-merge-apply'));

  await waitFor(() => expect(applyConflictCopyMerge).toHaveBeenCalledWith(
    item.path,
    '# Plan\n\nzero\none\ntwo\nthree\nfour',
    'original-v',
    'copy-v',
  ));
  expect(applied.mock.calls[0][0].detail).toEqual({ copyTrashed: true });
});

test('пересекающаяся часть разрешается через существующий conflict view', async () => {
  loadConflictCopyPreview.mockResolvedValue({
    original: item.original,
    copy: item.path,
    text: 'one\n<<<<<<< this device\ntwo\n=======\nTWO\n>>>>>>> conflict copy\nthree',
    conflicts: 1,
    originalVersion: 'original-v',
    copyVersion: 'copy-v',
  });
  applyConflictCopyMerge.mockResolvedValue({ copyTrashed: true });
  const { component } = render(ConflictCopyMergeModal, { item });
  const applied = vi.fn();
  component.$on('applied', applied);

  expect(await screen.findByTestId('conflict-merge-count')).toBeTruthy();
  await fireEvent.click(screen.getByTestId('conflict-whole-theirs'));

  await waitFor(() => expect(applyConflictCopyMerge).toHaveBeenCalledWith(
    item.path,
    'one\nTWO\nthree',
    'original-v',
    'copy-v',
  ));
  expect(applied.mock.calls[0][0].detail).toEqual({ copyTrashed: true });
});

test('ошибка загрузки показывает причину и позволяет повторить', async () => {
  loadConflictCopyPreview.mockRejectedValueOnce(new Error('preview failed')).mockResolvedValueOnce({
    original: item.original,
    copy: item.path,
    text: '# merged',
    conflicts: 0,
    originalVersion: 'original-v',
    copyVersion: 'copy-v',
  });
  render(ConflictCopyMergeModal, { item });

  expect(await screen.findByTestId('conflict-merge-error')).toBeTruthy();
  expect(screen.getByText('preview failed')).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: uiText.editor.retry }));
  expect(await screen.findByTestId('conflict-merge-preview')).toBeTruthy();
});
