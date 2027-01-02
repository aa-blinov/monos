import { test, expect } from '@playwright/test';
import { installMotionRecorder, motionOf } from './support/motion-recorder.js';

// One motion system, measured in a real browser: what moved after an action, and for how long. Class names in the markup
// prove nothing here: a Svelte transition can be written down and never play.

const BOOTSTRAP_TOKEN = process.env.CLOUD_E2E_BOOTSTRAP_TOKEN || 'monos-cloud-e2e-bootstrap';
const ORIGIN = `http://localhost:${Number(process.env.CLOUD_E2E_WEB_PORT || 5175)}`;

// exit, fast, base, and the pair for a surface the size of the screen. A spinner is not a transition.
const RHYTHM = [110, 150, 200, 260, 340];
const shifts = (list) => list.filter((entry) => !/^spin$|color|shadow|fill|stroke/.test(entry.name));
const has = (list, target) => shifts(list).some((entry) => entry.target.includes(target));

// The stand is bootstrapped once, and a failed test starts a new worker that could not do it again.
test.describe.configure({ mode: 'serial' });

let state;

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ baseURL: ORIGIN, locale: 'en-US' });
  const page = await context.newPage();
  await page.goto('/bootstrap');
  await page.locator('#cloud-bootstrap-token').fill(BOOTSTRAP_TOKEN);
  await page.locator('#cloud-bootstrap-email').fill('motion@example.test');
  await page.locator('#cloud-bootstrap-password').fill('owner-password-123');
  await page.locator('[data-testid="cloud-bootstrap-form"] button[type="submit"]').click();
  await expect(page.getByTestId('cloud-app-host')).toBeVisible({ timeout: 30_000 });
  for (const path of ['Work/Alpha', 'Work/Beta', 'Gamma', 'Delta']) {
    const created = await page.request.post('/api/cloud/notes', {
      headers: { origin: ORIGIN },
      data: { path: `${path}.md`, content: `---\ntags: [focus]\n---\n\n# One\n\ntext\n\n- [ ] do\n\n## Two\n\nmore\n` },
    });
    expect(created.status()).toBe(201);
  }
  state = await context.storageState();
  await context.close();
});

async function open(browser, options = {}) {
  const context = await browser.newContext({
    baseURL: ORIGIN, locale: 'en-US', storageState: state, viewport: { width: 1280, height: 800 }, ...options,
  });
  await installMotionRecorder(context);
  const page = await context.newPage();
  page.failures = [];
  page.on('pageerror', (error) => page.failures.push(error.message));
  await page.goto('/');
  await expect(page.locator('main .note-card').first()).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(600);
  return page;
}

/** Runs the action and expects `target` to move, in the app's rhythm. */
async function step(page, name, target, action, settle) {
  const list = await motionOf(page, action, settle);
  expect(has(list, target), `${name}: ${target} moves\n${JSON.stringify(shifts(list))}`).toBe(true);
  // Colours are left out: a hover turned back halfway is shortened by the browser itself.
  for (const entry of shifts(list)) {
    expect(RHYTHM, `${name}: ${entry.target} ${entry.name || entry.props}`).toContain(entry.duration);
  }
}

test('desktop: dialogs, menus, pages, folders, panels and tabs move in one rhythm', async ({ browser }) => {
  const page = await open(browser);
  const card = page.locator('main .note-card').first();
  const tree = page.getByTestId('tree-drop-zone').locator('[aria-expanded]').first();

  await step(page, 'dialog opens', '[dialog]', () => page.getByTestId('board-new-note').click());
  await step(page, 'dialog closes', '[dialog]', () => page.keyboard.press('Escape'));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await step(page, 'palette opens', '[dialog]', () => page.keyboard.press('Control+k'));
  await step(page, 'palette closes', '[dialog]', () => page.keyboard.press('Escape'));
  await step(page, 'card menu opens', '[menu]', () => card.click({ button: 'right' }));
  await step(page, 'card menu closes', '[menu]', () => page.keyboard.press('Escape'));
  await step(page, 'bulk bar opens', '[board-bulk-bar]', () => page.getByTestId('board-select-toggle').click());
  await step(page, 'bulk bar closes', '[board-bulk-bar]', () => page.getByTestId('board-select-toggle').click());
  await step(page, 'sidebar folds', '[sidebar-shell]', () => page.keyboard.press('Control+b'));
  await step(page, 'sidebar unfolds', '[sidebar-shell]', () => page.keyboard.press('Control+b'));
  await step(page, 'tree branch', '[tree-drop-zone]', () => tree.click());
  await step(page, 'tree branch back', '[tree-drop-zone]', () => tree.click());
  await step(page, 'folder opens', 'div in [', () => page.getByTestId('folder-card').first().click());
  await step(page, 'folder closes', 'div in [', () => page.getByTestId('board-folder-up').click());

  await step(page, 'note opens', '[main-content]', () => card.click(), 1500);
  await step(page, 'outline opens', '[outline-panel]', () => page.getByTestId('outline-toggle').first().click());
  await step(page, 'comments open', '[comments-panel]', () => page.getByTestId('comments-toggle').first().click(), 1200);
  await step(page, 'comments tab', '[tab]', () => page.getByTestId('comments-panel').getByRole('tab').nth(1).click());
  await step(page, 'comments close', '[comments-panel]', () => page.getByTestId('comments-toggle').first().click());
  await step(page, 'more menu', '[editor-more-menu]', () => page.getByTestId('editor-more').first().click());
  await page.keyboard.press('Escape');
  await step(page, 'find in note', '[note-find]', async () => {
    await page.locator('.ProseMirror').click();
    await page.keyboard.press('Control+f');
  });
  await step(page, 'back to the board', '[main-content]', () => page.goBack(), 900);

  expect(page.failures).toEqual([]);
  await page.context().close();
});

