import { expect, test } from '@playwright/test';
import { prepareMonos } from './support/monos.js';

// The board is for notes, not for repeating the storage settings. Sort, view, and tags share one calm row,
// and folder sits directly left of the primary note button.
test('доска: папка перед заметкой, теги в той же строке, пути на доске нет', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.request.post('/api/notes/create', { data: { title: `Row tag ${Date.now()}`, category: '', tags: ['boardtag'], content: 'text' } });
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
  expect(Math.abs(tagsBox.y - noteBox.y)).toBeLessThan(16);
  expect(tagsBox.x + tagsBox.width).toBeLessThan(folderBox.x);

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
  const note = page.getByTestId('mobile-fab-new-note');
  await expect(folder).toBeVisible();
  await expect(note).toBeVisible();
  const [folderBox, noteBox] = await Promise.all([folder.boundingBox(), note.boundingBox()]);
  expect(noteBox.y).toBeGreaterThan(folderBox.y + folderBox.height);
  expect(folderBox.height).toBeGreaterThanOrEqual(44);
  expect(noteBox.height).toBeGreaterThanOrEqual(44);

  await folder.click();
  await expect(page.locator('#folder-name')).toBeVisible();
});
