import { test as base, expect } from '@playwright/test';

// Cloud web vertical slice — browser acceptance against the REAL composition:
// the root parent stand (scripts/cloud-dev.mjs) serving the Vite Cloud dev
// server, the Cloud API, and the support-only dev outbox over loopback HTTP.
// No mocked 401/409 responses, no Local backend: every request the page makes
// is observed, and any Local API or Electron bridge attempt fails the test.
//
// Auth-route budget: the stand rate-limits each auth route to 5 hits per 15
// minutes per IP, and every test in this file shares one stand (one Playwright
// invocation). This file spends exactly: bootstrap ×1 (test 1), login ×4
// (deep link, logout+login, phone) — one spare. Tests are ordered and share
// the stand's server state on purpose; `shared` carries the note created in
// test 1 to the deep-link test.

const BOOTSTRAP_TOKEN = process.env.CLOUD_E2E_BOOTSTRAP_TOKEN || 'monos-cloud-e2e-bootstrap';

const OWNER = { email: 'owner@example.test', password: 'owner-password-123' };

const shared = { noteId: null, noteTitle: 'Cloud Slice Note' };

// Fails the test on every Local API or Electron bridge attempt. Cloud API
// calls (/api/cloud/*), Vite assets, and the explicit test outbox requests
// (made through page.request, outside the page) stay distinguishable in the
// request log; anything under /api/ that is not /api/cloud/* is a Local API
// attempt and is aborted and recorded.
const test = base.extend({
  localAttempts: async ({ page }, use) => {
    const attempts = [];
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/cloud/')) {
        attempts.push(`${route.request().method()} ${route.request().url()}`);
        return route.abort();
      }
      return route.continue();
    });
    await use(attempts);
    const bridges = await page
      .evaluate(() => Object.keys(window).filter((key) => /^monos/.test(key)))
      .catch(() => []);
    expect(bridges, 'no Electron bridge may exist in the Cloud page').toEqual([]);
    expect(attempts, 'no Local API request may leave the Cloud page').toEqual([]);
  },
});

async function loginViaUi(page, { email, password }) {
  await page.goto('/login');
  await expect(page.getByTestId('cloud-login-form')).toBeVisible();
  await page.locator('#cloud-login-email').fill(email);
  await page.locator('#cloud-login-password').fill(password);
  await page.locator('[data-testid="cloud-login-form"] button[type="submit"]').click();
}

async function waitForDashboard(page) {
  // An empty vault renders the first-run welcome instead of the board toolbar;
  // once a note exists the board renders. Either one proves the Cloud app
  // mounted and the vault list resolved.
  await expect(page.getByTestId('cloud-app-host')).toBeVisible({ timeout: 30000 });
  await expect(
    page.getByTestId('board-toolbar').or(page.getByTestId('first-run-welcome')),
  ).toBeVisible({ timeout: 30000 });
}

async function readNoteViaApi(page, noteId) {
  // page.request shares the browser context's cookies and baseURL, so this is
  // a real same-origin Cloud API read through the Vite proxy.
  const response = await page.request.get(`/api/cloud/notes/${noteId}`);
  expect(response.ok(), `Cloud API read of ${noteId} failed: ${response.status()}`).toBeTruthy();
  return (await response.json()).note;
}

async function waitForCloudContent(page, noteId, marker) {
  await expect
    .poll(async () => {
      const note = await readNoteViaApi(page, noteId);
      return note.content;
    })
    .toContain(marker);
}

function noteIdFromUrl(page) {
  const pathname = new URL(page.url()).pathname;
  const id = pathname.split('/').pop();
  expect(id).toMatch(/^[0-9a-f-]{36}$/i);
  return id;
}

async function createNoteViaBoard(page, title) {
  // The empty vault offers creation from the first-run welcome, a populated
  // vault from the board toolbar; exactly one of the two exists at a time.
  const welcomeAction = page.getByTestId('welcome-write-action');
  await expect(
    welcomeAction.or(page.getByTestId('board-new-note')),
  ).toBeVisible({ timeout: 15000 });
  if ((await welcomeAction.count()) > 0) await welcomeAction.click();
  else await page.getByTestId('board-new-note').click();
  await page.getByLabel('Name', { exact: true }).fill(title);
  await page.getByRole('button', { name: /^Create$/ }).click();
  await expect(page.getByTestId('editor-shell')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('[placeholder="Note Title"]')).toHaveValue(title);
}

async function fillEditor(page, content) {
  const editor = page.locator('.ProseMirror').first();
  await expect(editor).toBeVisible();
  await editor.fill(content);
}

function boardCard(page, title) {
  // The card's accessible name starts with the note title; titles in this file
  // are unique prefixes of one another only by intention, and .first() picks
  // the newest card when a title is a prefix of another.
  return page.locator('main').getByRole('button', { name: new RegExp(`^${title}`) }).first();
}

