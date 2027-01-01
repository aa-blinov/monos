import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import EditorHeader from './EditorHeader.svelte';
import { locale } from '../lib/strings.js';
import { configureVaultRuntime, createCloudRuntime } from '../lib/vault/runtime.js';

beforeEach(() => {
  locale.set('ru');
  configureVaultRuntime(createCloudRuntime({
    user: { id: 'user-1', email: 'test@example.com' },
    vaultId: 'vault-1',
    capabilities: ['properties'],
  }));
});

test('в Cloud-режиме срок стоит сразу под статусом, затем теги и прочие поля', () => {
  render(EditorHeader, {
    editedTitle: 'Дорожная карта Monos Cloud',
    currentFile: { path: 'notes/Product/Roadmap.md', name: 'Roadmap' },
    tags: ['план', 'дизайн'],
    dueText: '4 янв.',
    customProperties: [
      { key: 'Приоритет', value: 'Высокий', type: 'text' },
      { key: 'Статус', value: 'В работе', type: 'text' },
    ],
    propertiesAvailable: true,
  });

  const panel = screen.getByTestId('note-properties');
  const rows = Array.from(panel.querySelectorAll('.space-y-0\\.5 > div'));
  const labels = rows.map((row) => row.textContent.replace(/\s+/g, ' ').trim());

  expect(labels.length).toBe(4);
  expect(labels[0]).toContain('Статус');
  expect(labels[0]).toContain('В работе');
  expect(labels[1]).toContain('Срок');
  expect(labels[1]).toContain('4 янв.');
  expect(labels[2]).toContain('Теги');
  expect(labels[2]).toContain('#план');
  expect(labels[3]).toContain('Приоритет');
  expect(labels[3]).toContain('Высокий');

  const statusRow = screen.getByTestId('property-status-row');
  const dueRow = screen.getByTestId('property-due-row');
  const tagsRow = screen.getByTestId('property-tags-row');
  expect(statusRow.nextElementSibling).toBe(dueRow);
  expect(dueRow.nextElementSibling).toBe(tagsRow);
});

test('split-toggle доступен в Cloud-режиме; в splitMode заголовок уезжает в верхнюю строку, а свойства сворачиваются', async () => {
  const onToggleSplit = vi.fn();
  const { rerender } = render(EditorHeader, {
    editedTitle: 'Описание идеи',
    currentFile: { path: 'notes/Idea.md', name: 'Idea' },
    sourceAvailable: true,
    splitMode: false,
    onToggleSplit,
  });

  const btn = screen.getByTestId('split-toggle');
  expect(btn.getAttribute('aria-pressed')).toBe('false');
  await fireEvent.click(btn);
  expect(onToggleSplit).toHaveBeenCalledTimes(1);

  const centeredWrap = screen.getByRole('heading', { level: 1 }).closest('div.w-full');
  expect(centeredWrap.className).toContain('48rem');
  expect(screen.getByTestId('note-properties')).toBeTruthy();

  await rerender({
    editedTitle: 'Описание идеи',
    currentFile: { path: 'notes/Idea.md', name: 'Idea' },
    sourceAvailable: true,
    splitMode: true,
    onToggleSplit,
  });
  expect(screen.getByTestId('split-toggle').getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByTestId('split-header-title').value).toBe('Описание идеи');
  expect(screen.queryByTestId('note-properties')).toBeNull();

  const propsToggle = screen.getByTestId('split-properties-toggle');
  expect(propsToggle.getAttribute('aria-expanded')).toBe('false');
  await fireEvent.click(propsToggle);
  expect(propsToggle.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByTestId('note-properties')).toBeTruthy();
});

test('на мобильном (mobileBottomActions) в шапке нет пилюли диктовки и аватара аккаунта', () => {
  render(EditorHeader, {
    editedTitle: 'Длинное название заметки',
    currentFile: { path: 'notes/Рабочие проекты/План.md', name: 'План' },
    folderAvailable: true,
    folderLabel: 'Рабочие проекты',
    mobileBottomActions: true,
    showCloudAccount: true,
    dictationAvailable: true,
    dictationState: { status: 'listening', lang: 'ru' },
  });
  expect(screen.queryByTestId('dictation-bar')).toBeNull();
  expect(screen.queryByTestId('cloud-session-bar')).toBeNull();
  expect(screen.getByTestId('property-category-button').textContent).toContain('Рабочие проекты');
});

test('compact плавно сворачивает шапку через grid-rows и не показывает конфликтную подсказку при titleLocked без конфликта', async () => {
  render(EditorHeader, {
    editedTitle: 'Длинная заметка',
    currentFile: { path: 'notes/Long.md', name: 'Long' },
    compact: true,
    titleLocked: true,
    inConflict: false,
  });

  const foldShell = screen.getByTestId('header-fold-shell');
  expect(foldShell.getAttribute('data-folded')).toBe('true');
  expect(foldShell.className).toContain('grid-rows-[0fr]');
  expect(foldShell.className).not.toContain('hidden');
  expect(screen.getByTestId('header-compact-title').textContent).toBe('Длинная заметка');

  const titleField = screen.getByDisplayValue('Длинная заметка');
  expect(titleField.readOnly).toBe(true);
  expect(titleField.getAttribute('title')).toBeNull();
  expect(titleField.getAttribute('tabindex')).toBe('-1');

  await fireEvent.focus(titleField);
  expect(foldShell.getAttribute('data-folded')).toBe('true');
});
