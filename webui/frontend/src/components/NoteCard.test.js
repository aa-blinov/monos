import { render, screen, fireEvent } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import NoteCard from './NoteCard.svelte';
import { agentReview } from '../lib/agent-review.js';
import { conflictedNotes } from '../lib/git-conflicts.js';
import { locale } from '../lib/strings.js';
import { configureVaultRuntime, createCloudRuntime, getVaultRuntime } from '../lib/vault/runtime.js';

beforeEach(() => {
  locale.set('en');
  agentReview.set({ changes: [] });
  conflictedNotes.set(new Set());
});

afterEach(() => {
  agentReview.set({ changes: [] });
  conflictedNotes.set(new Set());
});

const note = {
  path: 'notes/Alpha.md',
  name: 'Alpha',
  excerpt: 'Some text',
  tags: [],
  modified: new Date().toISOString(),
};

test('метка агента стоит рядом с датой, а не над ней', () => {
  agentReview.set({ changes: [{ path: 'notes/Alpha.md', status: 'modified' }] });
  render(NoteCard, { note });

  const mark = screen.getByTestId('card-agent');
  const row = mark.closest('.justify-between');
  expect(row.querySelector('time')).not.toBeNull();
  expect(row.className).toContain('justify-between');
  expect(row.lastElementChild.contains(mark)).toBe(true);
});

test('заметка с конфликтом показывает состояние «Конфликт», а не строки <<<<<<<', () => {
  render(NoteCard, { note: { ...note, conflict: true, excerpt: '<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> origin' } });
  expect(screen.getByTestId('card-conflict-excerpt').textContent).toContain('Conflict');
  expect(document.body.textContent).not.toContain('<<<<<<<');
});

test('конфликт виден и по самому тексту выдержки, пока список не успел сказать', () => {
  render(NoteCard, { note: { ...note, excerpt: 'a\n<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> origin\nb' } });
  expect(screen.getByTestId('card-conflict-excerpt')).toBeTruthy();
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

test('Cloud ref: карточка показывает имя, папку, теги и выдержку из ref-полей, без Local-меток', () => {
  configureVaultRuntime(createCloudRuntime({
    user: { id: 'user-1' },
    vaultId: 'vault-1',
    capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'],
  }));
  const cloudRef = {
    id: '123e4567-e89b-42d3-a456-426614174000',
    path: 'notes/Work/Alpha.md',
    portablePath: 'Work/Alpha.md',
    name: 'Alpha',
    isDir: false,
    version: 'v1',
    modified: '2026-12-19T10:00:00.000Z',
    excerpt: 'alpha body',
    category: 'Work',
    tags: ['work'],
    pinned: false,
  };

  const { container } = render(NoteCard, { note: cloudRef });

  const card = screen.getByRole('button', { name: /Alpha/ });
  expect(card.textContent).toContain('Alpha');
  expect(card.textContent, 'the display path gives the folder label').toContain('Work');
  expect(card.textContent).not.toContain('Work/Alpha.md');
  expect(card.textContent).toContain('#work');
  expect(card.textContent).toContain('alpha body');
  expect(screen.queryByTestId('card-agent')).toBeNull();
  expect(screen.queryByTestId('card-conflict')).toBeNull();
  expect(container.querySelector('time')).not.toBeNull();
});

// --- Integration: the board card consumes what the real Local adapter mapping carries ---

function jsonResponse(body, ok = true) {
  return { ok, status: ok ? 200 : 500, json: async () => body, text: async () => JSON.stringify(body) };
}

async function listNotesRef(card) {
  // The setup installs the real Local runtime before every test; its adapter
  // is the mapping the board actually receives its notes through.
  const originalFetch = globalThis.fetch;
  const fetchMock = async (url) => {
    const target = String(url);
    if (target.startsWith('/api/notes/recent/count')) return jsonResponse({ total: 1 });
    if (target.startsWith('/api/notes/recent')) return jsonResponse([card]);
    return jsonResponse({}, false);
  };
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;
  try {
    const page = await getVaultRuntime().adapter.listNotes({ limit: 36, offset: 0 });
    return page.notes[0];
  } finally {
    globalThis.fetch = originalFetch;
    window.fetch = originalFetch;
  }
}

test('Local adapter ref: карточка получает акцент, closed-состояние и дату открытия из list-маппинга', async () => {
  const ref = await listNotesRef({
    path: 'notes/Alpha.md', name: 'Alpha', excerpt: 'Some text',
    color: 'red', lastOpened: '2026-12-18T09:00:00.000Z', locked: true, conflict: false,
  });

  const { container } = render(NoteCard, { note: ref });

  const styled = container.querySelector('[style*="--note-accent"]');
  expect(styled.getAttribute('style'), 'the list-carried color paints the card accent').toContain('--note-accent: red');
  expect(screen.getByTestId('card-locked-excerpt').textContent, 'the locked flag reaches the card').toBe('This note is locked');
  const time = container.querySelector('time');
  expect(time).not.toBeNull();
  expect(time.getAttribute('datetime'), 'lastOpened is the date fallback when modified is absent').toContain('2026-12-18');
});

test('Local adapter ref: явные false/null из списка не включают Local-метки на карточке', async () => {
  const ref = await listNotesRef({
    path: 'notes/Alpha.md', name: 'Alpha', excerpt: 'Some text',
    color: null, lastOpened: null, locked: false, conflict: false,
  });

  const { container } = render(NoteCard, { note: ref });

  const styled = container.querySelector('[style*="--note-accent"]');
  expect(styled.getAttribute('style'), 'a null color falls back to the default accent').toContain('--note-accent: var(--border-subtle)');
  expect(screen.queryByTestId('card-locked-excerpt'), 'explicit false locked shows no locked state').toBeNull();
  expect(screen.queryByTestId('card-conflict'), 'explicit false conflict shows no conflict mark').toBeNull();
  expect(screen.getByRole('button', { name: /Alpha/ }).textContent).toContain('Some text');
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
