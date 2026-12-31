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
  isCloudRuntime,
  cloudRuntimeFor,
  createCloudRuntime,
} from './runtime.js';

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
  assert.equal(isCloudRuntime(), false);
  assert.throws(() => getVaultRuntime(), (err) => err.code === 'vault_runtime_missing');
  assert.throws(() => hasCapability('notes.list'), (err) => err.code === 'vault_runtime_missing');
  assert.throws(() => requireCapability('notes.list'), (err) => err.code === 'vault_runtime_missing');
});

test('createCloudRuntime keeps granted portable capabilities plus cloud.session and drops unknown ones', () => {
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
    assert.equal(isCloudRuntime(), true);
    assert.deepEqual(cloudRuntimeFor('notes.update'), getVaultRuntime());
    assert.equal(hasCapability('notes.update'), true);
    assert.equal(hasCapability('notes.delete'), true);
    assert.equal(hasCapability('tree.read'), true);
    assert.equal(hasCapability('cloud.session'), true);
    for (const localOnly of ['settings.sync', 'localGit', 'terminal', 'nativeMenu', 'localFiles', 'localPublish', 'lan', 'mcp']) {
      assert.equal(hasCapability(localOnly), false, `${localOnly} is excluded`);
      assert.throws(() => requireCapability(localOnly), (err) => err.code === 'capability_required');
    }
    assert.equal(hasCapability('locks'), false);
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
    configureVaultRuntime(createCloudRuntime({
      user: { id: 'user-1' },
      vaultId: 'vault-1',
      capabilities: ['notes.list'],
      onUnauthorized: () => {},
    }));
    await assert.rejects(
      getVaultRuntime().adapter.readNote({ id: UUID, path: 'notes/A.md' }),
      (err) => err.code === 'capability_required',
    );
    assert.equal(calls, 0);
  } finally {
    configureVaultRuntime(null);
    globalThis.fetch = originalFetch;
  }
});

test('the component-test setup installs the Cloud runtime explicitly', () => {
  const setup = readFileSync(join(here, '..', '..', 'test', 'setup.js'), 'utf8');
  assert.match(setup, /beforeEach/);
  assert.match(setup, /createCloudRuntime/);
  assert.match(setup, /configureVaultRuntime/);
});
