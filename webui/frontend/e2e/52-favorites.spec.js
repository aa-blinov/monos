import { expect, test } from '@playwright/test';
import { prepareMonos } from './support/monos.js';

// Favorites are their own list under Other, apart from the pinned notes: marked from the note's ··· menu,
// opened from the list, taken off with the star.
test('избранное: пометка в меню заметки, отдельный список, снятие звездой', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1400, height: 800 });
  const title = `Fav ${Date.now()}`;
  await page.request.post('/api/notes/create', { data: { title, category: 'Board', tags: [], content: 'text' } });
  await page.goto('/');
  await page.locator('main [role=list]').getByText(title).first().click();
  await page.getByTestId('editor-more').click();
  await page.getByTestId('menu-favorite').click();
  await expect(page.getByTestId('editor-more').first()).toBeVisible();

  await page.getByTestId('open-more').click();
  await page.getByTestId('open-favorites').click();
  const row = page.getByTestId('favorite-row').filter({ hasText: title });
  await expect(row).toHaveCount(1);
  // A list reads from its left edge: the name sat in the middle of the row, where nothing else in the app is.
  const rowBox = await row.boundingBox();
  const nameBox = await row.getByText(title, { exact: true }).boundingBox();
  expect(nameBox.x - rowBox.x).toBeLessThan(rowBox.width / 4);
  // A favourite is not a pin: the pinned list of the sidebar does not hold it.
  await expect(page.getByTestId('pinned-list').getByText(title)).toHaveCount(0);

  await row.getByTestId('favorite-remove').click();
  await expect(row).toHaveCount(0);
});

// The same mark from the sidebar: a note in the pinned list is right-clicked, and "Add to favorites" writes the
// property into the file and puts the note into the list under Other.
test('избранное: ПКМ по заметке в боковой панели добавляет её в список', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1400, height: 800 });
  const title = `Sidebar fav ${Date.now()}`;
  const created = await (await page.request.post('/api/notes/create', { data: { title, category: 'Board', tags: [], content: 'text' } })).json();
  await page.request.put(`/api/file/metadata?path=${encodeURIComponent(created.path)}`, { data: { pinned: true } });
  await page.goto('/');

  const item = page.getByTestId('pinned-list').getByRole('button', { name: new RegExp(title) });
  await expect(item).toBeVisible();
  await item.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add to favorites' }).click();

  // The mark is in the note itself, not in the browser.
  await expect.poll(async () => String((await (await page.request.get(`/api/file?path=${encodeURIComponent(created.path)}`)).json()).content)).toContain('monos-favorite');

  await page.getByTestId('open-more').click();
  await page.getByTestId('open-favorites').click();
  await expect(page.getByTestId('favorite-row').filter({ hasText: title })).toHaveCount(1);
});

// A note is unpinned from the main board itself: right click on its card, and the sidebar's list follows.
test('доска: ПКМ по карточке открепляет заметку и в боковой панели тоже', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1400, height: 800 });
  const title = `Board unpin ${Date.now()}`;
  const created = await (await page.request.post('/api/notes/create', { data: { title, category: 'Board', tags: [], content: 'text' } })).json();
  await page.request.put(`/api/file/metadata?path=${encodeURIComponent(created.path)}`, { data: { pinned: true } });
  await page.goto('/');
  const sidebarItem = page.getByTestId('pinned-list').getByRole('button', { name: new RegExp(title) });
  await expect(sidebarItem).toBeVisible();
  const marks = page.locator('main').getByTestId('card-pinned');
  const before = await marks.count();
  await page.locator('main [role=list]').getByText(title).first().click({ button: 'right' });
  await page.getByTestId('card-pin-toggle').click();
  await expect(sidebarItem).toHaveCount(0);
  await expect(marks).toHaveCount(before - 1);
});

// The Properties table appears in Other as soon as a note has a property of its own.
test('инструменты: таблица свойств появляется, когда у заметки есть своё свойство', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1400, height: 800 });
  const created = await (await page.request.post('/api/notes/create', { data: { title: `Props ${Date.now()}`, category: 'Board', tags: [], content: 'text' } })).json();
  await page.request.put(`/api/file/property?path=${encodeURIComponent(created.path)}`, { data: { key: 'Jhopa', type: 'text', value: 'Piska' } });
  await page.goto('/');
  await page.getByTestId('open-more').click();
  await expect(page.getByTestId('open-properties')).toBeVisible();
});

// The Other menu has many items now: on a short window it scrolls inside itself instead of leaving the screen.
test('раздел «Библиотека» на низком окне не выходит за экран', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1300, height: 520 });
  await page.goto('/');
  await page.getByTestId('open-more').click();
  const menu = page.getByTestId('more-menu');
  await expect(menu).toBeVisible();
  const box = await menu.boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(520);
});

// The More tools menu of the editor stays on the screen on a short window and a phone.
test('меню редактора «Ещё» не выходит за экран на телефоне', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 375, height: 560 });
  const title = `Menu fit ${Date.now()}`;
  await page.request.post('/api/notes/create', { data: { title, category: 'Board', tags: [], content: 'text' } });
  await page.goto('/');
  await page.locator('main [role=list]').getByText(title).first().click();
  await page.locator('[data-more-tools] button[aria-haspopup="menu"]').click();
  const box = await page.locator('[role="menu"]').first().boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(375);
  expect(box.y + box.height).toBeLessThanOrEqual(560);
});

// One pin, three readers: unpinned in the sidebar, the open note's own button follows at once.
test('закрепление: открепили в боковой панели, кнопка в открытой заметке сразу снята', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1400, height: 800 });
  const title = `Pin sync ${Date.now()}`;
  const created = await (await page.request.post('/api/notes/create', { data: { title, category: 'Board', tags: [], content: 'text' } })).json();
  await page.request.put(`/api/file/metadata?path=${encodeURIComponent(created.path)}`, { data: { pinned: true } });
  await page.goto('/');
  await page.locator('main [role=list]').getByText(title).first().click();
  const pin = page.getByTestId('property-pin');
  await expect(pin).toHaveAttribute('aria-pressed', 'true');
  const item = page.getByTestId('pinned-list').getByRole('button', { name: new RegExp(title) });
  await item.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Unpin Note' }).click();
  await expect(pin).toHaveAttribute('aria-pressed', 'false');
  // The open note does not write the old flag back over the sidebar's change: prove it with a save
  // cycle of its own — a letter typed now lands on disk with the sidebar's flag, not the editor's old one.
  const onDisk = async () => String((await (await page.request.get(`/api/file?path=${encodeURIComponent(created.path)}`)).json()).content);
  await page.getByTestId('rich-editor-input').locator('p').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type('x');
  await expect.poll(async () => {
    const content = await onDisk();
    return content.includes('textx') && !/pinned: true/.test(content);
  }, { timeout: 10_000 }).toBe(true);
  // And back: pinning from the note reaches the sidebar.
  await pin.click();
  await expect(page.getByTestId('pinned-list').getByRole('button', { name: new RegExp(title) })).toBeVisible();
  // The file agrees with what is shown.
  await expect.poll(async () => String((await (await page.request.get(`/api/file?path=${encodeURIComponent(created.path)}`)).json()).content)).toMatch(/pinned: true/);
});
