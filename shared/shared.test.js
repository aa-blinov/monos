import test from 'node:test';
import assert from 'node:assert/strict';
import { createLockCodec, isClientE2eeNote, isLockedNoteCore } from './note-lock-core.js';
import {
  encodeMarkdownAttPath,
  fileNameProblem,
  sanitizeAttachmentFilename,
  sanitizeSegment,
  truncateUtf8,
} from './filename-rules.js';
import { attachmentKind, attachmentMimeForPath, isRenderableAttachment } from './attachment-types.js';
import {
  linkFirstMention,
  phraseRegExp,
  plainTextForMentions,
  replaceOutsideCode,
  stripCode,
  wikiLinkSpans,
} from './markdown-links.js';
import { classifyYamlValue, extractCustomProperties, splitFlowList, unquoteYaml } from './properties.js';
import { decodeTarget, isExternalTarget, relinkNoteReferences } from './import-relink.js';
import { decodeBase64Strict } from './mcp-catalog.js';
import { RECURRENCE_RULES, nextRecurringDue, normalizeRepeat, repeatDayFor } from './recurrence.js';

test('recurrence normalizes rules and advances due dates safely', () => {
  assert.ok(RECURRENCE_RULES.includes('weekdays'));
  assert.equal(normalizeRepeat('Еженедельно'), 'weekly');
  assert.equal(normalizeRepeat('every month'), 'monthly');
  assert.equal(normalizeRepeat('bogus'), '');

  const now = new Date(2027, 0, 1); // Friday Jan 1, 2027
  assert.equal(nextRecurringDue('2027-01-01', 'daily', now), '2027-01-02');
  assert.equal(nextRecurringDue('2027-01-01 09:30', 'weekdays', now), '2027-01-04 09:30');
  assert.equal(nextRecurringDue('2026-12-20T14:00', 'weekly', now), '2027-01-03T14:00');
  assert.equal(nextRecurringDue('2027-01-31', 'monthly', new Date(2027, 0, 31)), '2027-02-28');
  assert.equal(nextRecurringDue('2024-02-29', 'yearly', new Date(2024, 1, 29)), '2025-02-28');
  // 31 -> 28 -> 31: the short month does not become the new date.
  assert.equal(repeatDayFor('2027-02-28', 'monthly', 31), 31);
  assert.equal(nextRecurringDue('2027-02-28', 'monthly', new Date(2027, 1, 28), 31), '2027-03-31');
  assert.equal(nextRecurringDue('2027-02-10', 'monthly', new Date(2027, 1, 10), 31), '2027-03-10');
  assert.equal(nextRecurringDue('2027-02-28', 'yearly', new Date(2027, 1, 28), 29), '2028-02-29');
  assert.equal(repeatDayFor('2027-02-28', 'weekly', 31), 0);
  assert.equal(nextRecurringDue('bad-date', 'daily', now), '');
});

test('note-lock-core seals, unlocks, and validates envelope shape strictly', () => {
  const codec = createLockCodec();
  const { text, session } = codec.lockContent('secret text', 'pw');
  assert.equal(isLockedNoteCore(text), true);
  assert.equal(isClientE2eeNote(text), false);
  assert.equal(codec.readWithSession(text, session), 'secret text');
  assert.equal(codec.unlockContent(text, 'pw').plaintext, 'secret text');
  assert.throws(() => codec.unlockContent(text, 'bad'), /passphrase/);

  const badIv = { v: 1, kdf: 'scrypt', N: 16, r: 1, p: 1, salt: 'AAAA', iv: 'AA==', tag: 'AAAAAAAAAAAAAAAAAAAAAA==', data: 'AA==' };
  const wrapped = `-----BEGIN MONOS LOCKED NOTE-----\n${Buffer.from(JSON.stringify(badIv)).toString('base64')}\n-----END MONOS LOCKED NOTE-----`;
  assert.throws(() => codec.unlockContent(wrapped, 'pw'), /damaged/);
});

test('filename-rules validates portability and sanitizes segments safely', () => {
  assert.equal(fileNameProblem('Plan 2026.md'), null);
  assert.equal(fileNameProblem('CON.md'), 'reserved');
  assert.equal(fileNameProblem('.hidden'), 'hidden');
  assert.equal(fileNameProblem('bad:name'), 'forbidden-characters');
  assert.equal(sanitizeSegment('a/b:c.'), 'a b c');
  assert.equal(truncateUtf8('Привет', 6), 'При');
  assert.equal(sanitizeAttachmentFilename('my file?.PNG'), 'my-file.png');
  assert.equal(encodeMarkdownAttPath('a (1).png'), '_attachments/a%20%281%29.png');
});

test('attachment-types maps MIME, kind, and renderable extensions', () => {
  assert.equal(attachmentMimeForPath('a/b.webp'), 'image/webp');
  assert.equal(attachmentKind('clip.mp4'), 'video');
  assert.equal(isRenderableAttachment('doc.pdf'), true);
  assert.equal(isRenderableAttachment('archive.zip'), false);
});

test('markdown-links masks inline and fenced code and links first prose mention', () => {
  const sample = 'See `[[InCode]]` and [[Real]] plus Alpha.';
  assert.equal(stripCode('`x` y').trim(), 'y');
  assert.deepEqual([...wikiLinkSpans(stripCode(sample))].map((s) => s.inner), ['Real']);
  assert.equal(replaceOutsideCode('`foo` foo', /foo/g, () => 'bar').content, '`foo` bar');
  assert.ok(phraseRegExp('Alpha').test(plainTextForMentions(sample)));
  assert.deepEqual(linkFirstMention(sample, 'Alpha', 'Alpha'), {
    content: 'See `[[InCode]]` and [[Real]] plus [[Alpha]].',
    count: 1,
  });
});

test('properties parses YAML custom fields and flow/block lists', () => {
  assert.equal(unquoteYaml('"a\\"b"'), 'a"b');
  assert.deepEqual(splitFlowList('[Ann, "Bo, Jr"]'), ['Ann', 'Bo, Jr']);
  assert.deepEqual(classifyYamlValue('true'), { type: 'checkbox', value: true });
  assert.deepEqual(
    extractCustomProperties('title: Hi\nscore: 42\nlist:\n  - one\n  - two', ['title']),
    [{ key: 'score', type: 'number', value: 42 }, { key: 'list', type: 'list', value: ['one', 'two'] }],
  );
});

test('import-relink rewrites markdown, embed, and HTML image refs outside code', () => {
  assert.equal(isExternalTarget('https://example.com/a.png'), true);
  assert.equal(decodeTarget('<a%20b.png#x>'), 'a b.png');
  const res = relinkNoteReferences('![](img.png) ![[doc.pdf]] `<img src="img.png">`', {
    resolve: (t) => (t === 'img.png' || t === 'doc.pdf' ? t : null),
    place: (f) => f,
    formatHref: (f) => `_attachments/${f}`,
    formatEmbed: (f) => `![[${f}]]`,
  });
  assert.equal(res.relinked, 2);
  assert.equal(res.content, '![](_attachments/img.png) ![[doc.pdf]] `<img src="img.png">`');
});

test('mcp-catalog decodes strict base64', () => {
  assert.equal(decodeBase64Strict('SGVsbG8=', (m) => new Error(m)).toString('utf8'), 'Hello');
  assert.throws(() => decodeBase64Strict('bad!', (m) => new Error(m)));
});
