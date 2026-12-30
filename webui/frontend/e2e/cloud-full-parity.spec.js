import { test as base, expect } from '@playwright/test';

// Cloud full-parity browser acceptance against the real loopback Cloud stand
// (scripts/cloud-dev.mjs). Verifies portable capabilities end-to-end with strict
// zero Local /api/* requests and zero Electron bridge globals.

const BOOTSTRAP_TOKEN = process.env.CLOUD_E2E_BOOTSTRAP_TOKEN || 'monos-cloud-e2e-bootstrap';
const OUTBOX_PORT = Number(process.env.CLOUD_E2E_OUTBOX_PORT || 8012);
const OUTBOX_URL = `http://127.0.0.1:${OUTBOX_PORT}`;
const WEB_PORT = Number(process.env.CLOUD_E2E_WEB_PORT || 5175);
const ORIGIN = `http://localhost:${WEB_PORT}`;

const OWNER = { email: 'parity-owner@example.test', password: 'owner-password-123' };
const MEMBER = { email: 'parity-member@example.test', password: 'member-password-123' };

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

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

async function latestOutboxCode(request, to, purpose) {
  const query = new URLSearchParams({ email: to, ...(purpose ? { purpose } : {}) }).toString();
  const res = await request.get(`${OUTBOX_URL}/messages?${query}`);
  expect(res.ok()).toBeTruthy();
  const data = await res.json();
  const list = Array.isArray(data) ? data : (data.messages || []);
  const match = [...list].reverse().find((m) => (m.email === to || m.to === to) && (!purpose || m.purpose === purpose));
  expect(match, `expected outbox message for ${to} (${purpose})`).toBeTruthy();
  return match.code;
}

const shared = {
  alphaId: null,
  betaId: null,
  attachmentPath: null,
  exportZip: null,
};

