import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib';
import express from 'express';
import {
  createDynamicCompressionMiddleware,
  createPrecompressedStaticMiddleware,
  pickEncoding,
} from './http-compression.js';

test('pickEncoding prefers br, falls back to gzip, and respects q=0 exclusions', () => {
  assert.equal(pickEncoding('gzip, deflate, br'), 'br');
  assert.equal(pickEncoding('gzip, deflate'), 'gzip');
  assert.equal(pickEncoding('br;q=0, gzip;q=0.8'), 'gzip');
  assert.equal(pickEncoding('br;q=0, gzip;q=0'), null);
  assert.equal(pickEncoding(''), null);
});

test('dynamic compression compresses large JSON, skips small payloads, attachments, and SSE events', async (t) => {
  const app = express();
  app.use(createDynamicCompressionMiddleware({ threshold: 1024 }));
  app.get('/big-json', (_req, res) => {
    res.json({ text: 'hello world '.repeat(200) });
  });
  app.get('/small-json', (_req, res) => {
    res.json({ ok: true });
  });
  app.get('/api/cloud/events', (_req, res) => {
    res.set('Content-Type', 'text/event-stream');
    res.send(`data: ${'x'.repeat(2000)}\n\n`);
  });
  app.get('/api/cloud/attachments/raw', (_req, res) => {
    res.set('Content-Type', 'text/plain');
    res.send('a'.repeat(2000));
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  // Use raw http.get so Node fetch does not auto-decompress behind our back.
  const http = await import('node:http');
  const rawGet = (p, encoding) => new Promise((resolve, reject) => {
    http.get(`${base}${p}`, { headers: encoding ? { 'Accept-Encoding': encoding } : {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
    }).on('error', reject);
  });

  const brRes = await rawGet('/big-json', 'gzip, br');
  assert.equal(brRes.headers['content-encoding'], 'br');
  assert.match(brRes.headers.vary || '', /Accept-Encoding/i);
  assert.equal(JSON.parse(brotliDecompressSync(brRes.buf).toString('utf8')).text.length, 2400);

  const gzRes = await rawGet('/big-json', 'gzip');
  assert.equal(gzRes.headers['content-encoding'], 'gzip');
  assert.equal(JSON.parse(gunzipSync(gzRes.buf).toString('utf8')).text.length, 2400);

  const smallRes = await rawGet('/small-json', 'gzip, br');
  assert.equal(smallRes.headers['content-encoding'], undefined);

  const sseRes = await rawGet('/api/cloud/events', 'gzip, br');
  assert.equal(sseRes.headers['content-encoding'], undefined);

  const attRes = await rawGet('/api/cloud/attachments/raw', 'gzip, br');
  assert.equal(attRes.headers['content-encoding'], undefined);
});

test('precompressed static middleware serves .br/.gz sidecars, falls back to raw, and blocks traversal', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monos-precomp-'));
  const assetsDir = path.join(dir, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  const rawJs = Buffer.from('console.log("monos");'.repeat(200), 'utf8');
  fs.writeFileSync(path.join(assetsDir, 'app-123.js'), rawJs);
  fs.writeFileSync(path.join(assetsDir, 'app-123.js.br'), brotliCompressSync(rawJs));
  fs.writeFileSync(path.join(assetsDir, 'app-123.js.gz'), gzipSync(rawJs));
  fs.writeFileSync(path.join(dir, 'secret.js'), 'no-sidecar');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const app = express();
  app.use(createPrecompressedStaticMiddleware(dir, { csp: "default-src 'self'" }));
  app.use((_req, res) => res.status(404).end('miss'));

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const http = await import('node:http');
  const rawGet = (p, encoding) => new Promise((resolve, reject) => {
    http.get(`${base}${p}`, { headers: encoding ? { 'Accept-Encoding': encoding } : {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
    }).on('error', reject);
  });

  const brRes = await rawGet('/assets/app-123.js', 'br, gzip');
  assert.equal(brRes.status, 200);
  assert.equal(brRes.headers['content-encoding'], 'br');
  assert.match(brRes.headers['cache-control'] || '', /immutable/);
  assert.deepEqual(brotliDecompressSync(brRes.buf), rawJs);

  const gzRes = await rawGet('/assets/app-123.js', 'gzip');
  assert.equal(gzRes.status, 200);
  assert.equal(gzRes.headers['content-encoding'], 'gzip');
  assert.deepEqual(gunzipSync(gzRes.buf), rawJs);

  const rawRes = await rawGet('/assets/app-123.js', '');
  assert.equal(rawRes.status, 200);
  assert.equal(rawRes.headers['content-encoding'], undefined);
  assert.deepEqual(rawRes.buf, rawJs);

  const travRes = await rawGet('/assets/..%2F..%2Fetc%2Fpasswd', 'br');
  assert.equal(travRes.status, 404);
});
