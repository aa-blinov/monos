import { test as base, expect } from '@playwright/test';

// Cloud auth and conflict acceptance against the REAL composition: the root
// parent stand (scripts/cloud-dev.mjs) with the Cloud API, the Vite Cloud dev
// server, and the support-only dev outbox. Invite codes are read from the
// explicit test outbox over loopback HTTP — never from logs. Stale state is
// created with a real second Cloud API write (a same-origin fetch from the
// page), never a mocked 409.
//
// Auth-route budget: one stand per file (one Playwright invocation), 5 hits per
// auth route per 15 minutes per IP. This file spends exactly: bootstrap ×1,
// invitations ×1, accept-invite ×1, verify-email ×1, login ×4 (the unverified
// member attempt, the owner in the conflict test, owner + member in the account
// switch) — one spare. Tests are ordered and share the stand's server state on
// purpose; `shared` carries the notes between tests.

const OUTBOX_PORT = process.env.CLOUD_E2E_OUTBOX_PORT || '8012';
const OUTBOX_URL = `http://127.0.0.1:${OUTBOX_PORT}`;
const BOOTSTRAP_TOKEN = process.env.CLOUD_E2E_BOOTSTRAP_TOKEN || 'monos-cloud-e2e-bootstrap';

const OWNER = { email: 'owner@example.test', password: 'owner-password-123' };
const MEMBER = { email: 'member@example.test', password: 'member-password-123' };

const shared = {
  ownerNoteId: null,
  ownerNoteTitle: 'Conflict Note',
  memberNoteTitle: 'Member Note',
};

// Fails the test on every Local API or Electron bridge attempt (see the
// vertical-slice spec for the full contract).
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

async function logoutViaUi(page) {
  await page.getByTestId('cloud-account-menu-trigger').click();
  await Promise.all([
    page.waitForEvent('load', { timeout: 30000 }),
    page.getByTestId('cloud-account-menu').getByRole('menuitem', { name: 'Log out' }).click(),
  ]);
  await expect(page.getByTestId('cloud-login-form')).toBeVisible({ timeout: 30000 });
}

// The explicit test outbox: the only place codes are read, over loopback HTTP,
// distinguishable from page traffic in the request log.
async function readOutbox(page, params) {
  const query = new URLSearchParams(params).toString();
  const response = await page.request.get(`${OUTBOX_URL}/messages?${query}`);
  expect(response.ok(), `outbox read failed: ${response.status()}`).toBeTruthy();
  return (await response.json()).messages;
}

async function readNoteViaApi(page, noteId) {
  const response = await page.request.get(`/api/cloud/notes/${noteId}`);
  expect(response.ok(), `Cloud API read of ${noteId} failed: ${response.status()}`).toBeTruthy();
  return (await response.json()).note;
}

function noteIdFromUrl(page) {
  const id = new URL(page.url()).pathname.split('/').pop();
  expect(id).toMatch(/^[0-9a-f-]{36}$/i);
  return id;
}

function boardCard(page, title) {
  return page.locator('main').getByRole('button', { name: new RegExp(`^${title}`) }).first();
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
  return noteIdFromUrl(page);
}

async function fillEditor(page, content) {
  const editor = page.locator('.ProseMirror').first();
  await expect(editor).toBeVisible();
  await editor.fill(content);
}

async function waitForCloudContent(page, noteId, marker) {
  await expect
    .poll(async () => (await readNoteViaApi(page, noteId)).content)
    .toContain(marker);
}

