const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  DEFAULT_MODE,
  DEFAULT_CLOUD_URL,
  normalizeCloudUrl,
  readDesktopMode,
  writeDesktopMode,
} = require('./desktop-mode.cjs');

test('normalizeCloudUrl accepts HTTPS origins and loopback HTTP only', () => {
  assert.equal(normalizeCloudUrl('https://monos.blinov.monster'), 'https://monos.blinov.monster');
  assert.equal(normalizeCloudUrl('  https://monos.blinov.monster/notes/123?a=1  '), 'https://monos.blinov.monster');
  assert.equal(normalizeCloudUrl('http://localhost:5174/login'), 'http://localhost:5174');
  assert.equal(normalizeCloudUrl('http://127.0.0.1:8001'), 'http://127.0.0.1:8001');
  assert.equal(normalizeCloudUrl('http://[::1]:8001'), 'http://[::1]:8001');

  assert.equal(normalizeCloudUrl('http://monos.blinov.monster'), null);
  assert.equal(normalizeCloudUrl('https://user:pass@monos.blinov.monster'), null);
  assert.equal(normalizeCloudUrl('javascript:alert(1)'), null);
  assert.equal(normalizeCloudUrl(''), null);
  assert.equal(normalizeCloudUrl('not a url'), null);
});

test('readDesktopMode defaults to Cloud on monos.blinov.monster and persists choices', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monos-desktop-mode-'));
  try {
    assert.deepEqual(readDesktopMode(dir, { env: {}, argv: [] }), {
      mode: DEFAULT_MODE,
      cloudUrl: DEFAULT_CLOUD_URL,
    });
    assert.equal(DEFAULT_MODE, 'cloud');
    assert.equal(DEFAULT_CLOUD_URL, 'https://monos.blinov.monster');

    writeDesktopMode(dir, { mode: 'local', cloudUrl: 'https://notes.example.org/app' });
    assert.deepEqual(readDesktopMode(dir, { env: {}, argv: [] }), {
      mode: 'local',
      cloudUrl: 'https://notes.example.org',
    });

    // CLI and env overrides win over disk
    assert.deepEqual(readDesktopMode(dir, { env: {}, argv: ['--cloud'] }), {
      mode: 'cloud',
      cloudUrl: 'https://notes.example.org',
    });
    assert.deepEqual(readDesktopMode(dir, { env: { MONOS_DESKTOP_MODE: 'cloud', MONOS_CLOUD_URL: 'http://127.0.0.1:8001' }, argv: [] }), {
      mode: 'cloud',
      cloudUrl: 'http://127.0.0.1:8001',
    });
    assert.deepEqual(readDesktopMode(dir, { env: { MONOS_CLOUD_URL: 'http://insecure.example.com' }, argv: ['--local'] }), {
      mode: 'local',
      cloudUrl: 'https://notes.example.org',
    });

    // Corrupt file falls back cleanly
    fs.writeFileSync(path.join(dir, 'desktop-mode.json'), '{broken');
    assert.deepEqual(readDesktopMode(dir, { env: {}, argv: [] }), {
      mode: 'cloud',
      cloudUrl: DEFAULT_CLOUD_URL,
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
