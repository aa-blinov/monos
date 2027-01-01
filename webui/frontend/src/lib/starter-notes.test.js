import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStarterNotes } from './starter-notes.js';

for (const lang of ['en', 'ru']) {
  test(`buildStarterNotes(${lang}) возвращает 3 связные заметки со свойствами и задачами`, () => {
    const notes = buildStarterNotes(lang);
    assert.equal(notes.length, 3);
    const titles = new Set(notes.map((n) => n.title));
    assert.equal(titles.size, 3);
    for (const note of notes) {
      assert.ok(note.title.trim().length > 0);
      assert.ok(note.category.trim().length > 0);
      assert.ok(Array.isArray(note.tags) && note.tags.length > 0);
      assert.match(note.content, /^---\n/);
      assert.match(note.content, /\[\[.+\]\]/);
    }
    const [welcome, guide, weekly] = notes;
    assert.ok(welcome.content.includes(`[[${guide.title}]]`));
    assert.ok(welcome.content.includes(`[[${weekly.title}]]`));
    assert.ok(guide.content.includes(`[[${welcome.title}]]`));
    assert.ok(weekly.content.includes(`[[${welcome.title}]]`));
  });
}

test('buildStarterNotes откатывается на английский для неизвестной локали', () => {
  const fallback = buildStarterNotes('fr');
  assert.equal(fallback[0].title, 'Welcome to Monos');
});
