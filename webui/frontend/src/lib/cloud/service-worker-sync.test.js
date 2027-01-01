import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { buildCloudServiceWorker } from '../../../vite.config.js';

// Runs the worker's own queue code: the text that ships, with the IndexedDB calls answered from two maps.
function bootWorker(answer) {
  const stores = { kv: new Map(), queue: new Map() };
  const calls = [];
  const context = vm.createContext({
    self: { addEventListener() {}, clients: { matchAll: async () => [] }, location: { origin: 'https://x.test' } },
    caches: { delete: async () => true },
    navigator: {}, FormData, MessageChannel, URL, setTimeout, clearTimeout, console,
    fetch: async (url, init = {}) => {
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
      calls.push({ method: init.method || 'GET', url, body });
      const { status = 200, json = {} } = (await answer({ method: init.method || 'GET', url, body, stores })) || {};
      return new Response(JSON.stringify(json), { status });
    },
  });
  vm.runInContext(buildCloudServiceWorker(), context);
  Object.assign(context, {
    swOpenOfflineDb: async () => ({ close() {} }),
    swIdbGet: async (_db, store, key) => stores[store].get(key) ?? null,
    swIdbPut: async (_db, store, key, value) => { stores[store].set(key, value); },
    swIdbDel: async (_db, store, key) => { stores[store].delete(key); },
    swIdbAll: async (_db, store) => [...stores[store]],
    swDropReadable: async () => { for (const key of [...stores.kv.keys()]) if (!/^(conflict|created):/.test(key)) stores.kv.delete(key); },
  });
  stores.kv.set('session', { user: { id: 'u' } });
  return { stores, calls, flush: () => vm.runInContext('runSwBackgroundSync()', context) };
}

const draft = { op: 'create', userId: 'u', noteId: 'local', localId: 'local', portablePath: 'a/Draft.md', content: 'text ![](_attachments/p.png)', updatedAt: 1 };
const created = { status: 201, json: { note: { id: 'srv', version: 'v1', path: 'notes/a/Draft.md', name: 'Draft' } } };

test('the worker follows a draft renamed while its POST was in flight and sends its picture to the real note', async () => {
  const w = bootWorker(({ url, stores }) => {
    if (url === '/api/cloud/notes') {
      stores.queue.set('u:local', { ...draft, portablePath: 'b/Renamed.md', updatedAt: 2 });
      return created;
    }
    return { json: { relativePath: '_attachments/p.png' } };
  });
  w.stores.queue.set('u:local', draft);
  w.stores.queue.set('u:upload', { op: 'upload_attachment', userId: 'u', noteId: 'local', name: 'p.png', relativePath: '_attachments/p.png', blob: new Blob(['x']), updatedAt: 1 });
  await w.flush();
  assert.deepEqual(w.calls.map((c) => `${c.method} ${c.url}`), [
    'POST /api/cloud/notes',
    'POST /api/cloud/attachments?noteId=srv',
    'POST /api/cloud/notes/srv/rename',
    'POST /api/cloud/notes/srv/move',
  ]);
  assert.equal(w.calls[2].body.newName, 'Renamed');
  assert.equal(w.calls[3].body.target, 'b');
  assert.equal(w.stores.queue.size, 0);
  assert.equal(w.stores.kv.get('created:u:local'), 'srv');
});

test('a draft deleted while its POST was in flight does not come back', async () => {
  const w = bootWorker(({ url, stores }) => {
    if (url === '/api/cloud/notes') { stores.queue.delete('u:local'); return created; }
    return {};
  });
  w.stores.queue.set('u:local', draft);
  await w.flush();
  assert.deepEqual(w.calls.map((c) => `${c.method} ${c.url}`), ['POST /api/cloud/notes', 'DELETE /api/cloud/notes/srv']);
  assert.equal(w.stores.queue.size, 0);
});

test('an expired session drops the readable copies and keeps what was not sent', async () => {
  const w = bootWorker(() => ({ status: 401 }));
  w.stores.kv.set('note:u:n', { content: 'readable' });
  w.stores.queue.set('u:n', { op: 'update', userId: 'u', noteId: 'n', content: 'mine', baseVersion: 'v1', updatedAt: 1 });
  await w.flush();
  assert.equal(w.stores.kv.has('note:u:n'), false);
  assert.equal(w.stores.queue.get('u:n').content, 'mine');
});

test('a save refused or orphaned by the server becomes its own conflict draft', async () => {
  for (const reply of [{ status: 409, json: { code: 'note_changed' } }, { status: 404, json: { code: 'not_found' } }]) {
    const w = bootWorker(() => reply);
    w.stores.queue.set('u:n', { op: 'update', userId: 'u', noteId: 'n', content: 'mine', baseVersion: 'v1', updatedAt: 1 });
    await w.flush();
    const [key, conflict] = [...w.stores.kv].find(([k]) => k.startsWith('conflict:u:n:'));
    assert.match(key, /^conflict:u:n:\d+$/);
    assert.equal(conflict.content, 'mine');
    assert.equal(w.stores.queue.size, 0);
  }
});

test('a server that is down keeps the queue and asks the browser to try again', async () => {
  const w = bootWorker(() => ({ status: 503 }));
  w.stores.queue.set('u:local', draft);
  await assert.rejects(w.flush(), /monos_bg_sync_retry/);
  assert.equal(w.stores.queue.size, 1);
});
