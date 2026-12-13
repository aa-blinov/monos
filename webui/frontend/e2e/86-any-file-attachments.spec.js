import { expect, test } from '@playwright/test';
import { openNote, prepareMonos, uniqueTitle } from './support/monos.js';

// A note holds any file, not only a picture: a film, a recording, a contract. The app keeps the file and the
// system opens it — Monos builds no player of its own. In a browser there is no system call: the page says so.

const mp4 = Buffer.from('\u0000\u0000\u0000\u0018ftypmp42');

test('фильм прикрепляется к заметке карточкой, а не проигрывателем, и заметка остаётся ![[Trip.mp4]]', async ({ page }) => {
  await prepareMonos(page);
  const title = uniqueTitle('Film Note');
  const created = await page.request.post('/api/notes/create', {
    data: { title, category: '', tags: [], content: 'Съёмка: ![[Trip.mp4]]' },
  });
  const notePath = (await created.json()).path;
  const attached = await page.request.post(`/api/attachments?notePath=${encodeURIComponent(notePath)}`, {
    multipart: { file: { name: 'Trip.mp4', mimeType: 'video/mp4', buffer: mp4 } },
  });
  expect(attached.status()).toBe(200);
  expect((await attached.json()).kind).toBe('video');

  await openNote(page, title);
  const card = page.locator('.file-attachment');
  await expect(card).toHaveCount(1);
  await expect(card.locator('.file-attachment-name')).toHaveText('Trip.mp4');
  await expect(card.locator('.file-attachment-badge')).toHaveText('MP4');
  await expect(card.locator('.file-attachment-open')).toHaveText('Open');

  // The card is a node view, not a rewrite: a typed change saves, and the embed is written back as it came.
  await page.locator('.ProseMirror p').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' съёмка');
  const savedContent = async () => (await (await page.request.get(`/api/file?path=${encodeURIComponent(notePath)}`)).json()).content;
  await expect.poll(savedContent).toContain('съёмка');
  expect(await savedContent()).toContain('![[Trip.mp4]]');

  // The raw address hands a film over as a down load, never to be drawn inside the app's own origin.
  const raw = await page.request.get('/api/attachments/raw?path=' + encodeURIComponent('notes/_attachments/Trip.mp4'));
  expect(raw.status()).toBe(200);
  expect(raw.headers()['content-disposition']).toMatch(/^attachment; /);
});

test('путь в тексте заметки подсвечен, а в браузере честно говорит, что открыть его может только приложение', async ({ page }) => {
  await prepareMonos(page);
  const title = uniqueTitle('Path In Text');
  const created = await page.request.post('/api/notes/create', {
    data: { title, category: '', tags: [], content: 'Отчёт: /Users/someone/report.pdf' },
  });
  const notePath = (await created.json()).path;

  await openNote(page, title);
  const path = page.locator('.ProseMirror .local-file-link');
  await expect(path).toHaveCount(1);
  await expect(path).toHaveAttribute('data-file-path', '/Users/someone/report.pdf');

  await path.click({ modifiers: ['Control'] });
  await expect(page.getByTestId('editor-toast')).toContainText('Opening a file works in the desktop app');

  // Nothing was rewritten: the text is still exactly what was typed.
  await expect.poll(async () => (await (await page.request.get(`/api/file?path=${encodeURIComponent(notePath)}`)).json()).content)
    .toContain('/Users/someone/report.pdf');
});

test('вложения: фильм виден в списке с видом файла, а не пустой картинкой', async ({ page }) => {
  await prepareMonos(page);
  await page.route('**/api/attachments/all', (route) => route.fulfill({
    json: {
      lockedNotes: 0,
      items: [
        { path: 'notes/Docs/_attachments/Trip.mp4', name: 'Trip.mp4', kind: 'video', folder: 'notes/Docs', size: 4096, modified: new Date().toISOString(), usedBy: [] },
        { path: 'notes/Docs/_attachments/Plan.pdf', name: 'Plan.pdf', kind: 'pdf', folder: 'notes/Docs', size: 2048, modified: new Date().toISOString(), usedBy: [] },
      ],
    },
  }));
  await page.goto('/');
  await page.getByTestId('open-more').click();
  await page.getByTestId('open-attachments').click();
  await expect(page.getByTestId('attachment-card')).toHaveCount(2);
  await expect(page.getByTestId('attachment-file-badge')).toHaveCount(1);
  await expect(page.getByTestId('attachment-file-badge')).toContainText('MP4');

  // The kind filter knows a film from a page of a PDF.
  await page.getByTestId('attachments-kind').selectOption('video');
  await expect(page.getByTestId('attachment-card')).toHaveCount(1);
});
