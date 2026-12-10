import { expect, test } from '@playwright/test';
import { openBoardCard, prepareMonos } from './support/monos.js';

// На телефоне у действий одна мера: 44px. На десктопе те же кнопки остаются плотными (h-7/h-8),
// поэтому проверяется именно узкое окно: свотчи цвета заметки, строка названия, кнопки вложений
// и значки сохранённых поисков когда-то были 28–35px, и палец промахивался мимо них.
test('телефон: название заметки и свотчи её цвета не ниже 44px', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 390, height: 844 });
  // openBoardCard re-saves the note first: in a full-suite run earlier specs bury Alpha under newer
  // notes, and the plain board card is gone by the time this test looks for it.
  await openBoardCard(page, 'Alpha', 'notes/Work/Alpha.md');

  const title = page.locator('input[placeholder="Note Title"]');
  expect((await title.boundingBox()).height).toBeGreaterThanOrEqual(44);

  await page.getByTestId('editor-more').click();
  await page.getByRole('menuitem', { name: /color|цвет/i }).click();
  const swatches = page.getByTestId('property-panel').getByRole('button', { name: /^Apply /i });
  await expect(swatches.first()).toBeVisible();
  const boxes = await swatches.evaluateAll((buttons) => buttons.map((button) => {
    const box = button.getBoundingClientRect();
    return { width: box.width, height: box.height };
  }));
  expect(boxes.length).toBeGreaterThanOrEqual(5);
  for (const box of boxes) {
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
});

test('телефон: кнопки внутри поля поиска — полной высоты поля (44px)', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('searchbox').first().fill('release');
  // Кнопки рисует кит внутри поля: сохранение — трейлинг-слот шапки, очистка — кнопка кита.
  // В высоту поле уже 44px, а кнопки были 24px — промахнуться можно было только по вертикали.
  // По ширине поле в шапке телефона ~170px: две кнопки по 44px оставили бы тексту 26px и
  // обрезали запрос (замерено), поэтому ширина остаётся китовской от 24px (минимум WCAG 2.5.8).
  for (const [name, locator] of [
    ['close-search', page.getByRole('button', { name: /close search|закрыть поиск/i })],
    ['save-current-search', page.getByTestId('save-current-search')],
  ]) {
    await expect(locator).toBeVisible();
    const box = await locator.boundingBox();
    expect(box.height, name).toBeGreaterThanOrEqual(44);
    expect(box.width, name).toBeGreaterThanOrEqual(24);
  }
});

test('телефон: кнопки вложений в режиме выбора не ниже 44px', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const png = { path: 'notes/Docs/_attachments/a.png', name: 'a.png', kind: 'image', folder: 'notes/Docs', size: 2048, modified: new Date().toISOString() };
  await page.route('**/api/attachments/all', (route) => route.fulfill({
    json: {
      lockedNotes: 0,
      items: [
        { ...png, usedBy: [{ path: 'notes/Docs/Plan.md', title: 'Plan' }] },
        // «Review unused» и «Select» видны только когда есть неиспользуемые файлы.
        { ...png, path: 'notes/Docs/_attachments/b.png', name: 'b.png', usedBy: [] },
      ],
    },
  }));
  await page.goto('/attachments');
  await expect(page.getByTestId('attachment-card')).toHaveCount(2);

  const review = page.getByTestId('attachments-review-unused');
  expect((await review.boundingBox()).height).toBeGreaterThanOrEqual(44);

  await page.getByTestId('attachments-select').click();
  await expect(page.getByTestId('attachments-selection-bar')).toBeVisible();
  await page.getByTestId('attachments-select-unused').click();
  for (const testid of ['attachments-select-unused', 'attachments-trash']) {
    expect((await page.getByTestId(testid).boundingBox()).height, testid).toBeGreaterThanOrEqual(44);
  }
});

test('телефон: значки переименования и удаления сохранённого поиска — 44px', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.request.put('/api/saved-searches', { data: { searches: [{ name: 'Touch check', query: 'touch' }] } });
  await page.goto('/');
  await page.waitForTimeout(700);

  // Тумблер сайдбара в DOM один, но вторая (десктопная) копия кнопки скрыта: кликается видимая.
  await page.evaluate(() => {
    const visible = [...document.querySelectorAll('button')]
      .filter((button) => /sidebar/i.test(button.getAttribute('aria-label') || ''))
      .find((button) => button.getBoundingClientRect().width > 0);
    visible?.click();
  });
  await page.waitForTimeout(500);
  await page.getByTestId('open-more').click({ timeout: 5000 });
  await page.getByTestId('open-saved-searches').click({ timeout: 5000 });
  await expect(page.getByTestId('saved-search-rename')).toBeVisible();

  for (const testid of ['saved-search-rename', 'saved-search-delete']) {
    const box = await page.getByTestId(testid).boundingBox();
    expect(box.width, testid).toBeGreaterThanOrEqual(44);
    expect(box.height, testid).toBeGreaterThanOrEqual(44);
  }
});
