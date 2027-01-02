import { test, expect } from '@playwright/test';
import { computeTotp } from '../../../cloud/api/src/auth/totp.js';

// What mocks let through once: the encryption passphrase, an edit that outlives its session, two-factor
// sign-in and passkeys, against the real loopback stand. The tests share one owner and run in order.
const pw = 'owner-password-123';
const H = { origin: `http://localhost:${process.env.CLOUD_E2E_WEB_PORT || 5175}` };
test('a changed encryption passphrase opens the old notes, the previous one opens nothing, and day arrows open the day', async ({ page }) => {
  test.setTimeout(200000);
  await page.goto('/bootstrap');
  await page.locator('#cloud-bootstrap-token').fill(process.env.CLOUD_E2E_BOOTSTRAP_TOKEN || 'monos-cloud-e2e-bootstrap');
  await page.locator('#cloud-bootstrap-email').fill('live@example.test');
  await page.locator('#cloud-bootstrap-password').fill(pw);
  await page.locator('[data-testid="cloud-bootstrap-form"] button[type="submit"]').click();
  await expect(page.getByTestId('cloud-app-host')).toBeVisible({ timeout: 30000 });
  const note = async (path, content) => (await (await page.request.post('/api/cloud/notes', { headers: H, data: { path, content } })).json()).note;
  const secret = await note('Secret.md', 'тайный борщ рецепт\n');
  const daily = await note('Daily/2027-01-01.md', '# 2027-01-01\n\nпривет\n');
  const openE2ee = async () => { await page.goto('/settings'); await page.getByTestId('cloud-disclosure-e2ee').click(); };
  // first phrase, encrypt all
  await openE2ee();
  const sec = page.getByTestId('cloud-e2ee-section');
  await page.locator('#cloud-e2ee-passphrase').fill('first phrase one');
  await page.locator('#cloud-e2ee-passphrase-repeat').fill('first phrase one');
  await sec.getByRole('button', { name: 'Enable encryption' }).click();
  await expect(sec).toContainText('Lock key');
  await sec.getByRole('button', { name: 'Encrypt all notes' }).click();
  await page.getByRole('dialog').getByRole('button').last().click();
  await expect.poll(async () => (await (await page.request.get(`/api/cloud/notes/${secret.id}`)).json()).note.content, { timeout: 20000 }).not.toContain('борщ');
  const sealed = (await (await page.request.get(`/api/cloud/notes/${secret.id}`)).json()).note.content;
  // rotate
  await sec.getByRole('button', { name: 'Rotate passphrase' }).click();
  await page.locator('#cloud-e2ee-new-pass').fill('second phrase two');
  await sec.getByRole('button', { name: 'Change passphrase' }).click();
  await expect(sec).toContainText('Passphrase updated');
  expect((await (await page.request.get(`/api/cloud/notes/${secret.id}`)).json()).note.content).toBe(sealed);
  // full reload: new phrase opens the old note right inside it, old phrase does not
  await page.goto(`/notes/${secret.id}`);
  const lock = page.getByTestId('locked-note');
  await expect(lock).toBeVisible();
  await lock.locator('input').fill('first phrase one');
  await lock.locator('button[type="submit"]').click();
  await expect(lock.getByRole('alert')).toBeVisible();
  await lock.locator('input').fill('second phrase two');
  await lock.locator('button[type="submit"]').click();
  await expect(page.locator('.ProseMirror')).toContainText('борщ', { timeout: 15000 });
  // day arrows open the note
  await page.goto(`/notes/${daily.id}`);
  const l2 = page.getByTestId('locked-note');
  await expect(l2).toBeVisible(); await l2.locator('input').fill('second phrase two'); await l2.locator('button[type="submit"]').click();
  await expect(page.locator('.ProseMirror')).toContainText('привет');
  await page.getByRole('button', { name: /2027-01-02|Next day|Tomorrow/i }).first().click();
  await expect(page).not.toHaveURL(new RegExp(daily.id));
  const id = page.url().split('/').pop();
  await expect.poll(async () => (await (await page.request.get(`/api/cloud/notes/${id}`)).json()).note?.path).toMatch(/2027-01-02/);
});
test('expired session keeps the unsent edit', async ({ page, context }) => {
  const signIn = async () => {
    await page.goto('/login');
    await page.locator('input[type="email"]').first().fill('live@example.test');
    await page.locator('input[type="password"]').first().fill(pw);
    await page.locator('button[type="submit"]').first().click();
    await expect(page.getByTestId('cloud-app-host')).toBeVisible({ timeout: 30000 });
  };
  await signIn();
  const n = (await (await page.request.post('/api/cloud/notes', { headers: H, data: { path: 'Trip.md', content: 'база\n' } })).json()).note;
  await page.goto(`/notes/${n.id}`);
  const ed = page.locator('.ProseMirror');
  await expect(ed).toContainText('база');
  await context.setOffline(true);
  await ed.click(); await page.keyboard.press('Control+End'); await page.keyboard.type(' офлайн правка');
  const queue = () => page.evaluate(() => new Promise((res) => { const r = indexedDB.open('monos-cloud-offline', 1); r.onsuccess = () => { const q = r.result.transaction('queue').objectStore('queue').getAll(); q.onsuccess = () => { r.result.close(); res(q.result.map((x) => [x.op, x.content])); }; }; }));
  await expect.poll(async () => (await queue()).length).toBe(1);
  // An expired session reloads the document a moment after the form shows up. The mark dies with the old document, so
  // nothing below can land on that reload.
  await page.evaluate(() => { window.beforeExpiry = true; });
  await context.clearCookies();
  await context.setOffline(false);
  await page.waitForFunction(() => !window.beforeExpiry, null, { timeout: 30000 });
  await expect(page.locator('input[type="password"]').first()).toBeVisible({ timeout: 30000 });
  expect(await queue()).toHaveLength(1);
  await signIn();
  await expect.poll(async () => (await (await page.request.get(`/api/cloud/notes/${n.id}`)).json()).note.content, { timeout: 30000 }).toContain('офлайн правка');
  // The queue drops the edit only after the server has answered, so the server can show it a moment earlier.
  await expect.poll(queue).toEqual([]);
});

