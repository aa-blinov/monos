import { expect, test } from '@playwright/test';
import { prepareMonos } from './support/monos.js';

// Signing in with the device flow: the app never sees a key, only a code the person types in a browser.
// GitHub itself is not reached here: the three routes are answered by the test, which is what the page talks to.

test('вход через GitHub: код на экране, ожидание и токен доезжает до настроек', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 940 });

  let polls = 0;
  await page.route('**/api/git/device-available', (route) => route.fulfill({ json: { configured: true } }));
  await page.route('**/api/git/device-code', (route) => route.fulfill({
    json: { device_code: 'dev-1', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', interval: 5, expires_in: 900 },
  }));
  await page.route('**/api/git/device-token', (route) => {
    polls += 1;
    return route.fulfill({ json: polls === 1 ? { status: 'pending' } : { status: 'authorized', token: 'gho_test' } });
  });
  await page.route('**/api/git/user*', (route) => route.fulfill({ json: { login: 'alice' } }));
  await page.route('**/api/git/repos*', (route) => route.fulfill({ json: ['alice/wiki'] }));

  await page.goto('/settings');
  const card = page.getByTestId('device-signin');
  await card.scrollIntoViewIfNeeded();
  await expect(card.getByRole('button', { name: /sign in with github/i })).toBeVisible();

  await card.getByRole('button', { name: /sign in with github/i }).click();
  await expect(page.getByTestId('device-user-code')).toHaveText('ABCD-1234');
  await expect(card.getByText(/waiting for github/i)).toBeVisible();

  // Five seconds is GitHub's own interval, and the first poll of this test still says "pending".
  await expect.poll(() => polls, { timeout: 20000 }).toBeGreaterThan(1);
  // Scoped: another spec's note can be called "Search Reset Note ..." on the same fixture.
  await expect(page.getByTestId('sync-section').getByRole('button', { name: 'Reset' })).toBeVisible({ timeout: 15000 });
  // Still there, because a signed-in person may want to replace a pasted key with this sign-in.
  await expect(page.getByTestId('device-signin').getByRole('button', { name: /instead of the key/i })).toBeVisible();
  await expect(page.getByTestId('device-user-code')).toHaveCount(0);
});

test('вошедшему по ключу кнопка тоже видна: она заменяет ключ', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 940 });
  await page.route('**/api/git/device-available', (route) => route.fulfill({ json: { configured: true } }));
  await page.request.post('/api/settings', { data: { git_token: 'ghp_test', git_owner: 'alice', git_repo: 'alice/wiki' } });
  await page.goto('/settings');
  await page.getByTestId('sync-section').scrollIntoViewIfNeeded();
  await expect(page.getByTestId('device-signin').getByRole('button', { name: /instead of the key/i })).toBeVisible();
  await page.request.post('/api/settings', { data: { git_token: null } });
});

test('без своего приложения GitHub кнопки входа нет, остаётся ключ', async ({ page }) => {
  await prepareMonos(page);
  await page.setViewportSize({ width: 1440, height: 940 });
  await page.route('**/api/git/device-available', (route) => route.fulfill({ json: { configured: false } }));
  await page.goto('/settings');
  await page.getByTestId('sync-section').scrollIntoViewIfNeeded();
  await expect(page.getByTestId('device-signin')).toHaveCount(0);
  await expect(page.getByLabel('GitHub access token')).toBeVisible();
});
