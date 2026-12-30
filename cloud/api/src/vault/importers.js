import { createHash } from 'node:crypto';
import path from 'node:path';
import { CloudError } from '../errors.js';
import {
  MAX_ARCHIVE_BYTES,
  MAX_ENTRIES,
  MAX_FILE_ENTRY_BYTES,
  MAX_TOTAL_BYTES,
  readZipEntries,
  TRANSFER_MANIFEST_FILE,
} from './archive.js';

// Pure-Node importers for Monos Cloud:
//   - Joplin `.jex` (USTAR/PAX TAR with metadata .md items and resources/)
//   - Evernote `.enex` (XML export with ENML content and base64 resources)
//   - External Markdown ZIPs (Joplin MD+FM, Obsidian, Notion, plain folders)
//   - Native `monos-transfer.json` ZIPs (delegated cleanly)
// Zero runtime dependencies; enforces archive entry, per-file, total, and
// path-traversal budgets.

const MIME_EXT_MAP = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/avif': '.avif',
  'image/svg+xml': '.svg',
  'image/bmp': '.bmp',
  'image/tiff': '.tiff',
  'application/pdf': '.pdf',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/ogg': '.ogg',
  'audio/webm': '.webm',
  'audio/flac': '.flac',
  'audio/aac': '.aac',
  'audio/opus': '.opus',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'application/json': '.json',
  'application/zip': '.zip',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.ms-powerpoint': '.ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
};

const SKIPPED_SEGMENTS = new Set(['__MACOSX', '.monos', '.git']);
const SKIPPED_FILES = new Set(['.DS_Store', 'Thumbs.db']);
const META_FILES = new Set([
  TRANSFER_MANIFEST_FILE,
  'monos-folders.json',
  'monos-templates.json',
  'monos-saved-searches.json',
]);

