import { expect, test } from '@playwright/test';
import { prepareMonos } from './support/monos.js';

// The board is for notes, not for repeating the storage settings. Creation leads the first row, and tags sit
// under it on the right, directly above the cards.
test('доска: папка перед заметкой, теги справа под кнопками, пути на доске нет', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');

  await expect(page.getByTestId('board-storage')).toHaveCount(0);
  const folder = page.getByTestId('board-new-folder');
  const note = page.getByTestId('board-new-note');
  await expect(folder).toBeVisible();
  await expect(note).toBeVisible();
  const [folderBox, noteBox, tagsBox] = await Promise.all([
    folder.boundingBox(),
    note.boundingBox(),
    page.getByTestId('board-tags').boundingBox(),
  ]);
  expect(folderBox.x + folderBox.width).toBeLessThan(noteBox.x);
  expect(tagsBox.y).toBeGreaterThan(noteBox.y + noteBox.height);
  expect(Math.abs(tagsBox.x + tagsBox.width - (noteBox.x + noteBox.width))).toBeLessThanOrEqual(2);

  // Visual order and keyboard order agree: the second-row tags follow the creation buttons.
  await note.focus();
  await page.keyboard.press('Tab');
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="board-tags"]')))).toBe(true);

  await folder.click();
  await expect(page.locator('#folder-name')).toBeVisible();
  await page.locator('#folder-name').fill('Board folders');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.locator('#folder-name')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Board folders/ }).first()).toBeVisible();
});

test('на телефоне папка перед заметкой в шапке, строка пути не возвращается', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');

  await expect(page.getByTestId('board-storage')).toHaveCount(0);
  const folder = page.getByTestId('header-new-folder');
  const note = page.getByTestId('header-new-note');
  await expect(folder).toBeVisible();
  await expect(note).toBeVisible();
  const [folderBox, noteBox] = await Promise.all([folder.boundingBox(), note.boundingBox()]);
  expect(folderBox.x + folderBox.width).toBeLessThan(noteBox.x);
  expect(folderBox.height).toBeGreaterThanOrEqual(44);
  expect(noteBox.height).toBeGreaterThanOrEqual(44);

  await folder.click();
  await expect(page.locator('#folder-name')).toBeVisible();
});
