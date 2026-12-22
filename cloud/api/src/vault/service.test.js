import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudError } from '../errors.js';
import { createVaultService, NoteChangedError } from './service.js';
import { createMemoryVaultRepository } from '../../support/memory-vault-repository.js';
import { createMemoryNoteObjectStore } from '../../support/memory-note-object-store.js';

const NOW = 1_800_000_000_000;
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const SEEDED_VAULT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SEEDED_VERSION = '10000000-0000-4000-8000-000000000009';

// Deterministic UUID-shaped ids: every generateId() call returns a fresh
// value, so tests can predict exactly which candidate the service supplies to
// the Task 1 ports. A parallel instance peeks the same sequence without
// consuming the harness's own generator.
function createSequentialGenerateId() {
  let counter = 0;
  const generated = [];
  const generateId = () => {
    counter += 1;
    const id = `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
    generated.push(id);
    return id;
  };
  return { generateId, generated };
}

function createHarness(overrides = {}) {
  const repo = overrides.repo ?? createMemoryVaultRepository();
  const objects = overrides.objects ?? createMemoryNoteObjectStore();
  const { generateId, generated } = createSequentialGenerateId();
  const diagnostics = [];
  let now = NOW;
  const service = createVaultService({
    repo,
    objects,
    clock: () => now,
    generateId,
    onDiagnostic: (code) => diagnostics.push(code),
  });
  return {
    service,
    repo,
    objects,
    generated,
    diagnostics,
    setNow(value) {
      now = value;
    },
  };
}

function isCloudError(status, code) {
  return (err) => err instanceof CloudError && err.status === status && err.code === code;
}

test('getVault supplies a fresh candidate vault UUID to ensureVault and returns only { id }', async () => {
  const h = createHarness();
  const first = await h.service.getVault({ userId: USER_A });
  assert.deepEqual(Object.keys(first), ['id']);
  assert.equal(first.id, h.generated[0], 'the vault id is the generated candidate');
  const second = await h.service.getVault({ userId: USER_A });
  assert.equal(second.id, first.id, 'the existing vault wins on repeat calls');
  assert.notEqual(h.generated[1], h.generated[0], 'a fresh candidate is generated each call');
});

test('getVault propagates a vault_id_conflict from the repository unchanged and creates nothing', async () => {
  const h = createHarness();
  const peek = createSequentialGenerateId();
  const candidateVaultId = peek.generateId();
  // The candidate vaultId already belongs to a different user.
  h.repo.ensureVault({ userId: USER_B, vaultId: candidateVaultId });

  await assert.rejects(
    () => h.service.getVault({ userId: USER_A }),
    (err) =>
      err instanceof CloudError &&
      err.status === 409 &&
      err.code === 'vault_id_conflict' &&
      err.detail === 'Vault id already belongs to another user',
    'the Task 1 collision propagates with its exact status, code, and detail',
  );
  // Fail closed: no vault exists for USER_A, so a probe create succeeds fresh.
  const probe = h.repo.ensureVault({ userId: USER_A, vaultId: SEEDED_VAULT });
  assert.equal(probe.id, SEEDED_VAULT);
});

test('createNote puts the new object before the pointer insert and supplies every UUID and now', async () => {
  const h = createHarness();
  const order = [];
  const basePut = h.objects.putVersion.bind(h.objects);
  const baseInsert = h.repo.insertNote.bind(h.repo);
  h.objects.putVersion = (input) => {
    order.push(['putVersion', input]);
    return basePut(input);
  };
  h.repo.insertNote = (input) => {
    order.push(['insertNote', input]);
    return baseInsert(input);
  };

  const note = await h.service.createNote({ userId: USER_A, path: 'a.md', content: 'A' });

  assert.deepEqual(order.map(([name]) => name), ['putVersion', 'insertNote'], 'object put precedes pointer mutation');
  const [, put] = order[0];
  const [, insert] = order[1];
  assert.equal(put.content, 'A');
  assert.equal(insert.noteId, put.noteId, 'the pointer references the object just written');
  assert.equal(insert.currentVersion, put.version);
  assert.equal(insert.vaultId, put.vaultId);
  assert.equal(insert.path, 'a.md');
  assert.equal(insert.now, NOW);
  // The service generated every UUID: vault candidate, note id, version id.
  assert.equal(note.id, h.generated[1]);
  assert.equal(note.version, h.generated[2]);
  assert.equal(put.vaultId, h.generated[0]);
});

test('createNote returns the NoteDetail DTO derived from the canonical object', async () => {
  const h = createHarness();
  const note = await h.service.createNote({
    userId: USER_A,
    path: 'dir/note.md',
    content: '---\ntitle: "Titled"\ntags: [x]\n---\n\nBody A\n',
  });
  assert.deepEqual(Object.keys(note).sort(), [
    'category',
    'color',
    'content',
    'createdAt',
    'date',
    'excerpt',
    'favorite',
    'id',
    'lastOpened',
    'locked',
    'name',
    'path',
    'pinned',
    'properties',
    'tags',
    'unlocked',
    'updatedAt',
    'version',
  ]);
  assert.equal(note.name, 'Titled');
  assert.deepEqual(note.tags, ['x']);
  assert.equal(note.content, '---\ntitle: "Titled"\ntags: [x]\n---\n\nBody A\n');
  assert.equal(note.createdAt, NOW);
  assert.equal(note.updatedAt, NOW);
  assert.ok(!('vaultId' in note));
});

test('createNote stores content verbatim: wiki links and relative attachments unchanged, no UUIDs enter content', async () => {
  const h = createHarness();
  const content = '---\ntitle: "Linked"\n---\n\nSee [[Other Note]] and ![[embed.png]] and ![](attachments/pic.png).\n';
  const created = await h.service.createNote({ userId: USER_A, path: 'dir/linked.md', content });
  assert.equal(created.content, content);
  assert.ok(created.content.includes('[[Other Note]]'));
  assert.ok(created.content.includes('![[embed.png]]'));
  assert.ok(created.content.includes('![](attachments/pic.png)'));
  assert.ok(!created.content.includes(created.id));
  assert.ok(!created.content.includes(created.version));
  const read = await h.service.readNote({ userId: USER_A, noteId: created.id });
  assert.equal(read.content, content);
});

test('createNote rejects an invalid path with invalid_path before any write', async () => {
  const h = createHarness();
  let puts = 0;
  const basePut = h.objects.putVersion.bind(h.objects);
  h.objects.putVersion = (input) => {
    puts += 1;
    return basePut(input);
  };
  for (const path of ['/absolute.md', 'a/../b.md', 'UPPER.MD', 'no-suffix', '.hidden.md']) {
    await assert.rejects(
      () => h.service.createNote({ userId: USER_A, path, content: 'A' }),
      isCloudError(400, 'invalid_path'),
      `expected path ${JSON.stringify(path)} to be refused`,
    );
  }
  assert.equal(puts, 0, 'no object is written for an invalid path');
  assert.equal(h.generated.length, 0, 'no UUID is consumed for an invalid path');
});

test('createNote on a duplicate path answers note_exists, cleans up only the new object, and preserves the original note', async () => {
  const h = createHarness();
  const created = await h.service.createNote({ userId: USER_A, path: 'a.md', content: 'A' });
  const vaultId = h.generated[0];
  const deleted = [];
  const baseDelete = h.objects.deleteVersion.bind(h.objects);
  h.objects.deleteVersion = (input) => {
    deleted.push(input);
    return baseDelete(input);
  };

  await assert.rejects(
    () => h.service.createNote({ userId: USER_A, path: 'a.md', content: 'B' }),
    (err) =>
      err instanceof CloudError &&
      err.status === 409 &&
      err.code === 'note_exists' &&
      err.detail === 'A note with this path already exists',
  );

  // Cleanup targeted exactly the new candidate object and no other version.
  assert.equal(deleted.length, 1);
  assert.equal(deleted[0].vaultId, vaultId);
  assert.notEqual(deleted[0].noteId, created.id, 'the new candidate note id, not the existing note');
  assert.notEqual(deleted[0].version, created.version);
  assert.equal(await h.objects.getVersion(deleted[0]), null, 'the new object is gone');
  // The original note and its version object are untouched and still readable.
  const read = await h.service.readNote({ userId: USER_A, noteId: created.id });
  assert.equal(read.content, 'A');
  assert.equal(read.version, created.version);
  assert.equal((await h.objects.getVersion({ vaultId, noteId: created.id, version: created.version })).content, 'A');
});

test('createNote propagates a note_id_conflict from the repository unchanged and cleans up only the new object', async () => {
  const h = createHarness();
  const peek = createSequentialGenerateId();
  peek.generateId(); // vault candidate consumed by ensureVault
  const candidateNoteId = peek.generateId();
  const candidateVersion = peek.generateId();
  // The candidate noteId already exists in the vault under a different path.
  const vault = h.repo.ensureVault({ userId: USER_A, vaultId: SEEDED_VAULT });
  h.repo.insertNote({
    vaultId: vault.id,
    noteId: candidateNoteId,
    path: 'other.md',
    currentVersion: SEEDED_VERSION,
    now: NOW,
  });
  await h.objects.putVersion({ vaultId: vault.id, noteId: candidateNoteId, version: SEEDED_VERSION, content: 'SEEDED' });

  await assert.rejects(
    () => h.service.createNote({ userId: USER_A, path: 'b.md', content: 'B' }),
    (err) =>
      err instanceof CloudError &&
      err.status === 409 &&
      err.code === 'note_id_conflict' &&
      err.detail === 'Note id already exists in this vault',
    'the Task 1 collision propagates with its exact status, code, and detail',
  );

  // The orphaned new object was removed; the seeded note and its version survive.
  assert.equal(await h.objects.getVersion({ vaultId: vault.id, noteId: candidateNoteId, version: candidateVersion }), null);
  assert.equal(
    (await h.objects.getVersion({ vaultId: vault.id, noteId: candidateNoteId, version: SEEDED_VERSION })).content,
    'SEEDED',
  );
  assert.equal((await h.repo.findNoteByPath({ vaultId: vault.id, path: 'other.md' })).currentVersion, SEEDED_VERSION);
  assert.equal(await h.repo.findNoteByPath({ vaultId: vault.id, path: 'b.md' }), null);
});

test('updateNote puts the new object before the compare-and-swap and retains the old version object', async () => {
  const h = createHarness();
  const created = await h.service.createNote({ userId: USER_A, path: 'a.md', content: 'A' });
  const vaultId = h.generated[0];
  const order = [];
  const basePut = h.objects.putVersion.bind(h.objects);
  const baseSwap = h.repo.compareAndSwapNote.bind(h.repo);
  h.objects.putVersion = (input) => {
    order.push(['putVersion', input]);
    return basePut(input);
  };
  h.repo.compareAndSwapNote = (input) => {
    order.push(['compareAndSwapNote', input]);
    return baseSwap(input);
  };
  h.setNow(NOW + 5000);

  const updated = await h.service.updateNote({
    userId: USER_A,
    noteId: created.id,
    content: 'B',
    baseVersion: created.version,
  });

  assert.deepEqual(order.map(([name]) => name), ['putVersion', 'compareAndSwapNote'], 'object put precedes pointer mutation');
  const [, put] = order[0];
  const [, swap] = order[1];
  assert.equal(put.content, 'B');
  assert.equal(swap.noteId, put.noteId);
  assert.equal(swap.nextVersion, put.version);
  assert.equal(swap.baseVersion, created.version);
  assert.equal(swap.now, NOW + 5000);
  assert.notEqual(updated.version, created.version, 'every revision UUID is fresh');
  assert.equal(updated.content, 'B');
  assert.equal(updated.createdAt, created.createdAt);
  assert.equal(updated.updatedAt, NOW + 5000);
  // Old-version preservation: the previous object is retained for the later
  // history/retention plan and the old version still reads back.
  assert.equal((await h.objects.getVersion({ vaultId, noteId: created.id, version: created.version })).content, 'A');
  assert.equal((await h.objects.getVersion({ vaultId, noteId: created.id, version: updated.version })).content, 'B');
});

test('a stale update rejects with NoteChangedError carrying the current version, cleans up only the new object, and leaves the old version readable', async () => {
  const h = createHarness();
  const created = await h.service.createNote({ userId: USER_A, path: 'a.md', content: 'A' });
  const vaultId = h.generated[0];
  const updated = await h.service.updateNote({
    userId: USER_A,
    noteId: created.id,
    content: 'B',
    baseVersion: created.version,
  });
  const deleted = [];
  const baseDelete = h.objects.deleteVersion.bind(h.objects);
  h.objects.deleteVersion = (input) => {
    deleted.push(input);
    return baseDelete(input);
  };

  await assert.rejects(
    () => h.service.updateNote({ userId: USER_A, noteId: created.id, content: 'C', baseVersion: created.version }),
    (err) =>
      err instanceof NoteChangedError &&
      err.status === 409 &&
      err.code === 'note_changed' &&
      err.currentVersion === updated.version,
    'the stale base is rejected with the correct currentVersion',
  );

  assert.equal(deleted.length, 1, 'exactly one cleanup delete');
  assert.equal(deleted[0].noteId, created.id);
  assert.notEqual(deleted[0].version, created.version, 'cleanup targets only the new version');
  assert.notEqual(deleted[0].version, updated.version, 'the current version is never deleted');
  assert.equal(await h.objects.getVersion(deleted[0]), null);
  // The failed update changed nothing readable: the current version is intact.
  const read = await h.service.readNote({ userId: USER_A, noteId: created.id });
  assert.equal(read.content, 'B');
  assert.equal(read.version, updated.version);
  assert.equal((await h.objects.getVersion({ vaultId, noteId: created.id, version: created.version })).content, 'A');
});

test('A→B→A content history still rejects the original base version because every revision UUID is fresh', async () => {
  const h = createHarness();
  const created = await h.service.createNote({ userId: USER_A, path: 'a.md', content: 'A' });
  const updated = await h.service.updateNote({
    userId: USER_A,
    noteId: created.id,
    content: 'B',
    baseVersion: created.version,
  });
  const backToA = await h.service.updateNote({
    userId: USER_A,
    noteId: created.id,
    content: 'A',
    baseVersion: updated.version,
  });
  assert.equal(backToA.content, 'A', 'the content returned to the original text');
  assert.equal(new Set([created.version, updated.version, backToA.version]).size, 3, 'all revision UUIDs are fresh');

  await assert.rejects(
    () => h.service.updateNote({ userId: USER_A, noteId: created.id, content: 'C', baseVersion: created.version }),
    (err) =>
      err instanceof NoteChangedError &&
      err.code === 'note_changed' &&
      err.currentVersion === backToA.version,
    'content equality never revives an original base version',
  );
});

test('updateNote on a missing note answers 404 not_found and writes no object', async () => {
  const h = createHarness();
  let puts = 0;
  const basePut = h.objects.putVersion.bind(h.objects);
  h.objects.putVersion = (input) => {
    puts += 1;
    return basePut(input);
  };
  await assert.rejects(
    () =>
      h.service.updateNote({
        userId: USER_A,
        noteId: '00000000-0000-4000-8000-000000000999',
        content: 'B',
        baseVersion: '10000000-0000-4000-8000-000000000001',
      }),
    isCloudError(404, 'not_found'),
  );
  assert.equal(puts, 0, 'no object is written for a missing note');
});

test('readNote on a missing note answers 404 not_found', async () => {
  const h = createHarness();
  await assert.rejects(
    () => h.service.readNote({ userId: USER_A, noteId: '00000000-0000-4000-8000-000000000999' }),
    isCloudError(404, 'not_found'),
  );
});

test('a pointer error during update propagates unchanged after cleaning up only the new object', async () => {
  const h = createHarness();
  const created = await h.service.createNote({ userId: USER_A, path: 'a.md', content: 'A' });
  const pointerFailure = new CloudError(500, 'storage_unavailable', 'Storage unavailable');
  h.repo.compareAndSwapNote = () => {
    throw pointerFailure;
  };
  const deleted = [];
  const baseDelete = h.objects.deleteVersion.bind(h.objects);
  h.objects.deleteVersion = (input) => {
    deleted.push(input);
    return baseDelete(input);
  };

  await assert.rejects(
    () => h.service.updateNote({ userId: USER_A, noteId: created.id, content: 'B', baseVersion: created.version }),
    (err) => err === pointerFailure,
    'the original pointer error is preserved, not replaced',
  );
  assert.equal(deleted.length, 1);
  assert.notEqual(deleted[0].version, created.version);
  const read = await h.service.readNote({ userId: USER_A, noteId: created.id });
  assert.equal(read.content, 'A');
  assert.equal(read.version, created.version);
});

test('a cleanup failure calls onDiagnostic(note_orphan_cleanup_failed) without replacing the original result', async () => {
  const h = createHarness();
  h.objects.deleteVersion = () => {
    throw new Error('storage unavailable');
  };
  const created = await h.service.createNote({ userId: USER_A, path: 'a.md', content: 'A' });

  // Duplicate-path create: the original 409 note_exists survives the cleanup failure.
  await assert.rejects(
    () => h.service.createNote({ userId: USER_A, path: 'a.md', content: 'B' }),
    isCloudError(409, 'note_exists'),
  );
  assert.deepEqual(h.diagnostics, ['note_orphan_cleanup_failed']);

  // Stale update: the original NoteChangedError survives the cleanup failure.
  await assert.rejects(
    () => h.service.updateNote({ userId: USER_A, noteId: created.id, content: 'C', baseVersion: 'stale-version' }),
    (err) => err instanceof NoteChangedError && err.code === 'note_changed' && err.currentVersion === created.version,
  );
  assert.deepEqual(h.diagnostics, ['note_orphan_cleanup_failed', 'note_orphan_cleanup_failed']);
});

test('a missing current object answers the fixed 500 note_object_missing, never an empty note', async () => {
  const h = createHarness();
  const created = await h.service.createNote({ userId: USER_A, path: 'a.md', content: 'A' });
  const vaultId = h.generated[0];
  // Simulate object loss beneath an intact pointer.
  await h.objects.deleteVersion({ vaultId, noteId: created.id, version: created.version });

  await assert.rejects(
    () => h.service.readNote({ userId: USER_A, noteId: created.id }),
    isCloudError(500, 'note_object_missing'),
  );
  await assert.rejects(
    () => h.service.listNotes({ userId: USER_A, limit: 36, offset: 0 }),
    isCloudError(500, 'note_object_missing'),
  );
});

test('listNotes derives every DTO from the current canonical object and never includes content', async () => {
  const h = createHarness();
  const created = await h.service.createNote({
    userId: USER_A,
    path: 'a.md',
    content: '---\ntitle: "Old"\n---\n\nBody A\n',
  });
  const updated = await h.service.updateNote({
    userId: USER_A,
    noteId: created.id,
    content: '---\ntitle: "New"\n---\n\nBody B\n',
    baseVersion: created.version,
  });

  const list = await h.service.listNotes({ userId: USER_A, limit: 36, offset: 0 });
  assert.equal(list.total, 1);
  assert.equal(list.notes.length, 1);
  const summary = list.notes[0];
  assert.deepEqual(Object.keys(summary).sort(), [
    'category',
    'color',
    'createdAt',
    'date',
    'excerpt',
    'favorite',
    'id',
    'lastOpened',
    'locked',
    'name',
    'path',
    'pinned',
    'properties',
    'tags',
    'unlocked',
    'updatedAt',
    'version',
  ]);
  assert.ok(!('content' in summary), 'list responses never include content');
  assert.equal(summary.name, 'New', 'the DTO is derived from the current canonical object');
  assert.equal(summary.version, updated.version);
  assert.equal(summary.excerpt, 'Body B');
});

test('listNotes performs at most one object read per note in the page', async () => {
  const h = createHarness();
  for (const path of ['a.md', 'b.md', 'c.md']) {
    await h.service.createNote({ userId: USER_A, path, content: path });
  }
  let reads = 0;
  const baseGet = h.objects.getVersion.bind(h.objects);
  h.objects.getVersion = (input) => {
    reads += 1;
    return baseGet(input);
  };

  const page = await h.service.listNotes({ userId: USER_A, limit: 2, offset: 0 });
  assert.equal(page.total, 3);
  assert.equal(page.notes.length, 2);
  assert.equal(reads, 2, 'a bounded page performs bounded object reads, not one per total note');

  const rest = await h.service.listNotes({ userId: USER_A, limit: 2, offset: 2 });
  assert.equal(rest.notes.length, 1);
  assert.equal(reads, 3);
});

test('listNotes refuses out-of-range pagination with a fixed 400', async () => {
  const h = createHarness();
  for (const [limit, offset] of [
    [0, 0],
    [101, 0],
    [1.5, 0],
    [-1, 0],
    [NaN, 0],
    [36, -1],
    [36, 1.5],
    [36, NaN],
  ]) {
    await assert.rejects(
      () => h.service.listNotes({ userId: USER_A, limit, offset }),
      isCloudError(400, 'invalid_pagination'),
      `expected limit=${String(limit)} offset=${String(offset)} to be refused`,
    );
  }
});

test('notes are tenant-scoped: another user cannot read, list, or update them', async () => {
  const h = createHarness();
  const created = await h.service.createNote({ userId: USER_A, path: 'a.md', content: 'A' });

  await assert.rejects(() => h.service.readNote({ userId: USER_B, noteId: created.id }), isCloudError(404, 'not_found'));
  await assert.rejects(
    () => h.service.updateNote({ userId: USER_B, noteId: created.id, content: 'B', baseVersion: created.version }),
    isCloudError(404, 'not_found'),
  );
  assert.deepEqual(await h.service.listNotes({ userId: USER_B, limit: 36, offset: 0 }), { notes: [], total: 0 });
  // USER_A is unaffected.
  assert.equal((await h.service.readNote({ userId: USER_A, noteId: created.id })).content, 'A');
});

test('createNote is tenant-scoped: the same path in a second user vault creates an independent note', async () => {
  const h = createHarness();
  const createdA = await h.service.createNote({ userId: USER_A, path: 'a.md', content: 'A' });
  const createdB = await h.service.createNote({ userId: USER_B, path: 'a.md', content: 'B' });

  // Vault-scoped path uniqueness: the same path succeeds in both vaults with
  // distinct note ids and distinct content.
  assert.notEqual(createdB.id, createdA.id);
  assert.equal(createdA.path, createdB.path);
  assert.equal(createdA.content, 'A');
  assert.equal(createdB.content, 'B');

  // No cross-tenant effect: each user reads and lists only their own note.
  assert.equal((await h.service.readNote({ userId: USER_A, noteId: createdA.id })).content, 'A');
  assert.equal((await h.service.readNote({ userId: USER_B, noteId: createdB.id })).content, 'B');
  await assert.rejects(() => h.service.readNote({ userId: USER_B, noteId: createdA.id }), isCloudError(404, 'not_found'));
  await assert.rejects(() => h.service.readNote({ userId: USER_A, noteId: createdB.id }), isCloudError(404, 'not_found'));
  const listA = await h.service.listNotes({ userId: USER_A, limit: 36, offset: 0 });
  const listB = await h.service.listNotes({ userId: USER_B, limit: 36, offset: 0 });
  assert.equal(listA.total, 1);
  assert.equal(listB.total, 1);
  assert.equal(listA.notes[0].id, createdA.id);
  assert.equal(listB.notes[0].id, createdB.id);

  // Path uniqueness stays per vault: a duplicate inside each vault conflicts.
  await assert.rejects(() => h.service.createNote({ userId: USER_A, path: 'a.md', content: 'A2' }), isCloudError(409, 'note_exists'));
  await assert.rejects(() => h.service.createNote({ userId: USER_B, path: 'a.md', content: 'B2' }), isCloudError(409, 'note_exists'));
});

test('an invalid clock fails closed with invalid_epoch before any write', async () => {
  const h = createHarness();
  h.service = createVaultService({
    repo: h.repo,
    objects: h.objects,
    clock: () => NaN,
    generateId: () => '00000000-0000-4000-8000-000000000001',
    onDiagnostic: () => {},
  });
  let puts = 0;
  let inserts = 0;
  const basePut = h.objects.putVersion.bind(h.objects);
  const baseInsert = h.repo.insertNote.bind(h.repo);
  h.objects.putVersion = (input) => {
    puts += 1;
    return basePut(input);
  };
  h.repo.insertNote = (input) => {
    inserts += 1;
    return baseInsert(input);
  };

  await assert.rejects(() => h.service.createNote({ userId: USER_A, path: 'a.md', content: 'A' }), isCloudError(500, 'invalid_epoch'));
  assert.equal(puts, 0, 'no object write occurs');
  assert.equal(inserts, 0, 'no pointer write occurs');
});

test('createVaultService requires an explicit generateId function', () => {
  assert.throws(
    () =>
      createVaultService({
        repo: createMemoryVaultRepository(),
        objects: createMemoryNoteObjectStore(),
        clock: () => NOW,
      }),
    isCloudError(500, 'invalid_service_config'),
  );
});
