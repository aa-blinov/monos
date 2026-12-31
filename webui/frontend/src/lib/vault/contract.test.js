import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLOUD_NOTE_CAPABILITIES,
  CLOUD_PARITY_CAPABILITIES,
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
  cloudNoteRef,
} from './contract.js';
import { createCloudAdapter } from './cloud-adapter.js';

const UUID = '123e4567-e89b-42d3-a456-426614174000';

test('the capability vocabulary defines core and parity Cloud capabilities', () => {
  assert.deepEqual([...CLOUD_NOTE_CAPABILITIES], ['notes.list', 'notes.read', 'notes.create', 'notes.update']);
  assert.equal(CLOUD_SESSION_CAPABILITY, 'cloud.session');
  assert.ok(CLOUD_PARITY_CAPABILITIES.includes('attachments'));
  assert.ok(CLOUD_PARITY_CAPABILITIES.includes('locks'));
  assert.equal(CLOUD_PARITY_CAPABILITIES.includes('localGit'), false);
});

test('contract errors carry their stable codes', () => {
  assert.ok(vaultRuntimeMissing() instanceof VaultError);
  assert.equal(vaultRuntimeMissing().code, 'vault_runtime_missing');
  assert.equal(capabilityRequired('notes.delete').code, 'capability_required');
  assert.equal(noteRefRequired().code, 'note_ref_required');
  assert.equal(baseVersionRequired().code, 'base_version_required');
});

test('isCloudNoteId and requireCloudNoteId accept only UUIDs', () => {
  assert.equal(isCloudNoteId(UUID), true);
  assert.equal(isCloudNoteId(UUID.toUpperCase()), true);
  assert.equal(isCloudNoteId('notes/Folder/A.md'), false);
  assert.equal(requireCloudNoteId({ id: UUID, path: 'notes/Folder/A.md' }), UUID);
  assert.equal(requireCloudNoteId(UUID), UUID);
  for (const ref of [{ id: 'notes/Folder/A.md' }, { path: 'notes/Folder/A.md' }, 'Folder/A.md', {}, null]) {
    assert.throws(() => requireCloudNoteId(ref), (err) => err.code === 'note_ref_required');
  }
});

test('path helpers strip and restore notes/ prefix and strip lowercase .md', () => {
  assert.equal(portablePathOf('notes/Folder/A.md'), 'Folder/A.md');
  assert.equal(displayPathOf('Folder/A.md'), 'notes/Folder/A.md');
  assert.equal(displayPathOf('notes/Folder/A.md'), 'notes/Folder/A.md');
  assert.equal(noteNameFromPath('notes/Folder/A.md'), 'A');
  assert.equal(noteNameFromPath('UPPER.MD'), 'UPPER.MD');
});

test('a Cloud ref is identified by the note UUID and adapter calls only /api/cloud/*', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const payload = {
      notes: [{ id: UUID, path: 'A.md', name: 'A', excerpt: 'cloud', category: '', tags: [], pinned: false, version: 'v1', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-19T10:00:00.000Z' }],
      total: 1,
      limit: 10,
      offset: 0,
      hasMore: false,
    };
    return {
      ok: true,
      status: 200,
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    };
  };
  try {
    const adapter = createCloudAdapter({ capabilities: ['notes.list'] });
    const page = await adapter.listNotes({ limit: 10, offset: 0 });
    assert.ok(calls.every((url) => url.startsWith('/api/cloud')));
    assert.equal(page.notes[0].id, UUID);
    assert.equal(page.notes[0].path, 'notes/A.md');
    assert.equal(cloudNoteRef({ id: UUID, path: 'A.md' }).id, UUID);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
