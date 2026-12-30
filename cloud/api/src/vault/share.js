import crypto from 'node:crypto';
import express from 'express';
import { CloudError } from '../errors.js';
import { extractAttachmentRefs } from './links.js';
import { markdownToSafeHtml, renderPrintableNote, wrapDocument } from './print.js';
import { isLockedNote } from './lock.js';
import { parseFrontmatter } from '../../../../webui/frontend/src/lib/frontmatter.js';

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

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

export function verifySharePassword(password, stored) {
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

function folderCookieNameFor(token) {
  return `monos_fshare_${crypto.createHash('sha256').update(token).digest('hex').slice(0, 16)}`;
}

function isAuthorizedFolderShare(req, share, secret) {
  if (!share.passwordHash) return true;
  const given = Buffer.from(readCookie(req, folderCookieNameFor(share.token)), 'utf8');
  const expected = Buffer.from(cookieValueFor(`folder:${share.token}`, share.passwordHash, secret), 'utf8');
  if (given.length === 0 || given.length !== expected.length) return false;
  return crypto.timingSafeEqual(given, expected);
}

function passwordPageHtml(actionUrl, title = 'Protected note', errorMessage = '') {
  const err = errorMessage ? `<p style="color:#b52b27;margin:0 0 1rem;">${escapeHtml(errorMessage)}</p>` : '';
  return wrapDocument(
    title,
    `<form method="POST" action="${escapeHtml(actionUrl)}" style="max-width:22rem;margin:4rem auto;padding:1.5rem;border:1px solid #ddd3c2;border-radius:10px;background:#fff;">
      <h1 style="font-size:1.3rem;margin:0 0 0.75rem;">${escapeHtml(title)}</h1>
      <p style="color:#665c54;font-size:0.9rem;margin:0 0 1rem;">Enter the password to open this link.</p>
      ${err}
      <input type="password" name="password" autofocus required placeholder="Password" style="width:100%;box-sizing:border-box;padding:0.55rem 0.75rem;border:1px solid #cfc4b2;border-radius:6px;margin-bottom:0.75rem;font-size:1rem;">
      <button type="submit" style="width:100%;padding:0.6rem 1rem;border:0;border-radius:6px;background:#b55319;color:#fff;font-size:0.95rem;cursor:pointer;">Open</button>
    </form>`,
  );
}

function buildFolderTree(entries) {
  const root = { dirs: new Map(), notes: [] };
  for (const entry of entries) {
    const parts = entry.relPath.split('/');
    let cur = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i];
      if (!cur.dirs.has(seg)) cur.dirs.set(seg, { dirs: new Map(), notes: [] });
      cur = cur.dirs.get(seg);
    }
    cur.notes.push(entry);
  }
  return root;
}

function renderTreeHtml(node, tokenEnc, activeNoteId) {
  let html = '<ul class="site-tree">';
  const dirNames = [...node.dirs.keys()].sort((a, b) => a.localeCompare(b));
  for (const dirName of dirNames) {
    html += `<li class="site-dir"><div class="site-dir-name">${escapeHtml(dirName)}</div>${renderTreeHtml(node.dirs.get(dirName), tokenEnc, activeNoteId)}</li>`;
  }
  const sortedNotes = [...node.notes].sort((a, b) => a.title.localeCompare(b.title));
  for (const item of sortedNotes) {
    const active = item.id === activeNoteId ? ' class="active"' : '';
    html += `<li><a${active} href="/s/f/${tokenEnc}/p/${encodeURIComponent(item.id)}">${escapeHtml(item.title)}</a></li>`;
  }
  html += '</ul>';
  return html;
}

