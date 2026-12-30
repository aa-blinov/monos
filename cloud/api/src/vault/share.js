import crypto from 'node:crypto';
import express from 'express';
import { CloudError } from '../errors.js';
import { extractAttachmentRefs } from './links.js';
import { renderPrintableNote, wrapDocument } from './print.js';
import { isLockedNote } from './lock.js';

// Public read-only note sharing (`/s/:token` and `/s/:token/asset/:name`).
// Strict security invariants:
//   - Locked / E2EE notes can never be shared (404/423).
//   - Assets are served ONLY when the filename is explicitly referenced inside
//     the shared note's Markdown (`extractAttachmentRefs`).
//   - Password-protected shares issue an HMAC-signed HttpOnly cookie bound to
//     the share token and password hash, so changing the password invalidates
//     existing cookies immediately.

const SHARE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data: https: http:; font-src 'none'; script-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

function hashSharePassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return `${salt}:${hash}`;
}

function verifySharePassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hex] = stored.split(':');
  const derived = crypto.scryptSync(String(password ?? ''), salt, 32);
  const expected = Buffer.from(hex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function cookieNameFor(token) {
  return `monos_share_${crypto.createHash('sha256').update(token).digest('hex').slice(0, 16)}`;
}

function cookieValueFor(token, passwordHash, secret) {
  return crypto.createHmac('sha256', secret).update(`${token}:${passwordHash}`).digest('hex');
}

function safeDecode(value) {
  try { return decodeURIComponent(value); } catch { return ''; }
}

function readCookie(req, name) {
  const raw = String(req.headers.cookie || '');
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      return safeDecode(part.slice(idx + 1).trim());
    }
  }
  return '';
}

function isAuthorizedShare(req, share, secret) {
  if (!share.passwordHash) return true;
  const given = Buffer.from(readCookie(req, cookieNameFor(share.token)), 'utf8');
  const expected = Buffer.from(cookieValueFor(share.token, share.passwordHash, secret), 'utf8');
  if (given.length === 0 || given.length !== expected.length) return false;
  return crypto.timingSafeEqual(given, expected);
}

function passwordPageHtml(token, errorMessage = '') {
  const err = errorMessage ? `<p style="color:#b52b27;margin:0 0 1rem;">${errorMessage}</p>` : '';
  return wrapDocument(
    'Protected note',
    `<form method="POST" action="/s/${encodeURIComponent(token)}" style="max-width:22rem;margin:4rem auto;padding:1.5rem;border:1px solid #ddd3c2;border-radius:10px;background:#fff;">
      <h1 style="font-size:1.3rem;margin:0 0 0.75rem;">Protected note</h1>
      <p style="color:#665c54;font-size:0.9rem;margin:0 0 1rem;">Enter the password to view this shared note.</p>
      ${err}
      <input type="password" name="password" autofocus required placeholder="Password" style="width:100%;box-sizing:border-box;padding:0.55rem 0.75rem;border:1px solid #cfc4b2;border-radius:6px;margin-bottom:0.75rem;font-size:1rem;">
      <button type="submit" style="width:100%;padding:0.6rem 1rem;border:0;border-radius:6px;background:#b55319;color:#fff;font-size:0.95rem;cursor:pointer;">Open note</button>
    </form>`,
  );
}

export function createShareCredentials(password) {
  return password ? hashSharePassword(password) : null;
}