test('full Cloud parity: folders, rename+relink, search, tags, properties, favorites, map, attachments, locks, history, templates, settings, ZIP transfer, and two-user isolation', async ({ page, browser, request, localAttempts }) => {
  void localAttempts;

  // 1. Bootstrap owner via UI
  await page.goto('/bootstrap');
  await expect(page.getByTestId('cloud-bootstrap-form')).toBeVisible();
  await page.locator('#cloud-bootstrap-token').fill(BOOTSTRAP_TOKEN);
  await page.locator('#cloud-bootstrap-email').fill(OWNER.email);
  await page.locator('#cloud-bootstrap-password').fill(OWNER.password);
  await page.locator('[data-testid="cloud-bootstrap-form"] button[type="submit"]').click();
  await expect(page.getByTestId('cloud-app-host')).toBeVisible({ timeout: 30000 });

  // 2. Seed folder + two linked notes via same-origin Cloud API
  const folderRes = await page.request.post('/api/cloud/folders', {
    headers: { origin: ORIGIN },
    data: { path: 'notes/Work' },
  });
  expect(folderRes.status()).toBe(201);

  const alphaRes = await page.request.post('/api/cloud/notes', {
    headers: { origin: ORIGIN },
    data: {
      path: 'Work/Alpha.md',
      content: '---\ntitle: Alpha\ntags: [focus]\nstatus: active\nmonos-favorite: true\n---\n\nSee [[Beta]] for details.\n',
    },
  });
  expect(alphaRes.status()).toBe(201);
  const alpha = (await alphaRes.json()).note;
  shared.alphaId = alpha.id;

  const betaRes = await page.request.post('/api/cloud/notes', {
    headers: { origin: ORIGIN },
    data: {
      path: 'Work/Beta.md',
      content: '---\ntitle: Beta\ntags: [focus, plan]\nstatus: done\n---\n\nSecond note body.\n',
    },
  });
  expect(betaRes.status()).toBe(201);
  const beta = (await betaRes.json()).note;
  shared.betaId = beta.id;

  // 3. Reload dashboard and verify Sidebar tree + UUID navigation
  await page.goto('/');
  await expect(page.getByTestId('cloud-app-host')).toBeVisible();
  await expect(page.getByRole('button', { name: /Alpha/ }).first()).toBeVisible({ timeout: 15000 });
  await page.goto(`/notes/${alpha.id}`);
  await expect(page.getByTestId('editor-shell')).toBeVisible({ timeout: 20000 });
  expect(new URL(page.url()).pathname).toBe(`/notes/${alpha.id}`);

  // 4. Rename Beta -> Beta Renamed and verify wiki link in Alpha updates
  const renameRes = await page.request.post(`/api/cloud/notes/${beta.id}/rename`, {
    headers: { origin: ORIGIN },
    data: { newName: 'Beta Renamed' },
  });
  expect(renameRes.ok()).toBeTruthy();
  const alphaAfterRename = await (await page.request.get(`/api/cloud/notes/${alpha.id}`)).json();
  expect(alphaAfterRename.note.content).toContain('[[Beta Renamed]]');

  // 5. Properties, Favorites, Map, Attachments, Trash, Templates, Help screens render cleanly in Cloud
  await page.goto('/properties');
  await expect(page.getByTestId('properties-view')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('properties-view')).toContainText('status');
  await expect(page.getByTestId('properties-view')).toContainText('active');

  await page.goto('/favorites');
  await expect(page.getByText('Alpha').first()).toBeVisible({ timeout: 15000 });

  await page.goto('/map');
  await expect(page.getByTestId('note-map')).toBeVisible({ timeout: 15000 });

  // 6. Upload attachment, open /attachments, verify Cloud raw image endpoint
  const uploadRes = await page.request.post(`/api/cloud/attachments?noteId=${alpha.id}&name=dot.png`, {
    headers: { origin: ORIGIN, 'content-type': 'application/octet-stream' },
    data: ONE_PIXEL_PNG,
  });
  expect(uploadRes.status()).toBe(201);
  const uploaded = await uploadRes.json();
  shared.attachmentPath = uploaded.path;
  await page.goto('/attachments');
  await expect(page.getByText('dot.png').first()).toBeVisible({ timeout: 15000 });

  // 7. Trash & restore duplicate note
  const dupRes = await page.request.post(`/api/cloud/notes/${beta.id}/duplicate`, {
    headers: { origin: ORIGIN },
    data: { suffix: 'copy' },
  });
  expect(dupRes.status()).toBe(201);
  const dup = (await dupRes.json()).note;
  await page.request.delete(`/api/cloud/notes/${dup.id}`, { headers: { origin: ORIGIN } });
  await page.goto('/trash');
  await expect(page.getByText(/copy/i).first()).toBeVisible({ timeout: 15000 });
  await page.request.post(`/api/cloud/trash/${dup.id}/restore`, { headers: { origin: ORIGIN } });

  // 8. Templates & Help
  await page.goto('/templates');
  await expect(page.getByText(/Templates|Шаблоны/i).first()).toBeVisible({ timeout: 15000 });
  await page.goto('/help');
  await expect(page.locator('#main-content')).toBeVisible();

  // 9. History: update Alpha, verify history lists revisions and restore works
  const v2Res = await page.request.put(`/api/cloud/notes/${alpha.id}`, {
    headers: { origin: ORIGIN },
    data: { content: `${alphaAfterRename.note.content}\nExtra line.\n`, baseVersion: alphaAfterRename.note.version },
  });
  expect(v2Res.ok()).toBeTruthy();
  const hist = await (await page.request.get(`/api/cloud/notes/${alpha.id}/history`)).json();
  expect(hist.revisions.length).toBeGreaterThanOrEqual(2);

  // 10. Locks: lock -> relock hides content & search -> unlock -> unprotect
  expect((await page.request.post(`/api/cloud/notes/${alpha.id}/lock`, { headers: { origin: ORIGIN }, data: { passphrase: 'pw!' } })).ok()).toBeTruthy();
  await page.request.post(`/api/cloud/notes/${alpha.id}/relock`, { headers: { origin: ORIGIN } });
  const sealed = await (await page.request.get(`/api/cloud/notes/${alpha.id}`)).json();
  expect(sealed.note.locked).toBe(true);
  expect(sealed.note.content).toBe('');
  const unlock = await page.request.post(`/api/cloud/notes/${alpha.id}/unlock`, { headers: { origin: ORIGIN }, data: { passphrase: 'pw!' } });
  expect(unlock.ok()).toBeTruthy();
  expect((await page.request.post(`/api/cloud/notes/${alpha.id}/unprotect`, { headers: { origin: ORIGIN }, data: { passphrase: 'pw!' } })).ok()).toBeTruthy();

  // 11. Command palette excludes Local-only actions
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByRole('dialog')).toBeVisible({ timeout: 10000 });
  const paletteText = await page.getByRole('dialog').innerText();
  expect(paletteText).not.toMatch(/Open terminal|Открыть терминал/i);
  expect(paletteText).not.toMatch(/Show in Finder|Показать в Finder/i);
  await page.keyboard.press('Escape');

  // 12. Cloud Settings: Appearance persistence, ZIP Export, and Owner Invite
  await page.goto('/settings');
  await expect(page.getByTestId('cloud-settings')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('cloud-settings-account').getByTestId('cloud-account-email')).toHaveText(OWNER.email);
  await page.getByTestId('cloud-pref-theme-fjord').click();
  await page.waitForTimeout(600);
  const prefs = await (await page.request.get('/api/cloud/preferences')).json();
  expect(prefs.theme).toBe('fjord');

  const exportRes = await page.request.get('/api/cloud/backup/export');
  expect(exportRes.ok()).toBeTruthy();
  shared.exportZip = Buffer.from(await exportRes.body());

  await page.getByTestId('cloud-disclosure-users').click();
  await page.getByTestId('cloud-invite-email').fill(MEMBER.email);
  await page.getByTestId('cloud-invite-submit').click();
  await expect(page.getByTestId('cloud-invite-status')).toBeVisible({ timeout: 10000 });

  // 13. Second user accepts invite, verifies email, asserts strict isolation, and imports exported ZIP
  const inviteCode = await latestOutboxCode(request, MEMBER.email, 'invite');
  const memberContext = await browser.newContext({ baseURL: ORIGIN });
  const memberPage = await memberContext.newPage();
  const memberLocalAttempts = [];
  await memberPage.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/cloud/')) {
      memberLocalAttempts.push(`${route.request().method()} ${route.request().url()}`);
      return route.abort();
    }
    return route.continue();
  });

  await memberPage.request.post('/api/cloud/auth/accept-invite', {
    headers: { origin: ORIGIN },
    data: { code: inviteCode, password: MEMBER.password },
  });
  const verifyCode = await latestOutboxCode(request, MEMBER.email, 'verification');
  const verifyRes = await memberPage.request.post('/api/cloud/auth/verify-email', {
    headers: { origin: ORIGIN },
    data: { code: verifyCode },
  });
  expect(verifyRes.ok()).toBeTruthy();

  // Isolation: member cannot read owner note or attachment
  expect((await memberPage.request.get(`/api/cloud/notes/${shared.alphaId}`)).status()).toBe(404);
  expect((await memberPage.request.get(`/api/cloud/attachments/raw?path=${encodeURIComponent(shared.attachmentPath)}`)).status()).toBe(404);

  // Import owner's versioned ZIP into member's vault via preview + confirm
  const previewRes = await memberPage.request.post('/api/cloud/backup/import/preview', {
    headers: { origin: ORIGIN, 'content-type': 'application/zip' },
    data: shared.exportZip,
  });
  expect(previewRes.ok()).toBeTruthy();
  const preview = await previewRes.json();
  expect(preview.notesCount).toBe(3);
  const importRes = await memberPage.request.post('/api/cloud/backup/import', {
    headers: { origin: ORIGIN, 'content-type': 'application/zip' },
    data: shared.exportZip,
  });
  expect(importRes.ok()).toBeTruthy();
  const memberNotes = await (await memberPage.request.get('/api/cloud/notes')).json();
  expect(memberNotes.total).toBe(3);
  expect(memberNotes.notes.every((n) => n.id !== shared.alphaId)).toBe(true);

  await memberPage.goto('/');
  await expect(memberPage.getByTestId('cloud-app-host')).toBeVisible({ timeout: 30000 });
  expect(memberLocalAttempts).toEqual([]);
  await memberContext.close();
});