const RESERVED_FILE_RE = /[\\/?%*:|"<>\u0000-\u001f\u007f]/g;
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const MARKDOWN_REF_RE = /(!?)\[([^\]]*)\]\(\s*(<[^>]+>|[^)\s]+)((?:\s+"[^"]*")?)\s*\)/g;
const EMBED_REF_RE = /!\[\[([^\]|#\n]+?)(?:\|([^\]\n]*))?\]\]/g;
const HTML_IMG_RE = /(<img\b[^>]*?\bsrc\s*=\s*)(["'])((?:(?!\2).)+)\2/gi;

function truncateUtf8(str, maxBytes) {
  let out = '';
  let bytes = 0;
  for (const ch of String(str ?? '')) {
    const b = Buffer.byteLength(ch, 'utf8');
    if (bytes + b > maxBytes) break;
    out += ch;
    bytes += b;
  }
  return out;
}

function sanitizeSegment(raw, fallback = 'untitled', maxBytes = 180) {
  let cleaned = String(raw ?? '')
    .replace(RESERVED_FILE_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  if (WINDOWS_RESERVED_RE.test(cleaned)) cleaned = `_${cleaned}`;
  cleaned = truncateUtf8(cleaned, maxBytes).replace(/[. ]+$/, '').trim();
  return cleaned || fallback;
}

function sanitizeFileName(raw, fallbackExt = '') {
  const base = path.posix.basename(String(raw ?? '').replace(/\\/g, '/'));
  const cleanFallback = String(fallbackExt || '').toLowerCase().replace(/[^a-z0-9.]/g, '');
  const normFallback = cleanFallback ? (cleanFallback.startsWith('.') ? cleanFallback : `.${cleanFallback}`) : '';
  const rawExt = path.posix.extname(base).replace(/[^\w.]/g, '').toLowerCase();
  const ext = (rawExt && rawExt !== '.' && rawExt.length <= 16) ? rawExt : normFallback;
  const stem = rawExt ? base.slice(0, base.length - path.posix.extname(base).length) : base;
  const maxStemBytes = Math.max(16, 175 - Buffer.byteLength(ext, 'utf8'));
  const safeStem = sanitizeSegment(stem, 'attachment', maxStemBytes).replace(/\s+/g, '-').replace(/[. ]+$/, '');
  return `${safeStem || 'attachment'}${ext}`;
}

function encodeMarkdownAttPath(name) {
  const enc = encodeURIComponent(String(name ?? '')).replace(/\(/g, '%28').replace(/\)/g, '%29');
  return `_attachments/${enc}`;
}

function quoteYaml(value) {
  return JSON.stringify(String(value ?? ''));
}

function formatIsoToDue(epochMs) {
  const num = Number(epochMs);
  if (!Number.isFinite(num) || num <= 0) return '';
  const d = new Date(num);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  const datePart = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const hh = d.getUTCHours();
  const mm = d.getUTCMinutes();
  if (hh === 0 && mm === 0) return datePart;
  return `${datePart}T${pad(hh)}:${pad(mm)}`;
}

function buildFrontmatterBlock(fields) {
  const lines = [];
  if (fields.title) lines.push(`title: ${quoteYaml(fields.title)}`);
  if (fields.category) lines.push(`category: ${quoteYaml(fields.category)}`);
  const tags = Array.isArray(fields.tags) ? [...new Set(fields.tags.filter(Boolean))] : [];
  lines.push(`tags: [${tags.map((t) => quoteYaml(t)).join(', ')}]`);
  if (fields.due) lines.push(`due: ${fields.due}`);
  if (fields.todo) lines.push('todo: true');
  if (fields.todoCompleted) lines.push('todo_completed: true');
  if (fields.sourceUrl) lines.push(`source_url: ${quoteYaml(fields.sourceUrl)}`);
  if (fields.author) lines.push(`author: ${quoteYaml(fields.author)}`);
  if (fields.latitude !== undefined && fields.latitude !== null) lines.push(`latitude: ${fields.latitude}`);
  if (fields.longitude !== undefined && fields.longitude !== null) lines.push(`longitude: ${fields.longitude}`);
  if (fields.createdAt) lines.push(`created: ${quoteYaml(fields.createdAt)}`);
  if (fields.updatedAt) lines.push(`updated: ${quoteYaml(fields.updatedAt)}`);
  return `---\n${lines.join('\n')}\n---\n\n`;
}

function replaceOutsideCode(text, regex, replacer) {
  const src = String(text ?? '');
  const parts = src.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part;
      return part.replace(regex, (...args) => {
        const res = replacer(...args);
        return res === null || res === undefined ? args[0] : res;
      });
    })
    .join('');
}

function decodeTarget(raw) {
  let target = String(raw ?? '').trim().replace(/^<|>$/g, '');
  target = target.split('#')[0].split('?')[0];
  try {
    target = decodeURI(target);
  } catch {
    // keep raw target when escape sequence is malformed
  }
  return target;
}

function safeFromCodePoint(cp) {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '';
  return String.fromCodePoint(cp);
}

const NAMED_ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeEntities(text) {
  return String(text ?? '').replace(/&(#x[0-9a-f]+|#\d+|nbsp|amp|lt|gt|quot|apos);/gi, (full, ent) => {
    const low = ent.toLowerCase();
    if (low in NAMED_ENTITIES) return NAMED_ENTITIES[low];
    if (low.startsWith('#x')) return safeFromCodePoint(parseInt(low.slice(2), 16));
    if (low.startsWith('#')) return safeFromCodePoint(parseInt(low.slice(1), 10));
    return full;
  });
}

function isZipBuffer(buffer) {
  return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07);
}

function isTarBuffer(buffer) {
  if (buffer.length < 512) return false;
  const magic = buffer.subarray(257, 263).toString('ascii');
  if (magic === 'ustar\0' || magic === 'ustar ') return true;
  // Also accept valid TAR header checksum even if magic is empty (older tar).
  const checksumStr = buffer.subarray(148, 156).toString('ascii').replace(/\0.*$/, '').trim();
  if (!/^[0-7]+$/.test(checksumStr)) return false;
  const expected = parseInt(checksumStr, 8);
  let sum = 0;
  for (let i = 0; i < 512; i += 1) {
    sum += i >= 148 && i < 156 ? 32 : buffer[i];
  }
  return sum === expected && expected > 0;
}

function isEnexBuffer(buffer) {
  const head = buffer.subarray(0, Math.min(buffer.length, 4096)).toString('utf8');
  return /<en-export[\s>]/i.test(head);
}

/**
 * Pure-Node USTAR / PAX TAR reader with strict safety limits.
 */
export function readTarEntries(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 512) {
    throw new CloudError(400, 'invalid_archive', 'Invalid TAR/JEX archive');
  }
  if (buffer.length > MAX_ARCHIVE_BYTES) {
    throw new CloudError(413, 'archive_too_large', 'Archive exceeds the maximum allowed size');
  }
  const entries = [];
  let offset = 0;
  let totalBytes = 0;
  let paxPath = null;
  let gnuLongName = null;

  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    offset += 512;
    let allZero = true;
    for (let i = 0; i < 512; i += 1) {
      if (header[i] !== 0) { allZero = false; break; }
    }
    if (allZero) break;

    const sizeRaw = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
    const size = sizeRaw ? parseInt(sizeRaw, 8) : 0;
    if (!Number.isFinite(size) || size < 0 || size > MAX_FILE_ENTRY_BYTES) {
      throw new CloudError(400, 'entry_too_large', 'Archive entry exceeds the maximum allowed size');
    }
    if (offset + size > buffer.length) {
      throw new CloudError(400, 'invalid_archive', 'Truncated TAR archive entry');
    }
    const typeFlag = String.fromCharCode(header[156] || 0);
    const data = buffer.subarray(offset, offset + size);
    const padded = Math.ceil(size / 512) * 512;
    offset += padded;

    if (typeFlag === 'x') {
      // POSIX PAX extended header framed as `<byte_len> <keyword>=<value>\n`.
      let pos = 0;
      while (pos < data.length) {
        const sp = data.indexOf(0x20, pos);
        if (sp === -1) break;
        const lenStr = data.subarray(pos, sp).toString('ascii');
        const recLen = Number.parseInt(lenStr, 10);
        if (!Number.isFinite(recLen) || recLen <= sp - pos + 1 || pos + recLen > data.length) break;
        const rec = data.subarray(sp + 1, pos + recLen - (data[pos + recLen - 1] === 0x0a ? 1 : 0)).toString('utf8');
        if (rec.startsWith('path=')) paxPath = rec.slice(5);
        pos += recLen;
      }
      continue;
    }
    if (typeFlag === 'L') {
      gnuLongName = data.toString('utf8').replace(/\0+$/, '');
      continue;
    }
    if (typeFlag === 'g') continue;

    let name = paxPath || gnuLongName || '';
    paxPath = null;
    gnuLongName = null;
    if (!name) {
      const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
      const magic = header.subarray(257, 263).toString('ascii');
      const prefix = magic === 'ustar\0' ? header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '') : '';
      name = prefix ? `${prefix}/${rawName}` : rawName;
    }
    name = name.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
    if (typeFlag === '5' || name.endsWith('/')) continue;
    if (typeFlag !== '0' && typeFlag !== '\0') continue;

    const segs = name.split('/').filter(Boolean);
    if (segs.length === 0 || segs.some((s) => s === '..')) {
      throw new CloudError(400, 'invalid_archive', 'Unsafe path in TAR archive');
    }
    totalBytes += data.length;
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new CloudError(413, 'archive_too_large', 'Archive exceeds the maximum allowed size');
    }
    if (entries.length >= MAX_ENTRIES) {
      throw new CloudError(400, 'archive_too_many_entries', 'Archive contains too many entries');
    }
    entries.push({ name: segs.join('/'), data: Buffer.from(data) });
  }
  return entries;
}

