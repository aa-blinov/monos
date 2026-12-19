import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudError } from '../src/errors.js';
import { createMemoryVaultRepository } from './memory-vault-repository.js';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const VAULT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const VAULT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NOTE_A = '00000000-0000-4000-8000-000000000001';
const NOTE_B = '00000000-0000-4000-8000-000000000002';
const NOTE_C = '00000000-0000-4000-8000-000000000003';
const V1 = '10000000-0000-4000-8000-000000000001';
const V2 = '10000000-0000-4000-8000-000000000002';
const V3 = '10000000-0000-4000-8000-000000000003';

test('declares isMemoryAdapter true and keeps all state inside each factory instance', () => {
  const first = createMemoryVaultRepository();
  const second = createMemoryVaultRepository();
  assert.equal(first.isMemoryAdapter, true);
  assert.equal(typeof first.isMemoryAdapter, 'boolean');
  first.ensureVault({ userId: USER_A, vaultId: VAULT_A });
  // A separate instance does not see the first instance's vault.
  assert.deepEqual(second.ensureVault({ userId: USER_A, vaultId: VAULT_B }), { id: VAULT_B, userId: USER_A });
});

test('ensureVault creates one vault per user and returns the existing vault on repeat', () => {
  const repo = createMemoryVaultRepository();
  assert.deepEqual(repo.ensureVault({ userId: USER_A, vaultId: VAULT_A }), { id: VAULT_A, userId: USER_A });
  // Same user, different candidate: the existing vault wins.
  assert.deepEqual(repo.ensureVault({ userId: USER_A, vaultId: VAULT_B }), { id: VAULT_A, userId: USER_A });
  // A different user gets their own vault.
  assert.deepEqual(repo.ensureVault({ userId: USER_B, vaultId: VAULT_B }), { id: VAULT_B, userId: USER_B });
});

test('two racing ensureVault calls for one user cannot create two vaults', async () => {
  const repo = createMemoryVaultRepository();
  const [first, second] = await Promise.all([
    repo.ensureVault({ userId: USER_A, vaultId: VAULT_A }),
    repo.ensureVault({ userId: USER_A, vaultId: VAULT_B }),
  ]);
  assert.equal(first.id, VAULT_A);
  assert.deepEqual(second, first);
});

test('a candidate vaultId that already belongs to another user is refused', () => {
  const repo = createMemoryVaultRepository();
  repo.ensureVault({ userId: USER_A, vaultId: VAULT_A });
  assert.throws(
    () => repo.ensureVault({ userId: USER_B, vaultId: VAULT_A }),
    (err) => err instanceof CloudError && err.status === 409 && err.code === 'vault_id_conflict',
  );
});

test('insertNote is atomic on (vaultId, path): a repeat path returns the existing note', async () => {
  const repo = createMemoryVaultRepository();
  repo.ensureVault({ userId: USER_A, vaultId: VAULT_A });
  repo.ensureVault({ userId: USER_B, vaultId: VAULT_B });
  const created = await repo.insertNote({ vaultId: VAULT_A, noteId: NOTE_A, path: 'a.md', currentVersion: V1, now: 1000 });
  assert.equal(created.status, 'created');
  // The record holds exactly the contract fields — never note body text.
  assert.deepEqual(created.note, {
    id: NOTE_A,
    vaultId: VAULT_A,
    path: 'a.md',
    currentVersion: V1,
    createdAt: 1000,
    updatedAt: 1000,
  });
  const repeat = await repo.insertNote({ vaultId: VAULT_A, noteId: NOTE_B, path: 'a.md', currentVersion: V2, now: 2000 });
  assert.equal(repeat.status, 'exists');
  assert.deepEqual(repeat.note, created.note);
  // The losing candidate was not stored under its own id.
  assert.equal(await repo.findNote({ vaultId: VAULT_A, noteId: NOTE_B }), null);
  // The same path in another vault is independent.
  const otherVault = await repo.insertNote({ vaultId: VAULT_B, noteId: NOTE_B, path: 'a.md', currentVersion: V2, now: 2000 });
  assert.equal(otherVault.status, 'created');
  assert.equal(otherVault.note.id, NOTE_B);
});

