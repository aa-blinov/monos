import test from 'node:test';
import assert from 'node:assert/strict';
import { createUnderFreeTitle, saveSharedNote, sharedNoteTitle } from './shared-note.js';

const exists = () => Object.assign(new Error('exists'), { status: 409, body: { code: 'note_exists' } });

test('sharedNoteTitle makes a name that can be created', () => {
  assert.equal(sharedNoteTitle('Как жить? | Сайт: часть 1/2', 'x'), 'Как жить Сайт часть 1 2');
  assert.equal(sharedNoteTitle('https://example.com/a?b=1', 'x'), 'https example.com a b=1');
  assert.equal(sharedNoteTitle('...', 'Запас'), 'Запас');
  assert.equal(sharedNoteTitle('con', 'Запас'), 'Запас');
  assert.equal(Array.from(sharedNoteTitle('😀'.repeat(40), 'Запас')).length, 40);
});

test('createUnderFreeTitle walks past taken names and passes other errors on', async () => {
  const tried = [];
  await createUnderFreeTitle(async (name) => { tried.push(name); if (tried.length < 3) throw exists(); return {}; }, 'A');
  assert.deepEqual(tried, ['A', 'A 2', 'A 3']);
  await assert.rejects(createUnderFreeTitle(async () => { throw new Error('down'); }, 'A'), /down/);
});

test('saveSharedNote goes on from where it failed', async () => {
  const share = { title: 'Фото', text: 'подпись', files: [
    { name: 'a b.png', mime: 'image/png', base64: btoa('1') },
    { name: 'c.pdf', mime: 'application/pdf', base64: btoa('2') },
  ] };
  const log = [];
  let broken = true;
  const io = {
    create: async ({ title }) => { log.push(`create ${title}`); return { id: 'n' }; },
    upload: async (_note, file, name) => {
      if (broken && name === 'c.pdf') throw new Error('down');
      log.push(`upload ${name} ${await file.text()}`);
      return { relativePath: `_attachments/${name}` };
    },
    save: async (_note, content) => { log.push(content); },
  };
  await assert.rejects(saveSharedNote(share, io), /down/);
  broken = false;
  await saveSharedNote(share, io);
  assert.deepEqual(log.slice(0, 3), ['create Фото', 'upload a b.png 1', 'upload c.pdf 2']);
  assert.equal(log[3], 'подпись\n\n![a b.png](_attachments/a%20b.png)\n\n[c.pdf](_attachments/c.pdf)\n');
  assert.equal(log.length, 4);

  const created = [];
  await saveSharedNote({ text: 'одна строка\nвторая' }, { create: async (n) => { created.push(n); return {}; } });
  assert.deepEqual(created, [{ title: 'одна строка', content: 'одна строка\nвторая\n' }]);
});
