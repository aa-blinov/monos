import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { CloudError } from '../errors.js';
import { parseMultipartUpload } from './archive.js';

const MAX_HEADER_BYTES = 64 * 1024;
const MAX_FIELD_BYTES = 64 * 1024;
const CRLF_CRLF = Buffer.from('\r\n\r\n');
const LF_LF = Buffer.from('\n\n');

function unlinkQuiet(filePath) {
  if (!filePath) return;
  try { fs.unlinkSync(filePath); } catch { /* ignore */ }
}

function makeCleanup(tempPath) {
  let cleaned = false;
  return async () => {
    if (cleaned) return;
    cleaned = true;
    unlinkQuiet(tempPath);
  };
}

function payloadTooLarge() {
  return new CloudError(413, 'payload_too_large', 'Attachment exceeds maximum allowed size');
}

function writeBufferChunk(stream, chunk) {
  return new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    stream.once('error', onError);
    if (stream.write(chunk)) {
      stream.off('error', onError);
      resolve();
    } else {
      stream.once('drain', () => {
        stream.off('error', onError);
        resolve();
      });
    }
  });
}

function destroyWriteStream(stream) {
  if (!stream) return Promise.resolve();
  stream.on('error', () => {});
  return new Promise((resolve) => {
    if (stream.closed || stream.destroyed) {
      resolve();
      return;
    }
    stream.once('close', resolve);
    stream.destroy();
  });
}

function parsePartHeader(headerText) {
  const disp = /content-disposition:\s*form-data;\s*name="([^"]+)"(?:;\s*filename="([^"]*)")?/i.exec(headerText);
  if (!disp) return null;
  return {
    fieldName: disp[1],
    fileName: disp[2],
  };
}

function findHeaderEnd(buf) {
  const crlf = buf.indexOf(CRLF_CRLF);
  const lf = buf.indexOf(LF_LF);
  if (crlf !== -1 && (lf === -1 || crlf < lf)) return { idx: crlf, sepLen: 4 };
  if (lf !== -1) return { idx: lf, sepLen: 2 };
  return null;
}

async function handleBufferedUpload(req, { maxBytes, tempPath }) {
  const contentType = String(req.headers['content-type'] || '');
  let fileName;
  let data;
  if (contentType.includes('multipart/form-data')) {
    const { fields, files } = parseMultipartUpload(req, { maxBytes });
    const file = files.file;
    if (!file) throw new CloudError(400, 'invalid_request', 'File is required');
    fileName = fields.name || file.filename;
    data = file.data;
  } else {
    if (req.body.length > maxBytes) throw payloadTooLarge();
    fileName = typeof req.query?.name === 'string' ? req.query.name : 'attachment.bin';
    data = req.body;
  }
  if (!Buffer.isBuffer(data) || data.length === 0) {
    throw new CloudError(400, 'invalid_request', 'Attachment file is required');
  }
  if (data.length > maxBytes) throw payloadTooLarge();
  const sha256 = createHash('sha256').update(data).digest('hex');
  fs.writeFileSync(tempPath, data);
  return { name: fileName, tempPath, size: data.length, sha256, cleanup: makeCleanup(tempPath) };
}

function closeWriteStream(stream) {
  return new Promise((resolve, reject) => {
    stream.once('error', reject);
    stream.once('finish', resolve);
    stream.end();
  });
}

async function streamRawUpload(req, { maxBytes, tempPath }) {
  const fileName = typeof req.query?.name === 'string' ? req.query.name : 'attachment.bin';
  const hash = createHash('sha256');
  const ws = fs.createWriteStream(tempPath);
  ws.on('error', () => {});
  let size = 0;

  try {
    for await (const rawChunk of req) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      size += chunk.length;
      if (size > maxBytes) {
        await destroyWriteStream(ws);
        unlinkQuiet(tempPath);
        throw payloadTooLarge();
      }
      hash.update(chunk);
      await writeBufferChunk(ws, chunk);
    }
    await closeWriteStream(ws);
  } catch (err) {
    await destroyWriteStream(ws);
    unlinkQuiet(tempPath);
    if (err instanceof CloudError) throw err;
    throw new CloudError(400, 'invalid_request', 'Upload stream failed');
  }

  if (size === 0) {
    unlinkQuiet(tempPath);
    throw new CloudError(400, 'invalid_request', 'Attachment file is required');
  }

  return {
    name: fileName,
    tempPath,
    size,
    sha256: hash.digest('hex'),
    cleanup: makeCleanup(tempPath),
  };
}

