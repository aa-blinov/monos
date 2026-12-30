import express from 'express';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { CloudError } from '../errors.js';
import { hashCode } from '../auth/codes.js';
import { requireOrigin, requireSession, requireVerified } from '../auth/middleware.js';
import { readValidClock } from '../auth/time.js';
import { stripNotesPrefix, validatePortableFolderPath } from './path.js';

// Pure-Node HTML -> Markdown converter and Cloud Web Clipper router.
// Zero SSRF risk: the server never fetches remote image URLs. The browser
// extension sends validated `data:image/...;base64,...` blobs (capped in size
// and count), which are stored into `<folder>/_attachments/` via SHA-256
// content-addressed deduplication.

const EXTENSION_ORIGIN = /^(chrome-extension|moz-extension):\/\/[a-z0-9-]+$/i;
const MAX_IMAGES = 25;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const ALLOWED_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|gif|webp|avif);base64,([A-Za-z0-9+/=\s]+)$/i;
const EXT_BY_SUBTYPE = { png: '.png', jpeg: '.jpg', jpg: '.jpg', gif: '.gif', webp: '.webp', avif: '.avif' };

const clipBodySchema = z.object({
  title: z.string().max(300).optional(),
  folder: z.string().max(300).optional(),
  tags: z.array(z.string().max(64)).max(30).optional(),
  sourceUrl: z.string().max(2000).optional(),
  markdown: z.string().max(5_000_000).optional(),
  html: z.string().max(5_000_000).optional(),
  selectedText: z.array(z.string().max(200_000)).max(30).optional(),
  screenshotDataUrl: z.string().max(12_000_000).optional(),
  images: z.array(z.object({
    url: z.string().max(2000).optional(),
    name: z.string().max(160).optional(),
    dataUrl: z.string().max(12_000_000),
  })).max(MAX_IMAGES).optional(),
});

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

const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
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

