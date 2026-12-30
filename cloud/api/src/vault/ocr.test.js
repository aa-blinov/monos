import test from 'node:test';
import assert from 'node:assert/strict';
import { extractAttachmentText, isOcrCandidate } from './ocr.js';

test('isOcrCandidate matches PDF and raster images, skips SVG and plain text', () => {
  assert.equal(isOcrCandidate('scan.pdf'), true);
  assert.equal(isOcrCandidate('shot.PNG'), true);
  assert.equal(isOcrCandidate('diagram.webp'), true);
  assert.equal(isOcrCandidate('icon.svg', 'image/svg+xml'), false);
  assert.equal(isOcrCandidate('notes.txt', 'text/plain'), false);
});

test('extractAttachmentText gracefully returns unavailable when binary missing', async () => {
  const res = await extractAttachmentText({
    buffer: Buffer.from('fake'),
    name: 'doc.pdf',
    availability: { pdf: false, image: false },
  });
  assert.deepEqual(res, { text: '', status: 'unavailable' });
});
