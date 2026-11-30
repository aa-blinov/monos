import { expect, test } from '@playwright/test';
import { prepareMonos } from './support/monos.js';

// The palette promises "run commands", so a command is found by the words a person types, not only by its label.
test('the palette finds a command by a word its label does not contain', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');

  const search = page.getByRole('combobox').first();
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog')).toBeVisible();

  // "commit" is nowhere in the plain "Sync now" label: before, such a word answered with notes and templates only.
  await search.fill('commit');
  const sync = page.getByRole('option', { name: /Sync now/i });
  await expect(sync).toBeVisible();
  await expect(sync).toContainText(/Send changes and receive/i);

  await search.fill('git');
  await expect(page.getByRole('option', { name: /Sync now/i })).toBeVisible();

  await search.fill('palette');
  await expect(page.getByRole('option', { name: /Change colour theme/i })).toBeVisible();

  // A command that has a key says which one.
  await search.fill('note');
  await expect(page.getByRole('option', { name: /New note/i }).first()).toContainText(/⌘N|Ctrl\+N/);
});

// "?" is the cheat sheet, not the beginning of the whole Help.
test('"?" opens the table of keys', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.locator('main').click();
  await page.keyboard.press('?');
  await expect(page).toHaveURL(/\/help/);
  await expect(page.getByText('Keyboard shortcuts').first()).toBeVisible();
  // And it knows about sync: the key lives beyond the palette too.
  await expect(page.getByText(/⌘⇧S|Ctrl\+Shift\+S/).first()).toBeVisible();
});

// Where the changes are in the repository is said in the note, not behind Settings.
test('the note says nothing about git while there is no repository', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const stamp = Date.now();
  await page.request.post('/api/notes/create', { data: { title: `Git ${stamp}`, category: '', tags: [], content: 'text' } });
  await page.goto('/');
  await page.getByRole('button', { name: new RegExp(`Git ${stamp}`) }).first().click();
  await expect(page.getByTestId('editor-footer')).toBeVisible();
  // The stand's fixture runs without a repository: there is nothing to confirm, so there is no mark.
  await expect(page.getByTestId('footer-git-state')).toHaveCount(0);
});

// The notes folder in Settings is a place, not a dead line of text: the strip names it and copies it, and the
// section below is where it changes.
test('the notes folder in Settings is named, copyable, and changed in its own section', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/settings');
  await expect(page.getByTestId('settings-status-folder')).toBeVisible();
  await page.getByTestId('settings-nav').getByRole('button', { name: /Data|Данные/ }).click();
  await expect(page.getByTestId('storage-section')).toBeInViewport();
  const choose = page.getByTestId('storage-choose');
  await expect(choose).toBeVisible();

  // The framed button keeps air around its words. Written flush against the frame (a host `px-0` beat the kit's own
  // padding) the label ran over the border and «Выбрать папку…» read as a button already pressed, or a broken one.
  const framed = await choose.evaluate((el) => {
    const label = el.querySelector('span');
    const style = getComputedStyle(el);
    return {
      pad: parseFloat(style.paddingLeft) + parseFloat(style.paddingRight),
      overflows: label.scrollWidth > label.clientWidth + 1,
    };
  });
  expect(framed.pad).toBeGreaterThan(8);
  expect(framed.overflows).toBe(false);

  // The two archives are framed buttons; printing every note is a quiet word, because it is the rarest action of the
  // block and a third frame made the pair of archives look like a row of equals.
  for (const id of ['storage-export', 'storage-import']) {
    const framed = await page.getByTestId(id).evaluate((el) => getComputedStyle(el).borderTopWidth);
    expect(parseFloat(framed)).toBeGreaterThan(0);
  }
  // A word button carries a transparent border for the hover plate, so the frame is told apart by its colour.
  const printFrame = await page.getByTestId('storage-print-all').evaluate((el) => getComputedStyle(el).borderTopColor);
  expect(printFrame).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
});

// With a repository the bar answers the question the reader asked: has my writing reached it.
test('the note shows the branch and whether its changes are sent', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const stamp = Date.now();
  await page.request.post('/api/notes/create', { data: { title: `Sent ${stamp}`, category: '', tags: [], content: 'text' } });

  await page.route('**/api/git/status', (route) => route.fulfill({
    json: { initialized: true, status: 'clean', current_branch: 'main', unsent: [], last_sync: '2026-11-30T10:00:00Z' },
  }));
  await page.goto('/');
  await page.getByRole('button', { name: new RegExp(`Sent ${stamp}`) }).first().click();
  const mark = page.getByTestId('footer-git-state');
  await expect(mark).toBeVisible();
  await expect(mark).toHaveAttribute('data-git-kind', 'clean');
  await expect(mark).toHaveAttribute('aria-label', /main/);
  await expect(mark).toHaveAttribute('aria-label', /everything is in the repository/i);

  // One note changed and the same mark says so, in its own colour.
  await page.unroute('**/api/git/status');
  await page.route('**/api/git/status', (route) => route.fulfill({
    json: { initialized: true, status: 'dirty', current_branch: 'main', unsent: ['notes/Sent.md'], last_sync: '2026-11-30T10:00:00Z' },
  }));
  await page.reload();
  await expect(page.getByTestId('footer-git-state')).toHaveAttribute('data-git-kind', 'dirty');
  await expect(page.getByTestId('footer-git-state')).toHaveAttribute('aria-label', /1 change has not left this computer/i);
});
