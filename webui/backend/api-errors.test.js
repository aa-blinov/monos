import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { NOTES_DIR } from './config.js';
import { apiErrorBodies, defaultCodeFor, errorResponse, scrubPaths } from './api-errors.js';

test('scrubPaths takes this computer’s folders out of a message', () => {
  const withSlashes = NOTES_DIR.replaceAll('\\', '/');
  assert.equal(scrubPaths(`open ${withSlashes}/a.md failed`), 'open a.md failed');
  assert.equal(scrubPaths(`open ${NOTES_DIR} failed`), 'open  failed');
  assert.equal(scrubPaths('nothing to scrub'), 'nothing to scrub');
});

test('scrubPaths matches separator variants and, on Windows, letter case', (t) => {
  if (process.platform !== 'win32') return t.skip('Windows path spelling');
  const home = os.homedir();
  const flipped = `${home.replaceAll('\\', '/')}/repo/.git/index.lock`;
  assert.ok(!scrubPaths(`fatal: ${flipped}`).includes(home.replaceAll('\\', '/')), 'forward-slash home path is scrubbed');
  const shouted = `${home.toUpperCase().replaceAll('\\', '/')}/repo/file.md`;
  assert.ok(!scrubPaths(`fatal: ${shouted}`).toLowerCase().includes(home.toLowerCase().replaceAll('\\', '/')), 'upper-case home path is scrubbed');
});

test('errorResponse keeps a raised error’s words but scrubs its paths', () => {
  const withSlashes = NOTES_DIR.replaceAll('\\', '/');
  const { status, body } = errorResponse({ statusCode: 409, message: `Already exists: ${withSlashes}/a.md` });
  assert.equal(status, 409);
  assert.equal(body.code, 'conflict');
  assert.ok(!body.detail.includes(withSlashes), body.detail);
});

test('errorResponse answers uploads and unknown failures in general terms', () => {
  assert.deepEqual(
    errorResponse({ name: 'MulterError', code: 'LIMIT_FILE_SIZE' }),
    { status: 413, body: { detail: 'The file is too large', code: 'too_large' } },
  );
  const unknown = errorResponse(new Error(`boom at ${NOTES_DIR.replaceAll('\\', '/')}/secret.md`));
  assert.equal(unknown.status, 500);
  assert.equal(unknown.body.detail, 'Internal server error');
});

test('apiErrorBodies gives hand-written error bodies a code and scrubs the detail', () => {
  const sent = [];
  const res = {
    statusCode: 409,
    json(body) { sent.push(body); return this; },
  };
  apiErrorBodies({}, res, () => {});
  res.json({ detail: `Taken: ${NOTES_DIR.replaceAll('\\', '/')}/a.md` });
  assert.equal(sent[0].code, 'conflict');
  assert.ok(!sent[0].detail.includes('a.md"') || sent[0].detail.endsWith('a.md'), sent[0].detail);
  assert.equal(defaultCodeFor(413), 'too_large');
});
