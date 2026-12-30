import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { getAttachmentThumbnail } from './thumbnails.js';

test('getAttachmentThumbnail resizes large raster images to WebP and caches them', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monos-thumb-test-'));
  const bigPng = await sharp({
    create: { width: 1200, height: 800, channels: 4, background: { r: 215, g: 153, b: 33, alpha: 1 } },
  }).png().toBuffer();

  const first = await getAttachmentThumbnail({
    readBuffer: async () => bigPng,
    name: 'photo.png',
    width: 320,
    cacheDir: dir,
    cacheKey: 'blob-1',
  });
  assert.equal(first.kind, 'resized');
  assert.equal(first.mime, 'image/webp');
  const meta = await sharp(first.data).metadata();
  assert.equal(meta.width, 320);

  const cachedFiles = fs.readdirSync(dir);
  assert.equal(cachedFiles.length, 1);

  const second = await getAttachmentThumbnail({
    readBuffer: async () => { throw new Error('must serve from cache'); },
    name: 'photo.png',
    width: 320,
    cacheDir: dir,
    cacheKey: 'blob-1',
  });
  assert.equal(second.kind, 'resized');
  assert.equal(second.data.equals(first.data), true);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('getAttachmentThumbnail passes SVG through as original', async () => {
  const res = await getAttachmentThumbnail({
    readBuffer: async () => Buffer.from('<svg></svg>'),
    name: 'logo.svg',
    width: 320,
  });
  assert.equal(res.kind, 'original');
});
