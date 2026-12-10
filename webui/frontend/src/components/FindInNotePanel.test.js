import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import FindInNotePanel from './FindInNotePanel.svelte';
import { locale, uiText } from '../lib/strings.js';

beforeEach(() => {
  locale.set('en');
});

function mount() {
  const result = render(FindInNotePanel, { value: '', label: '2 matches' });
  const events = { termchange: [], step: [], close: [] };
  result.component.$on('termchange', () => events.termchange.push(true));
  result.component.$on('step', (event) => events.step.push(event.detail));
  result.component.$on('close', () => events.close.push(true));
  return { ...result, events };
}

test('панель показывает счётчик и поле с локализованными подписями', () => {
  mount();
  expect(screen.getByTestId('note-find-count').textContent).toContain('2 matches');
  const input = screen.getByTestId('note-find-input');
  expect(input.getAttribute('placeholder')).toBe(uiText.richEditor.findPlaceholder);
  expect(input.getAttribute('aria-label')).toBe(uiText.richEditor.find);
});

test('ввод перечитывает запрос и сообщает редактору через termchange', async () => {
  const { events } = mount();
  const input = screen.getByTestId('note-find-input');
  await fireEvent.input(input, { target: { value: 'team' } });
  expect(events.termchange).toHaveLength(1);
  expect(input.value).toBe('team');
});

test('Enter и Shift+Enter шагают по совпадениям, Escape закрывает', async () => {
  const { events } = mount();
  const input = screen.getByTestId('note-find-input');
  await fireEvent.keyDown(input, { key: 'Enter' });
  await fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
  await fireEvent.keyDown(input, { key: 'Escape' });
  expect(events.step).toEqual([{ backwards: false }, { backwards: true }]);
  expect(events.close).toHaveLength(1);
});

test('кнопки шагают назад/вперёд и закрывают панель', async () => {
  const { events } = mount();
  await fireEvent.click(screen.getByRole('button', { name: uiText.richEditor.findPrevious }));
  await fireEvent.click(screen.getByRole('button', { name: uiText.richEditor.findNext }));
  await fireEvent.click(screen.getByRole('button', { name: uiText.richEditor.findClose }));
  expect(events.step).toEqual([{ backwards: true }, { backwards: false }]);
  expect(events.close).toHaveLength(1);
});