function parseJoplinItem(text) {
  // Joplin raw `.md` files end with key: value metadata after a blank line.
  const normalized = String(text ?? '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const meta = {};
  let splitIdx = lines.length;
  const keyRe = /^([a-z_][a-z0-9_]*):\s*(.*)$/;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (line === '' && Object.keys(meta).length > 0) {
      splitIdx = i;
      break;
    }
    const m = keyRe.exec(line);
    if (!m) break;
    meta[m[1]] = m[2];
    splitIdx = i;
  }
  if (!meta.id || !meta.type_) return null;

  let bodyLines = lines.slice(0, splitIdx);
  // Trim trailing blank line before metadata.
  while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1] === '') bodyLines.pop();

  let title = '';
  if (meta.type_ === '1' || meta.type_ === '2' || meta.type_ === '4' || meta.type_ === '5') {
    if (bodyLines.length > 0) {
      title = bodyLines[0];
      bodyLines = bodyLines.slice(1);
      while (bodyLines.length > 0 && bodyLines[0] === '') bodyLines.shift();
    }
  }
  return {
    type: Number(meta.type_),
    id: String(meta.id).trim().toLowerCase(),
    parentId: String(meta.parent_id ?? '').trim().toLowerCase(),
    title: title.trim(),
    body: bodyLines.join('\n'),
    meta,
  };
}

function uniquePathInSet(candidate, usedSet) {
  let out = candidate;
  const ext = path.posix.extname(candidate);
  const dir = path.posix.dirname(candidate);
  const stem = path.posix.basename(candidate, ext);
  let i = 2;
  while (usedSet.has(out.toLowerCase())) {
    const name = `${stem} ${i}${ext}`;
    out = dir === '.' ? name : `${dir}/${name}`;
    i += 1;
  }
  usedSet.add(out.toLowerCase());
  return out;
}

/**
 * Parses a Joplin `.jex` archive (TAR) into normalized Cloud import items.
 */
