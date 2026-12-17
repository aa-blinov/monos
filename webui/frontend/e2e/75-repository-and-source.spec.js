import { expect, test } from '@playwright/test';
import { createBlankNote, prepareMonos, uniqueTitle } from './support/monos.js';

// The repository can be made from the app now, and the file itself is one click from the note's header.

test('настройки: репозиторий можно завести здесь, а без ключа экран говорит, чего не хватает', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 940 });
  await page.goto('/settings');
  const card = page.getByTestId('create-repo');
  await card.scrollIntoViewIfNeeded();
  await expect(card).toBeVisible();
  await expect(card.getByLabel('Repository name')).toHaveValue('monos-notes');

  await card.getByRole('button', { name: /create repository/i }).click();
  // No key in this vault: the answer names the missing piece instead of failing silently.
  await expect(card.getByRole('alert')).toBeVisible();
});

test('заметка: исходный Markdown открывается кнопкой в шапке и правит файл', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 940 });
  const title = uniqueTitle('Source Note');
  const created = await (await page.request.post('/api/notes/create', {
    data: { title, category: 'Work', tags: ['src'], content: 'first line' },
  })).json();

  await page.goto(`/notes/${created.path.replace(/^notes\//, '').split('/').map(encodeURIComponent).join('/')}`);
  await expect(page.locator('input[placeholder="Note Title"]')).toHaveValue(title);

  const toggle = page.getByTestId('source-toggle');
  await expect(toggle).toBeVisible();
  await toggle.click();

  const raw = page.getByTestId('raw-source');
  await expect(raw).toBeVisible();
  await expect(raw).toHaveValue(/first line/);
  await raw.fill('# Edited by hand\n\nfrontmatter stays: yes\n');
  // The note saves itself a second and a quarter after the last keystroke: poll for the saved text
  // instead of trusting a fixed wait on a loaded runner.
  await expect.poll(async () => String((await (await page.request.get(`/api/file?path=${encodeURIComponent(created.path)}`)).json()).content), { timeout: 10_000 })
    .toContain('Edited by hand');
  await page.locator('input[placeholder="Note Title"]').click();
  // Back to the rich view without losing the text.
  await toggle.click();
  await expect(page.getByTestId('raw-source')).toHaveCount(0);
  await expect(page.getByTestId('rich-editor-surface')).toBeVisible();
});
