import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createS3NoteObjectStore } from './s3-note-object-store.js';

const S3_ENDPOINT = process.env.TEST_S3_ENDPOINT || '';

test('S3 object store round-trips versions, deduped blobs, byte ranges, thumbs, and orphan sweep', { skip: !S3_ENDPOINT }, async (t) => {
  const store = createS3NoteObjectStore({
    endpoint: S3_ENDPOINT,
    region: 'us-east-1',
    bucket: `monos-test-${Date.now()}`,
    accessKeyId: process.env.TEST_S3_ACCESS_KEY_ID || 'monos',
    secretAccessKey: process.env.TEST_S3_SECRET_ACCESS_KEY || 'monos-secret',
    forcePathStyle: true,
  });
  t.after(() => store.close());
  assert.equal(store.isMemoryAdapter, false);

  await store.ensureBucket();
  assert.equal(await store.ping(), true);

  // Versions
  await store.putVersion({ vaultId: 'v1', noteId: 'n1', version: 'ver-1', content: '# Привет мир' });
  await store.putVersion({ vaultId: 'v1', noteId: 'n1', version: 'ver-2', content: '# Updated' });
  assert.deepEqual(await store.getVersion({ vaultId: 'v1', noteId: 'n1', version: 'ver-1' }), { content: '# Привет мир' });
  assert.equal(await store.getVersion({ vaultId: 'v1', noteId: 'n1', version: 'missing' }), null);

  // Traversal refused
  await assert.rejects(() => store.putVersion({ vaultId: '../evil', noteId: 'n1', version: 'v', content: 'x' }));

  // Blobs + Range stream + putBlobFromFile
  const raw = Buffer.from('0123456789abcdef');
  await store.putBlob({ vaultId: 'v1', blobId: 'sha256-test1', data: raw });
  await store.putBlob({ vaultId: 'v1', blobId: 'sha256-test1', data: Buffer.from('ignored') });
  assert.deepEqual(await store.getBlob({ vaultId: 'v1', blobId: 'sha256-test1' }), raw);
  const meta = await store.getBlobMeta({ vaultId: 'v1', blobId: 'sha256-test1' });
  assert.equal(meta.size, 16);

  const rangeStream = await store.createBlobStream({ vaultId: 'v1', blobId: 'sha256-test1', start: 4, end: 9 });
  const chunks = [];
  for await (const c of rangeStream) chunks.push(Buffer.from(c));
  assert.equal(Buffer.concat(chunks).toString('utf8'), '456789');

  const tmpFile = path.join(os.tmpdir(), `monos-s3-up-${Date.now()}.bin`);
  fs.writeFileSync(tmpFile, Buffer.from('from-file-payload'));
  await store.putBlobFromFile({ vaultId: 'v1', blobId: 'sha256-test2', tempPath: tmpFile });
  assert.equal(fs.existsSync(tmpFile), false);
  assert.equal((await store.getBlob({ vaultId: 'v1', blobId: 'sha256-test2' })).toString('utf8'), 'from-file-payload');

  // Thumb cache
  await store.putThumb({ vaultId: 'v1', key: 'sha256-test1-480', data: Buffer.from('webp-bytes') });
  assert.equal((await store.getThumb({ vaultId: 'v1', key: 'sha256-test1-480' })).toString('utf8'), 'webp-bytes');
  assert.equal(await store.getThumb({ vaultId: 'v1', key: 'missing' }), null);

  // Orphan sweep (keep ver-2 and sha256-test2)
  const swept = await store.sweepOrphans({
    minAgeMs: 0,
    isVersionReferenced: ({ version }) => version === 'ver-2',
    isBlobReferenced: ({ blobId }) => blobId === 'sha256-test2',
  });
  assert.equal(swept.removedVersions, 1);
  assert.equal(swept.removedBlobs, 1);
  assert.equal(await store.getVersion({ vaultId: 'v1', noteId: 'n1', version: 'ver-1' }), null);
  assert.ok(await store.getVersion({ vaultId: 'v1', noteId: 'n1', version: 'ver-2' }));
  assert.equal(await store.getBlob({ vaultId: 'v1', blobId: 'sha256-test1' }), null);
  assert.ok(await store.getBlob({ vaultId: 'v1', blobId: 'sha256-test2' }));

  await store.deleteAllNoteVersions({ vaultId: 'v1', noteId: 'n1' });
  assert.equal(await store.getVersion({ vaultId: 'v1', noteId: 'n1', version: 'ver-2' }), null);
});
