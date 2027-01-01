import test from 'node:test';
import assert from 'node:assert/strict';
import { configureVaultRuntime } from '../vault/runtime.js';
import { clearCloudBootstrap, getCloudBootstrap, loadCloudBootstrap, seedCloudBootstrap } from './bootstrap.js';

test('loadCloudBootstrap deduplicates concurrent requests and caches result', async () => {
  clearCloudBootstrap();
  let calls = 0;
  configureVaultRuntime({
    mode: 'cloud',
    capabilities: ['tree.read'],
    adapter: {
      async cloudGet(url) {
        calls += 1;
        assert.equal(url, '/api/cloud/bootstrap');
        await new Promise((r) => setTimeout(r, 15));
        return { vault: { id: 'v1' }, tree: { path: 'notes', name: 'notes', is_dir: true, children: [] }, tags: [] };
      },
    },
  });

  const [a, b] = await Promise.all([loadCloudBootstrap(), loadCloudBootstrap()]);
  assert.equal(calls, 1);
  assert.equal(a, b);
  assert.equal(getCloudBootstrap()?.vault?.id, 'v1');

  const c = await loadCloudBootstrap();
  assert.equal(calls, 1);
  assert.equal(c, a);
  clearCloudBootstrap();
});

test('loadCloudBootstrap returns null cleanly when request fails', async () => {
  clearCloudBootstrap();
  configureVaultRuntime({
    mode: 'cloud',
    capabilities: ['tree.read'],
    adapter: {
      async cloudGet() {
        throw new Error('HTTP 404');
      },
    },
  });
  const res = await loadCloudBootstrap();
  assert.equal(res, null);
  assert.equal(getCloudBootstrap(), null);
  seedCloudBootstrap({ vault: { id: 'v2' }, tree: { path: 'notes', children: [] } });
  assert.equal(getCloudBootstrap()?.vault?.id, 'v2');
  clearCloudBootstrap();
  assert.equal(getCloudBootstrap(), null);
});