test('two-factor sign-in and passkeys: the password guards the change, a typo does not end the sign-in', async ({ page, context }) => {
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  const fillLogin = async () => {
    await page.goto('/login');
    await page.locator('input[type="email"]').first().fill('live@example.test');
    await page.locator('input[type="password"]').first().fill(pw);
    await page.locator('button[type="submit"]').first().click();
  };
  const inside = () => expect(page.getByTestId('cloud-app-host')).toBeVisible({ timeout: 30000 });
  await fillLogin();
  await inside();

  await page.goto('/settings');
  await page.getByTestId('cloud-disclosure-passkeys').click();
  const keys = page.getByTestId('cloud-passkeys-section');
  await page.locator('#cloud-passkey-pw').fill('wrong-password-1');
  await keys.getByRole('button', { name: 'Add Passkey' }).click();
  await expect(keys).toContainText('Invalid email or password');
  await page.locator('#cloud-passkey-pw').fill(pw);
  await keys.getByRole('button', { name: 'Add Passkey' }).click();
  await expect(keys).toContainText('Passkey added');

  await page.getByTestId('cloud-disclosure-mfa').click();
  const mfa = page.getByTestId('cloud-mfa-section');
  await page.locator('#cloud-mfa-setup-pw').fill(pw);
  const setup = page.waitForResponse('**/mfa/totp/setup');
  await mfa.getByRole('button', { name: 'Set up 2FA' }).click();
  const { secret } = await (await setup).json();
  await page.locator('#cloud-mfa-setup-code').fill(computeTotp(secret, Date.now()));
  await mfa.getByRole('button', { name: 'Enable', exact: true }).click();
  await expect(page.getByTestId('cloud-mfa-recovery-codes')).toBeVisible();

  await context.clearCookies();
  await fillLogin();
  const send = page.getByTestId('cloud-mfa-form').locator('button[type="submit"]');
  await page.locator('#cloud-mfa-code').fill('wrong');
  await send.click();
  await expect(page.locator('body')).toContainText('The code is wrong');
  await page.locator('#cloud-mfa-code').fill(computeTotp(secret, Date.now()));
  await send.click();
  await inside();

  // The key knows whose it is: no address is typed
  await context.clearCookies();
  await page.goto('/login');
  await page.getByTestId('cloud-passkey-login').click();
  await inside();
});
