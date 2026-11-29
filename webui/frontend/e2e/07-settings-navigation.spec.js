import { expect, test } from '@playwright/test';
import { prepareMonos } from './support/monos.js';

test.beforeEach(async ({ page }) => {
  await prepareMonos(page);
});

test('settings back button returns to dashboard', async ({ page }) => {
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Back to notes' }).click();

  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('main').getByRole('heading', { name: 'Notes', exact: true })).toHaveCount(0);
  await expect(page.locator('main').getByRole('button', { name: /^(\+\s*)?New note$/i })).toBeVisible();
});

test('sidebar tree opens a note from settings', async ({ page }) => {
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();

  await page.getByTestId('tree-drop-zone').getByRole('button', { name: /Welcome/ }).click();

  await expect(page).toHaveURL(/\/notes\/Welcome\.md$/);
  await expect(page.locator('input[placeholder="Note Title"]')).toHaveValue('Welcome');
});

test('settings navigation remains clickable at compact desktop width', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 680 });
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Back to notes' }).click();
  await expect(page).toHaveURL(/\/$/);

  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Light' }).click();
  await page.getByRole('button', { name: 'Back to notes' }).click();
  await expect(page).toHaveURL(/\/$/);
});

test('settings remains clickable after opening from compact sidebar', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 680 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open sidebar' }).click();
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.getByRole('button', { name: 'Back to notes' }).click();
  await expect(page).toHaveURL(/\/$/);
});

test('настройки открываются экраном в том же окне, а не своим окном', async ({ page, context }) => {
  const popups = [];
  page.on('popup', (popup) => popups.push(popup));

  await page.goto('/');
  await page.getByRole('button', { name: 'Settings' }).click();

  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  // Экран приложения: дерево заметок и панель с «Назад» на месте, второго окна нет.
  await expect(page.getByTestId('sidebar-shell')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Back to notes' })).toBeVisible();
  expect(popups).toHaveLength(0);
  expect(context.pages()).toHaveLength(1);
});