export function parseJexArchive(buffer) {
  const rawEntries = readTarEntries(buffer);
  const folders = new Map();
  const notes = [];
  const resources = new Map();
  const tags = new Map();
  const noteTags = new Map(); // noteId -> Set<tagTitle>
  const resourceBlobs = new Map(); // resId -> Buffer
  const skipped = [];

  for (const entry of rawEntries) {
    const segs = entry.name.split('/');
    if (segs.length >= 2 && segs[segs.length - 2].toLowerCase() === 'resources') {
      const fileName = segs[segs.length - 1];
      const dot = fileName.indexOf('.');
      const resId = (dot === -1 ? fileName : fileName.slice(0, dot)).toLowerCase();
      resourceBlobs.set(resId, entry.data);
      continue;
    }
    if (!entry.name.toLowerCase().endsWith('.md')) {
      skipped.push(entry.name);
      continue;
    }
    const item = parseJoplinItem(entry.data.toString('utf8'));
    if (!item) {
      skipped.push(entry.name);
      continue;
    }
    if (item.type === 1) notes.push(item);
    else if (item.type === 2) folders.set(item.id, item);
    else if (item.type === 4) resources.set(item.id, item);
    else if (item.type === 5) tags.set(item.id, item.title);
    else if (item.type === 6) {
      const nId = String(item.meta.note_id || '').toLowerCase();
      const tId = String(item.meta.tag_id || '').toLowerCase();
      if (nId && tId) {
        if (!noteTags.has(nId)) noteTags.set(nId, new Set());
        noteTags.get(nId).add(tId);
      }
    }
    // type_ === 13 (revisions) and others are skipped cleanly.
  }

  const folderPathCache = new Map();
  function resolveFolderPath(folderId, stack = new Set()) {
    if (!folderId || !folders.has(folderId) || stack.has(folderId)) return '';
    if (folderPathCache.has(folderId)) return folderPathCache.get(folderId);
    const folder = folders.get(folderId);
    stack.add(folderId);
    const parent = resolveFolderPath(folder.parentId, stack);
    const seg = sanitizeSegment(folder.title, 'Notebook');
    const full = parent ? `${parent}/${seg}` : seg;
    folderPathCache.set(folderId, full);
    return full;
  }

  const usedNotePaths = new Set();
  const noteTargetById = new Map();
  const titleCounts = new Map();
  const preparedNotes = notes.map((note) => {
    const folder = resolveFolderPath(note.parentId);
    const title = note.title || 'Untitled';
    const fileName = `${sanitizeSegment(title, 'Untitled')}.md`;
    const candidate = folder ? `${folder}/${fileName}` : fileName;
    const finalPath = uniquePathInSet(candidate, usedNotePaths);
    const cleanTitle = title.replace(/[|\]]/g, ' ').trim() || 'Untitled';
    const key = cleanTitle.toLowerCase();
    titleCounts.set(key, (titleCounts.get(key) || 0) + 1);
    return { note, folder, title, cleanTitle, finalPath };
  });
  for (const p of preparedNotes) {
    const isUniqueTitle = (titleCounts.get(p.cleanTitle.toLowerCase()) || 0) === 1;
    const stemPath = p.finalPath.replace(/\.md$/i, '').replace(/[|\]]/g, ' ');
    noteTargetById.set(p.note.id, isUniqueTitle ? p.cleanTitle : stemPath);
  }

  const usedAttachmentPaths = new Set();
  const placedResByDir = new Map(); // `${resId}|${folder}` -> safeFileName
  const attachments = [];
  const unresolved = [];
  let relinkedCount = 0;

  function placeResource(resId, folder) {
    const key = `${resId}|${folder}`;
    if (placedResByDir.has(key)) return placedResByDir.get(key);
    const blob = resourceBlobs.get(resId);
    if (!blob) return null;
    const meta = resources.get(resId);
    const mime = String(meta?.meta?.mime || '').trim().toLowerCase();
    const rawExt = String(meta?.meta?.file_extension || '').trim().toLowerCase().replace(/^\./, '');
    const fallbackExt = rawExt ? `.${rawExt}` : (MIME_EXT_MAP[mime] || '');
    const rawName = meta?.title || `${resId}${fallbackExt}`;
    const safeName = sanitizeFileName(rawName, fallbackExt);
    const withExt = path.posix.extname(safeName) ? safeName : `${safeName}${fallbackExt}`;
    const attCandidate = folder ? `${folder}/_attachments/${withExt}` : `_attachments/${withExt}`;
    const attPath = uniquePathInSet(attCandidate, usedAttachmentPaths);
    const storedName = path.posix.basename(attPath);
    attachments.push({ path: attPath, data: blob });
    placedResByDir.set(key, storedName);
    return storedName;
  }

  const outNotes = [];
  let totalBytes = 0;
  for (const { note, folder, title, finalPath } of preparedNotes) {
    const noteTagIds = noteTags.get(note.id) || new Set();
    const tagNames = [...noteTagIds].map((id) => tags.get(id)).filter(Boolean);
    const isTodo = String(note.meta.is_todo || '0') === '1';
    const todoCompleted = Number(note.meta.todo_completed || 0) > 0;
    const due = isTodo ? formatIsoToDue(note.meta.todo_due) : '';
    const lat = Number(note.meta.latitude || 0);
    const lon = Number(note.meta.longitude || 0);
    const hasGeo = (Number.isFinite(lat) && lat !== 0) || (Number.isFinite(lon) && lon !== 0);

    let body = note.body;
    body = replaceOutsideCode(body, MARKDOWN_REF_RE, (whole, bang, label, rawTarget, titleAttr) => {
      const m = /^<?:\/([0-9a-f]{16,})(#[^>]*)?>?$/i.exec(rawTarget.trim());
      if (!m) return null;
      const targetId = m[1].toLowerCase();
      const anchor = m[2] || '';
      if (resourceBlobs.has(targetId)) {
        const storedName = placeResource(targetId, folder);
        if (!storedName) return null;
        relinkedCount += 1;
        return `${bang}[${label}](${encodeMarkdownAttPath(storedName)}${anchor}${titleAttr || ''})`;
      }
      if (noteTargetById.has(targetId)) {
        const targetRef = `${noteTargetById.get(targetId)}${anchor}`;
        relinkedCount += 1;
        return label && label !== targetRef ? `[[${targetRef}|${label}]]` : `[[${targetRef}]]`;
      }
      unresolved.push(`${path.posix.basename(finalPath)}: :/${targetId}`);
      return null;
    });
    body = replaceOutsideCode(body, HTML_IMG_RE, (whole, prefix, quote, rawTarget) => {
      const m = /^:\/([0-9a-f]{16,})$/i.exec(rawTarget.trim());
      if (!m) return null;
      const targetId = m[1].toLowerCase();
      const storedName = placeResource(targetId, folder);
      if (!storedName) {
        unresolved.push(`${path.posix.basename(finalPath)}: :/${targetId}`);
        return null;
      }
      relinkedCount += 1;
      return `${prefix}${quote}${encodeMarkdownAttPath(storedName)}${quote}`;
    });

    const frontmatter = buildFrontmatterBlock({
      title,
      category: folder,
      tags: tagNames,
      due,
      todo: isTodo,
      todoCompleted: isTodo && todoCompleted,
      sourceUrl: note.meta.source_url || '',
      author: note.meta.author || '',
      latitude: hasGeo ? lat : null,
      longitude: hasGeo ? lon : null,
      createdAt: note.meta.user_created_time || note.meta.created_time || '',
      updatedAt: note.meta.user_updated_time || note.meta.updated_time || '',
    });
    const fullContent = `${frontmatter}${body}\n`;
    const data = Buffer.from(fullContent, 'utf8');
    totalBytes += data.length;
    outNotes.push({ path: finalPath, data });
  }
  for (const att of attachments) totalBytes += att.data.length;

  return {
    format: 'joplin-jex',
    manifest: { formatVersion: 1, direction: 'joplin-jex' },
    notes: outNotes,
    attachments,
    folders: {},
    templates: null,
    savedSearches: null,
    relinkedCount,
    unresolved,
    skipped,
    totalBytes,
  };
}

