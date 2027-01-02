import test from 'node:test';
import assert from 'node:assert/strict';
import { presentNoteDetail, presentNoteSummary } from './presenter.js';

// Hand-checked record fixture: the presenter must map record fields onto the
// DTO without leaking repository internals (vaultId, currentVersion).
const RECORD = {
  id: '00000000-0000-4000-8000-000000000001',
  vaultId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  path: 'folder/my-note.md',
  currentVersion: '10000000-0000-4000-8000-000000000001',
  createdAt: 1_800_000_000_000,
  updatedAt: 1_800_000_005_000,
};

const SUMMARY_KEYS = [
  'category', 'color', 'createdAt', 'date', 'excerpt', 'favorite', 'id',
  'lastOpened', 'locked', 'name', 'path', 'pinned', 'properties', 'tags',
  'unlocked', 'updatedAt', 'version',
];

test('presentNoteSummary derives name, category, tags, and pinned from frontmatter and the excerpt from Markdown', () => {
  const content = '---\ntitle: "Trip Plan"\ncategory: "travel"\ntags: [alpha, "beta two"]\npinned: true\n---\n\nHello world.\n';
  const summary = presentNoteSummary(RECORD, content);
  assert.deepEqual(summary, {
    id: RECORD.id,
    path: 'folder/my-note.md',
    name: 'Trip Plan',
    excerpt: 'Hello world.',
    category: 'travel',
    tags: ['alpha', 'beta two'],
    pinned: true,
    color: null,
    date: null,
    favorite: false,
    properties: [],
    locked: false,
    unlocked: false,
    lastOpened: null,
    version: RECORD.currentVersion,
    createdAt: RECORD.createdAt,
    updatedAt: RECORD.updatedAt,
  });
  assert.deepEqual(Object.keys(summary).sort(), SUMMARY_KEYS);
  assert.ok(!('content' in summary), 'a list summary never includes content');
});

test('presentNoteSummary falls back to the filename without .md when frontmatter has no title', () => {
  const summary = presentNoteSummary(RECORD, 'Just a body.');
  assert.equal(summary.name, 'my-note');
  assert.equal(summary.category, '');
  assert.deepEqual(summary.tags, []);
  assert.equal(summary.pinned, false);
  // A nested path names the last segment, not the whole path.
  const nested = presentNoteSummary({ ...RECORD, path: 'a/b/c/deep-note.md' }, 'Body');
  assert.equal(nested.name, 'deep-note');
  // An empty frontmatter title also falls back to the filename.
  const emptyTitle = presentNoteSummary(RECORD, '---\ntitle: ""\n---\n\nBody.\n');
  assert.equal(emptyTitle.name, 'my-note');
});

test('presentNoteSummary reads block-style tag lists from frontmatter', () => {
  const content = '---\ntags:\n  - one\n  - "two three"\n---\n\nBody.\n';
  const summary = presentNoteSummary(RECORD, content);
  assert.deepEqual(summary.tags, ['one', 'two three']);
});

test('presentNoteSummary computes the excerpt from the Markdown body with frontmatter excluded', () => {
  // Hand-derived through cardExcerpt: a leading heading that repeats the note
  // title is stripped; a distinct heading opens with ": " and list items follow with ", ".
  const summary = presentNoteSummary({ ...RECORD, path: 'packing.md' }, '# Packing\n- milk\n- bread\n');
  assert.equal(summary.excerpt, 'milk, bread');
  const withFrontmatter = presentNoteSummary(
    RECORD,
    '---\ntitle: "T"\n---\n\n# Packing\n- milk\n- bread\n',
  );
  assert.equal(withFrontmatter.excerpt, 'Packing: milk, bread');
});

test('presentNoteDetail keeps content byte-for-byte: wiki links and relative attachment references are unchanged', () => {
  const content = '---\ntitle: "Linked"\n---\n\nSee [[Other Note]] and ![[embed.png]] and ![](attachments/pic.png).\n';
  const detail = presentNoteDetail(RECORD, content);
  assert.equal(detail.content, content);
  assert.ok(detail.content.includes('[[Other Note]]'));
  assert.ok(detail.content.includes('![[embed.png]]'));
  assert.ok(detail.content.includes('![](attachments/pic.png)'));
  assert.equal(detail.name, 'Linked');
  // Every summary field is identical between the two presenters.
  const { content: _content, ...summaryPart } = detail;
  assert.deepEqual(summaryPart, presentNoteSummary(RECORD, content));
});

test('presentNoteDetail exposes exactly the DTO fields: no repository internals, no UUIDs injected into content', () => {
  const detail = presentNoteDetail(RECORD, 'Body text.');
  assert.deepEqual(Object.keys(detail).sort(), [...SUMMARY_KEYS, 'content'].sort());
  assert.ok(!('vaultId' in detail), 'vaultId never leaves the service boundary');
  assert.ok(!('currentVersion' in detail), 'currentVersion is exposed as version');
  assert.equal(detail.version, RECORD.currentVersion);
  assert.equal(detail.content, 'Body text.');
  assert.ok(!detail.content.includes(RECORD.id), 'the note UUID never enters content');
  assert.ok(!detail.content.includes(RECORD.currentVersion), 'the version UUID never enters content');
});
