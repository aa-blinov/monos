import { render, screen, fireEvent } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import NoteCard from './NoteCard.svelte';
import { locale } from '../lib/strings.js';
import { configureVaultRuntime, createCloudRuntime, getVaultRuntime } from '../lib/vault/runtime.js';

beforeEach(() => {
  locale.set('en');
});

const note = {
  id: '123e4567-e89b-42d3-a456-426614174000',
  path: 'notes/Alpha.md',
  name: 'Alpha',
  excerpt: 'Some text',
  tags: [],
  modified: new Date().toISOString(),
};

test('заметка с конфликтом показывает состояние «Конфликт», а не строки <<<<<<<', () => {
  render(NoteCard, { note: { ...note, conflict: true, excerpt: '<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> origin' } });
  expect(screen.getByTestId('card-conflict-excerpt').textContent).toContain('Conflict');
  expect(document.body.textContent).not.toContain('<<<<<<<');
});

test('закрытая заметка говорит, что она закрыта, а не «пустая»', () => {
  render(NoteCard, { note: { ...note, locked: true, excerpt: '' } });
  expect(screen.getByTestId('card-locked-excerpt').textContent).toBe('This note is locked');
});

test('поиск, совпавший далеко в длинном названии, показывает часть названия вокруг совпадения', () => {
  const name = 'A very long note title that goes on and on and on past the end of the line for sure yes';
  const { container } = render(NoteCard, { note: { ...note, name, excerpt: 'text' }, query: 'goes', highlight: true });
  const title = container.querySelector('.font-serif');
  expect(title.querySelector('mark')?.textContent).toBe('goes');
  expect(title.textContent.trim().startsWith('…')).toBe(true);
  expect(title.textContent.length).toBeLessThan(name.length);
});

test('короткое название при поиске остаётся целым', () => {
  const { container } = render(NoteCard, { note: { ...note, name: 'Short title', excerpt: 'text' }, query: 'short', highlight: true });
  expect(container.querySelector('.font-serif').textContent.trim()).toBe('Short title');
});

test('Cloud ref: карточка показывает имя, папку, теги и выдержку из ref-полей', async () => {
  configureVaultRuntime(createCloudRuntime({
    user: { id: 'user-1' },
    vaultId: 'vault-1',
    capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'],
  }));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    const payload = {
      notes: [{
        id: note.id,
        path: 'Work/Alpha.md',
        name: 'Alpha',
        version: 'v1',
        updatedAt: '2026-12-19T10:00:00.000Z',
        excerpt: 'alpha body',
        category: 'Work',
        tags: ['work'],
        pinned: false,
      }],
      total: 1,
      hasMore: false,
    };
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
  };
  try {
    const page = await getVaultRuntime().adapter.listNotes({ limit: 36, offset: 0 });
    const { container } = render(NoteCard, { note: page.notes[0] });
    const card = screen.getByRole('button', { name: /Alpha/ });
    expect(card.textContent).toContain('Alpha');
    expect(card.textContent).toContain('Work');
    expect(card.textContent).not.toContain('Work/Alpha.md');
    expect(card.textContent).toContain('#work');
    expect(card.textContent).toContain('alpha body');
    expect(screen.queryByTestId('card-conflict')).toBeNull();
    expect(container.querySelector('time')).not.toBeNull();
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('компактная карточка: долгое нажатие открывает меню без открытия заметки', async () => {
  vi.useFakeTimers();
  const openHandler = vi.fn();
  const contextHandler = vi.fn();
  render(NoteCard, {
    props: { note, compact: true },
    events: { open: openHandler, context: contextHandler },
  });
  const card = screen.getByRole('button', { name: /Alpha/ });
  const wrapper = card.parentElement;
  await fireEvent.touchStart(wrapper, { touches: [{ clientX: 80, clientY: 90 }] });
  await vi.advanceTimersByTimeAsync(550);
  expect(contextHandler).toHaveBeenCalledTimes(1);
  expect(contextHandler.mock.calls[0][0].detail).toEqual(expect.objectContaining({ note, x: 80, y: 90 }));
  await fireEvent.click(card);
  expect(openHandler).not.toHaveBeenCalled();
  vi.useRealTimers();
});

test('дата на карточке выровнена по правому нижнему краю на десктопе и в компактном режиме', () => {
  const desktop = render(NoteCard, { note: { ...note, tags: ['start', 'overview'] } });
  const desktopTime = desktop.container.querySelector('time');
  expect(desktopTime).not.toBeNull();
  expect(desktopTime.classList.contains('ml-auto')).toBe(true);
  expect(desktopTime.classList.contains('text-right')).toBe(true);
  desktop.unmount();

  const mobile = render(NoteCard, { note: { ...note, tags: ['start', 'overview'] }, compact: true });
  const mobileTime = mobile.container.querySelector('time');
  expect(mobileTime).not.toBeNull();
  expect(mobileTime.classList.contains('ml-auto')).toBe(true);
  expect(mobileTime.classList.contains('text-right')).toBe(true);
});

test('длинная выдержка на десктопной карточке обрезается по предложению или целому слову', () => {
  const excerpt = 'Это ваше личное облачное хранилище заметок. Всё сохраняется автоматически по мере ввода текста. И дальше идёт продолжение заметки.';
  const { container } = render(NoteCard, { note: { ...note, excerpt, tags: ['start'] } });
  const text = container.querySelector('.desktop-excerpt').textContent.trim();
  expect(text).toBe('Это ваше личное облачное хранилище заметок. Всё сохраняется автоматически по мере ввода текста.');
  expect(text.endsWith('…')).toBe(false);
});

test('компактная карточка имеет фиксированную высоту и держит теги и дату на разных строках', () => {
  const { container } = render(NoteCard, { note: { ...note, tags: ['one'] }, compact: true });
  const card = screen.getByRole('button', { name: /Alpha/ });
  expect(card.classList.contains('h-48')).toBe(true);
  expect(card.classList.contains('min-h-28')).toBe(false);
  const footer = screen.getByTestId('card-compact-footer');
  expect(footer.classList.contains('flex-col')).toBe(true);
  const tagsRow = screen.getByTestId('card-compact-tags');
  const time = container.querySelector('time');
  expect(tagsRow.parentElement).toBe(footer);
  expect(time.parentElement).toBe(footer);
  expect(time.classList.contains('ml-auto')).toBe(true);
  expect(time.classList.contains('text-right')).toBe(true);
});