test('bootstraps the owner and runs create → board → editor → save → reload at desktop width', async ({
  page,
  localAttempts,
}) => {
  // The one-shot bootstrap through the real development form.
  await page.goto('/bootstrap');
  await expect(page.getByTestId('cloud-bootstrap-form')).toBeVisible();
  await page.locator('#cloud-bootstrap-token').fill(BOOTSTRAP_TOKEN);
  await page.locator('#cloud-bootstrap-email').fill(OWNER.email);
  await page.locator('#cloud-bootstrap-password').fill(OWNER.password);
  await page.locator('[data-testid="cloud-bootstrap-form"] button[type="submit"]').click();
  await waitForDashboard(page);
  await page.getByTestId('cloud-account-menu-trigger').click();
  await expect(page.getByTestId('cloud-account-email')).toHaveText(OWNER.email);
  await page.keyboard.press('Escape');

  // Create a note from the existing UI.
  await createNoteViaBoard(page, shared.noteTitle);
  shared.noteId = noteIdFromUrl(page);

  // Edit and save (autosave), then prove the Cloud API holds the Markdown.
  await fillEditor(
    page,
    `Hello from the Cloud slice.

marker-alpha-1`,
  );
  await waitForCloudContent(page, shared.noteId, 'marker-alpha-1');
  const saved = await readNoteViaApi(page, shared.noteId);

  // See it on the board: back to the dashboard, the card is there.
  await page.getByRole('button', { name: 'Back to notes' }).click();
  await waitForDashboard(page);
  const card = boardCard(page, shared.noteTitle);
  await expect(card).toBeVisible();

  // Open the existing editor from the board card.
  await card.click();
  await expect(page.getByTestId('editor-shell')).toBeVisible({ timeout: 20000 });
  await expect(page).toHaveURL(new RegExp(`/notes/${shared.noteId}$`));

  // Reload: the same Markdown and the same version come back from the Cloud API.
  await page.reload();
  await expect(page.getByTestId('editor-shell')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.ProseMirror').first()).toContainText('marker-alpha-1');
  const afterReload = await readNoteViaApi(page, shared.noteId);
  expect(afterReload.content).toBe(saved.content);
  expect(afterReload.version).toBe(saved.version);

  expect(localAttempts).toEqual([]);
});

test('a /notes/<uuid> deep link survives login and opens the same note', async ({ page, localAttempts }) => {
  expect(shared.noteId, 'test 1 created the note on this shared stand').not.toBeNull();

  // Anonymous deep link: the auth view appears and the link is kept in memory.
  await page.goto(`/notes/${shared.noteId}`);
  await expect(page.getByTestId('cloud-login-form')).toBeVisible({ timeout: 30000 });

  await page.locator('#cloud-login-email').fill(OWNER.email);
  await page.locator('#cloud-login-password').fill(OWNER.password);
  await page.locator('[data-testid="cloud-login-form"] button[type="submit"]').click();

  // The deep link is restored before the app mounts: the same note opens.
  await expect(page.getByTestId('editor-shell')).toBeVisible({ timeout: 30000 });
  await expect(page).toHaveURL(new RegExp(`/notes/${shared.noteId}$`));
  await expect(page.locator('.ProseMirror').first()).toContainText('marker-alpha-1');

  expect(localAttempts).toEqual([]);
});

test('logout returns to auth, login works again, and a 401 returns to auth with no Local fallback', async ({
  page,
  localAttempts,
}) => {
  await loginViaUi(page, OWNER);
  await waitForDashboard(page);

  // Logout revokes and reloads the whole document back to the auth view.
  await page.getByTestId('cloud-account-menu-trigger').click();
  await page.getByTestId('cloud-account-menu').getByRole('menuitem', { name: 'Log out' }).click();
  await expect(page.getByTestId('cloud-login-form')).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId('cloud-app-host')).toHaveCount(0);

  // Login again on the same stand.
  await page.locator('#cloud-login-email').fill(OWNER.email);
  await page.locator('#cloud-login-password').fill(OWNER.password);
  await page.locator('[data-testid="cloud-login-form"] button[type="submit"]').click();
  await waitForDashboard(page);

  // A real 401 (the session cookie is gone) returns to the auth view; no code
  // path falls back to Local — the request log stays Cloud-only.
  await page.context().clearCookies();
  await page.reload();
  await expect(page.getByTestId('cloud-login-form')).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId('cloud-app-host')).toHaveCount(0);

  expect(localAttempts).toEqual([]);
});

test('the full flow works at a 390px phone viewport', async ({ page, localAttempts }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginViaUi(page, OWNER);
  await waitForDashboard(page);

  // Phone creation goes through the circular + FAB menu on a populated board (or welcome card CTA when empty).
  const fabCreate = page.getByTestId('mobile-fab-create');
  const starter = fabCreate.or(page.getByTestId('welcome-write-action')).or(page.getByTestId('header-new-note')).first();
  await starter.click();
  if (await page.getByTestId('mobile-fab-new-note').isVisible().catch(() => false)) {
    await page.getByTestId('mobile-fab-new-note').click();
  }
  await page.getByLabel('Name', { exact: true }).fill('Phone Slice Note');
  await page.getByRole('button', { name: /^Create$/ }).click();
  await expect(page.getByTestId('editor-shell')).toBeVisible({ timeout: 20000 });
  const noteId = noteIdFromUrl(page);

  await fillEditor(
    page,
    `Written on a phone viewport.

marker-phone-1`,
  );
  await waitForCloudContent(page, noteId, 'marker-phone-1');

  await page.reload();
  await expect(page.getByTestId('editor-shell')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.ProseMirror').first()).toContainText('marker-phone-1');
  const note = await readNoteViaApi(page, noteId);
  expect(note.content).toContain('marker-phone-1');

  // The board renders at phone width too.
  await page.getByRole('button', { name: 'Back to notes' }).click();
  await waitForDashboard(page);
  await expect(boardCard(page, 'Phone Slice Note')).toBeVisible();

  expect(localAttempts).toEqual([]);
});