const SITE_CSS = `
  .site-shell { display: grid; grid-template-columns: 16rem minmax(0, 1fr); min-height: 100vh; }
  .site-nav { background: #f2ece0; border-right: 1px solid #e2d9c8; padding: 1.5rem 1rem; font-family: ui-sans-serif, system-ui, sans-serif; font-size: 0.9rem; }
  .site-brand { font-family: Georgia, serif; font-size: 1.15rem; font-weight: 700; margin: 0 0 1rem; color: #2a241f; text-decoration: none; display: block; }
  .site-tree { list-style: none; padding: 0; margin: 0; }
  .site-tree .site-tree { padding-left: 0.9rem; margin-top: 0.25rem; }
  .site-dir-name { font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.08em; color: #756b62; margin: 0.75rem 0 0.25rem; }
  .site-tree a { display: block; padding: 0.3rem 0.5rem; border-radius: 6px; color: #3c342e; text-decoration: none; }
  .site-tree a:hover { background: #e8dfd0; }
  .site-tree a.active { background: #e2d5bf; color: #1c1714; font-weight: 600; }
  .site-main { max-width: 48rem; width: 100%; margin: 0 auto; padding: 2.5rem 2rem; box-sizing: border-box; }
  .site-pager { display: flex; justify-content: space-between; gap: 1rem; margin-top: 2.5rem; padding-top: 1rem; border-top: 1px solid #e2d9c8; font-family: ui-sans-serif, system-ui, sans-serif; font-size: 0.88rem; }
  .site-pager a { color: #b55319; text-decoration: none; }
  .site-copy { color: #b55319; text-decoration: none; font-weight: 500; }
  .site-mobile-menu { display: none; }
  @media (max-width: 780px) {
    .site-shell { grid-template-columns: 1fr; }
    .site-nav { border-right: 0; border-bottom: 1px solid #e2d9c8; padding: 0.75rem 1rem; }
    .site-desktop-tree { display: none; }
    .site-mobile-menu { display: block; }
    .site-mobile-menu summary { cursor: pointer; font-weight: 600; color: #2a241f; padding: 0.25rem 0; }
    .site-main { padding: 1.5rem 1rem; }
  }
  @media print { .site-nav, .site-pager, .share-footer { display: none; } .site-shell { display: block; } }
`;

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

  async function resolveValidFolderShare(token) {
    if (!token || token.length < 16 || typeof vaultRepo?.findFolderPublicShareByToken !== 'function') return null;
    const share = await vaultRepo.findFolderPublicShareByToken(token);
    if (!share) return null;
    if (share.expiresAt && share.expiresAt < clock()) return null;
    const prefix = `${share.folderPath}/`;
    const records = (await vaultRepo.listAllNotes({ vaultId: share.vaultId }))
      .filter((r) => r.path.startsWith(prefix))
      .sort((a, b) => a.path.localeCompare(b.path));
    const entries = [];
    for (const rec of records) {
      const obj = await objects.getVersion({ vaultId: share.vaultId, noteId: rec.id, version: rec.currentVersion });
      if (!obj || typeof obj.content !== 'string' || isLockedNote(obj.content)) continue;
      const relPath = rec.path.slice(prefix.length);
      const fm = parseFrontmatter(obj.content);
      const stem = relPath.split('/').pop().replace(/\.md$/i, '');
      entries.push({
        id: rec.id,
        path: rec.path,
        relPath,
        relNoExt: relPath.replace(/\.md$/i, ''),
        stem,
        title: fm.title || stem,
        content: obj.content,
      });
    }
    return { share, entries };
  }

  function renderFolderSitePage({ share, entries, activeEntry }) {
    const tokenEnc = encodeURIComponent(share.token);
    const siteTitle = share.title || share.folderPath.split('/').pop() || 'Monos';
    const treeHtml = renderTreeHtml(buildFolderTree(entries), tokenEnc, activeEntry?.id || '');
    const byRel = new Map();
    const byStem = new Map();
    for (const e of entries) {
      byRel.set(e.relNoExt.toLowerCase(), e);
      const sk = e.stem.toLowerCase();
      if (!byStem.has(sk)) byStem.set(sk, []);
      byStem.get(sk).push(e);
    }
    const resolveTargetEntry = (rawTarget) => {
      const cleaned = safeDecode(String(rawTarget || '').split('#')[0].split('?')[0]) || String(rawTarget || '').split('#')[0].split('?')[0];
      const norm = cleaned.replace(/^\.?\//, '').replace(/\.md$/i, '').trim().toLowerCase();
      if (!norm) return null;
      if (byRel.has(norm)) return byRel.get(norm);
      const matches = byStem.get(norm.split('/').pop()) || [];
      return matches.length === 1 ? matches[0] : null;
    };

    const resolveAsset = (rawUrl) => {
      if (!activeEntry) return null;
      const cleaned = safeDecode(String(rawUrl || '').split('?')[0].split('#')[0]) || String(rawUrl || '').split('?')[0].split('#')[0];
      const m = /(?:^|\/)_attachments\/([^/]+)$/i.exec(cleaned);
      if (!m) return null;
      return `/s/f/${tokenEnc}/asset/${encodeURIComponent(activeEntry.id)}/${encodeURIComponent(m[1])}`;
    };

    const resolveLink = (rawUrl) => {
      const asset = resolveAsset(rawUrl);
      if (asset) return asset;
      if (/^(?:https?:|mailto:|#)/i.test(String(rawUrl || ''))) return null;
      if (/\.md(?:#.*)?$/i.test(String(rawUrl || ''))) {
        const hit = resolveTargetEntry(rawUrl);
        if (hit) return `/s/f/${tokenEnc}/p/${encodeURIComponent(hit.id)}`;
      }
      return null;
    };

    const resolveWikiLink = (target, label) => {
      const hit = resolveTargetEntry(target);
      if (!hit) return null;
      return { href: `/s/f/${tokenEnc}/p/${encodeURIComponent(hit.id)}`, label: label || hit.title };
    };

    let mainHtml;
    let pagerHtml = '';
    if (!activeEntry) {
      mainHtml = `<article><h1>${escapeHtml(siteTitle)}</h1><p>No published notes in this section yet.</p></article>`;
    } else {
      const idx = entries.findIndex((e) => e.id === activeEntry.id);
      const prev = idx > 0 ? entries[idx - 1] : null;
      const next = idx >= 0 && idx < entries.length - 1 ? entries[idx + 1] : null;
      const body = markdownToSafeHtml(activeEntry.content, { resolveImage: resolveAsset, resolveLink, resolveWikiLink });
      mainHtml = `<article><h1>${escapeHtml(activeEntry.title)}</h1>${body}</article>`;
      if (prev || next) {
        pagerHtml = `<div class="site-pager"><span>${prev ? `<a href="/s/f/${tokenEnc}/p/${encodeURIComponent(prev.id)}">&larr; ${escapeHtml(prev.title)}</a>` : ''}</span><span>${next ? `<a href="/s/f/${tokenEnc}/p/${encodeURIComponent(next.id)}">${escapeHtml(next.title)} &rarr;</a>` : ''}</span></div>`;
      }
    }

    const copyLink = share.allowCopy
      ? ` &nbsp;|&nbsp; <a class="site-copy" href="/?copyShare=${tokenEnc}&kind=folder">Copy section to my Monos</a>`
      : '';
    const shell = `<div class="site-shell">
      <nav class="site-nav" aria-label="${escapeHtml(siteTitle)}">
        <a class="site-brand" href="/s/f/${tokenEnc}">${escapeHtml(siteTitle)}</a>
        <div class="site-desktop-tree">${treeHtml}</div>
        <details class="site-mobile-menu"><summary>Pages (${entries.length})</summary>${treeHtml}</details>
      </nav>
      <main class="site-main">${mainHtml}${pagerHtml}<footer class="share-footer">Published via Monos Cloud${copyLink}</footer></main>
    </div>`;
    return wrapDocument(activeEntry ? `${activeEntry.title} - ${siteTitle}` : siteTitle, shell, {
      extraCss: SITE_CSS,
      rawLayout: true,
    });
  }

  function pickDefaultFolderEntry(entries) {
    const idx = entries.find((e) => /^(?:index|readme)\.md$/i.test(e.relPath.split('/').pop()));
    return idx || entries[0] || null;
  }

  router.use((req, res, next) => {
    res.set('Content-Security-Policy', SHARE_CSP);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });

  // --- Public Folder Mini-Sites (`/s/f/:token/...`, registered BEFORE `/:token`) ---
  router.get('/f/:token', async (req, res, next) => {
    try {
      const resolved = await resolveValidFolderShare(req.params.token);
      if (!resolved) {
        res.status(404).type('text/html; charset=utf-8').send(wrapDocument('Not found', '<h1>Section not found</h1><p>This link is invalid, expired, or has been revoked.</p>'));
        return;
      }
      if (!isAuthorizedFolderShare(req, resolved.share, getCookieSecret())) {
        res.status(401).type('text/html; charset=utf-8').send(passwordPageHtml(`/s/f/${encodeURIComponent(resolved.share.token)}`, 'Protected section'));
        return;
      }
      const activeEntry = pickDefaultFolderEntry(resolved.entries);
      res.status(200).type('text/html; charset=utf-8').send(renderFolderSitePage({ ...resolved, activeEntry }));
    } catch (err) {
      next(err);
    }
  });

  router.post('/f/:token', express.urlencoded({ extended: false, limit: '2kb' }), async (req, res, next) => {
    try {
      const ip = String(req.ip || 'local');
      if (!checkRateLimit(ip)) {
        res.status(429).type('text/html; charset=utf-8').send(passwordPageHtml(`/s/f/${encodeURIComponent(req.params.token)}`, 'Protected section', 'Too many attempts. Please wait a minute.'));
        return;
      }
      const resolved = await resolveValidFolderShare(req.params.token);
      if (!resolved) {
        res.status(404).type('text/html; charset=utf-8').send(wrapDocument('Not found', '<h1>Section not found</h1>'));
        return;
      }
      if (resolved.share.passwordHash && !verifySharePassword(req.body?.password, resolved.share.passwordHash)) {
        res.status(403).type('text/html; charset=utf-8').send(passwordPageHtml(`/s/f/${encodeURIComponent(resolved.share.token)}`, 'Protected section', 'Incorrect password.'));
        return;
      }
      if (resolved.share.passwordHash) {
        const name = folderCookieNameFor(resolved.share.token);
        const val = cookieValueFor(`folder:${resolved.share.token}`, resolved.share.passwordHash, getCookieSecret());
        const secure = config?.isProduction ? '; Secure' : '';
        res.set('Set-Cookie', `${name}=${val}; HttpOnly; SameSite=Lax; Path=/s/f/${encodeURIComponent(resolved.share.token)}${secure}`);
      }
      res.redirect(303, `/s/f/${encodeURIComponent(resolved.share.token)}`);
    } catch (err) {
      next(err);
    }
  });

  router.get('/f/:token/p/:noteId', async (req, res, next) => {
    try {
      const resolved = await resolveValidFolderShare(req.params.token);
      if (!resolved) {
        res.status(404).type('text/html; charset=utf-8').send(wrapDocument('Not found', '<h1>Section not found</h1>'));
        return;
      }
      if (!isAuthorizedFolderShare(req, resolved.share, getCookieSecret())) {
        res.status(401).type('text/html; charset=utf-8').send(passwordPageHtml(`/s/f/${encodeURIComponent(resolved.share.token)}`, 'Protected section'));
        return;
      }
      const activeEntry = resolved.entries.find((e) => e.id === req.params.noteId);
      if (!activeEntry) {
        res.status(404).type('text/html; charset=utf-8').send(wrapDocument('Not found', '<h1>Page not found</h1>'));
        return;
      }
      res.status(200).type('text/html; charset=utf-8').send(renderFolderSitePage({ ...resolved, activeEntry }));
    } catch (err) {
      next(err);
    }
  });

  router.get('/f/:token/asset/:noteId/:name', async (req, res, next) => {
    try {
      const resolved = await resolveValidFolderShare(req.params.token);
      if (!resolved) throw new CloudError(404, 'not_found', 'Shared asset not found');
      if (!isAuthorizedFolderShare(req, resolved.share, getCookieSecret())) {
        throw new CloudError(401, 'unauthorized', 'Password required');
      }
      const entry = resolved.entries.find((e) => e.id === req.params.noteId);
      if (!entry) throw new CloudError(404, 'not_found', 'Shared page not found');
      const requestedName = String(req.params.name || '');
      if (!requestedName || requestedName.includes('/') || requestedName.includes('..')) {
        throw new CloudError(400, 'invalid_path', 'Invalid asset name');
      }
      const referenced = extractAttachmentRefs(entry.content);
      if (!referenced.has(requestedName)) {
        throw new CloudError(404, 'not_found', 'Asset is not referenced by this page');
      }
      const noteDir = entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : '';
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

  // --- Single-Note Public Share ---
  router.get('/:token', async (req, res, next) => {
    try {
      const resolved = await resolveValidShare(req.params.token);
      if (!resolved) {
        res.status(404).type('text/html; charset=utf-8').send(wrapDocument('Not found', '<h1>Note not found</h1><p>This link is invalid, expired, or has been revoked.</p>'));
        return;
      }
      const secret = getCookieSecret();
      if (!isAuthorizedShare(req, resolved.share, secret)) {
        res.status(401).type('text/html; charset=utf-8').send(passwordPageHtml(`/s/${encodeURIComponent(resolved.share.token)}`, 'Protected note'));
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
          footer: `Shared via Monos Cloud &nbsp;|&nbsp; <a href="/?copyShare=${token}&kind=note" style="color:#b55319;text-decoration:none;">Copy to my Monos</a>`,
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
        res.status(429).type('text/html; charset=utf-8').send(passwordPageHtml(`/s/${encodeURIComponent(req.params.token)}`, 'Protected note', 'Too many attempts. Please wait a minute.'));
        return;
      }
      const resolved = await resolveValidShare(req.params.token);
      if (!resolved) {
        res.status(404).type('text/html; charset=utf-8').send(wrapDocument('Not found', '<h1>Note not found</h1>'));
        return;
      }
      if (resolved.share.passwordHash && !verifySharePassword(req.body?.password, resolved.share.passwordHash)) {
        res.status(403).type('text/html; charset=utf-8').send(passwordPageHtml(`/s/${encodeURIComponent(resolved.share.token)}`, 'Protected note', 'Incorrect password.'));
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
