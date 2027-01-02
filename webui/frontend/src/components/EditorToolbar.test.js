import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import EditorToolbar from './EditorToolbar.svelte';
import { locale, uiText } from '../lib/strings.js';
import { shortcutLabel } from '../lib/shortcut-label.js';

const IDLE_ACTIVE = {
  bold: false, italic: false, strike: false, code: false, highlight: false, subscript: false,
  superscript: false, heading: 0, bullet: false, ordered: false, task: false, quote: false,
  codeBlock: false, table: false, codeLanguage: '',
};

beforeEach(() => {
  locale.set('en');
});

function mount(props = {}) {
  const calls = { run: [], table: [], language: [], copy: 0 };
  const result = render(EditorToolbar, {
    active: { ...IDLE_ACTIVE },
    canUndo: true,
    canRedo: false,
    codeCopied: false,
    run: (method, attrs) => calls.run.push([method, attrs]),
    tableCommand: (name) => calls.table.push(name),
    setLanguage: (language) => calls.language.push(language),
    copyCode: () => { calls.copy += 1; },
    ...props,
  });
  return { ...result, calls };
}

test('обиходные кнопки вызывают команды родителя, активная подсвечена', async () => {
  const { calls } = mount({ active: { ...IDLE_ACTIVE, bold: true } });
  const bold = screen.getByRole('button', { name: shortcutLabel(uiText.richEditor.bold) });
  expect(bold.className).toContain('bg-[var(--bg-secondary)]');
  await fireEvent.click(bold);
  await fireEvent.click(screen.getByRole('button', { name: uiText.richEditor.heading2 }));
  expect(calls.run).toEqual([['toggleBold', undefined], ['toggleHeading', { level: 2 }]]);
});

test('undo/redo готовы по canUndo/canRedo', () => {
  mount();
  expect(screen.getByRole('button', { name: shortcutLabel(uiText.richEditor.undo) }).disabled).toBe(false);
  expect(screen.getByRole('button', { name: shortcutLabel(uiText.richEditor.redo) }).disabled).toBe(true);
});

test('меню «…» называет все редкие инструменты без дублирования undo/redo на широком экране, выбор выполняет и закрывает меню', async () => {
  const { calls } = mount();
  await fireEvent.click(screen.getByRole('button', { name: uiText.richEditor.more }));
  const menu = screen.getByRole('menu');
  const items = menu.querySelectorAll('[role="menuitem"]');
  // На широком экране undo/redo уже стоят в панели слева, поэтому в меню — только 13 редких инструментов.
  expect(items.length).toBe(13);
  expect(screen.queryByRole('menuitem', { name: new RegExp(uiText.richEditor.undo) })).toBeNull();
  await fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(uiText.richEditor.strikethrough) }));
  expect(calls.run).toEqual([['toggleStrike', undefined]]);
  expect(screen.queryByRole('menu')).toBeNull();
});

test('Escape закрывает открытое меню «…»', async () => {
  mount();
  await fireEvent.click(screen.getByRole('button', { name: uiText.richEditor.more }));
  expect(screen.getByRole('menu')).toBeTruthy();
  await fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
});

test('блок кода: select языка добавляет незнакомый язык и сообщает выбор', async () => {
  const { calls } = mount({ active: { ...IDLE_ACTIVE, codeBlock: true, codeLanguage: 'my-lang' } });
  expect(screen.getByTestId('block-tools')).toBeTruthy();
  const select = screen.getByLabelText(uiText.richEditor.blockTools.language);
  expect([...select.options].map((option) => option.value)).toContain('my-lang');
  await fireEvent.change(select, { target: { value: 'python' } });
  expect(calls.language).toEqual(['python']);
  await fireEvent.click(screen.getByRole('button', { name: uiText.richEditor.blockTools.copy }));
  expect(calls.copy).toBe(1);
});

test('таблица: блок-инструменты вызывают tableCommand', async () => {
  const { calls } = mount({ active: { ...IDLE_ACTIVE, table: true } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.richEditor.blockTools.deleteTable }));
  expect(calls.table).toEqual(['deleteTable']);
});
