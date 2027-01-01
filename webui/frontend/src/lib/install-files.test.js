import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CLOUD_WEB_MANIFEST, CONTENT_SECURITY_POLICY, buildCloudServiceWorker } from '../../vite.config.js';

const publicDir = new URL('../../public/', import.meta.url);
const cloudHtml = fs.readFileSync(new URL('../../cloud.html', import.meta.url), 'utf-8');

test('Cloud манифест описывает Monos для установки: имя, режим окна и иконки в public', () => {
  assert.equal(CLOUD_WEB_MANIFEST.name, 'Monos Cloud');
  assert.equal(CLOUD_WEB_MANIFEST.display, 'standalone');
  assert.equal(CLOUD_WEB_MANIFEST.start_url, '/');
  assert.ok(CLOUD_WEB_MANIFEST.icons.some((icon) => icon.sizes === '192x192' && icon.purpose === 'any'));
  assert.ok(CLOUD_WEB_MANIFEST.icons.some((icon) => icon.sizes === '512x512' && icon.purpose === 'any'));
  assert.ok(CLOUD_WEB_MANIFEST.icons.some((icon) => icon.purpose === 'maskable'));
  for (const icon of CLOUD_WEB_MANIFEST.icons) {
    assert.ok(fs.existsSync(new URL(icon.src.slice(1), publicDir)), `${icon.src} exists in public`);
  }
});

test('cloud.html ссылается на манифест и иконки, а SW не кэширует /api/* маршруты заметок', () => {
  assert.match(cloudHtml, /<link rel="manifest" href="\/cloud\.webmanifest" \/>/);
  assert.match(cloudHtml, /<link rel="icon" href="\/favicon\.ico" sizes="any" \/>/);
  assert.ok(fs.existsSync(new URL('favicon.ico', publicDir)));
  assert.match(cloudHtml, /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png" \/>/);
  assert.ok(fs.existsSync(new URL('apple-touch-icon.png', publicDir)));
  const worker = buildCloudServiceWorker();
  assert.match(worker, /addEventListener\('fetch'/);
  assert.match(worker, /url\.pathname\.startsWith\('\/api\/'\)/);
  assert.ok(fs.existsSync(new URL('asr-worklet.js', publicDir)), '/asr-worklet.js exists in public');
  assert.match(CONTENT_SECURITY_POLICY, /script-src[^;]*'wasm-unsafe-eval'/);
  assert.match(CONTENT_SECURITY_POLICY, /worker-src 'self'/);
  assert.match(CONTENT_SECURITY_POLICY, /connect-src[^;]*\bwss:/);
});

test('buildCloudServiceWorker races navigate against 4s timeout and walks static imports only', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'monos-sw-test-'));
  try {
    const assetsDir = path.join(tmpDir, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'cloud.html'), '<script type="module" src="/assets/cloud-aaa.js"></script>');
    fs.writeFileSync(path.join(assetsDir, 'cloud-aaa.js'), 'import{a}from"./shared-111.js";import("./lazy-999.js");export{a};');
    fs.writeFileSync(path.join(assetsDir, 'shared-111.js'), 'import"./deep-222.js";export const a=1;');
    fs.writeFileSync(path.join(assetsDir, 'deep-222.js'), 'export const b=2;');
    fs.writeFileSync(path.join(assetsDir, 'lazy-999.js'), 'export const z=9;');
    fs.writeFileSync(path.join(assetsDir, 'OfflineConflictsModal-333.js'), 'export default {};');
    const worker = buildCloudServiceWorker(tmpDir);
    assert.match(worker, /Promise\.race\(/);
    assert.match(worker, /4000/);
    assert.match(worker, /\/assets\/cloud-aaa\.js/);
    assert.match(worker, /\/assets\/shared-111\.js/);
    assert.match(worker, /\/assets\/deep-222\.js/);
    assert.match(worker, /\/assets\/OfflineConflictsModal-333\.js/);
    assert.equal(worker.includes('/assets/lazy-999.js'), false, 'dynamic chunks must stay uncached');
    assert.match(worker, /addEventListener\('sync'/);
    assert.match(worker, /monos-offline-sync/);
    assert.match(worker, /monos-offline-flush/);
    // A lost session drops what can be read, never the unsent queue.
    assert.match(worker, /swDropReadable/);
    assert.doesNotMatch(worker, /swIdbClearAll/);
    assert.match(worker, /caches\.delete\(ATTACH_CACHE\)/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