test('a candidate noteId already present under a different path is refused', async () => {
  const repo = createMemoryVaultRepository();
  repo.ensureVault({ userId: USER_A, vaultId: VAULT_A });
  await repo.insertNote({ vaultId: VAULT_A, noteId: NOTE_A, path: 'a.md', currentVersion: V1, now: 1000 });
  assert.throws(
    () => repo.insertNote({ vaultId: VAULT_A, noteId: NOTE_A, path: 'b.md', currentVersion: V2, now: 2000 }),
    (err) => err instanceof CloudError && err.status === 409 && err.code === 'note_id_conflict',
  );
  // The original note is untouched.
  assert.equal((await repo.findNote({ vaultId: VAULT_A, noteId: NOTE_A })).path, 'a.md');
  assert.equal(await repo.findNoteByPath({ vaultId: VAULT_A, path: 'b.md' }), null);
});

test('findNote and findNoteByPath return null when missing and find stored notes', async () => {
  const repo = createMemoryVaultRepository();
  repo.ensureVault({ userId: USER_A, vaultId: VAULT_A });
  repo.ensureVault({ userId: USER_B, vaultId: VAULT_B });
  assert.equal(await repo.findNote({ vaultId: VAULT_A, noteId: NOTE_A }), null);
  assert.equal(await repo.findNoteByPath({ vaultId: VAULT_A, path: 'a.md' }), null);
  await repo.insertNote({ vaultId: VAULT_A, noteId: NOTE_A, path: 'folder/a.md', currentVersion: V1, now: 1000 });
  const byId = await repo.findNote({ vaultId: VAULT_A, noteId: NOTE_A });
  assert.equal(byId.path, 'folder/a.md');
  assert.deepEqual(await repo.findNoteByPath({ vaultId: VAULT_A, path: 'folder/a.md' }), byId);
  // Another vault sees neither the id nor the path.
  assert.equal(await repo.findNote({ vaultId: VAULT_B, noteId: NOTE_A }), null);
  assert.equal(await repo.findNoteByPath({ vaultId: VAULT_B, path: 'folder/a.md' }), null);
});

test('listNotes pages in a deterministic order: updatedAt DESC, id ASC ties, stable total', async () => {
  const repo = createMemoryVaultRepository();
  repo.ensureVault({ userId: USER_A, vaultId: VAULT_A });
  repo.ensureVault({ userId: USER_B, vaultId: VAULT_B });
  // Insertion order deliberately differs from the expected listing order.
  await repo.insertNote({ vaultId: VAULT_A, noteId: NOTE_B, path: 'b.md', currentVersion: V1, now: 1000 });
  await repo.insertNote({ vaultId: VAULT_A, noteId: NOTE_A, path: 'a.md', currentVersion: V1, now: 1000 });
  await repo.insertNote({ vaultId: VAULT_A, noteId: NOTE_C, path: 'c.md', currentVersion: V1, now: 3000 });

  const firstPage = await repo.listNotes({ vaultId: VAULT_A, limit: 2, offset: 0 });
  assert.equal(firstPage.total, 3);
  assert.deepEqual(firstPage.notes.map((note) => note.id), [NOTE_C, NOTE_A]);
  const secondPage = await repo.listNotes({ vaultId: VAULT_A, limit: 2, offset: 2 });
  assert.equal(secondPage.total, 3);
  assert.deepEqual(secondPage.notes.map((note) => note.id), [NOTE_B]);
  // NOTE_A and NOTE_B share updatedAt 1000; the id ASC tie-break puts NOTE_A first.
  const all = await repo.listNotes({ vaultId: VAULT_A, limit: 10, offset: 0 });
  assert.deepEqual(all.notes.map((note) => note.id), [NOTE_C, NOTE_A, NOTE_B]);
  // Another vault's notes never leak into the listing.
  assert.deepEqual(await repo.listNotes({ vaultId: VAULT_B, limit: 10, offset: 0 }), { notes: [], total: 0 });
});

