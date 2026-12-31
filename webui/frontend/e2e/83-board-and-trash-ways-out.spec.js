import { expect, test } from '@playwright/test';
import { prepareMonos } from './support/monos.js';

// The board always offers a way to write: the one action a notes app cannot hide.
test('the board offers a way to write on a phone and on a desktop', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  // Desktop: the button stands in the sticky bar, so it stays in sight while the cards scroll.
  await expect(page.getByTestId('board-new-folder')).toBeVisible();
  await expect(page.getByTestId('board-new-note')).toBeVisible();
  await expect(page.getByTestId('board-new-note-fab')).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  // Phone: the same action in the one bar that is always on screen. A floating button over the cards covered the
  // note it was meant to help with, and five readers said so about four rounds running.
  const folderInHeader = page.getByTestId('header-new-folder');
  const createOnPhone = page.getByTestId('mobile-fab-new-note');
  await expect(folderInHeader).toBeVisible();
  await expect(createOnPhone).toBeVisible();
  // The desktop button stays in the markup but gives way to the mobile create action.
  await expect(page.getByTestId('board-new-note')).toBeHidden();
  await expect(page.getByTestId('board-new-note-fab')).toHaveCount(0);
  const box = await createOnPhone.boundingBox();
  expect(box.height).toBeGreaterThanOrEqual(44);
  await createOnPhone.click();
  await expect(page.getByRole('dialog')).toBeVisible();
});

// Fifteen pinned notes took the whole panel on a phone, and the folders started below the fold.
test('on a phone three pinned rows and a way to the rest', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const stamp = Date.now();
  for (let index = 0; index < 5; index += 1) {
    const created = await page.request.post('/api/notes/create', {
      data: { title: `Pinned ${stamp}-${index}`, category: '', tags: [], content: 'pinned' },
    });
    const note = await created.json();
    await page.request.put(`/api/file/metadata?path=${encodeURIComponent(note.path)}`, { data: { pinned: true } });
  }
  await page.goto('/');
  await page.getByRole('button', { name: 'Open sidebar' }).click();
  const list = page.getByTestId('pinned-list');
  await expect(list).toBeVisible();
  // Three notes and the row that folds the rest: the folders stay in sight.
  await expect(list.getByRole('button')).toHaveCount(4);
  await page.getByTestId('pinned-more').click();
  await expect(list.getByRole('button').first()).toBeVisible();
  await expect(page.getByTestId('pinned-more')).toHaveText(/Show fewer|Свернуть/);
});

// "Delete forever" was next to "Restore" with nothing saying where the files wait or whether they expire.
test('the trash says where the files are and when each was deleted', async ({ page }) => {
  await prepareMonos(page);
  const stamp = Date.now();
  const created = await page.request.post('/api/notes/create', { data: { title: `Gone ${stamp}`, category: '', tags: [], content: 'bye' } });
  const note = await created.json();
  await page.request.delete(`/api/file?path=${encodeURIComponent(note.path)}`);
  await page.goto('/trash');
  await expect(page.getByTestId('trash-where')).toContainText('.trash');
  await expect(page.getByText(/Deleted |Удалено /).first()).toBeVisible();
});
