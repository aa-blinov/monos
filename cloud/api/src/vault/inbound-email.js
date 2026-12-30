import { createHash, randomBytes } from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { CloudError } from '../errors.js';
import { hashCode } from '../auth/codes.js';
import { requireOrigin, requireSession, requireVerified } from '../auth/middleware.js';
import { readValidClock } from '../auth/time.js';
import { htmlToMarkdown } from './clip.js';
import { stripNotesPrefix, validatePortableFolderPath } from './path.js';

// Email-to-Note webhook (`POST /api/cloud/inbound-email/receive/:token`).
// Supports generic JSON, Postmark, Resend, Mailgun-JSON, and Cloudflare Email
// Worker payloads. Each user gets a 256-bit secret token stored hashed in SQLite.

const MAX_EMAIL_ATTACHMENTS = 20;
const MAX_EMAIL_ATTACHMENT_BYTES = 10 * 1024 * 1024;

const configBodySchema = z.object({
  enabled: z.boolean().optional(),
  folder: z.string().max(200).optional(),
});

function generateInboundToken() {
  const token = `em_${randomBytes(32).toString('base64url')}`;
  return {
    token,
    tokenHash: hashCode(token),
    tokenPrefix: token.slice(0, 10),
  };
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

function sanitizeSafeSegment(raw, fallback, maxBytes = 180) {
  let cleaned = String(raw || '')
    .replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[\\/?%*:|"<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  if (WINDOWS_RESERVED_RE.test(cleaned)) cleaned = `_${cleaned}`;
  cleaned = truncateUtf8(cleaned, maxBytes).replace(/[. ]+$/, '').trim();
  return cleaned || fallback;
}

function sanitizeAttachmentFilename(raw) {
  const base = String(raw || 'attachment').replace(/\\/g, '/').split('/').pop() || 'attachment';
  const dot = base.lastIndexOf('.');
  const rawExt = dot > 0 ? base.slice(dot).toLowerCase().replace(/[^a-z0-9.]/g, '') : '';
  const ext = (rawExt && rawExt !== '.' && rawExt.length <= 16) ? rawExt : '';
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const maxStemBytes = Math.max(16, 175 - Buffer.byteLength(ext, 'utf8'));
  return `${sanitizeSafeSegment(stem, 'attachment', maxStemBytes)}${ext}`;
}

function encodeMarkdownAttPath(name) {
  return `_attachments/${encodeURIComponent(String(name || '')).replace(/\(/g, '%28').replace(/\)/g, '%29')}`;
}

function normalizeEmailPayload(body) {
  const src = body && typeof body === 'object' ? body : {};
  const from = String(src.from || src.From || src.sender || '').trim();
  const subject = String(src.subject || src.Subject || '').trim();
  const text = String(src.text || src.TextBody || src['body-plain'] || src.plain || '').trim();
  const html = String(src.html || src.HtmlBody || src['body-html'] || '').trim();
  const rawAtts = Array.isArray(src.attachments || src.Attachments) ? (src.attachments || src.Attachments) : [];
  const attachments = [];
  for (const att of rawAtts.slice(0, MAX_EMAIL_ATTACHMENTS)) {
    const rawName = String(att?.filename || att?.name || att?.Name || 'attachment').trim();
    const name = sanitizeAttachmentFilename(rawName);
    const b64 = String(att?.contentBase64 || att?.content || att?.Content || '').replace(/\s+/g, '');
    if (!b64) continue;
    const buf = Buffer.from(b64, 'base64');
    if (buf.length === 0 || buf.length > MAX_EMAIL_ATTACHMENT_BYTES) continue;
    attachments.push({ name, buf });
  }
  return { from, subject, text, html, attachments };
}

function sanitizeNoteTitle(raw, fallback) {
  return sanitizeSafeSegment(raw, fallback, 180);
}

export function createInboundEmailRouter({ repo, vaultRepo, vaultService, config, clock = () => Date.now() } = {}) {
  const router = express.Router();
  const sessionAuth = requireSession(repo, { clock });
  const verifiedAuth = requireVerified();
  const originCheck = requireOrigin(config);
  const rateBuckets = new Map();

  function webhookBase(req) {
    const origin = config?.allowedOrigins?.[0];
    if (origin) return `${origin}/api/cloud/inbound-email/receive`;
    return `${req.protocol}://${req.get('host') || '127.0.0.1'}/api/cloud/inbound-email/receive`;
  }

  router.get('/', sessionAuth, verifiedAuth, async (req, res, next) => {
    try {
      const cfg = await vaultRepo.getInboundEmailConfig?.(req.auth.user.id);
      res.json({
        configured: Boolean(cfg?.tokenHash),
        enabled: Boolean(cfg?.enabled),
        folder: cfg?.folder || 'Inbox',
        tokenPrefix: cfg?.tokenPrefix || null,
        webhookBase: webhookBase(req),
        updatedAt: cfg?.updatedAt || null,
      });
    } catch (err) {
      next(err);
    }
  });

  router.put('/', sessionAuth, verifiedAuth, originCheck, async (req, res, next) => {
    try {
      const parsed = configBodySchema.safeParse(req.body);
      if (!parsed.success) throw new CloudError(400, 'invalid_request', 'Invalid inbound email settings');
      const now = readValidClock(clock, 'invalid_clock', 'Clock error');
      const existing = await vaultRepo.getInboundEmailConfig?.(req.auth.user.id);
      let folder = parsed.data.folder !== undefined ? stripNotesPrefix(parsed.data.folder.trim()).replace(/\/+$/, '') : (existing?.folder || 'Inbox');
      if (folder) {
        try { folder = validatePortableFolderPath(folder); } catch { folder = 'Inbox'; }
      }
      let issuedToken = null;
      let tokenHash = existing?.tokenHash || null;
      let tokenPrefix = existing?.tokenPrefix || null;
      const enabled = parsed.data.enabled !== undefined ? parsed.data.enabled : Boolean(existing?.enabled);
      if (!tokenHash) {
        const fresh = generateInboundToken();
        issuedToken = fresh.token;
        tokenHash = fresh.tokenHash;
        tokenPrefix = fresh.tokenPrefix;
      }
      const saved = await vaultRepo.upsertInboundEmailConfig({
        userId: req.auth.user.id,
        tokenHash,
        tokenPrefix,
        folder: folder || 'Inbox',
        enabled,
        now,
      });
      res.json({
        configured: true,
        enabled: Boolean(saved.enabled),
        folder: saved.folder,
        tokenPrefix: saved.tokenPrefix,
        token: issuedToken,
        webhookUrl: issuedToken ? `${webhookBase(req)}/${issuedToken}` : null,
        webhookBase: webhookBase(req),
        updatedAt: saved.updatedAt,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/rotate', sessionAuth, verifiedAuth, originCheck, async (req, res, next) => {
    try {
      const now = readValidClock(clock, 'invalid_clock', 'Clock error');
      const existing = await vaultRepo.getInboundEmailConfig?.(req.auth.user.id);
      const fresh = generateInboundToken();
      const saved = await vaultRepo.upsertInboundEmailConfig({
        userId: req.auth.user.id,
        tokenHash: fresh.tokenHash,
        tokenPrefix: fresh.tokenPrefix,
        folder: existing?.folder || 'Inbox',
        enabled: true,
        now,
      });
      res.json({
        configured: true,
        enabled: true,
        folder: saved.folder,
        tokenPrefix: saved.tokenPrefix,
        token: fresh.token,
        webhookUrl: `${webhookBase(req)}/${fresh.token}`,
        webhookBase: webhookBase(req),
        updatedAt: saved.updatedAt,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/receive/:token', async (req, res, next) => {
    try {
      const token = String(req.params.token || '').trim();
      if (token.length < 16) throw new CloudError(401, 'unauthorized', 'Invalid inbound token');
      const now = readValidClock(clock, 'invalid_clock', 'Clock error');
      if (rateBuckets.size > 500) {
        for (const [k, v] of rateBuckets.entries()) {
          if (now > v.resetAt) rateBuckets.delete(k);
        }
        if (rateBuckets.size > 2000) rateBuckets.clear();
      }
      const bucketKey = `${String(req.ip || 'local')}:${token.slice(0, 12)}`;
      const bucket = rateBuckets.get(bucketKey) || { count: 0, resetAt: now + 60_000 };
      if (now > bucket.resetAt) { bucket.count = 0; bucket.resetAt = now + 60_000; }
      bucket.count += 1;
      rateBuckets.set(bucketKey, bucket);
      if (bucket.count > 60) throw new CloudError(429, 'rate_limited', 'Too many inbound emails');

      const cfg = await vaultRepo.findInboundEmailByHash?.(hashCode(token));
      if (!cfg || !cfg.enabled) throw new CloudError(401, 'unauthorized', 'Inbound email token disabled or invalid');
      const user = await repo.findUserById(cfg.userId);
      const disabled = user && typeof repo.isUserDisabled === 'function' ? await repo.isUserDisabled(user.id) : Boolean(user?.disabledAt);
      if (!user || disabled || !Number.isInteger(user.verifiedAt)) {
        throw new CloudError(401, 'unauthorized', 'Account unavailable');
      }

      const mail = normalizeEmailPayload(req.body);
      const folder = cfg.folder || 'Inbox';
      const title = sanitizeNoteTitle(mail.subject, `Email ${new Date(now).toISOString().slice(0, 16).replace('T', ' ')}`);
      let body = mail.text || htmlToMarkdown(mail.html);
      const savedLinks = [];

      for (const att of mail.attachments) {
        const saved = await vaultService.uploadAttachment({
          userId: user.id,
          folder,
          name: att.name,
          data: att.buf,
          size: att.buf.length,
          sha256: createHash('sha256').update(att.buf).digest('hex'),
        });
        const isImg = /\.(png|jpe?g|gif|webp|avif)$/i.test(saved.name);
        const encoded = encodeMarkdownAttPath(saved.name);
        savedLinks.push(isImg ? `![${saved.name}](${encoded})` : `[${saved.name}](${encoded})`);
      }

      if (savedLinks.length > 0) {
        body = `${body ? `${body}\n\n` : ''}## Attachments\n\n${savedLinks.join('\n\n')}`;
      }

      const fmLines = [
        `title: ${JSON.stringify(title)}`,
        `category: ${JSON.stringify(folder)}`,
        'tags: ["email"]',
        'source: "email"',
        ...(mail.from ? [`from: ${JSON.stringify(mail.from)}`] : []),
        `received_at: ${new Date(now).toISOString()}`,
      ];
      const content = `---\n${fmLines.join('\n')}\n---\n\n${body}\n`;

      let created = null;
      for (let i = 1; i <= 50; i += 1) {
        const candidate = `${folder}/${i === 1 ? title : `${title} ${i}`}.md`;
        try {
          created = await vaultService.createNote({ userId: user.id, path: candidate, content });
          break;
        } catch (err) {
          if (err instanceof CloudError && err.code === 'note_exists') continue;
          throw err;
        }
      }
      if (!created) throw new CloudError(409, 'note_exists', 'Could not allocate unique email note path');

      res.status(201).json({
        id: created.id,
        path: `notes/${created.path}`,
        title,
        attachmentsSaved: savedLinks.length,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
