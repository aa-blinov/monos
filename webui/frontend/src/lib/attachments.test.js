import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attachmentTimestamp,
  defaultImageName,
  imageNameFor,
  markdownLinkPath,
  isImageFile,
  firstImageFileFromFileList,
  firstImageFileFromDataTransfer,
  firstImageFileFromText,
  markdownImage,
  imageDisplayName,
} from './attachments.js';

const fixedDate = new Date(2026, 0, 15, 14, 30, 45); // 2026-01-15 14:30:45 local

test('attachmentTimestamp возвращает YYYYMMDD-HHMMSS', () => {
  assert.equal(attachmentTimestamp(fixedDate), '20260115-143045');
});

test('defaultImageName использует webp расширение', () => {
  assert.equal(defaultImageName(fixedDate), 'image-20260115-143045.webp');
});

test('isImageFile ловит только image/* mime', () => {
  assert.equal(isImageFile({ type: 'image/png' }), true);
  assert.equal(isImageFile({ type: 'image/webp' }), true);
  assert.equal(isImageFile({ type: 'text/plain' }), false);
  assert.equal(isImageFile({}), false);
  assert.equal(isImageFile(null), false);
});

test('firstImageFileFromFileList находит первый image-файл', () => {
  const files = [{ type: 'text/plain' }, { type: 'image/jpeg' }, { type: 'image/png' }];
  assert.equal(firstImageFileFromFileList(files), files[1]);
  assert.equal(firstImageFileFromFileList([]), null);
  assert.equal(firstImageFileFromFileList(null), null);
});

test('firstImageFileFromDataTransfer итерирует items', () => {
  const dt = {
    files: [{ type: 'text/plain' }],
    items: [
      { kind: 'file', type: 'text/plain' },
      { kind: 'file', type: 'image/jpeg', getAsFile: () => ({ type: 'image/jpeg' }) },
    ],
  };
  const result = firstImageFileFromDataTransfer(dt);
  assert.equal(result?.type, 'image/jpeg');
});

test('firstImageFileFromText возвращает null (нет image в plain text)', () => {
  assert.equal(firstImageFileFromText('just some text'), null);
});

test('markdownImage формирует image-синтаксис с relativePath', () => {
  assert.equal(
    markdownImage('shot.png', '_attachments/shot.png'),
    '![shot](_attachments/shot.png)',
  );
});

test('imageDisplayName убирает путь и расширение', () => {
  assert.equal(imageDisplayName('_attachments/photo.png'), 'photo');
  assert.equal(imageDisplayName('photo.jpeg'), 'photo');
  // пустой ввод → 'image' (дефолт в самой функции)
  assert.equal(imageDisplayName(''), 'image');
});

test('imageNameFor: осмысленное имя остаётся, безликое заменяется датой, всегда .webp', () => {
  assert.equal(imageNameFor({ name: 'Снимок экрана 2026-10-16 в 10.58.png' }, fixedDate), 'Снимок экрана 2026-10-16 в 10.58.webp');
  assert.equal(imageNameFor({ name: 'image.png' }, fixedDate), 'image-20260115-143045.webp');
  assert.equal(imageNameFor({ name: 'IMG_1234.JPG' }, fixedDate), 'IMG_1234.webp');
  assert.equal(imageNameFor({ name: 'blob' }, fixedDate), 'image-20260115-143045.webp');
  assert.equal(imageNameFor({ name: 'схема: вход/выход?.png' }, fixedDate), 'схема вход выход.webp');
  assert.equal(imageNameFor({}, fixedDate), 'image-20260115-143045.webp');
});

test('markdownLinkPath экранирует пробелы и скобки, кириллицу оставляет читаемой', () => {
  assert.equal(markdownLinkPath('_attachments/Снимок экрана (1).webp'), '_attachments/Снимок%20экрана%20%281%29.webp');
  assert.equal(decodeURI(markdownLinkPath('_attachments/Снимок экрана.webp')), '_attachments/Снимок экрана.webp');
});

test('filterAttachments: по имени файла, по названию заметки и «неиспользуемые»', async () => {
  const { filterAttachments } = await import('./attachments.js');
  const items = [
    { name: 'plan.png', usedBy: [{ path: 'a.md', title: 'Roadmap' }] },
    { name: 'old.png', usedBy: [] },
  ];
  assert.deepEqual(filterAttachments(items, { query: 'PLAN' }).map((i) => i.name), ['plan.png']);
  assert.deepEqual(filterAttachments(items, { query: 'road' }).map((i) => i.name), ['plan.png']);
  assert.deepEqual(filterAttachments(items, { filter: 'unused' }).map((i) => i.name), ['old.png']);
  // A closed locked note may use anything, so nothing counts as unused.
  assert.deepEqual(filterAttachments(items, { filter: 'unused', lockedNotes: 1 }), []);
});

