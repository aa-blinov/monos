import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VAULT_CAPABILITIES,
  CLOUD_NOTE_CAPABILITIES,
  CLOUD_SESSION_CAPABILITY,
  VaultError,
  vaultRuntimeMissing,
  capabilityRequired,
  noteRefRequired,
  baseVersionRequired,
  isCloudNoteId,
  requireCloudNoteId,
  portablePathOf,
  displayPathOf,
  noteNameFromPath,
  localNoteRef,
  cloudNoteRef,
} from './contract.js';
import { createLocalAdapter } from './local-adapter.js';
import { createCloudAdapter } from './cloud-adapter.js';

const UUID = '123e4567-e89b-42d3-a456-426614174000';

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

test('the capability vocabulary is exactly the agreed list', () => {
  // The contract freeze: a misspelled name fails closed silently in every later UI task.
  assert.deepEqual([...VAULT_CAPABILITIES], [
    'notes.list', 'notes.read', 'notes.create', 'notes.update', 'notes.delete', 'notes.rename', 'notes.move',
    'tree.read', 'search', 'links.resolve', 'tags.list', 'notes.properties', 'notes.color', 'notes.pins',
    'favorites', 'map', 'attachments', 'trash', 'templates', 'savedSearches', 'locks', 'history', 'export',
    'settings.sync', 'localGit', 'terminal', 'nativeMenu', 'localFiles', 'localPublish', 'lan', 'mcp',
    'commandPalette', 'help', 'cloud.session',
  ]);
  assert.deepEqual([...CLOUD_NOTE_CAPABILITIES], ['notes.list', 'notes.read', 'notes.create', 'notes.update']);
  assert.equal(CLOUD_SESSION_CAPABILITY, 'cloud.session');
});

test('contract errors carry their stable codes', () => {
  const missing = vaultRuntimeMissing();
  assert.ok(missing instanceof VaultError);
  assert.ok(missing instanceof Error);
  assert.equal(missing.code, 'vault_runtime_missing');

  const capability = capabilityRequired('notes.delete');
  assert.ok(capability instanceof VaultError);
  assert.equal(capability.code, 'capability_required');

  const ref = noteRefRequired();
  assert.ok(ref instanceof VaultError);
  assert.equal(ref.code, 'note_ref_required');

  const base = baseVersionRequired();
  assert.ok(base instanceof VaultError);
  assert.equal(base.code, 'base_version_required');
});

test('isCloudNoteId accepts only UUID-shaped identities', () => {
  assert.equal(isCloudNoteId(UUID), true);
  assert.equal(isCloudNoteId(UUID.toUpperCase()), true);
  assert.equal(isCloudNoteId('notes/Folder/A.md'), false);
  assert.equal(isCloudNoteId('Folder/A.md'), false);
  assert.equal(isCloudNoteId('123e4567e89b42d3a456426614174000'), false);
  assert.equal(isCloudNoteId(''), false);
  assert.equal(isCloudNoteId(null), false);
  assert.equal(isCloudNoteId(undefined), false);
});

test('requireCloudNoteId returns the UUID and refuses path-only refs', () => {
  assert.equal(requireCloudNoteId({ id: UUID, path: 'notes/Folder/A.md' }), UUID);
  assert.equal(requireCloudNoteId(UUID), UUID);
  for (const ref of [{ id: 'notes/Folder/A.md' }, { path: 'notes/Folder/A.md' }, 'Folder/A.md', {}, null]) {
    assert.throws(() => requireCloudNoteId(ref), (err) => err.code === 'note_ref_required');
  }
});

test('the display and portable path split strips and restores the notes/ prefix', () => {
  assert.equal(portablePathOf('notes/Folder/A.md'), 'Folder/A.md');
  assert.equal(portablePathOf('Folder/A.md'), 'Folder/A.md');
  assert.equal(displayPathOf('Folder/A.md'), 'notes/Folder/A.md');
  // Idempotent: a display path stays a display path.
  assert.equal(displayPathOf('notes/Folder/A.md'), 'notes/Folder/A.md');
  assert.equal(portablePathOf(displayPathOf('Folder/A.md')), 'Folder/A.md');
});

test('noteNameFromPath strips only the canonical lowercase .md suffix', () => {
  assert.equal(noteNameFromPath('notes/Folder/A.md'), 'A');
  assert.equal(noteNameFromPath('A.md'), 'A');
  assert.equal(noteNameFromPath('notes/Archive.md'), 'Archive');
  assert.equal(noteNameFromPath('noext'), 'noext');
  assert.equal(noteNameFromPath('UPPER.MD'), 'UPPER.MD');
});

