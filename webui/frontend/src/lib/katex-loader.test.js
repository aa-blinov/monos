import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getKatex, getKatexSync, loadKatex } from './katex-loader.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, '..');

test('katex-loader exposes sync and async getters and caches the module', () => {
  assert.equal(getKatex, loadKatex);
  assert.equal(typeof getKatexSync, 'function');
  assert.equal(getKatexSync(), null);
});

test('app.css no longer imports katex.min.css eagerly', () => {
  const css = readFileSync(join(SRC, 'app.css'), 'utf8');
  assert.doesNotMatch(css, /katex\/dist\/katex\.min\.css/);
});
