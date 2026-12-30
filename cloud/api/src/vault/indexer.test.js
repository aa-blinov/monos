import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { openCloudDatabase } from '../adapters/sqlite-db.js';
import { createSqliteVaultRepository } from '../adapters/sqlite-vault-repository.js';
import { createFsNoteObjectStore } from '../adapters/fs-note-object-store.js';
import { createVaultService } from './service.js';
import { lockContent } from './lock.js';
import { extractNoteIndexEntry, quoteFtsTerm } from './indexer.js';
import { readZipEntries, streamZipToWritable } from './archive.js';
import { Writable } from 'node:stream';

test('extractNoteIndexEntry scrubs plaintext, tags, properties, links, and attachment refs for locked notes', () => {
  const sealed = lockContent('---\ntitle: Secret\ntags: [hidden]\nsecretProp: hunter2\n---\n\nPrivate [[Link]] ![[pic.png]] body text', 'passphrase123').text;
  const entry = extractNoteIndexEntry({ id: 'n1', vaultId: 'v1', path: 'Secret.md', currentVersion: 'v1' }, sealed);
  assert.equal(entry.locked, true);
  assert.deepEqual(entry.tags, []);
  assert.deepEqual(entry.props, []);
  assert.deepEqual(entry.links, []);
  assert.deepEqual(entry.attachmentRefs, []);
  assert.equal(entry.excerpt, '');
  assert.equal(entry.ftsBody, '');
  assert.equal(entry.ftsTags, '');
});

test('quoteFtsTerm safely escapes quotes and punctuation', () => {
  assert.equal(quoteFtsTerm('a"b*c'), '"a""b*c"');
});

test('SQLite FTS5 index searches Russian/English trigrams, short queries, special chars, and never leaks locked notes or scans disk', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monos-fts-test-'));
  const handle = openCloudDatabase(path.join(dir, 'cloud.sqlite'));
  const repo = createSqliteVaultRepository(handle);
  const objects = createFsNoteObjectStore({ rootDir: path.join(dir, 'objects') });
  let diskReads = 0;
  const countedObjects = {
    ...objects,
    getVersion(args) {
      diskReads += 1;
      return objects.getVersion(args);
    },
  };
  const service = createVaultService({ repo, objects: countedObjects, generateId: randomUUID });
  const userId = 'u1';

  await service.createNote({
    userId,
    path: 'Tech/Подсеть.md',
    content: '---\ntitle: Подсеть\ntags: [сеть, облако]\npriority: high\ndate: 2026-12-31\n---\n\n# Подсеть\n\nНастройка внутренней сети с кавычками "foo" и AI.',
  });
  const secret = await service.createNote({
    userId,
    path: 'Private/Vault.md',
    content: '---\ntitle: Vault\ntags: [секрет]\n---\n\nУникальноеСловоКотороеНеДолжноБытьВИндексе',
  });
  await service.lockNote({ userId, noteId: secret.id, passphrase: 'strong-passphrase', sessionKey: 's1' });

  // Verify FTS table contains zero locked plaintext or tags.
  const ftsRows = handle.db.prepare('SELECT body, tags FROM notes_fts WHERE note_id = ?').all(secret.id);
  assert.equal(ftsRows.length, 1);
  assert.equal(ftsRows[0].body, '');
  assert.equal(ftsRows[0].tags, '');

  diskReads = 0;
  const ruHit = await service.search({ userId, query: 'сеть' });
  assert.equal(ruHit.total, 1);
  assert.equal(ruHit.results[0].name, 'Подсеть');
  assert.equal(ruHit.results[0].excerpt.includes('Настройка'), true);

  const shortHit = await service.search({ userId, query: 'AI' });
  assert.equal(shortHit.total, 1);

  const specialHit = await service.search({ userId, query: '"foo"' });
  assert.equal(specialHit.total, 1);

  const leakCheck = await service.search({ userId, query: 'УникальноеСловоКотороеНеДолжноБытьВИндексе' });
  assert.equal(leakCheck.total, 0);

  const tags = await service.getTagStats({ userId });
  assert.deepEqual(tags.map((t) => t.tag).sort(), ['облако', 'сеть']);

  const tree = await service.getTree({ userId });
  assert.equal(tree.total_notes, 2);
  assert.equal(diskReads, 0, 'search, tags, and tree must not read Markdown files from disk when indexed');

  handle.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('version pruning (>200 edits), permanent delete, and orphan GC clean files from disk', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monos-gc-test-'));
  const handle = openCloudDatabase(path.join(dir, 'cloud.sqlite'));
  const repo = createSqliteVaultRepository(handle);
  const objects = createFsNoteObjectStore({ rootDir: path.join(dir, 'objects') });
  const service = createVaultService({ repo, objects, generateId: randomUUID });
  const userId = 'u1';

  const note = await service.createNote({ userId, path: 'Churn.md', content: 'v0' });
  let ver = note.version;
  for (let i = 1; i <= 205; i += 1) {
    const updated = await service.updateNote({ userId, noteId: note.id, content: `v${i}`, baseVersion: ver });
    ver = updated.version;
  }
  const vault = await service.getVault({ userId });
  const noteDir = path.join(dir, 'objects', vault.id, 'notes', note.id);
  const filesAfterChurn = fs.readdirSync(noteDir);
  assert.equal(filesAfterChurn.length, 200, 'pruned versions must be deleted from disk');

  await service.deleteNote({ userId, noteId: note.id, permanent: true });
  assert.equal(fs.existsSync(noteDir), false, 'permanent delete removes note directory from disk');

  // Drop an unreferenced orphan blob older than grace window.
  const orphanPath = path.join(dir, 'objects', vault.id, 'blobs', 'orphan-blob-1');
  fs.mkdirSync(path.dirname(orphanPath), { recursive: true });
  fs.writeFileSync(orphanPath, Buffer.from('stale'));
  const oldTime = new Date(Date.now() - 10 * 60 * 1000);
  fs.utimesSync(orphanPath, oldTime, oldTime);

  const gc = await service.runGarbageCollection({ orphanMinAgeMs: 60_000 });
  assert.equal(gc.removedBlobs, 1);
  assert.equal(fs.existsSync(orphanPath), false);

  handle.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('streamZipToWritable produces a valid archive readable by readZipEntries', async () => {
  const chunks = [];
  const writable = new Writable({
    write(chunk, _enc, cb) { chunks.push(Buffer.from(chunk)); cb(); },
  });
  async function* gen() {
    yield { name: 'Hello.md', data: Buffer.from('# Hello\nWorld', 'utf8') };
    yield { name: 'Data/bin.dat', data: Buffer.from([1, 2, 3, 4, 5]) };
  }
  await streamZipToWritable(gen(), writable);
  const entries = readZipEntries(Buffer.concat(chunks));
  assert.equal(entries.length, 2);
  assert.equal(entries[0].name, 'Hello.md');
  assert.equal(entries[0].data.toString('utf8'), '# Hello\nWorld');
  assert.deepEqual([...entries[1].data], [1, 2, 3, 4, 5]);
});
