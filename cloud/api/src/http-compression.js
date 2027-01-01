import fs from 'node:fs';
import path from 'node:path';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';

const COMPRESSIBLE_MIME_RE = /^(?:application\/json|application\/javascript|text\/javascript|application\/manifest\+json|image\/svg\+xml|text\/(?!event-stream\b))/i;
const STATIC_COMPRESSIBLE_EXT = new Map([
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
]);

/**
 * Picks the best supported HTTP content-encoding (`br` > `gzip`) honoring q=0 exclusions.
 */
export function pickEncoding(acceptEncodingHeader) {
  const raw = String(acceptEncodingHeader || '').toLowerCase();
  if (!raw) return null;
  let brQ = 0;
  let gzipQ = 0;
  let wildcardQ = 0;

  for (const part of raw.split(',')) {
    const [tokenRaw, ...params] = part.trim().split(';');
    const token = tokenRaw.trim();
    if (!token) continue;
    let q = 1;
    for (const p of params) {
      const m = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(p);
      if (m) {
        const parsed = Number.parseFloat(m[1]);
        q = Number.isFinite(parsed) ? parsed : 0;
      }
    }
    if (token === 'br') brQ = q;
    else if (token === 'gzip') gzipQ = q;
    else if (token === '*') wildcardQ = q;
  }

  const effectiveBr = brQ > 0 ? brQ : (raw.includes('br') ? 0 : wildcardQ);
  const effectiveGzip = gzipQ > 0 ? gzipQ : (raw.includes('gzip') ? 0 : wildcardQ);
  if (effectiveBr > 0 && effectiveBr >= effectiveGzip) return 'br';
  if (effectiveGzip > 0) return 'gzip';
  if (effectiveBr > 0) return 'br';
  return null;
}

function appendVaryAcceptEncoding(res) {
  const existing = res.getHeader('Vary');
  if (!existing) {
    res.setHeader('Vary', 'Accept-Encoding');
    return;
  }
  const list = String(existing).split(',').map((s) => s.trim().toLowerCase());
  if (!list.includes('accept-encoding')) {
    res.setHeader('Vary', `${existing}, Accept-Encoding`);
  }
}

function shouldSkipDynamicCompression(req) {
  if (req.method === 'HEAD') return true;
  if (req.headers.range) return true;
  const p = req.path || '';
  if (p.startsWith('/api/cloud/events')) return true;
  if (p.startsWith('/api/cloud/attachments/')) return true;
  if (p.startsWith('/api/cloud/asr/models/')) return true;
  if (p.startsWith('/api/cloud/backup/export')) return true;
  return false;
}

function toBuffer(body) {
  if (Buffer.isBuffer(body)) return body;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  return null;
}

/**
 * Compresses dynamic Express `res.send` / `res.json` payloads without touching
 * SSE streams, binary `stream.pipe`, or ZIP streaming.
 */
export function createDynamicCompressionMiddleware({ threshold = 1024 } = {}) {
  return (req, res, next) => {
    if (shouldSkipDynamicCompression(req)) return next();
    const encoding = pickEncoding(req.headers['accept-encoding']);
    if (!encoding) return next();

    const originalSend = res.send.bind(res);
    res.send = (body) => {
      if (res.headersSent || res.getHeader('Content-Encoding')) {
        return originalSend(body);
      }
      const contentType = String(res.getHeader('Content-Type') || '');
      if (!contentType || !COMPRESSIBLE_MIME_RE.test(contentType)) {
        return originalSend(body);
      }
      const raw = toBuffer(body);
      if (!raw || raw.length < threshold) {
        return originalSend(body);
      }
      const compressed = encoding === 'br'
        ? brotliCompressSync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } })
        : gzipSync(raw, { level: 6 });
      if (compressed.length >= raw.length) {
        return originalSend(body);
      }
      res.setHeader('Content-Encoding', encoding);
      appendVaryAcceptEncoding(res);
      res.setHeader('Content-Length', String(compressed.length));
      return originalSend(compressed);
    };
    return next();
  };
}

/**
 * Serves a precompressed `.br` / `.gz` sidecar file when available and accepted,
 * falling back cleanly to the raw file.
 */
export function sendPrecompressedFile(req, res, filePath, { contentType, cacheControl, csp } = {}) {
  if (contentType) res.setHeader('Content-Type', contentType);
  if (cacheControl) res.setHeader('Cache-Control', cacheControl);
  if (csp) res.setHeader('Content-Security-Policy', csp);
  appendVaryAcceptEncoding(res);

  if (!req.headers.range) {
    const encoding = pickEncoding(req.headers['accept-encoding']);
    const candidate = encoding === 'br'
      ? `${filePath}.br`
      : encoding === 'gzip'
        ? `${filePath}.gz`
        : null;
    if (candidate && fs.existsSync(candidate)) {
      res.setHeader('Content-Encoding', encoding);
      return res.sendFile(candidate);
    }
  }
  return res.sendFile(filePath);
}

/**
 * Intercepts static requests for precompressed `.js`, `.css`, `.html`, `.svg`,
 * `.webmanifest`, and `.json` files inside `resolvedStatic`.
 */
export function createPrecompressedStaticMiddleware(resolvedStatic, { csp } = {}) {
  const rootPrefix = resolvedStatic.endsWith(path.sep) ? resolvedStatic : `${resolvedStatic}${path.sep}`;
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.headers.range) return next();
    const rawPath = req.path || '/';
    if (rawPath.startsWith('/api/') || rawPath === '/api' || rawPath.startsWith('/mcp/') || rawPath === '/mcp') {
      return next();
    }
    if (rawPath.endsWith('.br') || rawPath.endsWith('.gz')) return next();

    let decoded;
    try {
      decoded = decodeURIComponent(rawPath);
    } catch {
      return next();
    }
    if (decoded.includes('\0')) return next();
    const rel = decoded.replace(/^\/+/, '');
    if (!rel) return next();
    const filePath = path.resolve(resolvedStatic, rel);
    if (!filePath.startsWith(rootPrefix)) return next();

    const ext = path.extname(filePath).toLowerCase();
    const contentType = STATIC_COMPRESSIBLE_EXT.get(ext);
    if (!contentType) return next();

    const hasSidecar = fs.existsSync(`${filePath}.br`) || fs.existsSync(`${filePath}.gz`);
    if (!hasSidecar || !fs.existsSync(filePath)) return next();

    const base = path.basename(filePath);
    const cacheControl = rawPath.startsWith('/assets/')
      ? 'public, max-age=31536000, immutable'
      : (base === 'cloud.html' || base === 'cloud-sw.js')
        ? 'no-cache'
        : 'public, max-age=3600';
    return sendPrecompressedFile(req, res, filePath, {
      contentType,
      cacheControl,
      csp: base === 'cloud.html' ? csp : undefined,
    });
  };
}