export function createPublicShareRouter({ vaultRepo, objects, config, clock = () => Date.now() } = {}) {
  const router = express.Router();
  const attempts = new Map();
  let ephemeralSecret = null;

  function getCookieSecret() {
    if (typeof vaultRepo?.getAppKv === 'function') {
      const stored = vaultRepo.getAppKv('share_cookie_secret');
      if (typeof stored === 'string' && stored.length >= 32) return stored;
      if (typeof vaultRepo?.setAppKv === 'function') {
        const fresh = crypto.randomBytes(32).toString('hex');
        vaultRepo.setAppKv('share_cookie_secret', fresh);
        return fresh;
      }
    }
    if (!ephemeralSecret) ephemeralSecret = crypto.randomBytes(32).toString('hex');
    return ephemeralSecret;
  }

  function checkRateLimit(ip) {
    const now = clock();
    if (attempts.size > 500) {
      for (const [k, v] of attempts.entries()) {
        if (now > v.resetAt) attempts.delete(k);
      }
      if (attempts.size > 2000) attempts.clear();
    }
    const bucket = attempts.get(ip) || { count: 0, resetAt: now + 60_000 };
    if (now > bucket.resetAt) {
      bucket.count = 0;
      bucket.resetAt = now + 60_000;
    }
    bucket.count += 1;
    attempts.set(ip, bucket);
    return bucket.count <= 20;
  }

  async function resolveValidShare(token) {
    if (!token || token.length < 16 || typeof vaultRepo?.findNoteShareByToken !== 'function') return null;
    const share = await vaultRepo.findNoteShareByToken(token);
    if (!share) return null;
    if (share.expiresAt && share.expiresAt < clock()) return null;
    const note = await vaultRepo.findNote({ vaultId: share.vaultId, noteId: share.noteId });
    if (!note) return null;
    const obj = await objects.getVersion({ vaultId: share.vaultId, noteId: note.id, version: note.currentVersion });
    if (!obj || typeof obj.content !== 'string') return null;
    if (isLockedNote(obj.content)) return null;
    return { share, note, content: obj.content };
  }

  router.use((req, res, next) => {
    res.set('Content-Security-Policy', SHARE_CSP);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });

  router.get('/:token', async (req, res, next) => {
    try {
      const resolved = await resolveValidShare(req.params.token);
      if (!resolved) {
        res.status(404).type('text/html; charset=utf-8').send(wrapDocument('Not found', '<h1>Note not found</h1><p>This link is invalid, expired, or has been revoked.</p>'));
        return;
      }
      const secret = getCookieSecret();
      if (!isAuthorizedShare(req, resolved.share, secret)) {
        res.status(401).type('text/html; charset=utf-8').send(passwordPageHtml(resolved.share.token));
        return;
      }
      const token = encodeURIComponent(resolved.share.token);
      const rewriteAsset = (rawUrl) => {
        const cleaned = safeDecode(String(rawUrl || '').split('?')[0].split('#')[0]) || String(rawUrl || '').split('?')[0].split('#')[0];
        const m = /(?:^|\/)_attachments\/([^/]+)$/i.exec(cleaned);
        if (!m) return null;
        return `/s/${token}/asset/${encodeURIComponent(m[1])}`;
      };
      const html = renderPrintableNote(
        { path: resolved.note.path, content: resolved.content },
        {
          footer: 'Shared via Monos Cloud',
          resolveImage: rewriteAsset,
          resolveLink: rewriteAsset,
        },
      );
      res.status(200).type('text/html; charset=utf-8').send(html);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:token', express.urlencoded({ extended: false, limit: '2kb' }), async (req, res, next) => {
    try {
      const ip = String(req.ip || 'local');
      if (!checkRateLimit(ip)) {
        res.status(429).type('text/html; charset=utf-8').send(passwordPageHtml(req.params.token, 'Too many attempts. Please wait a minute.'));
        return;
      }
      const resolved = await resolveValidShare(req.params.token);
      if (!resolved) {
        res.status(404).type('text/html; charset=utf-8').send(wrapDocument('Not found', '<h1>Note not found</h1>'));
        return;
      }
      if (resolved.share.passwordHash && !verifySharePassword(req.body?.password, resolved.share.passwordHash)) {
        res.status(403).type('text/html; charset=utf-8').send(passwordPageHtml(resolved.share.token, 'Incorrect password.'));
        return;
      }
      if (resolved.share.passwordHash) {
        const name = cookieNameFor(resolved.share.token);
        const val = cookieValueFor(resolved.share.token, resolved.share.passwordHash, getCookieSecret());
        const secure = config?.isProduction ? '; Secure' : '';
        res.set('Set-Cookie', `${name}=${val}; HttpOnly; SameSite=Lax; Path=/s/${encodeURIComponent(resolved.share.token)}${secure}`);
      }
      res.redirect(303, `/s/${encodeURIComponent(resolved.share.token)}`);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:token/asset/:name', async (req, res, next) => {
    try {
      const resolved = await resolveValidShare(req.params.token);
      if (!resolved) throw new CloudError(404, 'not_found', 'Shared asset not found');
      if (!isAuthorizedShare(req, resolved.share, getCookieSecret())) {
        throw new CloudError(401, 'unauthorized', 'Password required');
      }
      // Express already percent-decodes req.params.name once.
      const requestedName = String(req.params.name || '');
      if (!requestedName || requestedName.includes('/') || requestedName.includes('..')) {
        throw new CloudError(400, 'invalid_path', 'Invalid asset name');
      }
      const referenced = extractAttachmentRefs(resolved.content);
      if (!referenced.has(requestedName)) {
        throw new CloudError(404, 'not_found', 'Asset is not referenced by this note');
      }
      const noteDir = resolved.note.path.includes('/') ? resolved.note.path.slice(0, resolved.note.path.lastIndexOf('/')) : '';
      const candidatePath = noteDir ? `${noteDir}/_attachments/${requestedName}` : `_attachments/${requestedName}`;
      const allAtts = await vaultRepo.listAttachments({ vaultId: resolved.share.vaultId });
      const item = allAtts.find((a) => a.path === candidatePath) || allAtts.find((a) => a.name === requestedName);
      if (!item) throw new CloudError(404, 'not_found', 'Asset not found');
      const data = await objects.getBlob({ vaultId: resolved.share.vaultId, blobId: item.blobId });
      if (!data) throw new CloudError(404, 'not_found', 'Asset data not found');
      res.set('Content-Type', item.mime || 'application/octet-stream');
      res.set('Cache-Control', 'private, max-age=300');
      res.set('X-Content-Type-Options', 'nosniff');
      res.send(data);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
