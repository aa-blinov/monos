import { expect, test } from '@playwright/test';
import { openAdvancedSettings, prepareMonos } from './support/monos.js';

test('MCP включается, показывает адрес и токен, меняет токен и выключается', async ({ page }) => {
  await prepareMonos(page);
  await page.goto('/settings');
  await openAdvancedSettings(page);

  const section = page.getByTestId('mcp-section');
  const toggle = section.getByRole('checkbox', { name: 'Allow MCP connections' });
  await expect(toggle).not.toBeChecked();
  await expect(page.getByTestId('mcp-connection')).toHaveCount(0);

  await toggle.check();
  await expect(toggle).toBeChecked();
  const connection = page.getByTestId('mcp-connection');
  await expect(connection).toBeVisible();
  const endpoint = connection.getByLabel('HTTP endpoint');
  const token = connection.getByLabel('Access token');
  await expect(endpoint).toHaveValue(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  await expect(token).toHaveValue(/^mcp_/);
  const firstToken = await token.inputValue();

  await page.getByTestId('mcp-renew').click();
  await expect(page.getByText('Make a new MCP token?')).toBeVisible();
  await page.getByRole('button', { name: 'Make token', exact: true }).click();
  await expect(page.getByText('Make a new MCP token?')).toHaveCount(0);
  await expect(token).not.toHaveValue(firstToken);

  await toggle.uncheck();
  await expect(toggle).not.toBeChecked();
  await expect(page.getByTestId('mcp-connection')).toHaveCount(0);
});