function enmlDateToIso(raw) {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/i.exec(String(raw ?? '').trim());
  if (!m) return '';
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
}

function extractXmlCdataOrText(raw) {
  const s = String(raw ?? '');
  const parts = [];
  let hasCdata = false;
  let pos = 0;
  while (pos < s.length) {
    const start = s.indexOf('<![CDATA[', pos);
    if (start === -1) break;
    const end = s.indexOf(']]>', start + 9);
    if (end === -1) break;
    hasCdata = true;
    parts.push(s.slice(start + 9, end));
    pos = end + 3;
  }
  if (hasCdata) return parts.join('');
  return decodeEntities(s);
}

function scanEnexNoteBlocks(xml) {
  const blocks = [];
  let pos = 0;
  while (pos < xml.length) {
    const open = xml.indexOf('<note', pos);
    if (open === -1) break;
    const nextCh = xml[open + 5];
    if (nextCh !== '>' && nextCh !== ' ' && nextCh !== '\t' && nextCh !== '\r' && nextCh !== '\n') {
      pos = open + 5;
      continue;
    }
    const openEnd = xml.indexOf('>', open + 5);
    if (openEnd === -1) break;
    let scan = openEnd + 1;
    let closeIdx = -1;
    while (scan < xml.length) {
      const cdStart = xml.indexOf('<![CDATA[', scan);
      const endTag = xml.indexOf('</note>', scan);
      if (endTag === -1) break;
      if (cdStart !== -1 && cdStart < endTag) {
        const cdEnd = xml.indexOf(']]>', cdStart + 9);
        if (cdEnd === -1) break;
        scan = cdEnd + 3;
        continue;
      }
      closeIdx = endTag;
      break;
    }
    if (closeIdx === -1) break;
    blocks.push(xml.slice(openEnd + 1, closeIdx));
    pos = closeIdx + 7;
  }
  return blocks;
}

function convertEnmlToMarkdown(enml, resolveMedia) {
  let html = extractXmlCdataOrText(enml);
  const bodyMatch = /<en-note[^>]*>([\s\S]*?)<\/en-note>/i.exec(html);
  if (bodyMatch) html = bodyMatch[1];

  // Replace Evernote checkboxes and media elements before generic tag stripping.
  html = html.replace(/<en-todo\b[^>]*?checked\s*=\s*(["'])true\1[^>]*\/?>/gi, '- [x] ');
  html = html.replace(/<en-todo\b[^>]*\/?>/gi, '- [ ] ');
  html = html.replace(/<en-media\b([^>]*)\/?>/gi, (_, attrs) => {
    const hash = /\bhash\s*=\s*(["'])([0-9a-f]+)\1/i.exec(attrs)?.[2]?.toLowerCase() || '';
    const type = /\btype\s*=\s*(["'])((?:(?!\1).)+)\1/i.exec(attrs)?.[2] || '';
    return resolveMedia(hash, type);
  });

  // Preserve pre/code blocks.
  const codeBlocks = [];
  html = html.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, inner) => {
    const code = decodeEntities(inner.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''));
    const token = `\u0000CODE${codeBlocks.length}\u0000`;
    codeBlocks.push(`\n\`\`\`\n${code}\n\`\`\`\n`);
    return token;
  });

  html = html.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, inner) => `\n\n${'#'.repeat(Number(level))} ${inner.trim()}\n\n`);
  html = html.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => `\n> ${inner.trim().replace(/\n/g, '\n> ')}\n`);
  html = html.replace(/<strong\b[^>]*>([\s\S]*?)<\/strong>|<b\b[^>]*>([\s\S]*?)<\/b>/gi, (_, a, b) => `**${a ?? b}**`);
  html = html.replace(/<em\b[^>]*>([\s\S]*?)<\/em>|<i\b[^>]*>([\s\S]*?)<\/i>/gi, (_, a, b) => `*${a ?? b}*`);
  html = html.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => `\`${decodeEntities(inner.replace(/<[^>]+>/g, ''))}\``);
  html = html.replace(/<a\b[^>]*?href\s*=\s*(["'])((?:(?!\1).)+)\1[^>]*>([\s\S]*?)<\/a>/gi, (_, _q, href, label) => {
    const cleanHref = decodeEntities(href).trim();
    const cleanLabel = label.replace(/<[^>]+>/g, '').trim() || cleanHref;
    return /^(https?:|mailto:)/i.test(cleanHref) ? `[${cleanLabel}](${cleanHref})` : cleanLabel;
  });
  html = html.replace(/<hr\s*\/?>/gi, '\n\n---\n\n');
  html = html.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => {
    const trimmed = inner.replace(/<[^>]+>/g, '').trim();
    return /^-\s\[[ x]\]/.test(trimmed) ? `\n${trimmed}` : `\n- ${trimmed}`;
  });
  html = html.replace(/<\/(?:ul|ol)>/gi, '\n\n');
  html = html.replace(/<br\s*\/?>/gi, '\n');
  html = html.replace(/<\/(?:p|div|tr)>/gi, '\n');
  html = html.replace(/<\/(?:td|th)>/gi, ' | ');
  html = html.replace(/<[^>]+>/g, '');
  html = decodeEntities(html);
  html = html.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeBlocks[Number(idx)] || '');
  return html.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function xmlTagText(xml, tag) {
  const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(xml);
  return m ? decodeEntities(m[1]).trim() : '';
}

