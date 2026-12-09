import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bootVault, lanAddress, lanToken } from './support/vault.js';

function rpcMessages(response) {
  if ((response.headers['content-type'] || '').includes('text/event-stream')) {
    return response.text.split(/\r?\n\r?\n/).flatMap((frame) => {
      const data = frame.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).join('\n');
      return data ? [JSON.parse(data)] : [];
    });
  }
  return response.data ? [response.data] : [];
}

test('MCP is opt-in, local-only, authenticated and limited to the shared note service', async (t) => {
  const vault = await bootVault({
    lan: true,
    files: {
      'A.md': '# A\n\n[[B]] and a searchable body.',
      'B.md': '# B',
    },
  });
  let token = '';
  let nextId = 1;

  async function rpc(method, params = {}, options = {}) {
    const id = nextId++;
    const response = await vault.post('/mcp', {
      body: { jsonrpc: '2.0', id, method, params },
      headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream', ...options.headers },
      ...options,
    });
    const message = rpcMessages(response).find((item) => item.id === id);
    return { response, message };
  }

  async function call(name, args = {}) {
    const { response, message } = await rpc('tools/call', { name, arguments: args });
    assert.equal(response.status, 200, response.text);
    assert.ok(message?.result, response.text);
    assert.equal(message.result.isError, undefined, response.text);
    return JSON.parse(message.result.content[0].text);
  }

  try {
    await t.test('disabled endpoint is absent and settings validate the switch', async () => {
      const response = await vault.post('/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} } });
      assert.equal(response.status, 404);
      assert.equal(response.data.code, 'mcp_disabled');
      assert.equal((await vault.put('/api/mcp', { body: { enabled: 'yes' } })).status, 400);
      const state = await vault.get('/api/mcp');
      assert.equal(state.status, 200);
      assert.equal(state.data.enabled, false);
      assert.equal(state.data.token, '');
      assert.match(state.data.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    });

    await t.test('enabling writes a private discovery file and rotation revokes the old token', async () => {
      const enabled = await vault.put('/api/mcp', { body: { enabled: true } });
      assert.equal(enabled.status, 200, enabled.text);
      assert.equal(enabled.data.enabled, true);
      assert.match(enabled.data.token, /^mcp_/);
      token = enabled.data.token;
      const endpointFile = path.join(vault.root, '.data', 'mcp-endpoint.json');
      const endpoint = JSON.parse(fs.readFileSync(endpointFile, 'utf-8'));
      assert.equal(endpoint.url, enabled.data.url);
      assert.equal(endpoint.token, token);
      assert.equal(endpoint.schema, 1);
      assert.equal(fs.statSync(endpointFile).mode & 0o777, 0o600);
      assert.ok(endpoint.protocolVersions.includes('2025-06-18'));

      const initialized = await rpc('initialize', {
        protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'monos-test', version: '1' },
      });
      assert.equal(initialized.response.status, 200, initialized.response.text);
      assert.equal(initialized.message.result.serverInfo.name, 'monos');
      assert.ok(initialized.message.result.capabilities.tools);

      const rotated = await vault.post('/api/mcp/token');
      assert.equal(rotated.status, 200);
      assert.notEqual(rotated.data.token, token);
      assert.equal((await rpc('tools/list')).response.status, 401);
      token = rotated.data.token;
      assert.equal((await rpc('tools/list')).response.status, 200);
    });

    await t.test('LAN access and a LAN token do not expose MCP or its settings', async () => {
      if (!lanAddress) return t.skip('No LAN address on this computer');
      const state = await vault.get('/api/mcp', { host: lanAddress, headers: { authorization: `Bearer ${lanToken}` } });
      assert.ok([401, 403].includes(state.status), state.text);
      assert.equal(state.data.code, state.status === 403 ? 'this_computer_only' : 'access_token_required');
      const response = await vault.post('/mcp', {
        host: lanAddress,
        headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream' },
        body: { jsonrpc: '2.0', id: 999, method: 'tools/list', params: {} },
      });
      assert.equal(response.status, 403);
      assert.equal(response.data.code, 'this_computer_only');
    });

    await t.test('a browser origin and a missing or wrong bearer token are refused', async () => {
      assert.equal((await vault.post('/mcp', { body: {} })).status, 401);
      assert.equal((await rpc('tools/list', {}, { headers: { authorization: 'Bearer wrong' } })).response.status, 401);
      assert.equal((await rpc('tools/list', {}, { headers: { origin: 'https://example.com' } })).response.status, 403);
    });

    await t.test('the catalogue contains only note tools, resources and prompts', async () => {
      const tools = (await rpc('tools/list')).message.result.tools;
      assert.deepEqual(tools.map((tool) => tool.name), [
        'monos_search', 'monos_read_note', 'monos_create_note', 'monos_update_note', 'monos_trash_note', 'monos_tree', 'monos_backlinks',
      ]);
      assert.ok(tools.find((tool) => tool.name === 'monos_read_note').annotations.readOnlyHint);
      assert.ok(tools.find((tool) => tool.name === 'monos_trash_note').annotations.destructiveHint);
      assert.equal(tools.some((tool) => /git|terminal|settings|permanent/i.test(tool.name)), false);
      assert.ok((await rpc('resources/list')).message.result.resources.some((resource) => resource.uri === 'monos://tree'));
      assert.ok((await rpc('resources/templates/list')).message.result.resourceTemplates.some((resource) => resource.uriTemplate.includes('monos://note/')));
      assert.deepEqual((await rpc('prompts/list')).message.result.prompts.map((prompt) => prompt.name), ['monos_read_note', 'monos_search']);
    });

    await t.test('create, search, read, update, conflict, tree, backlinks and resources share REST behaviour', async () => {
      const created = await call('monos_create_note', { title: 'New', category: 'Projects', tags: ['mcp'], content: '# New\n\n[[A]] and a unique searchable body phrase.' });
      assert.equal(created.result.path, 'notes/Projects/New.md');
      assert.equal(vault.exists('Projects/New.md'), true);
      const { reviewList } = await import('./agent-review.js');
      assert.ok(reviewList().changes.some((change) => change.path === created.result.path), 'MCP write waits for agent review');

      const duplicate = await rpc('tools/call', { name: 'monos_create_note', arguments: { title: 'New', category: 'Projects' } });
      assert.equal(duplicate.message.result.isError, true);
      assert.equal(JSON.parse(duplicate.message.result.content[0].text).code, 'exists');

      const found = await call('monos_search', { query: 'tag:mcp' });
      assert.equal(found.result.length, 1);
      assert.equal(found.result[0].path, created.result.path);
      const bodyFound = await call('monos_search', { query: 'unique searchable body phrase', search_content: true });
      assert.ok(bodyFound.result.some((note) => note.path === created.result.path));
      const titleOnly = await call('monos_search', { query: 'unique searchable body phrase', search_content: false });
      assert.equal(titleOnly.result.some((note) => note.path === created.result.path), false);
      assert.equal((await call('monos_read_note', { path: 'notes/A.md' })).result.path, 'notes/A.md');
      assert.ok((await call('monos_backlinks', { path: 'notes/A.md' })).result.some((note) => note.path === created.result.path));
      assert.ok(JSON.stringify((await call('monos_tree')).result).includes(created.result.path));

      const before = await call('monos_read_note', { path: created.result.path });
      const saved = await call('monos_update_note', { path: created.result.path, content: '# New\n\nUpdated.', base_version: before.result.version });
      assert.equal(saved.result.message, 'Saved');
      const current = await call('monos_read_note', { path: created.result.path });
      vault.write('Projects/New.md', '# New\n\nChanged outside Monos.');
      const conflict = await rpc('tools/call', {
        name: 'monos_update_note',
        arguments: { path: created.result.path, content: 'overwrite', base_version: current.result.version },
      });
      assert.equal(conflict.message.result.isError, true);
      const conflictBody = JSON.parse(conflict.message.result.content[0].text);
      assert.equal(conflictBody.code, 'note_changed');
      assert.match(conflictBody.content, /Changed outside Monos/);
      assert.equal(conflictBody.changed, true);
      assert.equal(vault.read('Projects/New.md'), '# New\n\nChanged outside Monos.');

      const treeResource = await rpc('resources/read', { uri: 'monos://tree' });
      assert.equal(treeResource.message.result.contents[0].mimeType, 'application/json');
      const noteResource = await rpc('resources/read', { uri: 'monos://note/notes/Projects/New.md' });
      assert.match(noteResource.message.result.contents[0].text, /Changed outside Monos/);
      const prompt = await rpc('prompts/get', { name: 'monos_read_note', arguments: { path: 'notes/A.md' } });
      assert.match(prompt.message.result.messages[0].content.text, /reference material/);
    });

    await t.test('locked notes stay sealed even when the Monos window has unlocked them', async () => {
      const { lockContent, rememberSession } = await import('./note-lock.js');
      const { indexFile } = await import('./indexing.js');
      const sealed = lockContent('# Secret\n\nDo not expose.', 'correct horse');
      vault.write('Secret.md', sealed.text);
      indexFile(vault.file('Secret.md'), sealed.text);
      rememberSession('notes/Secret.md', sealed.session);
      const response = await rpc('tools/call', { name: 'monos_read_note', arguments: { path: 'notes/Secret.md' } });
      assert.equal(response.message.result.isError, true);
      const body = JSON.parse(response.message.result.content[0].text);
      assert.equal(body.code, 'locked');
      assert.equal(vault.read('Secret.md'), sealed.text);
    });

    await t.test('trash is recoverable and disabling removes discovery immediately', async () => {
      const trashed = await call('monos_trash_note', { path: 'notes/B.md' });
      assert.equal(trashed.result.message, 'Moved to trash');
      assert.equal(vault.exists('B.md'), false);
      assert.equal(vault.exists('.trash/B.md'), true);
      assert.equal((await vault.get('/api/file?path=notes%2FB.md')).status, 410);
      const endpointFile = path.join(vault.root, '.data', 'mcp-endpoint.json');
      const stale = JSON.parse(fs.readFileSync(endpointFile, 'utf-8'));
      stale.instanceId = 'crashed-instance';
      fs.writeFileSync(endpointFile, JSON.stringify(stale));
      const disabled = await vault.put('/api/mcp', { body: { enabled: false } });
      assert.equal(disabled.status, 200);
      assert.equal(fs.existsSync(path.join(vault.root, '.data', 'mcp-endpoint.json')), false);
      assert.equal((await rpc('tools/list')).response.status, 404);
    });

    await t.test('the MCP handler can be created again after a backend restart', async () => {
      await vault.server.stopServer();
      const started = await vault.server.startServer({ port: 0 });
      const base = `http://127.0.0.1:${started.port}`;
      const enabled = await fetch(`${base}/api/mcp`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }),
      });
      assert.equal(enabled.status, 200);
      const state = await enabled.json();
      const response = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { authorization: `Bearer ${state.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 9999, method: 'tools/list', params: {} }),
      });
      assert.equal(response.status, 200, await response.text());
    });
  } finally {
    await vault.stop();
  }

  assert.equal(fs.existsSync(path.join(vault.root, '.data', 'mcp-endpoint.json')), false);
});
