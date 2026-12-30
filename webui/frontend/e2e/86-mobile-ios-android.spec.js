import { expect, test } from '@playwright/test';
import { prepareMonos } from './support/monos.js';

const VIEWPORTS = [
  { name: 'iPhone SE', width: 375, height: 667 },
  { name: 'iPhone 15', width: 390, height: 844 },
  { name: 'iPhone Pro Max', width: 430, height: 932 },
  { name: 'Android compact', width: 360, height: 740 },
  { name: 'Phone landscape', width: 844, height: 390 },
];

async function createRichMobileNote(page) {
  const created = await (await page.request.post('/api/notes/create', {
    data: {
      title: 'Mobile Kitchen Sink',
      category: 'Phone',
      tags: ['ios', 'android'],
      content: [
        '# Mobile check',
        '',
        '- [ ] First task',
        '- [x] Done task',
        '',
        '| Column One | Column Two | Column Three | Column Four | Column Five |',
        '| --- | --- | --- | --- | --- |',
        '| Alpha long cell | Beta long cell | Gamma long cell | Delta long cell | Epsilon long cell |',
        '',
        'See [[Alpha]] for details.',
      ].join('\n'),
    },
  })).json();
  return `/notes/${created.path.replace(/^notes\//, '').split('/').map(encodeURIComponent).join('/')}`;
}

test.beforeEach(async ({ page }) => {
  await prepareMonos(page);
});

for (const vp of VIEWPORTS) {
  test(`${vp.name} (${vp.width}x${vp.height}): без горизонтального переполнения и с крупным шрифтом в полях`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    const route = await createRichMobileNote(page);

    await page.goto('/');
    await expect(page.getByTestId('board-toolbar')).toBeVisible();
    let overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(overflow, 'board overflow').toBe(false);

    if (vp.width < 640) {
      const smallFonts = await page.evaluate(() => [...document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=range]), textarea, select')]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && !el.closest('[inert]');
        })
        .map((el) => ({ tag: el.tagName, name: el.getAttribute('data-testid') || el.getAttribute('aria-label') || '', size: parseFloat(getComputedStyle(el).fontSize) }))
        .filter((item) => item.size < 16));
      expect(smallFonts, 'board inputs >= 16px').toEqual([]);
    }

    await page.goto(route);
    await expect(page.getByTestId('rich-editor-input')).toBeVisible();
    overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(overflow, 'editor overflow').toBe(false);

    await page.goto('/settings');
    await expect(page.getByTestId('appearance-section')).toBeVisible();
    overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(overflow, 'settings overflow').toBe(false);
  });
}

test('iPhone/Android: theme-color обновляется при смене темы', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/settings');
  await expect(page.getByTestId('appearance-section')).toBeVisible();
  const before = await page.locator('meta[name="theme-color"]').getAttribute('content');
  const darkButton = page.getByRole('button', { name: /^(dark|тёмная|темная)$/i }).first();
  const lightButton = page.getByRole('button', { name: /^(light|светлая)$/i }).first();
  await darkButton.click();
  const darkColor = await page.locator('meta[name="theme-color"]').getAttribute('content');
  await lightButton.click();
  const lightColor = await page.locator('meta[name="theme-color"]').getAttribute('content');
  expect(before).toBeTruthy();
  expect(darkColor).not.toBe(lightColor);
});

test('iPhone/Android: кнопка действий в строке сайдбара открывает меню >= 44px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await createRichMobileNote(page);
  await page.goto('/');
  await page.getByRole('button', { name: /open sidebar|открыть боковую/i }).click();
  const actionsBtn = page.getByTestId('tree-row-actions').first();
  await expect(actionsBtn).toBeVisible();
  const btnBox = await actionsBtn.boundingBox();
  expect(btnBox.width).toBeGreaterThanOrEqual(44);
  expect(btnBox.height).toBeGreaterThanOrEqual(44);
  await actionsBtn.click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const smallItems = await menu.evaluate((el) => [...el.querySelectorAll('[role="menuitem"]')]
    .map((item) => { const r = item.getBoundingClientRect(); return { h: Math.round(r.height), text: item.textContent?.trim() }; })
    .filter((item) => item.h < 44));
  expect(smallItems).toEqual([]);
});

test('iPhone/Android: safe-area отступы и высота клавиатуры удерживают шапку и подвал в кадре', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const route = await createRichMobileNote(page);
  await page.goto(route);
  await expect(page.getByTestId('editor-footer')).toBeVisible();

  await page.evaluate(() => {
    document.documentElement.style.setProperty('--safe-top', '47px');
    document.documentElement.style.setProperty('--safe-bottom', '34px');
  });
  const headerPadTop = await page.locator('.window-editor-bar').evaluate((el) => parseFloat(getComputedStyle(el).paddingTop));
  const footerBox = await page.getByTestId('editor-footer').boundingBox();
  const footerBtnBox = await page.getByTestId('property-tags-button').boundingBox();
  expect(headerPadTop).toBeGreaterThanOrEqual(47);
  expect(footerBtnBox.height).toBeGreaterThanOrEqual(44);
  expect(footerBox.y + footerBox.height - (footerBtnBox.y + footerBtnBox.height)).toBeGreaterThanOrEqual(33);

  await page.evaluate(() => {
    document.documentElement.setAttribute('data-keyboard', '');
    document.documentElement.style.setProperty('--visual-viewport-height', '460px');
  });
  const footerAfterKb = await page.getByTestId('editor-footer').boundingBox();
  expect(footerAfterKb.y + footerAfterKb.height).toBeLessThanOrEqual(462);
});
