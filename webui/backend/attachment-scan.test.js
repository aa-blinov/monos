import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { namedReferences, referencedPaths } from './attachment-scan.js';

const dir = path.join(path.sep, 'vault', 'Note Dir');

test('referencedPaths finds path links under the note folder, in markdown and PDF links alike', () => {
  const found = referencedPaths(dir, '![p](_attachments/pic.png) and [r](../elsewhere.pdf) and [p2](sub/page.pdf)');
  assert.deepEqual(found, new Set([
    path.resolve(dir, '_attachments/pic.png'),
    path.resolve(dir, 'sub/page.pdf'),
  ]));
});

test('referencedPaths leaves web, data and outside targets alone', () => {
  const found = referencedPaths(dir, '[a](https://example.com/x.png) ![b](data:image/png;base64,AA) [c](../../outside.png) [d](#frag)');
  assert.deepEqual(found, new Set());
});

test('namedReferences reads wiki embeds, aliases and img src names', () => {
  const names = namedReferences('![[pic.png]] [[report.pdf|the report]] <img src="_attachments/photo.jpg"> [[deep/nested.webp]]');
  assert.deepEqual(names, new Set(['pic.png', 'report.pdf', 'photo.jpg', 'nested.webp']));
});
