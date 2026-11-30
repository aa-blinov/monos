import { expect, test } from '@playwright/test';
import { prepareMonos } from './support/monos.js';

// The Help opens from its own part of Settings, lists every topic, and its search jumps to the topic it found.
test('справка: открывается из настроек, ищет и переходит к теме', async ({ page }) => {
  await prepareMonos(page);
  await page.goto('/settings');
  await page.getByTestId('settings-open-help').click();

  await expect(page).toHaveURL(/\/help$/);
  await expect(page.locator('#help-faq')).toBeAttached();
  await page.getByTestId('help-search').fill('passphrase');
  const results = page.getByTestId('help-results').locator('button');
  await expect(results.first()).toBeVisible();
  await results.filter({ hasText: 'I forgot' }).click();

  await expect(page.getByTestId('help-search')).toHaveValue('');
  await expect(page.locator('#help-faq-forgot-password')).toBeInViewport();
});

// The help is set at the measure of a note, and now in the note's letter too: at 14px inside the note's 46rem a line
// held about a hundred characters, so three readers of a review said the text ran as wide as before, only smaller.
test('справка набрана мерой и буквой заметки', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/help');

  const measured = await page.locator('.help-body p').first().evaluate((el) => {
    const body = el.closest('.help-body');
    const style = getComputedStyle(el);
    const root = getComputedStyle(document.documentElement);
    return {
      fontSize: parseFloat(style.fontSize),
      noteFontSize: parseFloat(root.getPropertyValue('--editor-font-size')) || 16,
      bodyWidth: body.getBoundingClientRect().width,
    };
  });

  expect(measured.fontSize).toBe(measured.noteFontSize);
  // 46rem is the «Snug» content width the note uses by default.
  expect(measured.bodyWidth).toBeLessThanOrEqual(46 * measured.noteFontSize + 1);
});
