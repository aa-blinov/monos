import { expect } from '@playwright/test';

export const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';

export async function prepareMonos(page, {
  clipboardText = '',
  clipboardImageBase64 = tinyPngBase64,
} = {}) {
  // Every spec starts from the seeded vault: the fixture restores its snapshot (the backend
  // restarts around the wipe), so notes, settings and modes a previous spec left behind cannot
  // leak into this one and make the result depend on run order.
  const resetPort = Number(process.env.E2E_BACKEND_PORT || 8120) + 1;
  const resetResponse = await page.request.post(`http://127.0.0.1:${resetPort}/reset`, { timeout: 30_000 });
  if (!resetResponse.ok()) {
    // The fixture's own message (a locked vault folder, a busy port) is the diagnosis; without this
    // check it surfaced later as a connection error against some unrelated settings call.
    throw new Error(`Vault reset failed (${resetResponse.status()}): ${await resetResponse.text()}`);
  }

  await page.addInitScript(({ clipboardText, clipboardImageBase64 }) => {
    localStorage.setItem('locale', 'en');
    localStorage.setItem('darkMode', 'true');

    const imageBytes = Uint8Array.from(atob(clipboardImageBase64), (char) => char.charCodeAt(0));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        async read() {
          const blob = new Blob([imageBytes], { type: 'image/png' });
          return [{ types: ['image/png'], getType: async () => blob }];
        },
        async readText() {
          return clipboardText;
        },
        // The page's copies are recorded rather than typed into the real clipboard: a spec asserts what was copied
        // without asking the window manager for the clipboard, which a headless run does not have.
        async writeText(text) {
          window.__monosClipboard = String(text);
        },
      },
    });
  }, { clipboardText, clipboardImageBase64 });

  await page.request.post('/api/settings', {
    data: {
      locale: 'en',
      theme: 'washi',
      fontFamily: 'JetBrains Mono',
      fontSize: 'medium',
      editorFontSize: 'md',
      // The mode a note opens in is a saved preference now: a spec that switches to the Markdown source would leave
      // every later spec opening notes as source, where the visual editor never appears.
      noteMode: 'rich',
      // «Только текст» is saved too, and a spec that turns it on would leave every later spec in a note with no footer
      // and no sidebar to click.
      quietMode: false,
    },
  });
}

// The advanced group in Settings starts closed; a test that needs its sections opens it first.
export async function openAdvancedSettings(page) {
  await page.getByTestId('advanced-settings').evaluate((el) => { el.open = true; });
}

export function uniqueTitle(prefix) {
  return `${prefix} ${Date.now()}-${Math.floor(Math.random() * 1000)}`;
}

export async function createBlankNote(page, title) {
  await page.goto('/');
  // On a phone the board has one way in, in the header; the invitation card among the cards is a desktop thing,
  // because two buttons at once asked the person which one to press.
  const boardButton = page.getByTestId('board-new-note');
  const headerButton = page.getByTestId('header-new-note');
  if (await boardButton.isVisible().catch(() => false)) await boardButton.click();
  else if (await headerButton.isVisible().catch(() => false)) await headerButton.click();
  else await page.locator('main').getByRole('button', { name: /^(\+\s*)?(New note|Note)$/i }).click();
  await page.getByLabel('Name', { exact: true }).fill(title);
  await page.getByRole('button', { name: /^Create$/ }).click();
  await expect(page.locator('[placeholder="Note Title"]')).toHaveValue(title);
}

export async function openNote(page, name) {
  await page.goto('/');
  // The card whose name starts with the title: another note's excerpt may quote the title too
  // ("See [[Rename Me]]"), and that card can come first on the board.
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const any = page.getByRole('button', { name: new RegExp(escaped, 'i') });
  await any.first().waitFor();
  const exact = page.getByRole('button', { name: new RegExp(`^\\s*${escaped}`, 'i') });
  const target = (await exact.count()) > 0 ? exact : any;
  await target.first().click();
  await expect(page.locator('[placeholder="Note Title"]')).toHaveValue(new RegExp(name, 'i'));
}