function xmlTagTexts(xml, tag) {
  const out = [];
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'gi');
  for (const m of xml.matchAll(re)) out.push(decodeEntities(m[1]).trim());
  return out;
}

/**
 * Parses an Evernote `.enex` XML export into normalized Cloud import items.
 */
export function parseEnexArchive(buffer) {
  const xml = buffer.toString('utf8');
  if (!/<en-export[\s>]/i.test(xml)) {
    throw new CloudError(400, 'invalid_archive', 'Invalid Evernote ENEX file');
  }
  const noteBlocks = scanEnexNoteBlocks(xml);
  if (noteBlocks.length > MAX_ENTRIES) {
    throw new CloudError(400, 'archive_too_many_entries', 'Archive contains too many entries');
  }
  const usedNotePaths = new Set();
  const usedAttachmentPaths = new Set();
  const notes = [];
  const attachments = [];
  const unresolved = [];
  let relinkedCount = 0;
  let totalBytes = 0;
  let entryCount = 0;

  for (const block of noteBlocks) {
    entryCount += 1;
    if (entryCount > MAX_ENTRIES) {
      throw new CloudError(400, 'archive_too_many_entries', 'Archive contains too many entries');
    }
    const contentRaw = /<content\b[^>]*>([\s\S]*?)<\/content>/i.exec(block)?.[1] || '';
    const metaBlock = block
      .replace(/<content\b[^>]*>[\s\S]*?<\/content>/gi, '')
      .replace(/<resource\b[^>]*>[\s\S]*?<\/resource>/gi, '');
    const title = xmlTagText(metaBlock, 'title') || 'Untitled';
    const created = enmlDateToIso(xmlTagText(metaBlock, 'created'));
    const updated = enmlDateToIso(xmlTagText(metaBlock, 'updated'));
    const tags = xmlTagTexts(metaBlock, 'tag').filter(Boolean);
    const sourceUrl = xmlTagText(metaBlock, 'source-url');
    const author = xmlTagText(metaBlock, 'author');

    const notePath = uniquePathInSet(`${sanitizeSegment(title, 'Untitled')}.md`, usedNotePaths);
    const resByHash = new Map();
    for (const rMatch of block.matchAll(/<resource\b[^>]*>([\s\S]*?)<\/resource>/gi)) {
      entryCount += 1;
      if (entryCount > MAX_ENTRIES) {
        throw new CloudError(400, 'archive_too_many_entries', 'Archive contains too many entries');
      }
      const rXml = rMatch[1];
      const dataB64 = /<data\b[^>]*>([\s\S]*?)<\/data>/i.exec(rXml)?.[1]?.replace(/\s+/g, '') || '';
      if (!dataB64) continue;
      const blob = Buffer.from(dataB64, 'base64');
      if (blob.length > MAX_FILE_ENTRY_BYTES) {
        throw new CloudError(400, 'entry_too_large', 'Archive entry exceeds the maximum allowed size');
      }
      const mime = xmlTagText(rXml, 'mime').toLowerCase();
      const fileName = xmlTagText(rXml, 'file-name');
      const ext = MIME_EXT_MAP[mime] || '';
      const safeName = sanitizeFileName(fileName || `resource${ext}`, ext);
      const finalAttPath = uniquePathInSet(`_attachments/${safeName}`, usedAttachmentPaths);
      const storedName = path.posix.basename(finalAttPath);
      attachments.push({ path: finalAttPath, data: blob });
      totalBytes += blob.length;
      if (totalBytes > MAX_TOTAL_BYTES) {
        throw new CloudError(413, 'archive_too_large', 'Archive exceeds the maximum allowed size');
      }
      const md5 = cryptoMd5Hex(blob);
      resByHash.set(md5, { storedName, mime });
    }

    const body = convertEnmlToMarkdown(contentRaw, (hash, mime) => {
      const found = resByHash.get(hash);
      if (!found) {
        if (hash) unresolved.push(`${path.posix.basename(notePath)}: en-media:${hash}`);
        return '';
      }
      relinkedCount += 1;
      const encoded = encodeMarkdownAttPath(found.storedName);
      return (found.mime || mime).startsWith('image/')
        ? `\n\n![${found.storedName}](${encoded})\n\n`
        : `\n\n[${found.storedName}](${encoded})\n\n`;
    });

    const frontmatter = buildFrontmatterBlock({
      title,
      tags,
      sourceUrl,
      author,
      createdAt: created,
      updatedAt: updated,
    });
    const data = Buffer.from(`${frontmatter}${body}\n`, 'utf8');
    if (data.length > MAX_FILE_ENTRY_BYTES) {
      throw new CloudError(400, 'entry_too_large', 'Archive entry exceeds the maximum allowed size');
    }
    totalBytes += data.length;
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new CloudError(413, 'archive_too_large', 'Archive exceeds the maximum allowed size');
    }
    notes.push({ path: notePath, data });
  }

  return {
    format: 'evernote-enex',
    manifest: { formatVersion: 1, direction: 'evernote-enex' },
    notes,
    attachments,
    folders: {},
    templates: null,
    savedSearches: null,
    relinkedCount,
    unresolved,
    skipped: [],
    totalBytes,
  };
}

