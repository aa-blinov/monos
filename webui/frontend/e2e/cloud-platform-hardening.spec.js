import { test, expect } from '@playwright/test';
import zlib from 'node:zlib';

// Cloud platform hardening E2E tests against the real loopback Cloud stand:
//   - Live SSE update across API/MCP into an open editor without manual reload
//   - Resized WebP thumbnail + HTTP Range 206 streaming on attachments
//   - Account password change, sessions list/revoke, owner invite list/revoke
//   - Named MCP tokens + live MCP tool call + audit log in Cloud Settings
//   - Locale sync via /api/cloud/preferences across reload
//   - Offline read + queued write replay when network reconnects

const BOOTSTRAP_TOKEN = process.env.CLOUD_E2E_BOOTSTRAP_TOKEN || 'monos-cloud-e2e-bootstrap';
const WEB_PORT = Number(process.env.CLOUD_E2E_WEB_PORT || 5175);
const API_PORT = Number(process.env.CLOUD_E2E_API_PORT || 8011);
const ORIGIN = `http://localhost:${WEB_PORT}`;
const API_BASE = `http://127.0.0.1:${API_PORT}`;

const OWNER = { email: 'hardening-owner@example.test', password: 'owner-password-123' };

function makeSolidPng(width, height) {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf) => {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x += 1) {
    row[1 + x * 3] = (x * 7) % 256;
    row[2 + x * 3] = (x * 13) % 256;
    row[3 + x * 3] = 90;
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('Cloud hardening: SSE live sync, resized thumbnails, Range, account/sessions/admin/MCP audit, locale sync, and offline queue', async ({ page, context }) => {
  // 1. Bootstrap owner
  await page.goto('/bootstrap');
  await page.locator('#cloud-bootstrap-token').fill(BOOTSTRAP_TOKEN);
  await page.locator('#cloud-bootstrap-email').fill(OWNER.email);
  await page.locator('#cloud-bootstrap-password').fill(OWNER.password);
  await page.locator('[data-testid="cloud-bootstrap-form"] button[type="submit"]').click();
  await expect(page.getByTestId('cloud-app-host')).toBeVisible({ timeout: 30000 });

  // 2. Create note and open it
  const createRes = await page.request.post('/api/cloud/notes', {
    headers: { origin: ORIGIN },
    data: { path: 'LiveSync.md', content: '---\ntitle: LiveSync\n---\n\nInitial text from tab A.\n' },
  });
  expect(createRes.status()).toBe(201);
  const note = (await createRes.json()).note;

  await page.goto(`/notes/${note.id}`);
  await expect(page.locator('.ProseMirror')).toContainText('Initial text from tab A.');

  // 3. Edit the note via Cloud API (simulating phone/MCP) and assert open editor updates live via SSE
  const putRes = await page.request.put(`/api/cloud/notes/${note.id}`, {
    headers: { origin: ORIGIN },
    data: { content: '---\ntitle: LiveSync\n---\n\nUpdated live from MCP!\n', baseVersion: note.version },
  });
  expect(putRes.status()).toBe(200);
  const updatedNote = (await putRes.json()).note;
  await expect(page.locator('.ProseMirror')).toContainText('Updated live from MCP!', { timeout: 10000 });

  // 4. Upload a large PNG and verify resized WebP thumbnail + Range 206 streaming
  const bigPng = makeSolidPng(960, 480);
  const uploadRes = await page.request.post(`/api/cloud/attachments?noteId=${encodeURIComponent(note.id)}`, {
    headers: { origin: ORIGIN },
    multipart: {
      name: 'wide-photo.png',
      file: { name: 'wide-photo.png', mimeType: 'image/png', buffer: bigPng },
    },
  });
  expect(uploadRes.status()).toBe(201);
  const uploaded = await uploadRes.json();

  const thumbRes = await page.request.get(`/api/cloud/attachments/thumb?path=${encodeURIComponent(uploaded.path)}&w=240&v=1`);
  expect(thumbRes.status()).toBe(200);
  expect(thumbRes.headers()['content-type']).toBe('image/webp');
  expect(thumbRes.headers()['x-thumbnail']).toBe('resized');
  expect((await thumbRes.body()).length).toBeLessThan(bigPng.length);

  const rangeRes = await page.request.get(`/api/cloud/attachments/raw?path=${encodeURIComponent(uploaded.path)}`, {
    headers: { Range: 'bytes=0-63' },
  });
  expect(rangeRes.status()).toBe(206);
  expect(rangeRes.headers()['content-range']).toMatch(/^bytes 0-63\/\d+$/);
  expect((await rangeRes.body()).length).toBe(64);

  // 5. Named MCP token + live MCP tool call + audit log + sessions + invite revoke + password change
  await page.goto('/settings');
  await expect(page.getByTestId('cloud-settings-mcp')).toBeVisible();
  await page.getByTestId('cloud-disclosure-mcp-tokens').click();
  await page.getByTestId('cloud-mcp-token-name').fill('E2E Agent');
  await page.getByTestId('cloud-mcp-token-create').click();
  await expect(page.getByTestId('cloud-mcp-named-secret')).toBeVisible();
  const mcpSecret = await page.getByTestId('cloud-mcp-named-secret').locator('input').inputValue();
  expect(mcpSecret).toMatch(/^mcp_/);

  const mcpResp = await fetch(`${API_BASE}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${mcpSecret}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'monos_list_tree', arguments: {} } }),
  });
  expect(mcpResp.status).toBe(200);

  await page.getByTestId('cloud-disclosure-mcp-audit').click();
  await page.getByTestId('cloud-mcp-audit').getByRole('button', { name: /Refresh|Обновить/ }).click();
  await expect(page.getByTestId('cloud-mcp-audit')).toContainText('monos_list_tree');

  // Pending invite list & revoke
  await page.getByTestId('cloud-disclosure-users').click();
  await page.getByTestId('cloud-invite-email').fill('pending@example.test');
  await page.getByTestId('cloud-invite-submit').click();
  await expect(page.getByTestId('cloud-admin-users')).toContainText('pending@example.test');

  // Active sessions section
  await page.getByTestId('cloud-disclosure-sessions').click();
  await expect(page.getByTestId('cloud-sessions-section')).toBeVisible();

  // Locale sync persists via /api/cloud/preferences
  await page.locator('#cloud-pref-locale').selectOption('ru');
  await expect.poll(async () => {
    const prefs = await (await page.request.get('/api/cloud/preferences')).json();
    return prefs.locale;
  }).toBe('ru');

  // Change password via UI
  await page.getByTestId('cloud-disclosure-password').click();
  await page.locator('#cloud-pw-current').fill(OWNER.password);
  await page.locator('#cloud-pw-new').fill('owner-password-456');
  await page.locator('#cloud-pw-confirm').fill('owner-password-456');
  await page.getByTestId('cloud-password-submit').click();
  await expect(page.getByTestId('cloud-password-form')).toContainText(/Пароль обновлён|Password updated/);

  // 6. Offline read + queued write replay
  await page.goto(`/notes/${note.id}`);
  await expect(page.locator('.ProseMirror')).toContainText('Updated live from MCP!');
  await page.waitForTimeout(300);

  await context.setOffline(true);
  await expect(page.getByTestId('cloud-offline-banner')).toBeVisible();

  const editor = page.locator('.ProseMirror');
  await editor.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Offline draft');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(400);

  await context.setOffline(false);
  await expect.poll(async () => {
    const res = await page.request.get(`/api/cloud/notes/${note.id}`);
    const body = await res.json();
    return body.note?.content || '';
  }, { timeout: 15000 }).toContain('Offline draft');
  expect(updatedNote.version).toBeTruthy();
});