function findBoundaryMatch(buf, boundaryBuf, fromIndex = 0) {
  const idx = buf.indexOf(boundaryBuf, fromIndex);
  if (idx === -1) return null;
  let bodyEnd = idx;
  if (idx >= 2 && buf[idx - 2] === 0x0d && buf[idx - 1] === 0x0a) bodyEnd = idx - 2;
  else if (idx >= 1 && buf[idx - 1] === 0x0a) bodyEnd = idx - 1;
  return { bodyEnd, afterBoundary: idx + boundaryBuf.length };
}

async function streamMultipartUpload(req, { maxBytes, tempPath }) {
  const contentType = String(req.headers['content-type'] || '');
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  if (!boundaryMatch) {
    throw new CloudError(400, 'invalid_request', 'Expected multipart/form-data upload');
  }
  const boundaryBuf = Buffer.from(`--${boundaryMatch[1] || boundaryMatch[2]}`, 'utf8');
  const keepTail = boundaryBuf.length + 4;

  const fields = {};
  let capturedFileName = '';
  let hasFilePart = false;
  let fileSize = 0;
  let totalStreamBytes = 0;
  const maxStreamBytes = maxBytes + MAX_FIELD_BYTES + MAX_HEADER_BYTES;
  const hash = createHash('sha256');
  let ws = null;

  let state = 'preamble';
  let currentPart = null;
  let fieldChunks = [];
  let fieldBytes = 0;
  let buffer = Buffer.alloc(0);

  const flushFileBytes = async (chunk) => {
    if (chunk.length === 0) return;
    fileSize += chunk.length;
    if (fileSize > maxBytes) {
      throw payloadTooLarge();
    }
    hash.update(chunk);
    if (!ws) {
      ws = fs.createWriteStream(tempPath);
      ws.on('error', () => {});
    }
    await writeBufferChunk(ws, chunk);
  };

  try {
    for await (const rawChunk of req) {
      const incoming = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      totalStreamBytes += incoming.length;
      if (totalStreamBytes > maxStreamBytes) {
        throw payloadTooLarge();
      }
      buffer = buffer.length === 0 ? incoming : Buffer.concat([buffer, incoming]);

      while (state !== 'done') {
        if (state === 'preamble') {
          const idx = buffer.indexOf(boundaryBuf);
          if (idx === -1) {
            if (buffer.length > keepTail) buffer = buffer.subarray(buffer.length - keepTail);
            break;
          }
          const after = idx + boundaryBuf.length;
          if (buffer.length < after + 2) {
            buffer = buffer.subarray(idx);
            break;
          }
          if (buffer[after] === 0x2d && buffer[after + 1] === 0x2d) {
            state = 'done';
            buffer = Buffer.alloc(0);
            break;
          }
          const headerStart = buffer[after] === 0x0d && buffer[after + 1] === 0x0a
            ? after + 2
            : buffer[after] === 0x0a
              ? after + 1
              : after;
          buffer = buffer.subarray(headerStart);
          state = 'headers';
          continue;
        }

        if (state === 'headers') {
          const endInfo = findHeaderEnd(buffer);
          if (!endInfo) {
            if (buffer.length > MAX_HEADER_BYTES) {
              throw new CloudError(400, 'invalid_request', 'Malformed multipart headers');
            }
            break;
          }
          const headerText = buffer.subarray(0, endInfo.idx).toString('utf8');
          buffer = buffer.subarray(endInfo.idx + endInfo.sepLen);
          currentPart = parsePartHeader(headerText);
          fieldChunks = [];
          fieldBytes = 0;
          if (currentPart?.fieldName === 'file' && currentPart.fileName !== undefined) {
            hasFilePart = true;
            capturedFileName = currentPart.fileName;
            state = 'file_body';
          } else {
            state = 'other_body';
          }
          continue;
        }

        if (state === 'file_body') {
          const match = findBoundaryMatch(buffer, boundaryBuf);
          if (match) {
            if (buffer.length < match.afterBoundary + 2) break;
            await flushFileBytes(buffer.subarray(0, match.bodyEnd));
            if (ws) {
              await closeWriteStream(ws);
              ws = null;
            }
            const after = match.afterBoundary;
            if (buffer[after] === 0x2d && buffer[after + 1] === 0x2d) {
              state = 'done';
              buffer = Buffer.alloc(0);
              break;
            }
            const headerStart = buffer[after] === 0x0d && buffer[after + 1] === 0x0a
              ? after + 2
              : buffer[after] === 0x0a
                ? after + 1
                : after;
            buffer = buffer.subarray(headerStart);
            currentPart = null;
            state = 'headers';
            continue;
          }
          if (buffer.length > keepTail) {
            const safeEnd = buffer.length - keepTail;
            await flushFileBytes(buffer.subarray(0, safeEnd));
            buffer = buffer.subarray(safeEnd);
          }
          break;
        }

        if (state === 'other_body') {
          const match = findBoundaryMatch(buffer, boundaryBuf);
          if (match) {
            if (buffer.length < match.afterBoundary + 2) break;
            const tail = buffer.subarray(0, match.bodyEnd);
            if (currentPart && currentPart.fileName === undefined) {
              fieldBytes += tail.length;
              if (fieldBytes <= MAX_FIELD_BYTES) {
                fieldChunks.push(Buffer.from(tail));
                fields[currentPart.fieldName] = Buffer.concat(fieldChunks).toString('utf8');
              }
            }
            const after = match.afterBoundary;
            if (buffer[after] === 0x2d && buffer[after + 1] === 0x2d) {
              state = 'done';
              buffer = Buffer.alloc(0);
              break;
            }
            const headerStart = buffer[after] === 0x0d && buffer[after + 1] === 0x0a
              ? after + 2
              : buffer[after] === 0x0a
                ? after + 1
                : after;
            buffer = buffer.subarray(headerStart);
            currentPart = null;
            fieldChunks = [];
            fieldBytes = 0;
            state = 'headers';
            continue;
          }
          if (buffer.length > keepTail) {
            const safeEnd = buffer.length - keepTail;
            if (currentPart && currentPart.fileName === undefined) {
              const slice = buffer.subarray(0, safeEnd);
              fieldBytes += slice.length;
              if (fieldBytes > MAX_FIELD_BYTES) {
                throw new CloudError(400, 'invalid_request', 'Multipart field exceeds limit');
              }
              fieldChunks.push(Buffer.from(slice));
            }
            buffer = buffer.subarray(safeEnd);
          }
          break;
        }
      }
    }
    if (ws) {
      await destroyWriteStream(ws);
      ws = null;
    }
  } catch (err) {
    if (ws) {
      await destroyWriteStream(ws);
      ws = null;
    }
    unlinkQuiet(tempPath);
    if (err instanceof CloudError) throw err;
    throw new CloudError(400, 'invalid_request', 'Malformed multipart body');
  }

  if (!hasFilePart || fileSize === 0 || !fs.existsSync(tempPath)) {
    unlinkQuiet(tempPath);
    throw new CloudError(400, 'invalid_request', 'File is required');
  }

  return {
    name: fields.name || capturedFileName || 'attachment.bin',
    tempPath,
    size: fileSize,
    sha256: hash.digest('hex'),
    cleanup: makeCleanup(tempPath),
  };
}

/**
 * Streams a multipart or raw attachment upload directly to a temp file while
 * computing its SHA-256 hash and enforcing `maxBytes` mid-stream.
 */
export async function streamAttachmentUpload(req, { maxBytes, tmpDir = '' } = {}) {
  const targetDir = tmpDir || os.tmpdir();
  fs.mkdirSync(targetDir, { recursive: true });
  const tempPath = path.join(targetDir, `upload-${process.pid}-${randomUUID()}.tmp`);

  if (Buffer.isBuffer(req.body)) {
    try {
      return await handleBufferedUpload(req, { maxBytes, tempPath });
    } catch (err) {
      unlinkQuiet(tempPath);
      throw err;
    }
  }

  const contentType = String(req.headers['content-type'] || '');
  if (contentType.includes('multipart/form-data')) {
    return streamMultipartUpload(req, { maxBytes, tempPath });
  }
  return streamRawUpload(req, { maxBytes, tempPath });
}
