import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptE2eeNote, lockE2eeSession, unlockE2eeSession } from './e2ee.js';
import { clearE2eeSearchIndex, indexDecryptedE2eeNote, searchUnlockedE2eeNotes } from './e2ee-search.js';

test('searchUnlockedE2eeNotes searches volatile decrypted notes and wipes on clear', async () => {
  clearE2eeSearchIndex();
  lockE2eeSession();
  assert.deepEqual(await searchUnlockedE2eeNotes('secret'), []);

  await unlockE2eeSession('master-pass-1');
  const sealed = await encryptE2eeNote('---\ntitle: "Diary"\ntags: ["private"]\n---\n\nHidden keyword nebula inside encrypted note', 'master-pass-1');
  const hits = await searchUnlockedE2eeNotes('nebula', {
    listNotes: async () => ({ notes: [{ id: 'n-e2ee', path: 'notes/Diary.md', locked: true, version: 'v1' }] }),
    readNote: async () => ({ version: 'v1', ciphertext: sealed }),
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
      if (id === 'n-other') return { version: 'v1', content: otherSealed };
      return { version: 'v1', content: 'not encrypted' };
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
