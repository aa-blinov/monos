import { expect, test } from '@playwright/test';
import { prepareMonos, uniqueTitle } from './support/monos.js';

test.beforeEach(async ({ page }) => {
  await prepareMonos(page);
  await page.addInitScript(() => {
    localStorage.removeItem('customNoteTemplates');
    localStorage.removeItem('hiddenLibraryTemplateIds');
  });
});

test('template library opens with plain writing sheets and keeps personal templates after it', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('locale', 'ru'));
  await page.goto('/templates');
  const library = page.getByRole('heading', { name: 'Библиотечные шаблоны', exact: true });
  const personal = page.getByRole('heading', { name: 'Мои шаблоны', exact: true });
  await expect(library).toBeVisible();
  await expect(personal).toBeVisible();
  expect(await library.evaluate((node, personalText) => {
    const personalHeading = [...document.querySelectorAll('h2')].find((heading) => heading.textContent.trim() === personalText);
    return Boolean(personalHeading && node.compareDocumentPosition(personalHeading) & Node.DOCUMENT_POSITION_FOLLOWING);
  }, 'Мои шаблоны')).toBe(true);
  await expect(page.getByRole('heading', { name: 'Тема (оглавление)', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Атомарная заметка', exact: true })).toBeVisible();
  await expect(page.getByText(/Zettel|MOC/).first()).toHaveCount(0);
});

test('template manager creates custom templates and hides library templates', async ({ page }) => {
  const templateTitle = uniqueTitle('Custom Template');

  await page.goto('/templates');
  await expect(page.getByRole('heading', { name: 'Templates', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'New template' }).click();
  await page.getByLabel('Template title').fill(templateTitle);
  await page.getByLabel('Description').fill('E2E managed template');
  await page.getByLabel('Folder').fill('Managed Templates');
  // The header's own "Tags" button shares this label, so target the field by id.
  await page.locator('#template-manager-tags').fill('managed, e2e');
  await page.getByLabel('Markdown content').fill(`# {{title}}\n\nManaged body {{date}}`);
  await page.getByRole('button', { name: 'Create template' }).click();

  await expect(page.getByRole('heading', { name: templateTitle })).toBeVisible();
  await expect.poll(async () => {
    const response = await page.request.get('/api/templates');
    const settings = await response.json();
    return settings.customTemplates[0]?.title || '';
  }).toBe(templateTitle);

  await page.getByRole('button', { name: 'Hide template' }).first().click();
  await expect.poll(async () => {
    const response = await page.request.get('/api/templates');
    const settings = await response.json();
    return settings.hiddenLibraryTemplateIds.length;
  }).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: 'Show template' }).first()).toBeVisible();

  await page.goto('/');
  await page.getByRole('button', { name: /^(\+ )?New note$/ }).first().click();
  await page.getByRole('button', { name: 'Note from template' }).click();
  await expect(page.getByRole('button', { name: new RegExp(templateTitle) })).toBeVisible();
});