test('a Local ref is identified by its path: id === path', () => {
  const ref = localNoteRef('notes/Folder/A.md');
  assert.equal(ref.id, 'notes/Folder/A.md');
  assert.equal(ref.path, 'notes/Folder/A.md');
  assert.equal(ref.portablePath, 'Folder/A.md');
  assert.equal(ref.name, 'A');
  assert.equal(ref.isDir, false);
  assert.equal(ref.version, null);
  assert.equal(ref.modified, null);
  assert.equal(ref.excerpt, '');
  assert.equal(ref.category, '');
  assert.deepEqual(ref.tags, []);
  assert.equal(ref.pinned, false);

  const filled = localNoteRef('Folder/B.md', { version: 'v1', modified: 'm', excerpt: 'e', category: 'c', tags: ['t'], pinned: true, name: 'Bee' });
  assert.equal(filled.id, 'notes/Folder/B.md');
  assert.equal(filled.portablePath, 'Folder/B.md');
  assert.equal(filled.version, 'v1');
  assert.equal(filled.modified, 'm');
  assert.equal(filled.excerpt, 'e');
  assert.equal(filled.category, 'c');
  assert.deepEqual(filled.tags, ['t']);
  assert.equal(filled.pinned, true);
  assert.equal(filled.name, 'Bee');
});

test('a Cloud ref is identified by the note UUID, never by its path', () => {
  const ref = cloudNoteRef({
    id: UUID,
    path: 'Folder/A.md',
    name: 'A',
    excerpt: 'ex',
    category: 'Work',
    tags: ['x'],
    pinned: true,
    version: 'v1',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-19T10:00:00.000Z',
  });
  assert.equal(ref.id, UUID);
  assert.equal(ref.path, 'notes/Folder/A.md');
  assert.equal(ref.portablePath, 'Folder/A.md');
  assert.equal(ref.name, 'A');
  assert.equal(ref.isDir, false);
  assert.equal(ref.version, 'v1');
  assert.equal(ref.modified, '2026-12-19T10:00:00.000Z');
  assert.equal(ref.excerpt, 'ex');
  assert.equal(ref.category, 'Work');
  assert.deepEqual(ref.tags, ['x']);
  assert.equal(ref.pinned, true);
});

test('the same portablePath in both runtimes stays two distinct refs and neither adapter calls the other runtime', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const localCard = {
    path: 'notes/A.md', name: 'A', excerpt: 'local', color: null, category: '',
    tags: [], modified: '2026-12-19T10:00:00.000Z', pinned: false,
  };
  const cloudSummary = {
    id: UUID, path: 'A.md', name: 'A', excerpt: 'cloud', category: '', tags: [],
    pinned: false, version: 'v1', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-19T10:00:00.000Z',
  };
  globalThis.fetch = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.startsWith('/api/cloud/notes')) {
      return jsonResponse(200, { notes: [cloudSummary], total: 1, limit: 10, offset: 0, hasMore: false });
    }
    if (target.startsWith('/api/notes/recent/count')) return jsonResponse(200, { total: 1 });
    if (target.startsWith('/api/notes/recent')) return jsonResponse(200, [localCard]);
    throw new Error(`unexpected request: ${target}`);
  };
  try {
    const local = createLocalAdapter({ capabilities: ['notes.list'] });
    const localPage = await local.listNotes({ limit: 10, offset: 0 });
    assert.ok(calls.length > 0, 'the Local adapter made its requests');
    assert.ok(calls.every((url) => !url.startsWith('/api/cloud')), 'the Local adapter never calls a Cloud endpoint');

    calls.length = 0;
    const cloud = createCloudAdapter({ capabilities: ['notes.list'] });
    const cloudPage = await cloud.listNotes({ limit: 10, offset: 0 });
    assert.ok(calls.length > 0, 'the Cloud adapter made its requests');
    assert.ok(calls.every((url) => url.startsWith('/api/cloud')), 'the Cloud adapter never calls a Local endpoint');

    assert.equal(localPage.notes[0].portablePath, 'A.md');
    assert.equal(cloudPage.notes[0].portablePath, 'A.md');
    assert.equal(localPage.notes[0].id, 'notes/A.md');
    assert.equal(cloudPage.notes[0].id, UUID);
    assert.notEqual(localPage.notes[0].id, cloudPage.notes[0].id);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