function sanitizeSafeSegment(raw, fallback, maxBytes) {
  let clean = String(raw || '')
    .replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[\\/?%*:|"<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');
  if (!clean || clean === '.' || clean === '..') return fallback;
  if (WINDOWS_RESERVED_RE.test(clean)) clean = `_${clean}`;
  clean = truncateUtf8(clean, maxBytes).replace(/[. ]+$/, '').trim();
  return clean || fallback;
}

function encodeMarkdownAttPath(name) {
  return `_attachments/${encodeURIComponent(String(name || '')).replace(/\(/g, '%28').replace(/\)/g, '%29')}`;
}

/**
 * Converts HTML into clean readable Markdown without external dependencies.
 */
export function htmlToMarkdown(rawHtml) {
  let html = String(rawHtml ?? '');
  if (!html.trim()) return '';
  html = html.replace(/<(script|style|nav|footer|aside|noscript|svg|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, '');

  const blocks = [];
  const stash = (value) => {
    const key = `\u0000BLK${blocks.length}\u0000`;
    blocks.push(value);
    return key;
  };

  html = html.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, inner) => {
    const lang = /class=["'][^"']*language-([a-z0-9_+-]+)/i.exec(inner)?.[1] || '';
    const code = decodeEntities(inner.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).trim();
    return stash(`\n\n\`\`\`${lang}\n${code}\n\`\`\`\n\n`);
  });

  // Simple HTML tables -> Markdown tables.
  html = html.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_, tableInner) => {
    const rows = [...tableInner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) =>
      [...m[1].matchAll(/<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((c) =>
        decodeEntities(c[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).replace(/\|/g, '\\|'),
      ),
    ).filter((r) => r.length > 0);
    if (rows.length === 0) return '';
    const width = Math.max(...rows.map((r) => r.length));
    const pad = (r) => [...r, ...Array(Math.max(0, width - r.length)).fill('')];
    const header = pad(rows[0]);
    const sep = header.map(() => '---');
    const body = rows.slice(1).map((r) => `| ${pad(r).join(' | ')} |`);
    return stash(`\n\n| ${header.join(' | ')} |\n| ${sep.join(' | ')} |\n${body.join('\n')}\n\n`);
  });

  html = html.replace(/<img\b([^>]*)>/gi, (_, attrs) => {
    const src = /\bsrc\s*=\s*(["'])((?:(?!\1).)+)\1/i.exec(attrs)?.[2] || '';
    const alt = decodeEntities(/\balt\s*=\s*(["'])((?:(?!\1).)*)\1/i.exec(attrs)?.[2] || '').trim();
    if (!src || /^javascript:/i.test(src.trim())) return '';
    return stash(`![${alt}](${src.trim()})`);
  });

  html = html.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, inner) => {
    const text = inner.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    return text ? `\n\n${'#'.repeat(Number(level))} ${text}\n\n` : '';
  });
  html = html.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => {
    const text = decodeEntities(inner.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).trim();
    return text ? `\n\n${text.split('\n').map((l) => `> ${l.trim()}`).join('\n')}\n\n` : '';
  });
  html = html.replace(/<a\b[^>]*?href\s*=\s*(["'])((?:(?!\1).)+)\1[^>]*>([\s\S]*?)<\/a>/gi, (_, _q, href, label) => {
    const cleanHref = decodeEntities(href).trim();
    const cleanLabel = decodeEntities(label.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim() || cleanHref;
    return /^(https?:|mailto:)/i.test(cleanHref) ? `[${cleanLabel}](${cleanHref})` : cleanLabel;
  });
  html = html.replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_, inner) => {
    const t = inner.trim();
    return t ? `**${t}**` : '';
  });
  html = html.replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, (_, inner) => {
    const t = inner.trim();
    return t ? `*${t}*` : '';
  });
  html = html.replace(/<(?:del|s)\b[^>]*>([\s\S]*?)<\/(?:del|s)>/gi, (_, inner) => {
    const t = inner.trim();
    return t ? `~~${t}~~` : '';
  });
  html = html.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => {
    const t = decodeEntities(inner.replace(/<[^>]+>/g, ''));
    return t ? `\`${t}\`` : '';
  });
  html = html.replace(/<input\b[^>]*type=["']checkbox["'][^>]*>/gi, (tag) => (/\bchecked\b/i.test(tag) ? '[x] ' : '[ ] '));
  html = html.replace(/<hr\s*\/?>/gi, '\n\n---\n\n');

  html = html.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (_, inner) => {
    let idx = 0;
    return `\n\n${inner.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (__, li) => {
      idx += 1;
      return `${idx}. ${li.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()}\n`;
    })}\n`;
  });
  html = html.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, li) => `- ${li.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()}\n`);
  html = html.replace(/<\/(?:ul|ol|p|div|section|article|header)>/gi, '\n\n');
  html = html.replace(/<br\s*\/?>/gi, '\n');
  html = html.replace(/<[^>]+>/g, '');
  html = decodeEntities(html);
  html = html.replace(/\u0000BLK(\d+)\u0000/g, (_, idx) => blocks[Number(idx)] || '');
  return html.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function presentedToken(req) {
  const bearer = String(req.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  return bearer || String(req.get('X-Monos-Clip-Token') || '').trim();
}

function sanitizeImageName(raw, ext) {
  const base = String(raw || 'image').replace(/\.[^.]+$/, '');
  const clean = sanitizeSafeSegment(base.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, ''), 'image', 120);
  return clean.toLowerCase().endsWith(ext) ? clean : `${clean}${ext}`;
}

function decodeImageDataUrl(dataUrl) {
  const m = ALLOWED_DATA_IMAGE_RE.exec(String(dataUrl || '').trim());
  if (!m) return null;
  const subtype = m[1].toLowerCase();
  const ext = EXT_BY_SUBTYPE[subtype] || '.png';
  const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) return null;
  return { buf, ext };
}

function normalizeSafeUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : '';
  } catch {
    return '';
  }
}

export function createCloudClipRouter({ repo, vaultService, config, clock = () => Date.now() } = {}) {
  const router = express.Router();
  const sessionAuth = requireSession(repo, { clock });
  const verifiedAuth = requireVerified();
  const originCheck = requireOrigin(config);
  const allowedOrigins = new Set(config?.allowedOrigins || []);

  // Dedicated CORS for browser extensions (chrome-extension://, moz-extension://) and allowed origins.
  router.use((req, res, next) => {
    const reqOrigin = String(req.get('Origin') || '').replace(/\/$/, '');
    if (reqOrigin && (EXTENSION_ORIGIN.test(reqOrigin) || allowedOrigins.has(reqOrigin))) {
      res.set('Access-Control-Allow-Origin', reqOrigin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Headers', 'Authorization, X-Monos-Clip-Token, Content-Type');
      res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      if (allowedOrigins.has(reqOrigin)) res.set('Access-Control-Allow-Credentials', 'true');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  async function authenticate(req, res, next) {
    const token = presentedToken(req);
    if (token) {
      try {
        if (typeof repo?.findUserByMcpTokenHash !== 'function') {
          return next(new CloudError(401, 'unauthorized', 'Authentication required'));
        }
        const found = await repo.findUserByMcpTokenHash(hashCode(token));
        if (!found || found.disabled || !found.mcp?.enabled || !found.user || !Number.isInteger(found.user.verifiedAt)) {
          return next(new CloudError(401, 'unauthorized', 'Invalid clip token'));
        }
        req.auth = {
          user: found.user,
          token: {
            id: found.mcp.tokenId ?? null,
            name: found.mcp.tokenName ?? 'Default',
          },
        };
        const now = readValidClock(clock, 'invalid_clock', 'Clock error');
        if (found.mcp.tokenId && typeof repo.touchMcpToken === 'function') {
          void Promise.resolve(repo.touchMcpToken({ tokenId: found.mcp.tokenId, now })).catch(() => {});
        }
        return next();
      } catch (err) {
        return next(err);
      }
    }
    // Cookie session path: enforce exact Origin on mutating requests.
    return sessionAuth(req, res, (sErr) => {
      if (sErr) return next(sErr);
      return verifiedAuth(req, res, (vErr) => {
        if (vErr) return next(vErr);
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          return originCheck(req, res, next);
        }
        return next();
      });
    });
  }

  router.get('/folders', authenticate, async (req, res, next) => {
    try {
      const userId = req.auth.user.id;
      const dirs = await vaultService.listDirectories({ userId });
      const tags = await vaultService.listTags({ userId });
      res.json({
        folders: dirs.map((d) => stripNotesPrefix(d)).filter(Boolean),
        tags,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', authenticate, async (req, res, next) => {
    try {
      const parsed = clipBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new CloudError(400, 'invalid_request', 'Invalid clip payload');
      }
      const data = parsed.data;
      const userId = req.auth.user.id;
      const now = readValidClock(clock, 'invalid_clock', 'Clock error');

      let folder = stripNotesPrefix(String(data.folder ?? 'clips').trim()).replace(/\/+$/, '');
      if (folder) {
        try {
          folder = validatePortableFolderPath(folder);
        } catch {
          folder = 'clips';
        }
      }

      const sourceUrl = normalizeSafeUrl(data.sourceUrl);
      const rawTitle = String(data.title || '').trim()
        || (sourceUrl ? new URL(sourceUrl).hostname : '')
        || `Clip ${new Date(now).toISOString().slice(0, 10)}`;
      const title = sanitizeSafeSegment(rawTitle, 'Clip', 180);

      const parts = [];
      if (Array.isArray(data.selectedText) && data.selectedText.length > 0) {
        for (const snippet of data.selectedText) {
          const clean = String(snippet || '').trim();
          if (clean) parts.push(clean.split('\n').map((l) => `> ${l}`).join('\n'));
        }
      }

      let bodyMd = String(data.markdown ?? '').trim();
      if (!bodyMd && data.html) bodyMd = htmlToMarkdown(data.html);
      if (bodyMd) parts.push(bodyMd);

      let body = parts.join('\n\n').trim();
      let attachmentsSaved = 0;

      // Save screenshot if provided.
      if (data.screenshotDataUrl) {
        const decoded = decodeImageDataUrl(data.screenshotDataUrl);
        if (decoded) {
          const stamp = new Date(now).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
          const name = `screenshot-${stamp}${decoded.ext}`;
          const saved = await vaultService.uploadAttachment({
            userId,
            folder,
            name,
            data: decoded.buf,
            size: decoded.buf.length,
            sha256: createHash('sha256').update(decoded.buf).digest('hex'),
          });
          attachmentsSaved += 1;
          body = `${body ? `${body}\n\n` : ''}![${title}](${encodeMarkdownAttPath(saved.name)})`;
        }
      }

      // Save captured inline images (strictly from client data URLs, never server fetch).
      if (Array.isArray(data.images) && data.images.length > 0) {
        for (let i = 0; i < data.images.length; i += 1) {
          const img = data.images[i];
          const decoded = decodeImageDataUrl(img.dataUrl);
          if (!decoded) continue;
          const fileName = sanitizeImageName(img.name || `clip-img-${i + 1}`, decoded.ext);
          const saved = await vaultService.uploadAttachment({
            userId,
            folder,
            name: fileName,
            data: decoded.buf,
            size: decoded.buf.length,
            sha256: createHash('sha256').update(decoded.buf).digest('hex'),
          });
          attachmentsSaved += 1;
          const rel = encodeMarkdownAttPath(saved.name);
          if (img.url && body.includes(img.url)) {
            body = body.split(img.url).join(rel);
          } else if (!body.includes(rel)) {
            body = `${body ? `${body}\n\n` : ''}![](${rel})`;
          }
        }
      }

      const tags = Array.isArray(data.tags)
        ? [...new Set(data.tags.map((t) => String(t).replace(/^#/, '').trim()).filter(Boolean))]
        : [];
      const fmLines = [
        `title: ${JSON.stringify(title)}`,
        ...(folder ? [`category: ${JSON.stringify(folder)}`] : []),
        `tags: [${tags.map((t) => JSON.stringify(t)).join(', ')}]`,
        ...(sourceUrl ? [`source_url: ${JSON.stringify(sourceUrl)}`] : []),
        `clipped_at: ${new Date(now).toISOString()}`,
      ];
      const fullContent = `---\n${fmLines.join('\n')}\n---\n\n${body || (sourceUrl ? `[${title}](${sourceUrl})` : '')}\n`;

      // Choose a unique path so repeated clips with the same title never overwrite each other.
      let candidateTitle = title;
      let created = null;
      for (let attempt = 1; attempt <= 50; attempt += 1) {
        const notePath = folder ? `${folder}/${candidateTitle}.md` : `${candidateTitle}.md`;
        try {
          created = await vaultService.createNote({ userId, path: notePath, content: fullContent });
          break;
        } catch (err) {
          if (err instanceof CloudError && err.code === 'note_exists') {
            candidateTitle = `${title} ${attempt + 1}`;
            continue;
          }
          throw err;
        }
      }
      if (!created) {
        throw new CloudError(409, 'note_exists', 'Could not pick a unique clip filename');
      }

      if (req.auth.token && typeof repo?.recordMcpAudit === 'function') {
        void Promise.resolve(repo.recordMcpAudit({
          userId,
          tokenId: req.auth.token.id,
          tokenName: req.auth.token.name,
          method: 'clip',
          toolName: 'web_clip',
          status: 'ok',
          now,
        })).catch(() => {});
      }

      res.status(201).json({
        id: created.id,
        path: `notes/${created.path}`,
        title,
        attachmentsSaved,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