export async function openBoardCard(page, title, filePath = '') {
  if (filePath) {
    // The board sorts by modification time, and earlier specs leave many notes
    // behind, so an older seeded note can sit out of the rendered cards. Re-saving
    // the same text makes it the most recent note again.
    const query = `path=${encodeURIComponent(filePath)}`;
    const { content } = await (await page.request.get(`/api/file?${query}`)).json();
    await page.request.post(`/api/file?${query}`, { data: { content } });
    await page.request.post(`/api/notes/touch?${query}`);
  }
  await page.goto('/');
  const cardName = new RegExp(`^${escapeRegExp(title)}\\b`);
  const card = page.locator('main').getByRole('button', { name: cardName }).first();
  await expect(card).toBeVisible();
  await card.click();

  // Excerpt hydration can replace a card between Playwright's actionability check and the click. Confirm the
  // navigation, then retry once against a fresh locator if that click landed on the old DOM node.
  if (filePath) {
    const expectedPath = `/notes/${filePath.replace(/^notes\//, '').split('/').map(encodeURIComponent).join('/')}`;
    try {
      await page.waitForURL((url) => url.pathname === expectedPath, { timeout: 4000 });
    } catch {
      const retry = page.locator('main').getByRole('button', { name: cardName }).first();
      await expect(retry).toBeVisible();
      await retry.click();
      await page.waitForURL((url) => url.pathname === expectedPath, { timeout: 8000 });
    }
  }
  const editor = page.getByTestId('editor-shell');
  await expect(editor).toBeVisible();
  await expect(editor.locator('[placeholder="Note Title"]').first()).toHaveValue(new RegExp(escapeRegExp(title)));
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function editorBody(page) {
  return page.locator('.ProseMirror').first();
}

export async function fillEditor(page, content) {
  const editor = editorBody(page);
  await expect(editor).toBeVisible();
  await editor.fill(content);
}

export async function waitForSavedContent(page, notePath, matcher) {
  await expect.poll(async () => {
    const response = await page.request.get(`/api/file?path=${encodeURIComponent(notePath)}`);
    if (!response.ok()) return '';
    return (await response.json()).content || '';
  }).toContain(matcher);
}

export async function dropTinyImage(page, selector = '.ProseMirror') {
  await page.evaluate(({ selector, tinyPngBase64 }) => {
    const target = document.querySelector(selector);
    if (!target) throw new Error(`Missing drop target: ${selector}`);
    const bytes = Uint8Array.from(atob(tinyPngBase64), (char) => char.charCodeAt(0));
    const file = new File([bytes], 'drop.png', { type: 'image/png' });
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }));
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  }, { selector, tinyPngBase64 });
}

// Templates, saved searches, tags, the notes table and the trash sit in the sidebar's "Other" menu.
/**
 * A rare command of the note lives under ⋯: the bottom row keeps what changes the note (folder, tags, due, links), and
 * the rest is named in the menu — on a phone and on a computer alike.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} testid the menu item, such as `menu-export`
 */
export async function pickNoteMenuItem(page, testid) {
  await page.getByTestId('editor-more').click();
  await page.getByTestId(testid).click();
}

export async function openSidebarMore(page) {
  const more = page.getByTestId('open-more');
  if (await more.isVisible()) await more.click();
}

/**
 * Finds a note's row in the sidebar tree, paging folder children in (50 at a time) until it
 * appears. On a long-lived vault the row can sit past the first page — the tree loads lazily by
 * design, so a test that needs the row pages the way a person would.
 *
 * @param {import('@playwright/test').Page} page
 * @param {RegExp} name pattern for the row's accessible name
 * @returns the row locator (first match)
 */
export async function revealTreeRow(page, name) {
  const zone = page.getByTestId('tree-drop-zone');
  const row = zone.getByRole('button', { name }).first();
  for (let round = 0; round < 60; round += 1) {
    if (await row.count()) return row;
    const more = zone.getByRole('button', { name: /\(\d+ (of|из) \d+\)/ }).first();
    if (!(await more.count())) break;
    await more.click();
    await page.waitForTimeout(300);
  }
  return row;
}
