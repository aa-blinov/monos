import { expect, test } from '@playwright/test';
import { prepareMonos } from './support/monos.js';

/**
 * One top row, one height.
 *
 * The app bar, the note's own top row and the sidebar's heading are side by side above the content. A step between
 * them shows as a jog in the one horizontal line the eye follows across the window, and as a four-pixel jump of the
 * same button (the sidebar toggle becomes the back arrow) when a note opens. Both were true before this spec existed.
 *
 * The numbers: a 40px control with 8px above and below on a desktop; a 44px control centred in the same 56px row on
 * a phone. `DESIGN.md` keeps them, and the design tokens keep the controls on the app's scale.
 */
const DESKTOP = { row: 56, control: 40, inset: 8 };
const PHONE = { row: 56, control: 44, inset: 6 };

async function measureTopRow(page) {
  return page.evaluate(() => {
    // The first control of the bar that owns the top row: the app bar, or the note's own top row. Both are a
    // `<header>`, and both put the sidebar toggle or the back arrow first. Selecting by geometry instead picked a
    // tree row on a screen where the sidebar happened to be closed.
    const header = document.querySelector('header');
    const first = header?.querySelector('button') || null;
    const box = first ? first.getBoundingClientRect() : null;
    const newNote = document.querySelector('[data-testid="tree-new-note"]');
    const newBox = newNote ? newNote.getBoundingClientRect() : null;
    return {
      header: header ? Math.round(header.getBoundingClientRect().height) : null,
      first: box ? { x: Math.round(box.x), y: Math.round(box.y), h: Math.round(box.height) } : null,
      sidebarNew: newBox && newBox.width > 0 ? { y: Math.round(newBox.y), h: Math.round(newBox.height) } : null,
    };
  });
}

const centre = (box) => (box ? Math.round(box.y + box.h / 2) : null);

for (const [mode, want] of [['desktop', DESKTOP], ['phone', PHONE]]) {
  test(`the top row is one height and one control size, ${mode}`, async ({ page }) => {
    await page.setViewportSize(mode === 'desktop' ? { width: 1440, height: 900 } : { width: 390, height: 844 });
    await prepareMonos(page);

    const seen = [];
    for (const route of ['/', '/notes/Welcome.md', '/settings', '/trash', '/help']) {
      await page.goto(route);
      await expect(page.locator('main')).toBeVisible();
      if (route.startsWith('/notes/')) await expect(page.locator('main header').first()).toBeVisible();
      const row = await measureTopRow(page);
      expect(row.first, `a control in the top row on ${route}`).not.toBeNull();
      // The button that opens and closes the sidebar, and the arrow that leaves a note, are the same object here.
      expect(row.first.h, `the top-row control on ${route} is ${want.control}px tall`).toBe(want.control);
      expect(row.first.y, `the top-row control on ${route} starts ${want.inset}px down`).toBe(want.inset);
      // "Create" in the sidebar sits on the same line, whatever its own height. A sidebar holding pinned notes puts
      // that block first, so the heading is only in the top row while it has nothing above it.
      if (row.sidebarNew && row.sidebarNew.y < 60) {
        expect(centre(row.sidebarNew), `the sidebar's Create lines up on ${route}`).toBe(centre(row.first));
      }
      seen.push(`${row.first.h}@${row.first.y}`);
    }
    // One row, so every screen reported the same geometry.
    expect(new Set(seen).size, `one geometry per screen: ${seen.join(' ')}`).toBe(1);
  });
}
