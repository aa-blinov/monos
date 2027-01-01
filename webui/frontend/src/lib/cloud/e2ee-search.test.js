import test from 'node:test';
import assert from 'node:assert/strict';
import { decryptE2eeNote, encryptE2eeNote, getActiveE2eePassphrase, lockE2eeSession, unlockE2eeSession } from './e2ee.js';
import { clearE2eeSearchIndex, indexDecryptedE2eeNote, searchUnlockedE2eeNotes } from './e2ee-search.js';

// What the Cloud adapter answers: text already opened with the active key, or a locked note without text.
async function openedSnapshot(ref, sealed) {
  const text = await decryptE2eeNote(sealed, getActiveE2eePassphrase()).catch(() => null);
  return { ref: { ...ref, version: 'v1' }, content: text ?? '', info: { e2ee: true, locked: text === null, ciphertext: sealed } };
}

test('searchUnlockedE2eeNotes searches volatile decrypted notes and wipes on clear', async () => {
  clearE2eeSearchIndex();
  lockE2eeSession();
  assert.deepEqual(await searchUnlockedE2eeNotes('secret'), []);

  await unlockE2eeSession('master-pass-1');
  const sealed = await encryptE2eeNote('---\ntitle: "Diary"\ntags: ["private"]\n---\n\nHidden keyword nebula inside encrypted note', 'master-pass-1');
  const hits = await searchUnlockedE2eeNotes('nebula', {
    listNotes: async ({ offset }) => (offset === 0
      ? { notes: [{ id: 'n-plain', path: 'notes/Plain.md' }], hasMore: true }
      : { notes: [{ id: 'n-e2ee', path: 'notes/Diary.md', locked: true, version: 'v1' }], hasMore: false }),
    readNote: async (ref) => openedSnapshot(ref, sealed),
  });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].e2ee, true);
  assert.equal(hits[0].title, 'Diary');

  indexDecryptedE2eeNote({ id: 'n-mem', path: 'notes/Mem.md', version: 'v1' }, 'Local memory sapphire');
  assert.equal((await searchUnlockedE2eeNotes('sapphire')).length, 1);
  assert.equal((await searchUnlockedE2eeNotes('private')).length, 1);
  assert.equal((await searchUnlockedE2eeNotes('diary')).length, 1);
  assert.deepEqual(await searchUnlockedE2eeNotes('nonexistent-xyz'), []);
  assert.deepEqual(await searchUnlockedE2eeNotes('   '), []);

  // Covers non-e2ee skip, cached skip, wrong passphrase skip, and empty/long excerpt
  const otherSealed = await encryptE2eeNote('other text', 'wrong-pass');
  const hits2 = await searchUnlockedE2eeNotes('nebula', {
    listNotes: async () => ({
      notes: [
        { id: 'plain', path: 'notes/Plain.md', locked: false },
        { id: 'n-e2ee', path: 'notes/Diary.md', locked: true, version: 'v1' },
        { id: 'n-other', path: 'notes/Other.md', e2ee: true, version: 'v1' },
        { id: 'n-plain-locked', path: 'notes/Legacy.md', locked: true, version: 'v1' },
      ],
    }),
    readNote: async ({ id }) => {
      if (id === 'n-other') return openedSnapshot({ id }, otherSealed);
      return { ref: { id, version: 'v1' }, content: 'not encrypted', info: { locked: false } };
    },
  });
  assert.equal(hits2.length, 1);

  // Offline adapter failure falls back to volatile index
  const offlineHits = await searchUnlockedE2eeNotes('sapphire', {
    listNotes: async () => { throw new Error('offline'); },
    readNote: async () => null,
  });
  assert.equal(offlineHits.length, 1);

  // Long body excerpt truncation + empty body excerpt + missing id guard
  indexDecryptedE2eeNote(null, 'ignored');
  indexDecryptedE2eeNote({ id: 'n-long', path: 'notes/Long.md', modified: '2027-01-01' }, `${'word '.repeat(25)}needle ${'tail '.repeat(25)}`);
  const longHits = await searchUnlockedE2eeNotes('needle');
  assert.ok(longHits[0].excerpt.startsWith('…') && longHits[0].excerpt.endsWith('…'));
  indexDecryptedE2eeNote({ id: 'n-empty', path: 'notes/Empty.md' }, '---\ntitle: "Empty"\n---\n');
  assert.equal((await searchUnlockedE2eeNotes('empty'))[0].excerpt, '');

  clearE2eeSearchIndex();
  lockE2eeSession();
  assert.deepEqual(await searchUnlockedE2eeNotes('nebula'), []);
});

test('another key never searches what the previous one opened', async () => {
  await unlockE2eeSession('first-pass');
  indexDecryptedE2eeNote({ id: 'n1', path: 'notes/One.md', version: 'v1' }, 'Nebula text');
  assert.equal((await searchUnlockedE2eeNotes('nebula')).length, 1);
  await unlockE2eeSession('second-pass');
  assert.deepEqual(await searchUnlockedE2eeNotes('nebula'), []);
  lockE2eeSession();
});
