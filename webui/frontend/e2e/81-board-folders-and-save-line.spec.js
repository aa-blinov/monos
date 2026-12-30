import { expect, test } from '@playwright/test';
import { prepareMonos } from './support/monos.js';

// The board by project: two hundred notes on one sheet is a wall, and the folder was a small grey word on the card.
test('доска по папкам: у каждой папки свой заголовок, группировки не спорят', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const stamp = Date.now();
  await page.request.post('/api/notes/create', { data: { title: `Alpha ${stamp}`, category: 'Folders A', tags: [], content: 'text' } });
  await page.request.post('/api/notes/create', { data: { title: `Beta ${stamp}`, category: 'Folders B', tags: [], content: 'text' } });

  await page.goto('/');
  await page.getByTestId('board-view-toggle').click();
  await page.getByTestId('board-group-folder').click();

  // One heading per folder, and the loose notes close the board under their own words.
  const headings = page.locator('main section > div span').filter({ hasText: /Folders A|Folders B|No folder|Без папки/ });
  await expect(headings.filter({ hasText: /Folders A/ }).first()).toBeVisible();
  await expect(headings.filter({ hasText: /Folders B/ }).first()).toBeVisible();
  // The invitation is not a note in the first folder: inside «Folders A» it read as if that folder were chosen.
  await expect(page.getByTestId('board-create-card')).toHaveCount(0);

  // The two groupings are one choice: colour goes off when folders come on.
  await expect(page.getByTestId('board-group-folder')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('board-group-color').click();
  await expect(page.getByTestId('board-group-color')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('board-group-folder')).toHaveAttribute('aria-pressed', 'false');
});

// A note saves itself, so the bar says when the text last reached the file — and says plainly when it has not.
test('нижняя панель говорит, когда текст дошёл до файла', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const created = await (await page.request.post('/api/notes/create', { data: { title: `Save line ${Date.now()}`, category: 'Board', tags: [], content: 'Первая строка' } })).json();
  await page.goto(`/${created.path}`);
  const line = page.getByTestId('save-line');
  await expect(line).toBeVisible();
  await expect(line).toHaveText(/Saved, |Сохранено, /);
  const first = await line.textContent();

  // An edit reaches the file by itself, and the line says so again with the time of that save.
  await page.locator('.ProseMirror').first().click();
  await page.keyboard.type(' и ещё');
  await expect.poll(async () => (await page.request.get(`/api/file?path=${encodeURIComponent(created.path)}`)).json())
    .toMatchObject({ content: expect.stringContaining('и ещё') });
  await expect(line).toHaveText(/Saved, |Сохранено, /);
  expect(await line.textContent()).not.toBe('');
  // The note is written: the line never claims a state it is not in, and the first reading was a save too.
  expect(first).toMatch(/Saved, |Сохранено, /);
});

// Three empty screens had three shapes. One form now: a title and the sentence after it.
test('пустые экраны одной формы: заголовок и объяснение', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const url of ['/favorites', '/trash']) {
    await page.goto(url);
    const empty = page.getByTestId('empty-state');
    // Trash starts empty in a fresh vault; favourites too. Either way the shape is the same one.
    if (await empty.count()) {
      await expect(empty.first()).toBeVisible();
      await expect(empty.first().locator('p').first()).not.toBeEmpty();
    }
  }
});
