import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildZipBuffer } from './archive.js';
import { detectAndParseImportArchive, parseEnexArchive, parseJexArchive, readTarEntries } from './importers.js';

function makeTarBuffer(entries) {
  const blocks = [];
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const header = Buffer.alloc(512, 0);
    header.write(entry.name, 0, Math.min(100, Buffer.byteLength(entry.name)), 'utf8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
    header.write('00000000000\0', 136, 12, 'ascii');
    header.fill(32, 148, 156);
    header.write('0', 156, 1, 'ascii');
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i];
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
    blocks.push(header, data);
    const rem = data.length % 512;
    if (rem !== 0) blocks.push(Buffer.alloc(512 - rem, 0));
  }
  blocks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(blocks);
}

test('parseJexArchive imports notebooks, tags, todo, due, arbitrary attachments, and relinks notes', () => {
  const folderId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const note1Id = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const note2Id = 'cccccccccccccccccccccccccccccccc';
  const resId = 'dddddddddddddddddddddddddddddddd';
  const tagId = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
  const noteTagId = 'ffffffffffffffffffffffffffffffff';
  const dueMs = Date.UTC(2026, 4, 10, 14, 30, 0);

  const tar = makeTarBuffer([
    { name: `${folderId}.md`, data: `Work\n\nid: ${folderId}\ntype_: 2\nparent_id: \n` },
    {
      name: `${note1Id}.md`,
      data: `Sprint Plan\n\nSee ![doc](:/${resId}) and [Ref](:/${note2Id})\n\nid: ${note1Id}\nparent_id: ${folderId}\nis_todo: 1\ntodo_due: ${dueMs}\ntodo_completed: 0\nsource_url: https://example.com/plan\ntype_: 1\n`,
    },
    { name: `${note2Id}.md`, data: `Reference\n\nDetails here\n\nid: ${note2Id}\nparent_id: ${folderId}\ntype_: 1\n` },
    { name: `${resId}.md`, data: `report.docx\n\nid: ${resId}\nmime: application/vnd.openxmlformats-officedocument.wordprocessingml.document\nfile_extension: docx\ntype_: 4\n` },
    { name: `${tagId}.md`, data: `urgent\n\nid: ${tagId}\ntype_: 5\n` },
    { name: `${noteTagId}.md`, data: `id: ${noteTagId}\nnote_id: ${note1Id}\ntag_id: ${tagId}\ntype_: 6\n` },
    { name: `resources/${resId}.docx`, data: Buffer.from('fake-docx-bytes') },
  ]);

  const parsed = parseJexArchive(tar);
  assert.equal(parsed.format, 'joplin-jex');
  assert.equal(parsed.notes.length, 2);
  assert.equal(parsed.attachments.length, 1);
  assert.equal(parsed.relinkedCount, 2);
  assert.equal(parsed.unresolved.length, 0);

  const n1 = parsed.notes.find((n) => n.path === 'Work/Sprint Plan.md');
  assert.ok(n1);
  const text = n1.data.toString('utf8');
  assert.match(text, /tags: \["urgent"\]/);
  assert.match(text, /todo: true/);
  assert.match(text, /due: 2026-05-10T14:30/);
  assert.match(text, /source_url: "https:\/\/example\.com\/plan"/);
  assert.match(text, /!\[doc\]\(_attachments\/report\.docx\)/);
  assert.match(text, /\[\[Reference\|Ref\]\]/);
  assert.equal(parsed.attachments[0].path, 'Work/_attachments/report.docx');
});