test('phone: drawers and sheets slide, and close the way they opened', async ({ browser }) => {
  const page = await open(browser, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const fab = page.getByTestId('mobile-fab-create');

  await step(page, 'create menu opens', '[mobile-fab-menu]', () => fab.click());
  await step(page, 'create menu closes', '[mobile-fab-menu]', () => fab.click());
  await step(page, 'filters open', '[dialog]', () => page.getByTestId('board-filters-trigger').click(), 600);
  await step(page, 'filters close', '[dialog]', () => page.getByTestId('board-filter-sheet-done').click(), 600);
  await step(page, 'sidebar opens', '[sidebar-shell]', () => page.locator('header button').first().click(), 600);
  await step(page, 'sidebar closes', '[sidebar-shell]', () => page.locator('[data-testid=sidebar-shell] button').first().click(), 600);
  await step(page, 'note opens', '[main-content]', () => page.locator('main .note-card').first().click(), 1500);
  await step(page, 'outline opens', '[outline-panel]', () => page.getByTestId('outline-toggle').first().click(), 600);
  await step(page, 'outline closes', '[outline-panel]', () => page.getByTestId('outline-close').click(), 600);
  await expect(page.getByTestId('outline-panel')).toBeHidden();
  await step(page, 'comments open', '[comments-panel]', () => page.getByTestId('comments-toggle').first().click(), 1200);

  expect(page.failures).toEqual([]);
  await page.context().close();
});

test('leaving with a dialog open never shows two pages at once', async ({ browser }) => {
  const page = await open(browser);
  await page.locator('main .note-card').first().click();
  await expect(page.getByTestId('editor-shell')).toBeVisible();
  await page.waitForTimeout(800);
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog')).toBeVisible();
  const both = await page.evaluate(async () => {
    let frames = 0;
    history.back();
    for (let i = 0; i < 60; i += 1) {
      await new Promise(requestAnimationFrame);
      if (document.querySelector('[data-testid="editor-shell"]') && document.querySelector('main .note-card')) frames += 1;
    }
    return frames;
  });
  expect(both).toBe(0);
  await expect(page.locator('main .note-card').first()).toBeVisible();
  await page.context().close();
});

test('reduced motion: everything still opens, and nothing moves', async ({ browser }) => {
  const page = await open(browser, { reducedMotion: 'reduce' });
  const still = async (action, settle) => {
    const list = (await motionOf(page, action, settle)).filter((entry) => entry.duration > 1);
    expect(list).toEqual([]);
  };
  await still(() => page.getByTestId('board-new-note').click());
  await expect(page.getByRole('dialog')).toBeVisible();
  await still(() => page.keyboard.press('Escape'));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await still(() => page.keyboard.press('Control+b'));
  await still(() => page.getByTestId('folder-card').first().click());
  await still(() => page.locator('main .note-card').first().click(), 1200);
  await expect(page.getByTestId('editor-shell')).toBeVisible();
  await page.context().close();
});

// Not motion, but it needs the same two screens: jsdom has no layout, so only a real browser says whether a press on a
// link in the text reaches the note it names.
test('a link in the text opens the other note: a tap on a phone, Ctrl+click while editing', async ({ browser }) => {
  const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
  for (const [name, options, press] of [
    ['From phone', phone, (link) => link.tap()],
    ['From desktop', {}, (link) => link.click({ modifiers: ['Control'] })],
  ]) {
    const page = await open(browser, options);
    const created = await page.request.post('/api/cloud/notes', {
      headers: { origin: ORIGIN },
      data: { path: `${name}.md`, content: 'See [[Gamma]] and [[Work/Beta|the other]] and https://example.com/page\n' },
    });
    const { note } = await created.json();
    for (const [target, title] of [['Gamma', 'Gamma'], ['Work/Beta', 'Beta']]) {
      await page.goto(`/notes/${note.id}`);
      const link = page.locator(`.ProseMirror .wiki-link[data-wiki-target="${target}"]:not(.wiki-link-bracket)`);
      await expect(link).toBeVisible({ timeout: 20_000 });
      await press(link);
      await expect(page, `${name}: ${target}`).not.toHaveURL(new RegExp(note.id));
      await expect(page.locator('[placeholder="Note Title"]')).toHaveValue(title);
    }
    await page.goto(`/notes/${note.id}`);
    // Opened with noopener, so the new tab says nothing about itself: that it came is the answer.
    await Promise.all([page.waitForEvent('popup'), press(page.locator('.ProseMirror .external-link').first())]);
    expect(page.failures).toEqual([]);
    await page.context().close();
  }
});
