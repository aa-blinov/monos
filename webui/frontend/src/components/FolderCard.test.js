import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import FolderCard from './FolderCard.svelte';
import { locale } from '../lib/strings.js';
import { TREE_NOTE_PATHS_DRAG_TYPE } from '../lib/drag-payload.js';

beforeEach(() => {
  locale.set('ru');
});

const baseFolder = {
  path: 'Обо мне',
  fullPath: 'notes/Обо мне',
  name: 'Обо мне',
  icon: 'briefcase',
  color: '#4d8f75',
  subfolderCount: 1,
  noteCount: 5,
  previewItems: ['Книга', 'Саша Блинов'],
};

test('FolderCard имеет одинаковую фиксированную высоту с NoteCard и показывает счётчики и превью', async () => {
  const openHandler = vi.fn();
  const { rerender } = render(FolderCard, {
    props: { folder: baseFolder, compact: true },
    events: { open: openHandler },
  });

  const compactCard = screen.getByTestId('folder-card');
  expect(compactCard.classList.contains('h-48')).toBe(true);
  expect(compactCard.textContent).toContain('Обо мне');
  expect(compactCard.textContent).toContain('Книга, Саша Блинов');
  expect(compactCard.textContent).toContain('1 папка');
  expect(compactCard.textContent).toContain('5 заметок');

  await fireEvent.click(compactCard);
  expect(openHandler).toHaveBeenCalledTimes(1);
  expect(openHandler.mock.calls[0][0].detail).toEqual(baseFolder);

  await rerender({ folder: { ...baseFolder, icon: '🚀', subfolderCount: 0, noteCount: 1, previewItems: [] }, compact: false });
  const desktopCard = screen.getByTestId('folder-card');
  expect(desktopCard.classList.contains('h-52')).toBe(true);
  expect(desktopCard.textContent).toContain('🚀');
  expect(desktopCard.textContent).toContain('Пустая папка');
  expect(desktopCard.textContent).toContain('1 заметка');
});

test('FolderCard принимает drop карточек заметок', async () => {
  const dropHandler = vi.fn();
  render(FolderCard, {
    props: { folder: baseFolder, acceptDrop: true },
    events: { dropNotes: dropHandler },
  });

  const card = screen.getByTestId('folder-card');
  const dataTransfer = {
    dropEffect: '',
    getData: (type) => (type === TREE_NOTE_PATHS_DRAG_TYPE ? JSON.stringify(['notes/Idea.md']) : ''),
  };
  await fireEvent.dragOver(card, { dataTransfer });
  await fireEvent.drop(card, { dataTransfer });
  expect(dropHandler).toHaveBeenCalledTimes(1);
  expect(dropHandler.mock.calls[0][0].detail).toEqual({
    folder: baseFolder,
    paths: ['notes/Idea.md'],
  });
});
