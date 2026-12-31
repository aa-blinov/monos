import { createHash, randomBytes } from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { CloudError } from '../errors.js';
import { hashCode } from '../auth/codes.js';
import { requireOrigin, requireSession, requireVerified } from '../auth/middleware.js';
import { readValidClock } from '../auth/time.js';
import { htmlToMarkdown } from './clip.js';
import { stripNotesPrefix, validatePortableFolderPath } from './path.js';
import { encodeMarkdownAttPath, sanitizeAttachmentFilename, sanitizeSegment } from '../../../../shared/filename-rules.js';
import { asyncRoute, createFixedWindowRateLimiter, validateBody } from '../http/route-helpers.js';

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
  return sanitizeSegment(raw, fallback, 180);
}

export function createInboundEmailRouter({ repo, vaultRepo, vaultService, config, clock = () => Date.now(), rateLimitStore = null } = {}) {
  const router = express.Router();
  const sessionAuth = requireSession(repo, { clock });
  const verifiedAuth = requireVerified();
  const originCheck = requireOrigin(config);
  const allowInbound = createFixedWindowRateLimiter({ max: 60, windowMs: 60_000 });

  function webhookBase(req) {
    const origin = config?.allowedOrigins?.[0];
    if (origin) return `${origin}/api/cloud/inbound-email/receive`;
    return `${req.protocol}://${req.get('host') || '127.0.0.1'}/api/cloud/inbound-email/receive`;
  }

  router.get('/', sessionAuth, verifiedAuth, asyncRoute(async (req, res) => {
    const cfg = await vaultRepo.getInboundEmailConfig?.(req.auth.user.id);
    res.json({
      configured: Boolean(cfg?.tokenHash),
      enabled: Boolean(cfg?.enabled),
      folder: cfg?.folder || 'Inbox',
      tokenPrefix: cfg?.tokenPrefix || null,
      webhookBase: webhookBase(req),
      updatedAt: cfg?.updatedAt || null,
    });
  }));

  router.put('/', sessionAuth, verifiedAuth, originCheck, validateBody(configBodySchema, () => new CloudError(400, 'invalid_request', 'Invalid inbound email settings')), asyncRoute(async (req, res) => {
    const now = readValidClock(clock, 'invalid_clock', 'Clock error');
    const existing = await vaultRepo.getInboundEmailConfig?.(req.auth.user.id);
    let folder = req.body.folder !== undefined ? stripNotesPrefix(req.body.folder.trim()).replace(/\/+$/, '') : (existing?.folder || 'Inbox');
    if (folder) {
      try { folder = validatePortableFolderPath(folder); } catch { folder = 'Inbox'; }
    }
    let issuedToken = null;
    let tokenHash = existing?.tokenHash || null;
    let tokenPrefix = existing?.tokenPrefix || null;
    const enabled = req.body.enabled !== undefined ? req.body.enabled : Boolean(existing?.enabled);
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
  }));

  router.post('/rotate', sessionAuth, verifiedAuth, originCheck, asyncRoute(async (req, res) => {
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
  }));

  router.post('/receive/:token', asyncRoute(async (req, res) => {
    const token = String(req.params.token || '').trim();
    if (token.length < 16) throw new CloudError(401, 'unauthorized', 'Invalid inbound token');
    const now = readValidClock(clock, 'invalid_clock', 'Clock error');
    const limitKey = `inbound:${String(req.ip || 'local')}:${token.slice(0, 12)}`;
    const allowed = rateLimitStore && typeof rateLimitStore.hit === 'function'
      ? (await rateLimitStore.hit(limitKey, now, 60_000)).count <= 60
      : allowInbound(limitKey, now);
    if (!allowed) {
      throw new CloudError(429, 'rate_limited', 'Too many inbound emails');
    }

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
    const created = await vaultService.createUniqueNote({ userId: user.id, desiredPath: `${folder}/${title}.md`, content, style: 'space' });

    res.status(201).json({
      id: created.id,
      path: `notes/${created.path}`,
      title,
      attachmentsSaved: savedLinks.length,
    });
  }));

  return router;
}
