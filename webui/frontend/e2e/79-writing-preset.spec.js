import { expect, test } from '@playwright/test';
import { prepareMonos } from './support/monos.js';

// Prose wants its own face, measure and leading, and the person writing prose should not leave the note to find
// them: the preset is one press in the row over the text, and it means the same as the button in Settings.
test('пресет для письма: одна кнопка над текстом переводит заметку на засечки и узкую меру', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const created = await (await page.request.post('/api/notes/create', { data: { title: `Prose ${Date.now()}`, category: 'Board', tags: [], content: 'Первая строка прозы.' } })).json();
  await page.goto(`/${created.path}`);
  await expect(page.locator('.ProseMirror').first()).toBeVisible();

  const preset = page.getByTestId('writing-preset-button');
  await expect(preset).toBeVisible();
  await expect(preset).toHaveAttribute('aria-label', /пресет|preset/i);

  const before = await page.evaluate(() => getComputedStyle(document.querySelector('.ProseMirror')).fontFamily);

  await preset.click();

  // The text itself changes face on the spot, before anything is saved: prose in a mono face reads as a terminal.
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector('.ProseMirror')).fontFamily)).not.toBe(before);

  // The press reached the settings, not just the screen: the saved preference is the serif face and the narrow
  // measure. The page sends a choice a moment after it changes, so the answer is polled rather than read once.
  await expect.poll(async () => {
    const saved = await (await page.request.get('/api/settings')).json();
    return `${saved.fontFamily}|${saved.contentWidth}`;
  }, { timeout: 5000 }).toBe('Source Serif 4|narrow');
});