test('sortAttachments, attachmentFolders и attachmentEmbed', async () => {
  const { sortAttachments, attachmentFolders, attachmentEmbed, filterAttachments } = await import('./attachments.js');
  const items = [
    { name: 'b.png', kind: 'image', folder: 'A', size: 10, modified: '2026-01-02', usedBy: [] },
    { name: 'a10.png', kind: 'image', folder: 'B', size: 30, modified: '2026-01-03', usedBy: [{ title: 'x' }, { title: 'y' }] },
    { name: 'a2.pdf', kind: 'pdf', folder: 'A', size: 20, modified: '2026-01-01', usedBy: [{ title: 'x' }] },
  ];
  assert.deepEqual(sortAttachments(items, 'new').map((i) => i.name), ['a10.png', 'b.png', 'a2.pdf']);
  assert.deepEqual(sortAttachments(items, 'size').map((i) => i.name), ['a10.png', 'a2.pdf', 'b.png']);
  assert.deepEqual(sortAttachments(items, 'name').map((i) => i.name), ['a2.pdf', 'a10.png', 'b.png']);
  assert.deepEqual(sortAttachments(items, 'notes').map((i) => i.name), ['a10.png', 'a2.pdf', 'b.png']);
  assert.deepEqual(attachmentFolders(items), [{ folder: 'A', label: 'A', depth: 0, count: 2 }, { folder: 'B', label: 'B', depth: 0, count: 1 }]);
  assert.equal(attachmentEmbed({ kind: 'pdf', name: 'a b.pdf' }), '![[a b.pdf]]');
  assert.equal(attachmentEmbed({ kind: 'image', name: 'a b.png' }), '![](_attachments/a%20b.png)');
  assert.deepEqual(filterAttachments(items, { kind: 'pdf' }).map((i) => i.name), ['a2.pdf']);
  assert.deepEqual(filterAttachments(items, { folder: 'B' }).map((i) => i.name), ['a10.png']);
  assert.deepEqual(filterAttachments(items, { query: 'a2', folder: 'A' }).map((i) => i.name), ['a2.pdf']);
});

test('поиск не различает _ - . и пробел, «Одинаковые имена», хвост папки', async () => {
  const { filterAttachments, duplicateNames, folderTail } = await import('./attachments.js');
  const items = [
    { name: 'IMG_4021.png', folder: 'A', usedBy: [] },
    { name: 'img_4021.PNG', folder: 'B', usedBy: [] },
    { name: 'other.png', folder: 'A/B/C/D', usedBy: [] },
  ];
  assert.equal(filterAttachments(items, { query: 'img 4021' }).length, 2);
  assert.equal(filterAttachments(items, { query: 'IMG-4021' }).length, 2);
  assert.deepEqual([...duplicateNames(items)], ['img_4021.png']);
  assert.equal(filterAttachments(items, { filter: 'duplicates' }).length, 2);
  assert.equal(folderTail('A/B/C/D'), '… / C / D');
  assert.equal(folderTail('A/B'), 'A / B');
  assert.equal(folderTail(''), '/');
});

test('formatAttachmentSize: единицы по-русски', async () => {
  const { formatAttachmentSize } = await import('./attachments.js');
  assert.equal(formatAttachmentSize(5 * 1024 * 1024, 'ru'), '5 МБ');
  assert.equal(formatAttachmentSize(900, 'ru'), '900 Б');
  assert.equal(formatAttachmentSize(1536, 'en'), '1.5 KB');
});

test('attachmentFolders: дерево с родителями без своих файлов; фильтр по папке берёт и вложенные', async () => {
  const { attachmentFolders, filterAttachments } = await import('./attachments.js');
  const items = [
    { name: 'a.png', folder: 'Work/Alpha/Deep', usedBy: [] },
    { name: 'b.png', folder: 'Work/Beta', usedBy: [] },
    { name: 'c.png', folder: 'Workshop', usedBy: [] },
  ];
  assert.deepEqual(attachmentFolders(items).map((f) => [f.folder, f.depth, f.count]), [
    ['Work', 0, 2], ['Work/Alpha', 1, 1], ['Work/Alpha/Deep', 2, 1], ['Work/Beta', 1, 1], ['Workshop', 0, 1],
  ]);
  assert.deepEqual(filterAttachments(items, { folder: 'Work' }).map((i) => i.name), ['a.png', 'b.png']);
  assert.deepEqual(filterAttachments(items, { folder: 'Work/Alpha' }).map((i) => i.name), ['a.png']);
});

