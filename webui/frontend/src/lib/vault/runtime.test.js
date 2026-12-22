import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  configureVaultRuntime,
  getVaultRuntime,
  hasCapability,
  requireCapability,
  createLocalRuntime,
  createCloudRuntime,
  localCapabilities,
} from './runtime.js';
import { VAULT_CAPABILITIES } from './contract.js';

const UUID = '123e4567-e89b-42d3-a456-426614174000';
const here = dirname(fileURLToPath(import.meta.url));

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

test('getVaultRuntime throws vault_runtime_missing while unconfigured', () => {
  configureVaultRuntime(null);
  assert.throws(() => getVaultRuntime(), (err) => err.code === 'vault_runtime_missing');
  assert.throws(() => hasCapability('notes.list'), (err) => err.code === 'vault_runtime_missing');
  assert.throws(() => requireCapability('notes.list'), (err) => err.code === 'vault_runtime_missing');
});

test('configureVaultRuntime installs what createLocalRuntime builds', () => {
  const runtime = createLocalRuntime();
  configureVaultRuntime(runtime);
  try {
    const installed = getVaultRuntime();
    assert.equal(installed.mode, 'local');
    assert.equal(installed.user, null);
    assert.equal(installed.vaultId, 'local');
    assert.equal(installed.onUnauthorized, null);
    assert.equal(typeof installed.adapter.listNotes, 'function');
    assert.equal(typeof installed.adapter.openRoute, 'function');
    assert.equal(typeof installed.adapter.readNote, 'function');
    assert.equal(typeof installed.adapter.createNote, 'function');
    assert.equal(typeof installed.adapter.createNoteAt, 'function');
    assert.equal(typeof installed.adapter.updateNote, 'function');
  } finally {
    configureVaultRuntime(null);
  }
});

test('configureVaultRuntime(null) clears the runtime, the sign-out path', () => {
  configureVaultRuntime(createLocalRuntime());
  configureVaultRuntime(null);
  assert.throws(() => getVaultRuntime(), (err) => err.code === 'vault_runtime_missing');
});

test('the Local runtime enumerates every capability except cloud.session, minus bridges that do not exist', () => {
  // A plain Node run has no window, so no Electron bridge exists.
  const capabilities = localCapabilities();
  assert.equal(capabilities.includes('cloud.session'), false);
  for (const name of ['notes.list', 'notes.read', 'notes.create', 'notes.update', 'notes.delete', 'tree.read',
    'search', 'tags.list', 'trash', 'locks', 'history', 'export', 'settings.sync', 'localGit', 'localPublish',
    'lan', 'mcp', 'commandPalette', 'help', 'map', 'attachments', 'templates', 'savedSearches', 'favorites',
    'links.resolve', 'notes.properties', 'notes.color', 'notes.pins', 'notes.rename', 'notes.move']) {
    assert.ok(capabilities.includes(name), `Local keeps ${name}`);
  }
  assert.equal(capabilities.includes('terminal'), false, 'no monosTerminal bridge in Node');
  assert.equal(capabilities.includes('nativeMenu'), false, 'no monosMenu bridge in Node');
  assert.equal(capabilities.includes('localFiles'), false, 'no shell openPath bridge in Node');
  assert.equal(capabilities.length, VAULT_CAPABILITIES.length - 1 - 3);
});

