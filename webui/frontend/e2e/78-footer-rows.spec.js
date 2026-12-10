import { expect, test } from '@playwright/test';
import { prepareMonos } from './support/monos.js';

// The foot of the sidebar: one size for every row, and a mark on the place the reader is standing in. Without the
// mark the row said nothing while four different screens lived behind it.
test('подвал боковой панели: строки одного размера, а открытое место отмечено', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/templates');
  await expect(page.getByRole('heading', { name: /Templates|Шаблоны/ }).first()).toBeVisible();

  const library = page.getByTestId('open-more');
  await expect(library).toHaveAttribute('aria-current', 'page');

  await library.click();
  // The open place is the one in bold, and a check stands where its own icon was; the others keep theirs.
  await expect(page.getByTestId('open-templates')).toHaveClass(/font-bold/);
  await expect(page.getByTestId('open-trash')).not.toHaveClass(/font-bold/);
  await page.keyboard.press('Escape');

  // Settings is a place of its own, so it carries the mark too.
  await page.goto('/settings');
  const settingsRow = page.getByTestId('sidebar-shell').getByRole('button', { name: /^(Settings|Настройки)$/ });
  await expect(settingsRow).toHaveAttribute('aria-current', 'page');

  // Every row of the foot is set the same way: the sync row used to be a whisper beside a 14px row.
  await page.goto('/');
  const sizes = await page.getByTestId('sidebar-shell').evaluate((shell) => {
    const rows = [...shell.querySelectorAll('button')].filter((row) => {
      const text = row.textContent.trim();
      return /^(Library|Библиотека|Settings|Настройки|Sync|Синхронизировать)/.test(text);
    });
    return rows.map((row) => {
      const span = row.querySelector('span.truncate') || row;
      const style = getComputedStyle(span);
      return { text: row.textContent.trim(), size: style.fontSize, transform: style.textTransform };
    });
  });
  expect(sizes.length).toBeGreaterThanOrEqual(2);
  const first = sizes[0];
  for (const row of sizes) {
    expect(row.size, row.text).toBe(first.size);
    expect(row.transform, row.text).toBe(first.transform);
  }
});

test('дерево не несёт двойного левого отступа', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const left = await page.getByTestId('tree-drop-zone').evaluate((zone) => {
    const row = zone.querySelector('button');
    const style = getComputedStyle(row);
    return row.getBoundingClientRect().x + Number.parseFloat(style.paddingLeft);
  });
  expect(left).toBe(16);
});

test('закреплённые не отодвигают дерево большим пустым промежутком', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const title of ['Pin one', 'Pin two']) {
    const note = await (await page.request.post('/api/notes/create', { data: { title, category: 'Daily', tags: [], content: 'Текст.' } })).json();
    await page.request.put(`/api/file/metadata?path=${encodeURIComponent(note.path)}`, { data: { pinned: true } });
  }
  await page.goto('/');
  await expect(page.getByTestId('pinned-list')).toBeVisible();
  const gap = await page.evaluate(() => {
    const pinned = document.querySelector('[data-testid="pinned-list"]').getBoundingClientRect().bottom;
    const first = document.querySelector('[data-testid="tree-drop-zone"] button').getBoundingClientRect().top;
    return first - pinned;
  });
  expect(gap).toBeLessThanOrEqual(48);
});

// The phone's foot names its buttons under the icons: a word cut to «Истор…» names nothing, so no word is cut.
test('телефон: подписи в нижней панели заметки не обрезаны', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.request.post('/api/notes/create', { data: { title: `Foot ${Date.now()}`, category: 'Board', tags: ['tag'], content: 'text' } });
  await page.goto('/notes/Board');
  await page.waitForTimeout(500);
  const created = await page.request.post('/api/notes/create', { data: { title: `Foot two ${Date.now()}`, category: 'Board', tags: ['tag'], content: 'text [[Welcome]]' } });
  const note = await created.json();
  await page.goto(`/${note.path}`);
  await page.getByTestId('editor-footer').waitFor();

  const words = await page.getByTestId('editor-footer').evaluate((footer) => {
    return [...footer.querySelectorAll('button span.w-full')]
      .filter((label) => label.textContent.trim() && getComputedStyle(label).display !== 'none')
      .map((label) => ({ text: label.textContent.trim(), cut: label.scrollWidth > label.clientWidth + 1 }));
  });
  // The names are there to begin with: an empty list would pass the check without saying anything. A phone's bar keeps
  // what changes the note — folder, tags, due, links, and the menu; the rest is named under «…».
  expect(words.length).toBeGreaterThanOrEqual(4);
  expect(words.map((word) => word.text).join(' ')).toMatch(/Folder|Папка/);
  expect(words.filter((word) => word.cut)).toEqual([]);

  // A word can escape its button without being cut: at 390px the folder cell was shrink-to-content (44px),
  // «Folder» is wider than that, and the overflow painted over the tag icon while scrollWidth still equalled
  // clientWidth. So the check is geometric: every visible word sits inside its own button, and no two
  // visible footer buttons overlap each other.
  const geometry = await page.getByTestId('editor-footer').evaluate((footer) => {
    const visible = [...footer.querySelectorAll('button')].filter((button) => button.getBoundingClientRect().width > 0);
    const boxes = visible.map((button) => {
      const box = button.getBoundingClientRect();
      return { id: button.getAttribute('data-testid') || button.getAttribute('aria-label') || '', left: box.left, right: box.right };
    });
    const wordsOut = visible.flatMap((button) => {
      const box = button.getBoundingClientRect();
      return [...button.querySelectorAll('span.w-full')]
        .filter((label) => label.textContent.trim() && getComputedStyle(label).display !== 'none')
        .map((label) => {
          const word = label.getBoundingClientRect();
          return {
            text: label.textContent.trim(),
            inside: word.left >= box.left - 1 && word.right <= box.right + 1,
          };
        });
    });
    return { boxes, wordsOut };
  });
  expect(geometry.wordsOut.length).toBeGreaterThanOrEqual(4);
  expect(geometry.wordsOut.filter((word) => !word.inside)).toEqual([]);
  const sorted = [...geometry.boxes].sort((a, b) => a.left - b.left);
  for (let i = 1; i < sorted.length; i += 1) {
    expect(sorted[i].left, sorted[i].id).toBeGreaterThanOrEqual(sorted[i - 1].right - 1);
  }
});