function cryptoMd5Hex(buf) {
  return createHash('md5').update(buf).digest('hex');
}

function normalizeZipPath(rawName) {
  const cleaned = String(rawName ?? '')
    .replace(/\\/g, '/')
    .replace(/^[a-zA-Z]:(?=\/)/, '')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^notes\/?/, '');
  const segs = cleaned.split('/').filter(Boolean);
  if (segs.length === 0) return '';
  if (segs.some((s) => s === '.' || s === '..' || s.startsWith('.') || SKIPPED_SEGMENTS.has(s))) return '';
  if (SKIPPED_FILES.has(segs[segs.length - 1])) return '';
  return segs.join('/');
}

/**
 * Parses a manifest-less Markdown ZIP (Joplin Markdown+FM with `_resources/`,
 * Obsidian `![[file]]`, Notion percent-encoded folders, or plain Markdown).
 * Handles ANY attachment extension (not only images/PDF).
 */
export function parseExternalZipArchive(entries) {
  const noteEntries = [];
  const fileEntries = [];
  const skipped = [];

  for (const entry of entries) {
    const baseMeta = entry.name.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
    if (META_FILES.has(baseMeta)) continue;
    const clean = normalizeZipPath(entry.name);
    if (!clean) {
      skipped.push(entry.name);
      continue;
    }
    const lower = clean.toLowerCase();
    const inAttDir = lower.startsWith('_attachments/') || lower.includes('/_attachments/')
      || lower.startsWith('_resources/') || lower.includes('/_resources/');
    const ext = path.posix.extname(clean).toLowerCase();
    if (!inAttDir && (ext === '.md' || ext === '.markdown' || ext === '.txt')) {
      const normalized = ext === '.md' ? clean : `${clean.slice(0, clean.length - ext.length)}.md`;
      noteEntries.push({ origPath: clean, path: normalized, data: entry.data });
    } else {
      fileEntries.push({ origPath: clean, data: entry.data });
    }
  }

  const byPath = new Map();
  const byBase = new Map();
  const byId = new Map();
  for (const f of fileEntries) {
    byPath.set(f.origPath.toLowerCase(), f);
    const base = path.posix.basename(f.origPath).toLowerCase();
    byBase.set(base, [...(byBase.get(base) || []), f]);
    const stem = path.posix.basename(base, path.posix.extname(base));
    if (stem) byId.set(stem, f);
  }

  function resolveFile(rawTarget, noteDir) {
    if (/^(https?:|data:|mailto:|#|\/\/)/i.test(String(rawTarget).trim())) return null;
    const target = decodeTarget(rawTarget);
    if (!target) return null;
    const joplin = /^:\/([0-9a-f]{16,})$/i.exec(target);
    if (joplin) return byId.get(joplin[1].toLowerCase()) || null;
    const joined = noteDir ? path.posix.normalize(`${noteDir}/${target}`) : path.posix.normalize(target);
    if (byPath.has(joined.toLowerCase())) return byPath.get(joined.toLowerCase());
    if (byPath.has(target.toLowerCase())) return byPath.get(target.toLowerCase());
    const candidates = byBase.get(path.posix.basename(target).toLowerCase()) || [];
    if (candidates.length === 0) return null;
    return candidates[0];
  }

  const usedAttPaths = new Set();
  const placedMap = new Map(); // `${file.origPath}|${noteDir}` -> storedName
  const referencedFiles = new Set();
  const attachments = [];
  const unresolved = [];
  let relinkedCount = 0;
  let totalBytes = 0;

  function placeFile(file, noteDir) {
    const key = `${file.origPath}|${noteDir}`;
    if (placedMap.has(key)) return placedMap.get(key);
    const rawName = path.posix.basename(file.origPath);
    const safeName = sanitizeFileName(rawName);
    const candidate = noteDir ? `${noteDir}/_attachments/${safeName}` : `_attachments/${safeName}`;
    const finalAttPath = uniquePathInSet(candidate, usedAttPaths);
    const storedName = path.posix.basename(finalAttPath);
    attachments.push({ path: finalAttPath, data: file.data });
    totalBytes += file.data.length;
    placedMap.set(key, storedName);
    referencedFiles.add(file.origPath);
    return storedName;
  }

  const outNotes = [];
  for (const n of noteEntries) {
    const noteDir = path.posix.dirname(n.origPath) === '.' ? '' : path.posix.dirname(n.origPath);
    let text = n.data.toString('utf8');

    text = replaceOutsideCode(text, MARKDOWN_REF_RE, (whole, bang, label, rawTarget, titleAttr) => {
      const file = resolveFile(rawTarget, noteDir);
      if (!file) {
        if (/^:\//.test(rawTarget.trim()) || (bang && !/^(https?:|data:|mailto:|#|\/\/)/i.test(rawTarget.trim()))) {
          unresolved.push(`${path.posix.basename(n.path)}: ${decodeTarget(rawTarget)}`);
        }
        return null;
      }
      const storedName = placeFile(file, noteDir);
      relinkedCount += 1;
      return `${bang}[${label}](${encodeMarkdownAttPath(storedName)}${titleAttr || ''})`;
    });
    text = replaceOutsideCode(text, EMBED_REF_RE, (whole, target, alias) => {
      const file = resolveFile(target, noteDir);
      if (!file) return null;
      const storedName = placeFile(file, noteDir);
      relinkedCount += 1;
      const isImg = /\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i.test(storedName);
      const encoded = encodeMarkdownAttPath(storedName);
      return isImg
        ? `![${alias || storedName}](${encoded})`
        : `[${alias || storedName}](${encoded})`;
    });
    text = replaceOutsideCode(text, HTML_IMG_RE, (whole, prefix, quote, rawTarget) => {
      const file = resolveFile(rawTarget, noteDir);
      if (!file) return null;
      const storedName = placeFile(file, noteDir);
      relinkedCount += 1;
      return `${prefix}${quote}${encodeMarkdownAttPath(storedName)}${quote}`;
    });

    const data = Buffer.from(text, 'utf8');
    totalBytes += data.length;
    outNotes.push({ path: n.path, data });
  }

  // Keep unreferenced files that were already inside `_attachments/`.
  for (const f of fileEntries) {
    if (referencedFiles.has(f.origPath)) continue;
    if (f.origPath.includes('/_attachments/') || f.origPath.startsWith('_attachments/')) {
      const finalAttPath = uniquePathInSet(f.origPath, usedAttPaths);
      attachments.push({ path: finalAttPath, data: f.data });
      totalBytes += f.data.length;
    }
  }

  return {
    format: 'markdown-zip',
    manifest: { formatVersion: 1, direction: 'markdown-zip' },
    notes: outNotes,
    attachments,
    folders: {},
    templates: null,
    savedSearches: null,
    relinkedCount,
    unresolved,
    skipped,
    totalBytes,
  };
}

/**
 * Auto-detects the import format and parses it into a uniform package:
 *   - 'monos-transfer' (ZIP with `monos-transfer.json`)
 *   - 'markdown-zip' (ZIP without manifest)
 *   - 'joplin-jex' (TAR archive)
 *   - 'evernote-enex' (Evernote XML export)
 */
export function detectAndParseImportArchive(buffer, filename = '') {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new CloudError(400, 'invalid_archive', 'Archive must be a non-empty ZIP, JEX, or ENEX file');
  }
  if (buffer.length > MAX_ARCHIVE_BYTES) {
    throw new CloudError(413, 'archive_too_large', 'Archive exceeds the maximum allowed size');
  }
  const lowerName = String(filename || '').toLowerCase();

  if (isZipBuffer(buffer)) {
    const entries = readZipEntries(buffer);
    const stripLeadingDotSlash = (n) => String(n || '').replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
    const manifestEntry = entries.find((e) => stripLeadingDotSlash(e.name) === TRANSFER_MANIFEST_FILE);
    if (manifestEntry) {
      let manifest;
      try {
        manifest = JSON.parse(manifestEntry.data.toString('utf8'));
      } catch {
        throw new CloudError(400, 'invalid_manifest', 'Transfer manifest is not valid JSON');
      }
      if (manifest?.formatVersion !== 1) {
        throw new CloudError(400, 'unsupported_manifest_version', 'Unsupported transfer manifest format version');
      }
      const notes = [];
      const attachments = [];
      const skipped = [];
      let folders = {};
      let templates = null;
      let savedSearches = null;
      let totalBytes = 0;
      for (const entry of entries) {
        const entryBase = stripLeadingDotSlash(entry.name);
        if (entryBase === TRANSFER_MANIFEST_FILE) continue;
        if (entryBase === 'monos-folders.json') {
          try { folders = JSON.parse(entry.data.toString('utf8')) || {}; } catch { /* ignore */ }
          continue;
        }
        if (entryBase === 'monos-templates.json') {
          try { templates = JSON.parse(entry.data.toString('utf8')); } catch { /* ignore */ }
          continue;
        }
        if (entryBase === 'monos-saved-searches.json') {
          try { savedSearches = JSON.parse(entry.data.toString('utf8')); } catch { /* ignore */ }
          continue;
        }
        totalBytes += entry.data.length;
        const clean = entryBase.replace(/^notes\/?/, '');
        if (clean.split('/').some((seg) => seg.startsWith('.') || seg === '..' || seg === '__MACOSX')) {
          skipped.push(entry.name);
          continue;
        }
        if (clean.includes('/_attachments/') || clean.startsWith('_attachments/')) {
          attachments.push({ path: clean, data: entry.data });
        } else if (clean.toLowerCase().endsWith('.md')) {
          notes.push({ path: clean.replace(/\.MD$/i, '.md'), data: entry.data });
        } else {
          skipped.push(entry.name);
        }
      }
      return {
        format: 'monos-transfer',
        manifest,
        notes,
        attachments,
        folders,
        templates,
        savedSearches,
        relinkedCount: 0,
        unresolved: [],
        skipped,
        totalBytes,
      };
    }
    return parseExternalZipArchive(entries);
  }

  if (lowerName.endsWith('.jex') || lowerName.endsWith('.tar') || isTarBuffer(buffer)) {
    return parseJexArchive(buffer);
  }

  if (lowerName.endsWith('.enex') || isEnexBuffer(buffer)) {
    return parseEnexArchive(buffer);
  }

  throw new CloudError(400, 'invalid_archive', 'Unsupported archive format. Use .zip, .jex (Joplin), or .enex (Evernote).');
}