// A real second Cloud API write from the page itself (same-origin fetch, so the
// browser attaches the session cookie and the allowed Origin header) — this is
// what makes the editor's next save stale.
async function serverWrite(page, noteId, content, baseVersion) {
  const result = await page.evaluate(
    async ({ noteId, content, baseVersion }) => {
      const response = await fetch(`/api/cloud/notes/${noteId}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content, baseVersion }),
      });
      return { status: response.status, body: await response.json() };
    },
    { noteId, content, baseVersion },
  );
  expect(result.status, `server write failed: ${JSON.stringify(result.body)}`).toBe(200);
  return result.body.note;
}

test('invite → unverified denial → verification, with codes read only from the dev outbox', async ({
  page,
  localAttempts,
}) => {
  // Bootstrap the owner through the real development form.
  await page.goto('/bootstrap');
  await expect(page.getByTestId('cloud-bootstrap-form')).toBeVisible();
  await page.locator('#cloud-bootstrap-token').fill(BOOTSTRAP_TOKEN);
  await page.locator('#cloud-bootstrap-email').fill(OWNER.email);
  await page.locator('#cloud-bootstrap-password').fill(OWNER.password);
  await page.locator('[data-testid="cloud-bootstrap-form"] button[type="submit"]').click();
  await waitForDashboard(page);

  // The owner invites the member from the account menu modal.
  await page.getByTestId('cloud-account-menu-trigger').click();
  await page.getByTestId('cloud-account-menu').getByRole('menuitem', { name: 'Invite' }).click();
  await page.locator('#cloud-invite-email').fill(MEMBER.email);
  await page.getByTestId('cloud-invite-form').getByRole('button', { name: 'Send invite' }).click();
  await expect(page.getByTestId('cloud-invite-form').getByText('The invite was sent')).toBeVisible();
  await page.keyboard.press('Escape');

  // The invite code exists only in the explicit development outbox.
  const invites = await readOutbox(page, { purpose: 'invite', email: MEMBER.email });
  expect(invites).toHaveLength(1);
  const inviteCode = invites[0].code;
  expect(typeof inviteCode).toBe('string');

  await logoutViaUi(page);

  // Accept the invite: creates the unverified member and mails a verification
  // code; deliberately no session.
  await page.goto('/invite');
  await expect(page.getByTestId('cloud-invite-form')).toBeVisible();
  await page.locator('#cloud-invite-code').fill(inviteCode);
  await page.locator('#cloud-invite-password').fill(MEMBER.password);
  await page.locator('[data-testid="cloud-invite-form"] button[type="submit"]').click();
  await expect(page.getByTestId('cloud-invite-form').getByText('The account was created', { exact: false })).toBeVisible();

  // Unverified denial: login is refused with email_not_verified, no session is
  // created, and the vault routes answer 401 without one.
  await page.goto('/login');
  await expect(page.getByTestId('cloud-login-form')).toBeVisible();
  await page.locator('#cloud-login-email').fill(MEMBER.email);
  await page.locator('#cloud-login-password').fill(MEMBER.password);
  await page.locator('[data-testid="cloud-login-form"] button[type="submit"]').click();
  await expect(page.getByTestId('cloud-login-form').getByRole('alert')).toBeVisible();
  await expect(page.getByTestId('cloud-app-host')).toHaveCount(0);
  const vaultDenied = await page.request.get('/api/cloud/vault');
  expect(vaultDenied.status()).toBe(401);

  // Verification with the code from the outbox creates the session.
  const verifications = await readOutbox(page, { purpose: 'verification', email: MEMBER.email });
  expect(verifications).toHaveLength(1);
  await page.goto('/verify');
  await expect(page.getByTestId('cloud-verify-form')).toBeVisible();
  await page.locator('#cloud-verify-code').fill(verifications[0].code);
  await page.locator('[data-testid="cloud-verify-form"] button[type="submit"]').click();
  await waitForDashboard(page);
  await page.getByTestId('cloud-account-menu-trigger').click();
  await expect(page.getByTestId('cloud-account-email')).toHaveText(MEMBER.email);
  await page.keyboard.press('Escape');

  // The verified member gets their own empty vault and creates a note there.
  const memberNoteId = await createNoteViaBoard(page, shared.memberNoteTitle);
  expect(memberNoteId).toMatch(/^[0-9a-f-]{36}$/i);

  expect(localAttempts).toEqual([]);
});

test('a stale save offers only reload, save-as-copy, and manual merge — never an auto-overwrite', async ({
  page,
  localAttempts,
}) => {
  await loginViaUi(page, OWNER);
  await waitForDashboard(page);

  const noteId = await createNoteViaBoard(page, shared.ownerNoteTitle);
  shared.ownerNoteId = noteId;

  // The editor's own save establishes version v1.
  await fillEditor(page, 'ORIGINAL TEXT marker-alpha');
  await waitForCloudContent(page, noteId, 'marker-alpha');
  const v1 = await readNoteViaApi(page, noteId);

  // Type local edits FIRST so the editor is dirty (live SSE must never clobber
  // unsaved typing), then advance the server to v2 while the editor still holds
  // v1. The next autosave is stale: 409 note_changed opens the conflict modal.
  await fillEditor(
    page,
    `ORIGINAL TEXT marker-alpha

LOCAL EDIT marker-charlie`,
  );
  const v2 = await serverWrite(page, noteId, 'SERVER TEXT marker-bravo', v1.version);
  expect(v2.version).not.toBe(v1.version);
  await expect(page.getByTestId('cloud-conflict-modal')).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId('conflict-reload')).toBeVisible();
  await expect(page.getByTestId('conflict-save-copy')).toBeVisible();
  await expect(page.getByTestId('conflict-merge')).toBeVisible();
  const afterConflict = await readNoteViaApi(page, noteId);
  expect(afterConflict.content).toBe('SERVER TEXT marker-bravo');
  expect(afterConflict.version).toBe(v2.version);

  // Action 1 — reload: the editor adopts the latest server version.
  await page.getByTestId('conflict-reload').click();
  await expect(page.getByTestId('cloud-conflict-modal')).toHaveCount(0);
  await expect(page.locator('.ProseMirror').first()).toContainText('marker-bravo');

  // Action 2 — save-as-copy: a second stale round, then the local text is saved
  // as a new note next to the original; the original is never written.
  await fillEditor(page, 'LOCAL EDIT marker-echo');
  const v3 = await serverWrite(page, noteId, 'SERVER TEXT marker-delta', v2.version);
  await expect(page.getByTestId('cloud-conflict-modal')).toBeVisible({ timeout: 20000 });
  await page.getByTestId('conflict-save-copy').click();
  await expect(page.getByTestId('cloud-conflict-modal')).toHaveCount(0);
  const copyId = noteIdFromUrl(page);
  expect(copyId).not.toBe(noteId);
  const copy = await readNoteViaApi(page, copyId);
  expect(copy.content).toContain('marker-echo');
  expect(copy.path).toBe('Conflict Note (conflict copy).md');
  const originalAfterCopy = await readNoteViaApi(page, noteId);
  expect(originalAfterCopy.content).toBe('SERVER TEXT marker-delta');
  expect(originalAfterCopy.version).toBe(v3.version);

  // Action 3 — manual merge: a third stale round on the original, then the
  // merged text is submitted explicitly against the latest version.
  await page.goto(`/notes/${noteId}`);
  await expect(page.getByTestId('editor-shell')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.ProseMirror').first()).toContainText('marker-delta');
  await fillEditor(page, 'LOCAL EDIT marker-golf');
  const v4 = await serverWrite(page, noteId, 'SERVER TEXT marker-foxtrot', v3.version);
  await expect(page.getByTestId('cloud-conflict-modal')).toBeVisible({ timeout: 20000 });
  await page.getByTestId('conflict-merge').click();
  await expect(page.getByTestId('conflict-latest')).toContainText('marker-foxtrot');
  await page.getByTestId('conflict-merged-text').fill('MERGED TEXT marker-golf-hotel');
  await page.getByTestId('conflict-submit-merge').click();
  await expect(page.getByTestId('cloud-conflict-modal')).toHaveCount(0);
  const merged = await readNoteViaApi(page, noteId);
  expect(merged.content).toBe('MERGED TEXT marker-golf-hotel');
  expect(merged.version).not.toBe(v4.version);
  expect(merged.content).not.toContain('<<<<<<<');

  // Action 4 — navigate back mid-handoff: the copy GET is held by route interception,
  // the person returns to the original before it resolves, and the explicit conflict
  // comes back with the pre-handoff text. No automatic write, no late overwrite.
  // Runs inside this authenticated session: zero additional auth-route hits.
  let releaseCopyGet;
  const copyGetHeld = new Promise((resolve) => { releaseCopyGet = resolve; });
  let heldCopyId = null;
  await page.route('**/api/cloud/notes/*', async (route) => {
    const request = route.request();
    const id = new URL(request.url()).pathname.split('/').pop();
    if (request.method() === 'GET' && id !== noteId && /^[0-9a-f-]{36}$/i.test(id)) {
      heldCopyId = id;
      await copyGetHeld;
    }
    return route.continue();
  });

  await fillEditor(page, 'LOCAL EDIT marker-juliet');
  const v6 = await serverWrite(page, noteId, 'SERVER TEXT marker-india', merged.version);
  await expect(page.getByTestId('cloud-conflict-modal')).toBeVisible({ timeout: 20000 });
  await page.getByTestId('conflict-save-copy').click();
  await expect(page.getByTestId('cloud-conflict-modal')).toHaveCount(0);
  // The copy POST landed and the app navigated to the copy; its GET is held.
  await expect.poll(() => heldCopyId).toBeTruthy();
  await expect(page.getByTestId('cloud-copy-pending')).toBeVisible();
  await expect(page.locator('.ProseMirror').first()).toHaveAttribute('contenteditable', 'false');

  // Back to the original while the copy GET is still held: the explicit conflict returns.
  await page.goBack();
  await expect(page.getByTestId('cloud-conflict-modal')).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId('cloud-copy-pending')).toHaveCount(0);
  await page.getByTestId('conflict-merge').click();
  await expect(page.getByTestId('conflict-merged-text')).toHaveValue(/LOCAL EDIT marker-juliet/);
  const originalAfterBack = await readNoteViaApi(page, noteId);
  expect(originalAfterBack.content).toBe('SERVER TEXT marker-india');
  expect(originalAfterBack.version).toBe(v6.version);

  // The late copy answer cannot overwrite the restored state.
  const lateCopyAnswer = page.waitForResponse(
    (response) => response.url().includes(heldCopyId) && response.request().method() === 'GET',
  );
  releaseCopyGet();
  await lateCopyAnswer;
  await expect(page.getByTestId('cloud-conflict-modal')).toBeVisible();
  const originalAfterLate = await readNoteViaApi(page, noteId);
  expect(originalAfterLate.content).toBe('SERVER TEXT marker-india');
  expect(originalAfterLate.version).toBe(v6.version);
  await page.unroute('**/api/cloud/notes/*');

  expect(localAttempts).toEqual([]);
});

test('account switching never shows the previous account’s notes', async ({ page, localAttempts }) => {
  expect(shared.ownerNoteId, 'the conflict test created the owner note on this shared stand').not.toBeNull();

  // The owner sees their own notes and none of the member's.
  await loginViaUi(page, OWNER);
  await waitForDashboard(page);
  await page.getByTestId('cloud-account-menu-trigger').click();
  await expect(page.getByTestId('cloud-account-email')).toHaveText(OWNER.email);
  await page.keyboard.press('Escape');
  await expect(boardCard(page, shared.ownerNoteTitle)).toBeVisible();
  await expect(page.locator('main').getByRole('button', { name: new RegExp(`^${shared.memberNoteTitle}`) })).toHaveCount(0);

  // Switch accounts: logout reloads the whole document, then the member logs in.
  await logoutViaUi(page);
  await page.locator('#cloud-login-email').fill(MEMBER.email);
  await page.locator('#cloud-login-password').fill(MEMBER.password);
  await page.locator('[data-testid="cloud-login-form"] button[type="submit"]').click();
  await waitForDashboard(page);
  await page.getByTestId('cloud-account-menu-trigger').click();
  await expect(page.getByTestId('cloud-account-email')).toHaveText(MEMBER.email);
  await page.keyboard.press('Escape');

  // The member sees their own note and none of the owner's.
  await expect(boardCard(page, shared.memberNoteTitle)).toBeVisible();
  await expect(page.locator('main').getByRole('button', { name: new RegExp(`^${shared.ownerNoteTitle}`) })).toHaveCount(0);

  expect(localAttempts).toEqual([]);
});
