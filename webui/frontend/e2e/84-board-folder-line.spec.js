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
  // A sentence about a place, not a path dump: the folder's last steps, and the whole path in the tooltip. A monospace
  // line in caps read as a diagnostic printout, and the person came to check a place, not a string.
  const path = page.getByTestId('board-storage-path');
  await expect(path).toContainText('/notes');
  await expect(path).toHaveAttribute('title', /notes/);
  await expect(path).toHaveAttribute('title', /\//);
  // Set in the interface's letter, not the code letter: a path in a mono line read as a printout. The stand runs on the
  // mono family, so the check is that the place and the sentence beside it share one letter.
  const letters = await page.evaluate(() => {
    const place = document.querySelector('[data-testid="board-storage-path"]');
    const sentence = place.parentElement.querySelector('span');
    return { place: getComputedStyle(place).fontFamily, sentence: getComputedStyle(sentence).fontFamily };
  });
  expect(letters.place).toBe(letters.sentence);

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
