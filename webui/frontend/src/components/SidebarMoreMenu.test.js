import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import SidebarMoreMenu from './SidebarMoreMenu.svelte';
import { locale, uiText } from '../lib/strings.js';

beforeEach(() => {
  locale.set('en');
});

const PLACE_TESTIDS = ['open-map', 'open-favorites', 'open-attachments', 'open-templates', 'open-trash'];

test('«Прочее»: инструменты идут по порядку, корзина последней', async () => {
  const { component } = render(SidebarMoreMenu);
  const trash = vi.fn();
  component.$on('openTrash', trash);

  // Collapsed by default: the foot keeps its three rows until the reader asks for the places.
  expect(screen.queryByTestId('open-trash')).toBeNull();
  expect(screen.getByTestId('open-more').getAttribute('aria-expanded')).toBe('false');

  await fireEvent.click(screen.getByTestId('open-more'));
  expect(screen.getByTestId('open-more').getAttribute('aria-expanded')).toBe('true');

  const items = PLACE_TESTIDS.map((testid) => screen.getByTestId(testid));
  expect(items.map((item) => item.textContent.trim())).toEqual([
    uiText.map.sidebar,
    uiText.favorites.sidebar,
    uiText.attachments.sidebar,
    uiText.sidebar.templates,
    uiText.sidebar.trash,
  ]);

  await fireEvent.click(screen.getByTestId('open-trash'));
  expect(trash).toHaveBeenCalledTimes(1);
  // Picking folds the list back, so the foot is three rows again.
  expect(screen.queryByTestId('open-map')).toBeNull();
});

test('открытое место отмечено в списке, а строка «Библиотека» показывает, что мы внутри', async () => {
  render(SidebarMoreMenu, { currentPlace: 'openTemplatesManager' });

  // The row took no surface before, so a reader inside the templates had no way back to where they were.
  expect(screen.getByTestId('open-more').getAttribute('aria-current')).toBe('page');

  await fireEvent.click(screen.getByTestId('open-more'));
  // The open place is the one in bold, and a check stands where its own icon was; the others keep theirs.
  const templates = screen.getByTestId('open-templates');
  const trash = screen.getByTestId('open-trash');
  expect(templates.className).toContain('font-bold');
  expect(trash.className).not.toContain('font-bold');
  expect(templates.querySelectorAll('svg').length).toBe(1);
});

test('развёрнутая строка без открытого места не подсвечена', async () => {
  render(SidebarMoreMenu);
  const row = screen.getByTestId('open-more');
  expect(row.getAttribute('aria-current')).toBeNull();

  await fireEvent.click(row);
  // Expanding is not a place: the foot must not fill a row merely because its list stands open.
  expect(row.getAttribute('aria-current')).toBeNull();
  expect(row.className).not.toContain('font-bold');
});

test('на телефоне выбранный пункт закрывает боковую панель', async () => {
  const { component } = render(SidebarMoreMenu, { mobile: true });
  const picked = vi.fn();
  component.$on('picked', picked);

  await fireEvent.click(screen.getByTestId('open-more'));
  await fireEvent.click(screen.getByTestId('open-map'));

  expect(picked).toHaveBeenCalledTimes(1);
});
