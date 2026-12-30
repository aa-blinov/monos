import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import NoteFooter from './NoteFooter.svelte';
import { locale, uiText } from '../lib/strings.js';

// The Local shell bridge, installed before module evaluation so terminalBridge
// (a module-level const in lib/terminal.js) sees it.
vi.hoisted(() => {
  window.monosTerminal = { send: () => {}, onData: () => () => {} };
});

beforeEach(() => {
  locale.set('en');
});

function mount(props = {}) {
  const calls = { togglePanel: [], retry: 0, pin: 0, gitSync: 0, menuPick: [] };
  const result = render(NoteFooter, {
    loading: false,
    inConflict: false,
    triggers: {},
    openPanel: null,
    togglePanel: (panel) => calls.togglePanel.push(panel),
    folderLabel: 'Work',
    filePath: 'notes/Work/Doc.md',
    tagsLabel: 'Tags: #a',
    tagsCount: 1,
    dueLabel: 'Due',
    dueStatus: 'none',
    relatedCount: 2,
    saveLine: 'Saved',
    saveFailed: false,
    saveError: false,
    onRetrySave: () => { calls.retry += 1; },
    pinnedNow: false,
    onTogglePin: () => { calls.pin += 1; },
    gitKind: '',
    gitTone: '',
    gitLine: '',
    onGitSync: () => { calls.gitSync += 1; },
    agentChanged: false,
    menuItems: [{ value: 'export', label: 'Export' }],
    moreOpen: false,
    onMenuPick: (value) => calls.menuPick.push(value),
    ...props,
  });
  return { ...result, calls };
}

test('триггеры свойств зовут togglePanel с именем своей панели', async () => {
  const { calls } = mount();
  expect(screen.getByTestId('editor-footer')).toBeTruthy();
  expect(screen.getByTestId('property-category-button').textContent).toContain('Work');
  await fireEvent.click(screen.getByTestId('property-tags-button'));
  await fireEvent.click(screen.getByTestId('property-due-button'));
  await fireEvent.click(screen.getByTestId('property-related-button'));
  expect(calls.togglePanel).toEqual(['tags', 'due', 'related']);
});

test('строка сохранения видна, retry появляется только при ошибке', async () => {
  const { calls } = mount({ saveFailed: true });
  expect(screen.getByTestId('save-line').textContent).toContain('Saved');
  await fireEvent.click(screen.getByRole('button', { name: uiText.editor.retry }));
  expect(calls.retry).toBe(1);
});

test('pin переключается, сохраняет стабильное имя и не показывает git-кнопку без репозитория', async () => {
  const { calls, rerender } = mount();
  const pin = screen.getByTestId('property-pin');
  expect(pin.getAttribute('aria-pressed')).toBe('false');
  expect(pin.getAttribute('aria-label')).toBe(uiText.editor.pinDo);
  await fireEvent.click(pin);
  expect(calls.pin).toBe(1);
  expect(screen.queryByTestId('footer-git-state')).toBeNull();
  await rerender({ pinnedNow: true });
  expect(pin.getAttribute('aria-pressed')).toBe('true');
  expect(pin.getAttribute('aria-label')).toBe(uiText.editor.pinDo);
});

test('git-кнопка есть при состоянии репозитория и синхронизирует по клику', async () => {
  const { calls } = mount({ gitKind: 'dirty', gitTone: 'tone', gitLine: 'main · 2 changes' });
  await fireEvent.click(screen.getByTestId('footer-git-state'));
  expect(calls.gitSync).toBe(1);
});

test('меню «…» выбирает пункт наружу', async () => {
  const { calls } = mount();
  await fireEvent.click(screen.getByTestId('editor-more'));
  await fireEvent.click(screen.getByRole('menuitem', { name: 'Export' }));
  expect(calls.menuPick).toEqual(['export']);
});

test('кнопка терминала следует terminalAvailable при установленном мосте', () => {
  const first = mount();
  expect(screen.getByTestId('footer-terminal')).toBeTruthy();
  first.unmount();
  mount({ terminalAvailable: false });
  expect(screen.queryByTestId('footer-terminal')).toBeNull();
});
