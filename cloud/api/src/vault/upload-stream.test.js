import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { streamAttachmentUpload } from './upload-stream.js';

function fakeChunkedReq(buf, { chunkSize, headers, query = {} }) {
  const chunks = [];
  for (let i = 0; i < buf.length; i += chunkSize) {
    chunks.push(buf.subarray(i, i + chunkSize));
  }
  const stream = Readable.from(chunks);
  stream.headers = headers;
  stream.query = query;
  return stream;
}

test('streamAttachmentUpload streams raw uploads and computes exact sha256', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monos-upload-raw-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const payload = Buffer.from('binary-payload-'.repeat(500));
  const req = fakeChunkedReq(payload, {
    chunkSize: 137,
    headers: { 'content-type': 'application/octet-stream' },
    query: { name: 'clip.bin' },
  });

  const result = await streamAttachmentUpload(req, { maxBytes: 1024 * 1024, tmpDir: dir });
  assert.equal(result.name, 'clip.bin');
  assert.equal(result.size, payload.length);
  assert.equal(result.sha256, createHash('sha256').update(payload).digest('hex'));
  assert.deepEqual(fs.readFileSync(result.tempPath), payload);
  await result.cleanup();
  assert.equal(fs.existsSync(result.tempPath), false);
});

test('streamAttachmentUpload parses multipart across tiny chunks (splitting boundaries) and keeps name field', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monos-upload-mp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const boundary = '----MonosTestBoundary987';
  const fileBytes = Buffer.from([0, 1, 2, 13, 10, 45, 45, 255, ...Buffer.from('Hello multipart stream!')]);
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="name"\r\n\r\nrenamed-photo.webp\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="orig.png"\r\nContent-Type: image/webp\r\n\r\n`),
    fileBytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);

  const req = fakeChunkedReq(body, {
    chunkSize: 11, // intentionally splits headers and boundaries across chunks
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  });
  const result = await streamAttachmentUpload(req, { maxBytes: 1024 * 1024, tmpDir: dir });
  assert.equal(result.name, 'renamed-photo.webp');
  assert.equal(result.size, fileBytes.length);
  assert.equal(result.sha256, createHash('sha256').update(fileBytes).digest('hex'));
  assert.deepEqual(fs.readFileSync(result.tempPath), fileBytes);
  await result.cleanup();
});

test('streamAttachmentUpload rejects oversized streams with 413 and cleans temp file', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monos-upload-413-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const big = Buffer.alloc(4096, 0x41);
  const req = fakeChunkedReq(big, {
    chunkSize: 512,
    headers: { 'content-type': 'application/octet-stream' },
    query: { name: 'too-big.bin' },
  });

  await assert.rejects(
    () => streamAttachmentUpload(req, { maxBytes: 1024, tmpDir: dir }),
    (err) => err.status === 413 && err.code === 'payload_too_large',
  );
  assert.deepEqual(fs.readdirSync(dir), []);
});