test('parseEnexArchive converts ENML checkboxes, formatting, and embedded resources', () => {
  const pngBytes = Buffer.from('fake-png-data');
  const md5 = createHash('md5').update(pngBytes).digest('hex');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<en-export>
  <note>
    <title>Evernote Sample</title>
    <created>20260102T030405Z</created>
    <tag>imported</tag>
    <source-url>https://evernote.example/1</source-url>
    <content><![CDATA[<!DOCTYPE en-note SYSTEM "http://xml.evernote.com/pub/enml2.dtd"><en-note><h1>Heading</h1><p>Hello <b>world</b></p><en-todo checked="true"/>Done<br/><en-todo checked="false"/>Next<en-media type="image/png" hash="${md5}"/></en-note>]]></content>
    <resource>
      <data encoding="base64">${pngBytes.toString('base64')}</data>
      <mime>image/png</mime>
      <resource-attributes><file-name>diagram.png</file-name></resource-attributes>
    </resource>
  </note>
</en-export>`;

  const parsed = parseEnexArchive(Buffer.from(xml, 'utf8'));
  assert.equal(parsed.format, 'evernote-enex');
  assert.equal(parsed.notes.length, 1);
  assert.equal(parsed.attachments.length, 1);
  assert.equal(parsed.relinkedCount, 1);
  const text = parsed.notes[0].data.toString('utf8');
  assert.match(text, /tags: \["imported"\]/);
  assert.match(text, /# Heading/);
  assert.match(text, /\*\*world\*\*/);
  assert.match(text, /- \[x\] Done/);
  assert.match(text, /- \[ \] Next/);
  assert.match(text, /!\[diagram\.png\]\(_attachments\/diagram\.png\)/);
  assert.equal(parsed.attachments[0].path, '_attachments/diagram.png');
});

test('detectAndParseImportArchive handles manifest-less Markdown ZIP with arbitrary attachments', () => {
  const resId = '0123456789abcdef0123456789abcdef';
  const zip = buildZipBuffer([
    { name: 'Notes/Audio Note.md', data: `# Audio\n\n[voice](:/${resId})\n\n![[clip.mp3]]` },
    { name: `_resources/${resId}.mp3`, data: Buffer.from('mp3-bytes') },
    { name: 'Assets/clip.mp3', data: Buffer.from('clip-bytes') },
  ]);
  const parsed = detectAndParseImportArchive(zip, 'export.zip');
  assert.equal(parsed.format, 'markdown-zip');
  assert.equal(parsed.notes.length, 1);
  assert.equal(parsed.attachments.length, 2);
  assert.equal(parsed.relinkedCount, 2);
  const text = parsed.notes[0].data.toString('utf8');
  assert.match(text, /\[voice\]\(_attachments\/0123456789abcdef0123456789abcdef\.mp3\)/);
  assert.match(text, /\[clip\.mp3\]\(_attachments\/clip\.mp3\)/);
});

test('detectAndParseImportArchive rejects garbage buffers with invalid_archive', () => {
  assert.throws(
    () => detectAndParseImportArchive(Buffer.from('not an archive at all'), 'bad.bin'),
    (err) => err.code === 'invalid_archive' && err.status === 400,
  );
});

test('importers handle leading ./ ZIP paths, .txt resources, split CDATA, literal </note>, and PAX byte-length framing', () => {
  const zip = buildZipBuffer([
    { name: './Notes/Readme.md', data: Buffer.from('# Hi\n\n![log](_resources/info.txt)') },
    { name: './Notes/_resources/info.txt', data: Buffer.from('raw log attachment') },
  ]);
  const parsedZip = detectAndParseImportArchive(zip, 'dot.zip');
  assert.equal(parsedZip.notes.length, 1);
  assert.equal(parsedZip.attachments.length, 1);
  assert.equal(parsedZip.attachments[0].path, 'Notes/_attachments/info.txt');

  const enex = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<en-export>
  <note>
    <title>Edge ENEX</title>
    <content><![CDATA[<en-note><p>Before ]]]]><![CDATA[> </note> After &#99999999; &amp;lt;b&amp;gt;</p></en-note>]]></content>
    <tag>real</tag>
  </note>
</en-export>`, 'utf8');
  const parsedEnex = parseEnexArchive(enex);
  assert.equal(parsedEnex.notes.length, 1);
  const enexText = parsedEnex.notes[0].data.toString('utf8');
  assert.match(enexText, /Before \]\]>\s+After\s+&lt;b&gt;/);
  assert.match(enexText, /tags: \["real"\]/);

  // PAX extended header with embedded newline in an earlier attribute must still extract path=.
  const rec1 = '22 comment=hello\nworld\n';
  const paxRec1 = `${Buffer.byteLength(rec1)} comment=hello\nworld\n`;
  const pathVal = 'folder/long-pax-note.md';
  const rec2Body = ` path=${pathVal}\n`;
  let paxLen = Buffer.byteLength(rec2Body) + 2;
  while (Buffer.byteLength(`${paxLen}${rec2Body}`) !== paxLen) paxLen = Buffer.byteLength(`${paxLen}${rec2Body}`);
  const paxData = `${paxLen}${rec2Body}`;
  const paxTar = makeTarBuffer([
    { name: 'PaxHeader/ignored', data: Buffer.from(`${paxRec1}${paxData}`, 'utf8') },
    { name: 'placeholder.md', data: 'pax-ok' },
  ]);
  paxTar.write('x', 156, 1, 'ascii');
  let paxSum = 0;
  paxTar.fill(32, 148, 156);
  for (let i = 0; i < 512; i += 1) paxSum += paxTar[i];
  paxTar.write(`${paxSum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  const paxEntries = readTarEntries(paxTar);
  assert.equal(paxEntries.length, 1);
  assert.equal(paxEntries[0].name, pathVal);

  // GNU TAR with non-empty atime field (bytes 345..356) must NOT corrupt filename.
  const gnuTar = makeTarBuffer([{ name: 'abc.md', data: 'ok' }]);
  gnuTar.write('ustar ', 257, 6, 'ascii');
  gnuTar.write('14234567012\0', 345, 12, 'ascii');
  const gnuEntries = readTarEntries(gnuTar);
  assert.equal(gnuEntries.length, 1);
  assert.equal(gnuEntries[0].name, 'abc.md');
});