test('attachmentKindFromName и attachmentExtension называют вид файла так же, как сервер', async () => {
  const { attachmentKindFromName, attachmentExtension } = await import('./attachments.js');
  assert.equal(attachmentKindFromName('Trip.MP4'), 'video');
  assert.equal(attachmentKindFromName('Song.mp3'), 'audio');
  assert.equal(attachmentKindFromName('Plan.pdf'), 'pdf');
  assert.equal(attachmentKindFromName('dot.png'), 'image');
  assert.equal(attachmentKindFromName('Slides.key'), 'file');
  assert.equal(attachmentKindFromName('без расширения'), 'file');
  assert.equal(attachmentExtension('Trip.mp4'), 'MP4');
  assert.equal(attachmentExtension('README'), '');
});

test('isAttachableFile: любая вещь, кроме самой заметки', async () => {
  const { isAttachableFile, isNoteFile, firstAttachableFileFromDataTransfer } = await import('./attachments.js');
  assert.equal(isAttachableFile({ name: 'Trip.mp4', type: 'video/mp4' }), true);
  assert.equal(isAttachableFile({ name: 'Plan.pdf', type: 'application/pdf' }), true);
  assert.equal(isNoteFile({ name: 'Plan.md', type: 'text/markdown' }), true);
  assert.equal(isAttachableFile({ name: 'Plan.md', type: 'text/markdown' }), false, 'заметка открывается, а не копируется');
  assert.equal(isAttachableFile({ name: 'Notes.txt', type: 'text/plain' }), false);
  assert.equal(isAttachableFile(null), false);
  const dataTransfer = { files: [{ name: 'Plan.md', type: 'text/markdown' }, { name: 'Trip.mp4', type: 'video/mp4' }] };
  assert.equal(firstAttachableFileFromDataTransfer(dataTransfer).name, 'Trip.mp4');
  assert.equal(firstAttachableFileFromDataTransfer({ files: [] }), null);
});

test('fetch-обёртки вложений fail closed без capability attachments, до fetch', async () => {
  const {
    fetchOrphanAttachments,
    fetchAllAttachments,
    deleteAttachmentsRequest,
    restoreAttachmentsRequest,
    fetchAttachmentTrash,
  } = await import('./attachments.js');
  const { configureVaultRuntime, createCloudRuntime, createLocalRuntime } = await import('./vault/runtime.js');
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls += 1; return Promise.resolve({ ok: true, json: async () => ({}) }); };
  try {
    configureVaultRuntime(createCloudRuntime({ vaultId: 'v1', capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'] }));
    for (const run of [
      () => fetchOrphanAttachments(),
      () => fetchAllAttachments(),
      () => deleteAttachmentsRequest(['notes/_attachments/a.png']),
      () => restoreAttachmentsRequest('batch-1'),
      () => fetchAttachmentTrash(),
    ]) {
      calls = 0;
      await assert.rejects(run(), { code: 'capability_required' });
      assert.equal(calls, 0, 'the wrapper fails closed before any transport');
    }
    // Local: the capability is present and the request goes out as before.
    configureVaultRuntime(createLocalRuntime());
    calls = 0;
    await fetchOrphanAttachments();
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = realFetch;
    configureVaultRuntime(null);
  }
});

test('displayImageSrc отдаёт WebP-превью 1600px для растра в Cloud и raw для GIF/SVG/Local', async () => {
  const { displayImageSrc, isResizableRasterImagePath } = await import('./attachments.js');
  const { configureVaultRuntime, createCloudRuntime, createLocalRuntime } = await import('./vault/runtime.js');
  try {
    assert.equal(isResizableRasterImagePath('_attachments/a.png'), true);
    assert.equal(isResizableRasterImagePath('_attachments/a.jpeg'), true);
    assert.equal(isResizableRasterImagePath('_attachments/a.gif'), false);
    assert.equal(isResizableRasterImagePath('_attachments/a.svg'), false);

    configureVaultRuntime(createCloudRuntime({ vaultId: 'v1', capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update', 'attachments'] }));
    assert.equal(
      displayImageSrc('notes/Folder/Note.md', '_attachments/photo.png'),
      '/api/cloud/attachments/thumb?path=notes%2FFolder%2F_attachments%2Fphoto.png&w=1600',
    );
    assert.equal(
      displayImageSrc('notes/Folder/Note.md', '_attachments/anim.gif'),
      '/api/cloud/attachments/raw?path=notes%2FFolder%2F_attachments%2Fanim.gif',
    );
    assert.equal(
      displayImageSrc('notes/Folder/Note.md', '_attachments/logo.svg'),
      '/api/cloud/attachments/raw?path=notes%2FFolder%2F_attachments%2Flogo.svg',
    );

    configureVaultRuntime(createLocalRuntime());
    assert.equal(
      displayImageSrc('notes/Folder/Note.md', '_attachments/photo.png'),
      '/api/attachments/raw?path=notes%2FFolder%2F_attachments%2Fphoto.png',
    );
  } finally {
    configureVaultRuntime(null);
  }
});
