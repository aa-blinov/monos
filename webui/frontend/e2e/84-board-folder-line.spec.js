import { expect, test } from '@playwright/test';
import { prepareMonos } from './support/monos.js';

// The line says where the notes live. Outside the desktop shell the app does not ask: a browser on a phone cannot
// reveal a folder, and the route answers to this computer only. The stand-in below is the shell's own door, and it
// is written inside addInitScript because a function argument does not survive the trip into the page.
const standInShell = async (page) => {
  await page.addInitScript(() => {
    window.monosMenu = {
      setLocale() {},
      setState() {},
      onCommand() { return () => {}; },
      reveal() {},
    };
  });
};

test('доска называет папку заметок на первом экране, выше карточек', async ({ page }) => {
  await prepareMonos(page);
  await standInShell(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');

  const line = page.getByTestId('board-storage');
  await expect(line).toBeVisible();
  // The whole path, not its last steps: a path cut by `…` was one nobody could check in Finder.
  await expect(line).toContainText('/notes');
  await expect(line).toContainText('/');

  const lineBox = await line.boundingBox();
  const firstCard = await page.getByRole('button', { name: /Alpha/ }).first().boundingBox();
  expect(lineBox.y + lineBox.height).toBeLessThan(firstCard.y);
  // And it stays on the first screen: at the foot of a long board nobody reached it.
  expect(lineBox.y).toBeLessThan(300);
});

test('на телефоне та же строка в одну строку и ведёт к полному пути', async ({ page }) => {
  await prepareMonos(page);
  await standInShell(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');

  const line = page.getByTestId('board-storage');
  await expect(line).toBeVisible();
  const box = await line.boundingBox();
  // One line: four rows of bookkeeping pushed the first card to the middle of the screen.
  expect(box.height).toBeLessThan(40);

  await line.getByRole('button').click();
  await expect(page).toHaveURL(/\/settings/);
  await expect(page.getByTestId('storage-folder')).toBeVisible();
  await expect(page.getByTestId('storage-copy-path')).toBeVisible();
});