test('compareAndSwapNote updates on a matching base, conflicts with the current record, and reports missing', async () => {
  const repo = createMemoryVaultRepository();
  repo.ensureVault({ userId: USER_A, vaultId: VAULT_A });
  assert.deepEqual(
    await repo.compareAndSwapNote({ vaultId: VAULT_A, noteId: NOTE_A, baseVersion: V1, nextVersion: V2, now: 2000 }),
    { status: 'missing' },
  );
  await repo.insertNote({ vaultId: VAULT_A, noteId: NOTE_A, path: 'a.md', currentVersion: V1, now: 1000 });
  const updated = await repo.compareAndSwapNote({ vaultId: VAULT_A, noteId: NOTE_A, baseVersion: V1, nextVersion: V2, now: 2000 });
  assert.equal(updated.status, 'updated');
  assert.deepEqual(updated.note, {
    id: NOTE_A,
    vaultId: VAULT_A,
    path: 'a.md',
    currentVersion: V2,
    createdAt: 1000,
    updatedAt: 2000,
  });
  const stale = await repo.compareAndSwapNote({ vaultId: VAULT_A, noteId: NOTE_A, baseVersion: V1, nextVersion: V3, now: 3000 });
  assert.equal(stale.status, 'conflict');
  assert.deepEqual(stale.note, updated.note);
});

test('exactly one of two same-base compare-and-swap calls wins; the loser receives the current record', async () => {
  const repo = createMemoryVaultRepository();
  repo.ensureVault({ userId: USER_A, vaultId: VAULT_A });
  await repo.insertNote({ vaultId: VAULT_A, noteId: NOTE_A, path: 'a.md', currentVersion: V1, now: 1000 });
  const [first, second] = await Promise.all([
    repo.compareAndSwapNote({ vaultId: VAULT_A, noteId: NOTE_A, baseVersion: V1, nextVersion: V2, now: 2000 }),
    repo.compareAndSwapNote({ vaultId: VAULT_A, noteId: NOTE_A, baseVersion: V1, nextVersion: V3, now: 3000 }),
  ]);
  assert.deepEqual([first.status, second.status].sort(), ['conflict', 'updated']);
  const winner = first.status === 'updated' ? first : second;
  const loser = first.status === 'conflict' ? first : second;
  assert.ok([V2, V3].includes(winner.note.currentVersion));
  // The loser receives the current record — the winner's write, not its own candidate.
  assert.deepEqual(loser.note, winner.note);
  assert.deepEqual(await repo.findNote({ vaultId: VAULT_A, noteId: NOTE_A }), winner.note);
});

test('now is validated against the shared epoch contract before any write', async () => {
  const repo = createMemoryVaultRepository();
  repo.ensureVault({ userId: USER_A, vaultId: VAULT_A });
  const isInvalidEpoch = (err) => err instanceof CloudError && err.code === 'invalid_epoch';
  for (const now of [NaN, -1, 1.5, Infinity, '1000', null]) {
    assert.throws(
      () => repo.insertNote({ vaultId: VAULT_A, noteId: NOTE_A, path: 'a.md', currentVersion: V1, now }),
      isInvalidEpoch,
      `expected insertNote now ${String(now)} to be refused`,
    );
    assert.throws(
      () => repo.compareAndSwapNote({ vaultId: VAULT_A, noteId: NOTE_A, baseVersion: V1, nextVersion: V2, now }),
      isInvalidEpoch,
      `expected compareAndSwapNote now ${String(now)} to be refused`,
    );
  }
  // Nothing was written by the refused calls.
  assert.equal(await repo.findNote({ vaultId: VAULT_A, noteId: NOTE_A }), null);
});

test('returned records are copies; mutating them cannot change repository state', async () => {
  const repo = createMemoryVaultRepository();
  const vault = repo.ensureVault({ userId: USER_A, vaultId: VAULT_A });
  vault.userId = USER_B;
  vault.id = VAULT_B;
  assert.deepEqual(repo.ensureVault({ userId: USER_A, vaultId: VAULT_B }), { id: VAULT_A, userId: USER_A });
  await repo.insertNote({ vaultId: VAULT_A, noteId: NOTE_A, path: 'a.md', currentVersion: V1, now: 1000 });
  const note = await repo.findNote({ vaultId: VAULT_A, noteId: NOTE_A });
  note.currentVersion = V3;
  note.path = 'evil.md';
  const listing = await repo.listNotes({ vaultId: VAULT_A, limit: 10, offset: 0 });
  listing.notes[0].currentVersion = V3;
  const again = await repo.findNote({ vaultId: VAULT_A, noteId: NOTE_A });
  assert.equal(again.currentVersion, V1);
  assert.equal(again.path, 'a.md');
  assert.equal(await repo.findNoteByPath({ vaultId: VAULT_A, path: 'evil.md' }), null);
});