test('Local bridge capabilities appear only when their actual bridge exists', () => {
  const originalWindow = globalThis.window;
  globalThis.window = { monosTerminal: {}, monosMenu: { openPath: () => {} } };
  try {
    const capabilities = localCapabilities();
    assert.equal(capabilities.includes('terminal'), true);
    assert.equal(capabilities.includes('nativeMenu'), true);
    assert.equal(capabilities.includes('localFiles'), true);
    assert.equal(capabilities.includes('cloud.session'), false);
  } finally {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }

  // A menu bridge without the shell's openPath grants nativeMenu but not localFiles.
  globalThis.window = { monosMenu: {} };
  try {
    const capabilities = localCapabilities();
    assert.equal(capabilities.includes('nativeMenu'), true);
    assert.equal(capabilities.includes('localFiles'), false);
    assert.equal(capabilities.includes('terminal'), false);
  } finally {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
});

test('hasCapability and requireCapability read the configured runtime', () => {
  configureVaultRuntime(createLocalRuntime());
  try {
    assert.equal(hasCapability('notes.list'), true);
    assert.equal(hasCapability('cloud.session'), false);
    assert.doesNotThrow(() => requireCapability('notes.list'));
    assert.throws(() => requireCapability('cloud.session'), (err) => err.code === 'capability_required');
  } finally {
    configureVaultRuntime(null);
  }
});

test('createCloudRuntime keeps granted portable capabilities plus cloud.session and drops Local-only ones', () => {
  const onUnauthorized = () => {};
  const runtime = createCloudRuntime({
    user: { id: 'user-1' },
    vaultId: 'vault-1',
    capabilities: [
      'notes.list', 'notes.read', 'notes.create', 'notes.update', 'notes.delete', 'tree.read',
      'settings.sync', 'localGit', 'terminal', 'nativeMenu', 'localFiles', 'localPublish', 'lan', 'mcp',
      'cloud.session',
    ],
    onUnauthorized,
  });
  assert.equal(runtime.mode, 'cloud');
  assert.deepEqual(runtime.user, { id: 'user-1' });
  assert.equal(runtime.vaultId, 'vault-1');
  assert.equal(runtime.onUnauthorized, onUnauthorized);
  assert.deepEqual(runtime.capabilities, ['notes.list', 'notes.read', 'notes.create', 'notes.update', 'notes.delete', 'tree.read', 'cloud.session']);

  configureVaultRuntime(runtime);
  try {
    assert.equal(hasCapability('notes.update'), true);
    assert.equal(hasCapability('notes.delete'), true);
    assert.equal(hasCapability('tree.read'), true);
    assert.equal(hasCapability('cloud.session'), true);
    for (const localOnly of ['settings.sync', 'localGit', 'terminal', 'nativeMenu', 'localFiles', 'localPublish', 'lan', 'mcp']) {
      assert.equal(hasCapability(localOnly), false, `${localOnly} must stay Local-only`);
      assert.throws(() => requireCapability(localOnly), (err) => err.code === 'capability_required');
    }
    assert.equal(hasCapability('locks'), false, 'an ungranted Cloud capability fails closed');
    assert.throws(() => requireCapability('locks'), (err) => err.code === 'capability_required');
  } finally {
    configureVaultRuntime(null);
  }
});

test('a Cloud runtime whose server list omits a capability fails closed before transport', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse(200, { note: {} });
  };
  try {
    const runtime = createCloudRuntime({
      user: { id: 'user-1' },
      vaultId: 'vault-1',
      capabilities: ['notes.list'],
      onUnauthorized: () => {},
    });
    configureVaultRuntime(runtime);
    await assert.rejects(
      getVaultRuntime().adapter.readNote({ id: UUID, path: 'notes/A.md' }),
      (err) => err.code === 'capability_required',
    );
    assert.equal(calls, 0, 'no transport call happens without the capability');
  } finally {
    configureVaultRuntime(null);
    globalThis.fetch = originalFetch;
  }
});

test('the entry point and the component-test setup install the Local runtime explicitly', () => {
  // setup.js runs under vitest (it imports vitest itself) and main.js mounts Svelte, so neither can be
  // imported under node --test; the wiring is guarded statically while the runtime behavior above is
  // tested for real. The break this catches: the explicit install disappears and every later
  // runtime-dependent test fails with vault_runtime_missing.
  const setup = readFileSync(join(here, '..', '..', 'test', 'setup.js'), 'utf8');
  assert.match(setup, /beforeEach/);
  assert.match(setup, /createLocalRuntime/);
  assert.match(setup, /configureVaultRuntime/);

  const main = readFileSync(join(here, '..', '..', 'main.js'), 'utf8');
  assert.match(main, /configureVaultRuntime\(createLocalRuntime\(\)\)/);
});
