import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryNoteObjectStore } from './memory-note-object-store.js';

const VAULT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const VAULT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NOTE_A = '00000000-0000-4000-8000-000000000001';
const NOTE_B = '00000000-0000-4000-8000-000000000002';
const V1 = '10000000-0000-4000-8000-000000000001';
const V2 = '10000000-0000-4000-8000-000000000002';
const V3 = '10000000-0000-4000-8000-000000000003';

test('declares isMemoryAdapter true and keeps all state inside each factory instance', () => {
  const first = createMemoryNoteObjectStore();
  const second = createMemoryNoteObjectStore();
  assert.equal(first.isMemoryAdapter, true);
  assert.equal(typeof first.isMemoryAdapter, 'boolean');
  first.putVersion({ vaultId: VAULT_A, noteId: NOTE_A, version: V1, content: 'one' });
  assert.equal(second.getVersion({ vaultId: VAULT_A, noteId: NOTE_A, version: V1 }), null);
});

test('putVersion and getVersion round-trip canonical UTF-8 Markdown exactly', () => {
  const store = createMemoryNoteObjectStore();
  const content = '# Заголовок\n\nText with emoji 📝 and [[wiki-links]]\n';
  store.putVersion({ vaultId: VAULT_A, noteId: NOTE_A, version: V1, content });
  assert.deepEqual(store.getVersion({ vaultId: VAULT_A, noteId: NOTE_A, version: V1 }), { content });
});

test('versions are isolated by vault, note, and version', () => {
  const store = createMemoryNoteObjectStore();
  store.putVersion({ vaultId: VAULT_A, noteId: NOTE_A, version: V1, content: 'a-a-1' });
  store.putVersion({ vaultId: VAULT_A, noteId: NOTE_A, version: V2, content: 'a-a-2' });
  store.putVersion({ vaultId: VAULT_A, noteId: NOTE_B, version: V1, content: 'a-b-1' });
  store.putVersion({ vaultId: VAULT_B, noteId: NOTE_A, version: V1, content: 'b-a-1' });
  assert.deepEqual(store.getVersion({ vaultId: VAULT_A, noteId: NOTE_A, version: V1 }), { content: 'a-a-1' });
  assert.deepEqual(store.getVersion({ vaultId: VAULT_A, noteId: NOTE_A, version: V2 }), { content: 'a-a-2' });
  assert.deepEqual(store.getVersion({ vaultId: VAULT_A, noteId: NOTE_B, version: V1 }), { content: 'a-b-1' });
  assert.deepEqual(store.getVersion({ vaultId: VAULT_B, noteId: NOTE_A, version: V1 }), { content: 'b-a-1' });
  // Missing combinations return null.
  assert.equal(store.getVersion({ vaultId: VAULT_B, noteId: NOTE_B, version: V1 }), null);
  assert.equal(store.getVersion({ vaultId: VAULT_A, noteId: NOTE_A, version: V3 }), null);
});

test('deleteVersion removes exactly the addressed version and nothing else', () => {
  const store = createMemoryNoteObjectStore();
  store.putVersion({ vaultId: VAULT_A, noteId: NOTE_A, version: V1, content: 'one' });
  store.putVersion({ vaultId: VAULT_A, noteId: NOTE_A, version: V2, content: 'two' });
  store.putVersion({ vaultId: VAULT_B, noteId: NOTE_A, version: V1, content: 'other vault' });
  store.deleteVersion({ vaultId: VAULT_A, noteId: NOTE_A, version: V1 });
  assert.equal(store.getVersion({ vaultId: VAULT_A, noteId: NOTE_A, version: V1 }), null);
  assert.deepEqual(store.getVersion({ vaultId: VAULT_A, noteId: NOTE_A, version: V2 }), { content: 'two' });
  assert.deepEqual(store.getVersion({ vaultId: VAULT_B, noteId: NOTE_A, version: V1 }), { content: 'other vault' });
  // Deleting a missing version is a no-op and touches nothing else.
  store.deleteVersion({ vaultId: VAULT_A, noteId: NOTE_A, version: V1 });
  store.deleteVersion({ vaultId: VAULT_A, noteId: NOTE_B, version: V1 });
  assert.deepEqual(store.getVersion({ vaultId: VAULT_A, noteId: NOTE_A, version: V2 }), { content: 'two' });
});
