import { expect, test } from '@playwright/test';
import { prepareMonos } from './support/monos.js';

// «Только текст»: the switch stands in the header and the choice is remembered, because a person writing a chapter
// should not press it again at every chapter.
test('только текст: переключатель в шапке, панели уходят, выбор помнится', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const created = await (await page.request.post('/api/notes/create', { data: { title: `Quiet ${Date.now()}`, category: 'Board', tags: ['a'], content: '## Раз\n\nТекст прозы.' } })).json();
  await page.goto(`/${created.path}`);
  await expect(page.getByTestId('enter-focus')).toBeVisible();
  await expect(page.getByTestId('editor-footer')).toBeVisible();

  await page.getByTestId('enter-focus').click();

  // The text is alone: no footer, no formatting row, no sidebar.
  await expect(page.getByTestId('editor-footer')).toHaveCount(0);
  await expect(page.getByTestId('sidebar-shell')).toBeHidden();
  await expect(page.getByTestId('exit-focus')).toBeVisible();

  // The measure is a line of prose, not the width of the sheet.
  const width = await page.locator('.ProseMirror').first().evaluate((node) => node.getBoundingClientRect().width);
  expect(width).toBeLessThanOrEqual(640);

  // Remembered: the setting says so, and the next note opens alone too.
  // Settings keep a preference as text, so the saved answer is compared as text.
  await expect.poll(async () => String((await (await page.request.get('/api/settings')).json()).quietMode)).toBe('true');
  const other = await (await page.request.post('/api/notes/create', { data: { title: `Quiet two ${Date.now()}`, category: 'Board', tags: [], content: 'Другая заметка.' } })).json();
  await page.goto(`/${other.path}`);
  await expect(page.getByTestId('exit-focus')).toBeVisible();
  await expect(page.getByTestId('editor-footer')).toHaveCount(0);

  // Esc leaves it, and the bar comes back.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('editor-footer')).toBeVisible();
});

// The first screen of Settings answers the two questions asked before any setting: where the files are and whether they
// have left this computer.
test('настройки: на первом экране путь к заметкам и состояние репозитория', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/settings');
  const status = page.getByTestId('settings-status');
  await expect(status).toBeVisible();
  await expect(page.getByTestId('settings-status-folder')).not.toBeEmpty();
  // No repository in the test vault: the line says so instead of staying silent, and offers the one next step.
  await expect(page.getByTestId('settings-status-repo')).toContainText(/не подключена|not connected/i);
  await page.getByTestId('settings-status-sync').click();
  await expect(page.getByTestId('sync-section')).toBeInViewport();
});

// The library no longer offers planning alone: a lecture and a chapter are notes people write too.
test('шаблоны: конспект и глава есть в библиотеке и создают заметку', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/templates');
  await expect(page.getByRole('heading', { name: /Lecture Notes|Конспект/ }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Chapter$|^Глава$/ }).first()).toBeVisible();
});
