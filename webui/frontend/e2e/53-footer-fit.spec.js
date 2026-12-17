import { expect, test } from '@playwright/test';
import { prepareMonos } from './support/monos.js';

// The phone's foot is three rows now, so Settings stays in reach even on a short screen.
test('меню слева на низком телефоне: «Настройки» на месте', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 390, height: 420 });
  await page.goto('/');
  await page.getByRole('button', { name: /Open sidebar/ }).first().click();
  const settings = page.getByRole('button', { name: 'Settings', exact: true }).last();
  await settings.scrollIntoViewIfNeeded();
  const box = await settings.boundingBox();
  expect(box.y + box.height).toBeLessThanOrEqual(420);
  await settings.click();
  await expect(page.getByTestId('storage-section')).toBeVisible();
});

// The list of Settings parts follows the page to its very end, and a chosen part stays marked.
test('настройки: внизу страницы отмечена та часть, что на экране, выбранная часть остаётся отмеченной', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/settings');
  // Settings is a lazy route: the scroll container exists only once it has mounted.
  await page.getByTestId('settings-nav').waitFor({ state: 'attached' });
  const nav = page.getByTestId('settings-nav');
  const buttons = nav.getByRole('button');
  const count = await buttons.count();
  await page.evaluate(() => { const sc = document.querySelector('main [class*="overflow-y-auto"]'); sc.scrollTop = sc.scrollHeight; });
  // The marked part is on screen: the list used to mark the last part in the list even when the window showed
  // sync settings, and the mark then named something the reader could not see.
  // Polled, because a scroll event is delivered on the next frame and the page cannot mark a section inside the
  // same evaluate that scrolled it; reading at once measured the mark from before the scroll.
  await expect.poll(() => page.evaluate(() => {
    const sc = document.querySelector('main [class*="overflow-y-auto"]');
    const marked = document.querySelector('[data-testid="settings-nav"] [aria-current="true"]');
    const id = marked?.getAttribute('data-nav-id') || '';
    const section = document.getElementById(id);
    if (!section) return false;
    const a = section.getBoundingClientRect();
    const b = sc.getBoundingClientRect();
    return Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 40;
  }), { timeout: 5000, message: 'the marked part of Settings is the part on screen' }).toBe(true);
  await buttons.nth(count - 2).click();
  await expect(buttons.nth(count - 2)).toHaveAttribute('aria-current', 'true');
  await buttons.nth(0).click();
  await expect(buttons.nth(0)).toHaveAttribute('aria-current', 'true');
});

// Narrow window: the strip keeps the marked part in sight, so the list does not seem to fly away to the left.
test('настройки на узком окне: отмеченная часть всегда видна в полосе', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/settings');
  await page.getByTestId('settings-nav').waitFor({ state: 'attached' });
  // Scroll to the end with the wheel, where Help becomes the marked part: page.evaluate after a
  // 360px scroll hung Chromium on the Linux CI. The strip then has to bring it into view;
  // clicking the clipped last button is a different problem.
  await page.mouse.move(180, 400);
  await page.mouse.wheel(0, 100000);
  const strip = page.getByTestId('settings-nav');
  const mark = strip.locator('[aria-current="true"]');
  await expect.poll(async () => {
    const s = await strip.boundingBox();
    const m = await mark.boundingBox();
    return Boolean(s && m && m.x >= s.x - 1 && m.x + m.width <= s.x + s.width + 1);
  }, { timeout: 5000, message: 'the marked part is inside the strip' }).toBe(true);
});
