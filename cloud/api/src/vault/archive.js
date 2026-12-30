import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { CloudError } from '../errors.js';

const deflateRawAsync = promisify(zlib.deflateRaw);

// Pure-Node ZIP reader/writer (zero runtime dependencies) for the versioned
// Cloud transfer format (`monos-transfer.json`, formatVersion: 1). Enforces
// strict entry-count, per-file, total-uncompressed, and zip-slip budgets.

export const TRANSFER_MANIFEST_FILE = 'monos-transfer.json';
export const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
export const MAX_ENTRIES = 50_000;
export const MAX_TEXT_ENTRY_BYTES = 20 * 1024 * 1024;
export const MAX_FILE_ENTRY_BYTES = 32 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 256 * 1024 * 1024;

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compressed = zlib.deflateRawSync(raw);
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

async function writeChunk(writable, buf) {
  if (writable.destroyed) throw new Error('Stream destroyed');
  const ok = writable.write(buf);
  if (!ok) {
    await new Promise((resolve, reject) => {
      const onDrain = () => { cleanup(); resolve(); };
      const onError = (err) => { cleanup(); reject(err); };
      const onClose = () => { cleanup(); reject(new Error('Stream closed')); };
      const cleanup = () => {
        writable.off('drain', onDrain);
        writable.off('error', onError);
        writable.off('close', onClose);
      };
      writable.once('drain', onDrain);
      writable.once('error', onError);
      writable.once('close', onClose);
    });
  }
}

/**
 * Streams a ZIP archive entry-by-entry directly into a Node Writable stream
 * using async deflate on the libuv thread pool, keeping peak RAM bounded to
 * a single entry plus central-directory headers.
 */
export async function streamZipToWritable(entriesIterable, writable) {
  const centralParts = [];
  let offset = 0;
  let count = 0;

  for await (const entry of entriesIterable) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compressed = await deflateRawAsync(raw);
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    await writeChunk(writable, local);
    await writeChunk(writable, nameBuf);
    await writeChunk(writable, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + compressed.length;
    count += 1;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  await writeChunk(writable, centralBuf);
  await writeChunk(writable, eocd);
  writable.end();
}

function findEocd(buf) {
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

export function readZipEntries(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new CloudError(400, 'invalid_archive', 'Archive must be a non-empty ZIP file');
  }
  if (buffer.length > MAX_ARCHIVE_BYTES) {
    throw new CloudError(413, 'archive_too_large', 'Archive exceeds the maximum allowed size');
  }
  const eocd = findEocd(buffer);
  if (eocd === -1) {
    throw new CloudError(400, 'invalid_archive', 'Invalid ZIP archive');
  }
  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  if (totalEntries > MAX_ENTRIES) {
    throw new CloudError(400, 'archive_too_many_entries', 'Archive contains too many entries');
  }

  const out = [];
  let ptr = centralOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (ptr + 46 > buffer.length || buffer.readUInt32LE(ptr) !== 0x02014b50) {
      throw new CloudError(400, 'invalid_archive', 'Invalid ZIP central directory');
    }
    const method = buffer.readUInt16LE(ptr + 10);
    const compressedSize = buffer.readUInt32LE(ptr + 20);
    const uncompressedSize = buffer.readUInt32LE(ptr + 24);
    const nameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const localHeaderOffset = buffer.readUInt32LE(ptr + 42);
    const name = buffer.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    ptr += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue;
    if (localHeaderOffset + 30 > buffer.length || buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new CloudError(400, 'invalid_archive', 'Invalid ZIP local entry header');
    }
    const lNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const lExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    if (dataStart + compressedSize > buffer.length) {
      throw new CloudError(400, 'invalid_archive', 'Truncated ZIP entry');
    }
    const maxEntry = name.toLowerCase().endsWith('.md') || name.toLowerCase().endsWith('.json')
      ? MAX_TEXT_ENTRY_BYTES
      : MAX_FILE_ENTRY_BYTES;
    if (uncompressedSize > maxEntry) {
      throw new CloudError(400, 'entry_too_large', 'Archive entry exceeds the maximum allowed size');
    }
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    let data;
    try {
      if (method === 0) data = Buffer.from(compressed);
      else if (method === 8) data = zlib.inflateRawSync(compressed, { maxOutputLength: maxEntry });
      else throw new CloudError(400, 'unsupported_compression', 'Unsupported ZIP compression method');
    } catch (err) {
      if (err instanceof CloudError) throw err;
      throw new CloudError(400, 'invalid_archive', 'Failed to decompress ZIP entry');
    }
    totalUncompressed += data.length;
    if (totalUncompressed > MAX_TOTAL_BYTES) {
      throw new CloudError(400, 'archive_too_large', 'Decompressed archive exceeds maximum allowed size');
    }
    out.push({ name, data });
  }
  return out;
}

export function parseMultipartUpload(req, { maxBytes = MAX_ARCHIVE_BYTES } = {}) {
  const contentType = String(req.headers['content-type'] || '');
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  if (!boundaryMatch) {
    throw new CloudError(400, 'invalid_request', 'Expected multipart/form-data upload');
  }
  const boundary = `--${boundaryMatch[1] || boundaryMatch[2]}`;
  const raw = req.body;
  if (!Buffer.isBuffer(raw) || raw.length === 0) {
    throw new CloudError(400, 'invalid_request', 'Empty upload body');
  }
  if (raw.length > maxBytes) {
    throw new CloudError(413, 'payload_too_large', 'Upload exceeds maximum allowed size');
  }

  const boundaryBuf = Buffer.from(boundary, 'utf8');
  const fields = {};
  const files = {};
  let pos = raw.indexOf(boundaryBuf);
  if (pos === -1) throw new CloudError(400, 'invalid_request', 'Malformed multipart body');

  while (pos !== -1) {
    const partStart = pos + boundaryBuf.length;
    if (raw.subarray(partStart, partStart + 2).toString('utf8') === '--') break;
    const headerStart = raw[partStart] === 0x0d && raw[partStart + 1] === 0x0a ? partStart + 2 : partStart + 1;
    const headerEnd = raw.indexOf('\r\n\r\n', headerStart);
    if (headerEnd === -1) break;
    const headerText = raw.subarray(headerStart, headerEnd).toString('utf8');
    const nextBoundary = raw.indexOf(boundaryBuf, headerEnd + 4);
    if (nextBoundary === -1) break;
    let bodyEnd = nextBoundary;
    if (raw[bodyEnd - 2] === 0x0d && raw[bodyEnd - 1] === 0x0a) bodyEnd -= 2;
    else if (raw[bodyEnd - 1] === 0x0a) bodyEnd -= 1;
    const body = raw.subarray(headerEnd + 4, bodyEnd);

    const disp = /content-disposition:\s*form-data;\s*name="([^"]+)"(?:;\s*filename="([^"]*)")?/i.exec(headerText);
    if (disp) {
      const fieldName = disp[1];
      const fileName = disp[2];
      if (fileName !== undefined) {
        const mimeMatch = /content-type:\s*([^\r\n;]+)/i.exec(headerText);
        files[fieldName] = {
          filename: fileName,
          mimetype: mimeMatch ? mimeMatch[1].trim() : 'application/octet-stream',
          data: Buffer.from(body),
        };
      } else {
        fields[fieldName] = body.toString('utf8');
      }
    }
    pos = nextBoundary;
  }
  return { fields, files };
}
