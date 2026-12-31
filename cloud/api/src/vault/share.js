import crypto from 'node:crypto';
import express from 'express';
import { CloudError } from '../errors.js';
import { extractAttachmentRefs } from './links.js';
import { extractPlainExcerpt, markdownToSafeHtml, renderPrintableNote, wrapDocument } from './print.js';
import { isLockedNote } from './lock.js';
import { parseFrontmatter } from '../../../../webui/frontend/src/lib/frontmatter.js';

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const SHARE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data: https: http:; font-src 'none'; script-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const PUBLIC_STRINGS = {
  ru: {
    publishedVia: 'Опубликовано в Monos Cloud',
    sharedVia: 'Опубликовано в Monos Cloud',
    copySection: 'Скопировать раздел в мой Monos',
    copyNote: 'Скопировать заметку в мой Monos',
    pages: (n) => `Страницы (${n})`,
    searchPlaceholder: 'Поиск по разделу…',
    searchBtn: 'Найти',
    searchResults: (q, n) => `Результаты для «${q}» (${n})`,
    noResults: 'Ничего не найдено',
    resetSearch: 'Сбросить поиск',
    emptySection: 'В этом разделе пока нет опубликованных заметок',
    theme: 'Тема',
    protectedSection: 'Раздел защищён паролем',
    protectedNote: 'Заметка защищена паролем',
    enterPassword: 'Введите пароль, чтобы открыть ссылку',
    passwordPlaceholder: 'Пароль',
    open: 'Открыть',
    wrongPassword: 'Неверный пароль',
    tooManyAttempts: 'Слишком много попыток. Подождите минуту',
    notFoundTitle: 'Не найдено',
    sectionNotFound: 'Раздел не найден',
    noteNotFound: 'Заметка не найдена',
    pageNotFound: 'Страница не найдена',
    invalidLink: 'Ссылка недействительна, устарела или была отозвана',
  },
  en: {
    publishedVia: 'Published via Monos Cloud',
    sharedVia: 'Shared via Monos Cloud',
    copySection: 'Copy section to my Monos',
    copyNote: 'Copy to my Monos',
    pages: (n) => `Pages (${n})`,
    searchPlaceholder: 'Search section…',
    searchBtn: 'Search',
    searchResults: (q, n) => `Results for "${q}" (${n})`,
    noResults: 'No matching pages found',
    resetSearch: 'Clear search',
    emptySection: 'No published notes in this section yet',
    theme: 'Theme',
    protectedSection: 'Protected section',
    protectedNote: 'Protected note',
    enterPassword: 'Enter the password to open this link',
    passwordPlaceholder: 'Password',
    open: 'Open',
    wrongPassword: 'Incorrect password',
    tooManyAttempts: 'Too many attempts. Please wait a minute',
    notFoundTitle: 'Not found',
    sectionNotFound: 'Section not found',
    noteNotFound: 'Note not found',
    pageNotFound: 'Page not found',
    invalidLink: 'This link is invalid, expired, or has been revoked',
  },
};

function pickLang(share, req) {
  if (share?.lang === 'en') return 'en';
  if (share?.lang === 'ru') return 'ru';
  const header = String(req?.headers?.['accept-language'] || '').toLowerCase();
  if (header.startsWith('en')) return 'en';
  return 'ru';
}

function getStrings(lang) {
  return PUBLIC_STRINGS[lang === 'en' ? 'en' : 'ru'];
}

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

function buildPublicOrigin(req, config) {
  const allowed = Array.isArray(config?.allowedOrigins) ? config.allowedOrigins[0] : '';
  const host = String(req?.headers?.host || '').trim();
  if (host) {
    const proto = String(req?.headers?.['x-forwarded-proto'] || req?.protocol || (config?.isProduction ? 'https' : 'http')).split(',')[0].trim();
    return `${proto === 'https' ? 'https' : 'http'}://${host}`;
  }
  return allowed || '';
}

function passwordPageHtml(actionUrl, { lang = 'ru', isSection = false, errorMessage = '' } = {}) {
  const t = getStrings(lang);
  const title = isSection ? t.protectedSection : t.protectedNote;
  const err = errorMessage ? `<p style="color:#b52b27;margin:0 0 1rem;">${escapeHtml(errorMessage)}</p>` : '';
  return wrapDocument(
    title,
    `<form method="POST" action="${escapeHtml(actionUrl)}" style="max-width:22rem;margin:4rem auto;padding:1.5rem;border:1px solid var(--pub-border);border-radius:10px;background:var(--pub-surface);">
      <h1 style="font-size:1.3rem;margin:0 0 0.75rem;">${escapeHtml(title)}</h1>
      <p style="color:var(--pub-muted);font-size:0.9rem;margin:0 0 1rem;">${escapeHtml(t.enterPassword)}</p>
      ${err}
      <input type="password" name="password" autofocus required placeholder="${escapeHtml(t.passwordPlaceholder)}" style="width:100%;box-sizing:border-box;padding:0.55rem 0.75rem;border:1px solid var(--pub-border);background:var(--pub-bg);color:var(--pub-text);border-radius:6px;margin-bottom:0.75rem;font-size:1rem;">
      <button type="submit" style="width:100%;padding:0.6rem 1rem;border:0;border-radius:6px;background:var(--pub-accent);color:#fff;font-size:0.95rem;cursor:pointer;">${escapeHtml(t.open)}</button>
    </form>`,
    {
      lang,
      meta: { title, type: 'website' },
    },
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

function renderTreeHtml(node, basePrefix, activeNoteId) {
  let html = '<ul class="site-tree">';
  const dirNames = [...node.dirs.keys()].sort((a, b) => a.localeCompare(b));
  for (const dirName of dirNames) {
    html += `<li class="site-dir"><div class="site-dir-name">${escapeHtml(dirName)}</div>${renderTreeHtml(node.dirs.get(dirName), basePrefix, activeNoteId)}</li>`;
  }
  const sortedNotes = [...node.notes].sort((a, b) => a.title.localeCompare(b.title));
  for (const item of sortedNotes) {
    const active = item.id === activeNoteId ? ' class="active"' : '';
    html += `<li><a${active} href="${basePrefix}/p/${encodeURIComponent(item.id)}">${escapeHtml(item.title)}</a></li>`;
  }
  html += '</ul>';
  return html;
}

function highlightQuery(text, query) {
  const raw = String(text ?? '');
  const q = String(query ?? '').trim();
  if (!q) return escapeHtml(raw);
  const lower = raw.toLowerCase();
  const qLower = q.toLowerCase();
  let out = '';
  let idx = 0;
  let pos = lower.indexOf(qLower, idx);
  while (pos !== -1) {
    out += escapeHtml(raw.slice(idx, pos));
    out += `<mark>${escapeHtml(raw.slice(pos, pos + q.length))}</mark>`;
    idx = pos + q.length;
    pos = lower.indexOf(qLower, idx);
  }
  out += escapeHtml(raw.slice(idx));
  return out;
}

function searchFolderEntries(entries, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const results = [];
  for (const entry of entries) {
    const titleLower = entry.title.toLowerCase();
    const plain = extractPlainExcerpt(entry.content, 4000);
    const bodyLower = plain.toLowerCase();
    const titleIdx = titleLower.indexOf(q);
    const bodyIdx = bodyLower.indexOf(q);
    if (titleIdx === -1 && bodyIdx === -1) continue;
    let snippet;
    if (bodyIdx !== -1) {
      const start = Math.max(0, bodyIdx - 50);
      const end = Math.min(plain.length, bodyIdx + q.length + 110);
      snippet = `${start > 0 ? '…' : ''}${plain.slice(start, end)}${end < plain.length ? '…' : ''}`;
    } else {
      snippet = plain.slice(0, 140);
    }
    results.push({ entry, snippet, score: titleIdx !== -1 ? 0 : 1 });
  }
  return results.sort((a, b) => a.score - b.score || a.entry.title.localeCompare(b.entry.title));
}

function pickDefaultFolderEntry(entries) {
  const idx = entries.find((e) => /^(?:index|readme)\.md$/i.test(e.relPath.split('/').pop()));
  return idx || entries[0] || null;
}

const SITE_CSS = `
  .site-shell { display: grid; grid-template-columns: 17rem minmax(0, 1fr); min-height: 100vh; }
  .site-nav { background: var(--pub-surface); border-right: 1px solid var(--pub-border); padding: 1.25rem 1rem; font-family: ui-sans-serif, system-ui, sans-serif; font-size: 0.9rem; display: flex; flex-direction: column; gap: 0.85rem; }
  .site-nav-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
  .site-brand { font-family: Georgia, serif; font-size: 1.1rem; font-weight: 700; margin: 0; color: var(--pub-text-strong); text-decoration: none; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .site-search { display: flex; gap: 0.35rem; }
  .site-search input { flex: 1; min-width: 0; padding: 0.35rem 0.55rem; font-size: 0.82rem; border-radius: 6px; border: 1px solid var(--pub-border); background: var(--pub-bg); color: var(--pub-text); }
  .site-search button { padding: 0.35rem 0.6rem; font-size: 0.8rem; border-radius: 6px; border: 1px solid var(--pub-border); background: var(--pub-bg); color: var(--pub-text-strong); cursor: pointer; }
  .site-search button:hover { background: var(--pub-surface-hover); }
  .site-tree { list-style: none; padding: 0; margin: 0; }
  .site-tree .site-tree { padding-left: 0.9rem; margin-top: 0.25rem; }
  .site-dir-name { font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.08em; color: var(--pub-muted); margin: 0.75rem 0 0.25rem; }
  .site-tree a { display: block; padding: 0.3rem 0.5rem; border-radius: 6px; color: var(--pub-text); text-decoration: none; }
  .site-tree a:hover { background: var(--pub-surface-hover); }
  .site-tree a.active { background: var(--pub-surface-active); color: var(--pub-text-strong); font-weight: 600; }
  .site-main { max-width: 48rem; width: 100%; margin: 0 auto; padding: 2.5rem 2rem; box-sizing: border-box; }
  .site-search-results { display: flex; flex-direction: column; gap: 0.85rem; margin-top: 1.25rem; }
  .site-result-card { display: block; padding: 0.9rem 1rem; border-radius: 8px; border: 1px solid var(--pub-border); background: var(--pub-surface); text-decoration: none; color: inherit; }
  .site-result-card:hover { background: var(--pub-surface-hover); }
  .site-result-title { font-weight: 600; color: var(--pub-text-strong); margin: 0 0 0.25rem; }
  .site-result-snippet { margin: 0; font-size: 0.9rem; color: var(--pub-muted); font-family: ui-sans-serif, system-ui, sans-serif; }
  .site-reset { display: inline-block; margin-top: 0.5rem; font-family: ui-sans-serif, system-ui, sans-serif; font-size: 0.85rem; }
  .site-pager { display: flex; justify-content: space-between; gap: 1rem; margin-top: 2.5rem; padding-top: 1rem; border-top: 1px solid var(--pub-border); font-family: ui-sans-serif, system-ui, sans-serif; font-size: 0.88rem; }
  .site-pager a { color: var(--pub-accent); text-decoration: none; }
  .site-copy { color: var(--pub-accent); text-decoration: none; font-weight: 500; }
  .site-mobile-menu { display: none; }
  @media (max-width: 780px) {
    .site-shell { grid-template-columns: 1fr; }
    .site-nav { border-right: 0; border-bottom: 1px solid var(--pub-border); padding: 0.85rem 1rem; }
    .site-desktop-tree { display: none; }
    .site-mobile-menu { display: block; }
    .site-mobile-menu summary { cursor: pointer; font-weight: 600; color: var(--pub-text-strong); padding: 0.25rem 0; }
    .site-main { padding: 1.5rem 1rem; }
  }
  @media print { .site-nav, .site-pager, .share-footer { display: none; } .site-shell { display: block; } }
`;

export function createShareCredentials(password) {
  return password ? hashSharePassword(password) : null;
}

function createSharedHelpers({ vaultRepo, objects, config, clock }) {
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

  async function loadFolderEntries(share) {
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

  async function resolveValidFolderShare(token) {
    if (!token || token.length < 16 || typeof vaultRepo?.findFolderPublicShareByToken !== 'function') return null;
    const share = await vaultRepo.findFolderPublicShareByToken(token);
    if (!share) return null;
    if (share.expiresAt && share.expiresAt < clock()) return null;
    return loadFolderEntries(share);
  }

  async function resolveValidFolderShareByDomain(domain) {
    if (!domain || typeof vaultRepo?.findFolderPublicShareByDomain !== 'function') return null;
    const share = await vaultRepo.findFolderPublicShareByDomain(domain);
    if (!share) return null;
    if (share.expiresAt && share.expiresAt < clock()) return null;
    return loadFolderEntries(share);
  }

  function renderFolderSitePage({ share, entries, activeEntry, basePrefix, req, query = '' }) {
    const lang = pickLang(share, req);
    const t = getStrings(lang);
    const tokenEnc = encodeURIComponent(share.token);
    const siteTitle = share.title || share.folderPath.split('/').pop() || 'Monos';
    const cleanQuery = String(query || '').trim();
    const homeHref = basePrefix || '/';
    const treeHtml = renderTreeHtml(buildFolderTree(entries), basePrefix, cleanQuery ? '' : (activeEntry?.id || ''));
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
      return `${basePrefix}/asset/${encodeURIComponent(activeEntry.id)}/${encodeURIComponent(m[1])}`;
    };

    const resolveLink = (rawUrl) => {
      const asset = resolveAsset(rawUrl);
      if (asset) return asset;
      if (/^(?:https?:|mailto:|#)/i.test(String(rawUrl || ''))) return null;
      if (/\.md(?:#.*)?$/i.test(String(rawUrl || ''))) {
        const hit = resolveTargetEntry(rawUrl);
        if (hit) return `${basePrefix}/p/${encodeURIComponent(hit.id)}`;
      }
      return null;
    };

    const resolveWikiLink = (target, label) => {
      const hit = resolveTargetEntry(target);
      if (!hit) return null;
      return { href: `${basePrefix}/p/${encodeURIComponent(hit.id)}`, label: label || hit.title };
    };

    let mainHtml;
    let pagerHtml = '';
    if (cleanQuery) {
      const hits = searchFolderEntries(entries, cleanQuery);
      const cards = hits.length
        ? hits.map(({ entry, snippet }) => `<a class="site-result-card" href="${basePrefix}/p/${encodeURIComponent(entry.id)}"><p class="site-result-title">${highlightQuery(entry.title, cleanQuery)}</p><p class="site-result-snippet">${highlightQuery(snippet, cleanQuery)}</p></a>`).join('\n')
        : `<p>${escapeHtml(t.noResults)}</p>`;
      mainHtml = `<article><h1>${escapeHtml(t.searchResults(cleanQuery, hits.length))}</h1><a class="site-reset" href="${escapeHtml(homeHref)}">${escapeHtml(t.resetSearch)}</a><div class="site-search-results">${cards}</div></article>`;
    } else if (!activeEntry) {
      mainHtml = `<article><h1>${escapeHtml(siteTitle)}</h1><p>${escapeHtml(t.emptySection)}</p></article>`;
    } else {
      const idx = entries.findIndex((e) => e.id === activeEntry.id);
      const prev = idx > 0 ? entries[idx - 1] : null;
      const next = idx >= 0 && idx < entries.length - 1 ? entries[idx + 1] : null;
      const body = markdownToSafeHtml(activeEntry.content, { resolveImage: resolveAsset, resolveLink, resolveWikiLink });
      mainHtml = `<article><h1>${escapeHtml(activeEntry.title)}</h1>${body}</article>`;
      if (prev || next) {
        pagerHtml = `<div class="site-pager"><span>${prev ? `<a href="${basePrefix}/p/${encodeURIComponent(prev.id)}">&larr; ${escapeHtml(prev.title)}</a>` : ''}</span><span>${next ? `<a href="${basePrefix}/p/${encodeURIComponent(next.id)}">${escapeHtml(next.title)} &rarr;</a>` : ''}</span></div>`;
      }
    }

    const appOrigin = Array.isArray(config?.allowedOrigins) && config.allowedOrigins[0] ? config.allowedOrigins[0] : '';
    const copyHref = basePrefix ? `/?copyShare=${tokenEnc}&kind=folder` : `${appOrigin}/?copyShare=${tokenEnc}&kind=folder`;
    const copyLink = share.allowCopy
      ? ` &nbsp;|&nbsp; <a class="site-copy" href="${escapeHtml(copyHref)}">${escapeHtml(t.copySection)}</a>`
      : '';

    const shell = `<div class="site-shell">
      <nav class="site-nav" aria-label="${escapeHtml(siteTitle)}">
        <div class="site-nav-head">
          <a class="site-brand" href="${escapeHtml(homeHref)}">${escapeHtml(siteTitle)}</a>
          <label class="pub-theme-label" for="monos-theme-toggle">${escapeHtml(t.theme)}</label>
        </div>
        <form class="site-search" method="GET" action="${escapeHtml(homeHref)}">
          <input type="search" name="q" value="${escapeHtml(cleanQuery)}" placeholder="${escapeHtml(t.searchPlaceholder)}" aria-label="${escapeHtml(t.searchPlaceholder)}">
          <button type="submit">${escapeHtml(t.searchBtn)}</button>
        </form>
        <div class="site-desktop-tree">${treeHtml}</div>
        <details class="site-mobile-menu"><summary>${escapeHtml(t.pages(entries.length))}</summary>${treeHtml}</details>
      </nav>
      <main class="site-main">${mainHtml}${pagerHtml}<footer class="share-footer">${escapeHtml(t.publishedVia)}${copyLink}</footer></main>
    </div>`;

    const origin = buildPublicOrigin(req, config);
    const pageUrl = activeEntry
      ? `${origin}${basePrefix}/p/${encodeURIComponent(activeEntry.id)}`
      : `${origin}${homeHref}`;
    const pageTitle = cleanQuery
      ? t.searchResults(cleanQuery, searchFolderEntries(entries, cleanQuery).length)
      : (activeEntry ? `${activeEntry.title} - ${siteTitle}` : siteTitle);
    const meta = share.passwordHash
      ? { title: siteTitle, type: 'website', siteName: 'Monos Cloud' }
      : {
          title: activeEntry && !cleanQuery ? activeEntry.title : siteTitle,
          description: activeEntry && !cleanQuery
            ? extractPlainExcerpt(activeEntry.content, 180)
            : siteTitle,
          type: 'article',
          url: origin ? pageUrl : '',
          siteName: siteTitle,
        };

    return wrapDocument(pageTitle, shell, {
      extraCss: SITE_CSS,
      rawLayout: true,
      lang,
      meta,
      themeToggle: true,
      themeToggleLabel: t.theme,
    });
  }

  async function serveFolderAsset(req, res, resolved, noteId, requestedName) {
    const entry = resolved.entries.find((e) => e.id === noteId);
    if (!entry) throw new CloudError(404, 'not_found', 'Shared page not found');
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
  }

  return {
    getCookieSecret,
    checkRateLimit,
    resolveValidFolderShare,
    resolveValidFolderShareByDomain,
    renderFolderSitePage,
    serveFolderAsset,
  };
}

export function createPublicShareRouter({ vaultRepo, objects, config, clock = () => Date.now() } = {}) {
  const router = express.Router();
  const helpers = createSharedHelpers({ vaultRepo, objects, config, clock });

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

  // --- Public Folder Mini-Sites (`/s/f/:token/...`, registered BEFORE `/:token`) ---
  router.get('/f/:token', async (req, res, next) => {
    try {
      const resolved = await helpers.resolveValidFolderShare(req.params.token);
      if (!resolved) {
        const lang = pickLang(null, req);
        const t = getStrings(lang);
        res.status(404).type('text/html; charset=utf-8').send(wrapDocument(t.notFoundTitle, `<h1>${escapeHtml(t.sectionNotFound)}</h1><p>${escapeHtml(t.invalidLink)}</p>`, { lang }));
        return;
      }
      const lang = pickLang(resolved.share, req);
      const tokenEnc = encodeURIComponent(resolved.share.token);
      if (!isAuthorizedFolderShare(req, resolved.share, helpers.getCookieSecret())) {
        res.status(401).type('text/html; charset=utf-8').send(passwordPageHtml(`/s/f/${tokenEnc}`, { lang, isSection: true }));
        return;
      }
      const query = typeof req.query.q === 'string' ? req.query.q : '';
      const activeEntry = query ? null : pickDefaultFolderEntry(resolved.entries);
      res.status(200).type('text/html; charset=utf-8').send(helpers.renderFolderSitePage({
        ...resolved,
        activeEntry,
        basePrefix: `/s/f/${tokenEnc}`,
        req,
        query,
      }));
    } catch (err) {
      next(err);
    }
  });

  router.post('/f/:token', express.urlencoded({ extended: false, limit: '2kb' }), async (req, res, next) => {
    try {
      const ip = String(req.ip || 'local');
      const fallbackLang = pickLang(null, req);
      if (!helpers.checkRateLimit(ip)) {
        res.status(429).type('text/html; charset=utf-8').send(passwordPageHtml(`/s/f/${encodeURIComponent(req.params.token)}`, {
          lang: fallbackLang,
          isSection: true,
          errorMessage: getStrings(fallbackLang).tooManyAttempts,
        }));
        return;
      }
      const resolved = await helpers.resolveValidFolderShare(req.params.token);
      if (!resolved) {
        const t = getStrings(fallbackLang);
        res.status(404).type('text/html; charset=utf-8').send(wrapDocument(t.notFoundTitle, `<h1>${escapeHtml(t.sectionNotFound)}</h1>`, { lang: fallbackLang }));
        return;
      }
      const lang = pickLang(resolved.share, req);
      const tokenEnc = encodeURIComponent(resolved.share.token);
      if (resolved.share.passwordHash && !verifySharePassword(req.body?.password, resolved.share.passwordHash)) {
        res.status(403).type('text/html; charset=utf-8').send(passwordPageHtml(`/s/f/${tokenEnc}`, {
          lang,
          isSection: true,
          errorMessage: getStrings(lang).wrongPassword,
        }));
        return;
      }
      if (resolved.share.passwordHash) {
        const name = folderCookieNameFor(resolved.share.token);
        const val = cookieValueFor(`folder:${resolved.share.token}`, resolved.share.passwordHash, helpers.getCookieSecret());
        const secure = config?.isProduction ? '; Secure' : '';
        res.set('Set-Cookie', `${name}=${val}; HttpOnly; SameSite=Lax; Path=/s/f/${tokenEnc}${secure}`);
      }
      res.redirect(303, `/s/f/${tokenEnc}`);
    } catch (err) {
      next(err);
    }
  });

  router.get('/f/:token/p/:noteId', async (req, res, next) => {
    try {
      const resolved = await helpers.resolveValidFolderShare(req.params.token);
      if (!resolved) {
        const lang = pickLang(null, req);
        const t = getStrings(lang);
        res.status(404).type('text/html; charset=utf-8').send(wrapDocument(t.notFoundTitle, `<h1>${escapeHtml(t.sectionNotFound)}</h1>`, { lang }));
        return;
      }
      const lang = pickLang(resolved.share, req);
      const tokenEnc = encodeURIComponent(resolved.share.token);
      if (!isAuthorizedFolderShare(req, resolved.share, helpers.getCookieSecret())) {
        res.status(401).type('text/html; charset=utf-8').send(passwordPageHtml(`/s/f/${tokenEnc}`, { lang, isSection: true }));
        return;
      }
      const activeEntry = resolved.entries.find((e) => e.id === req.params.noteId);
      if (!activeEntry) {
        const t = getStrings(lang);
        res.status(404).type('text/html; charset=utf-8').send(wrapDocument(t.notFoundTitle, `<h1>${escapeHtml(t.pageNotFound)}</h1>`, { lang }));
        return;
      }
      res.status(200).type('text/html; charset=utf-8').send(helpers.renderFolderSitePage({
        ...resolved,
        activeEntry,
        basePrefix: `/s/f/${tokenEnc}`,
        req,
      }));
    } catch (err) {
      next(err);
    }
  });

  router.get('/f/:token/asset/:noteId/:name', async (req, res, next) => {
    try {
      const resolved = await helpers.resolveValidFolderShare(req.params.token);
      if (!resolved) throw new CloudError(404, 'not_found', 'Shared asset not found');
      if (!isAuthorizedFolderShare(req, resolved.share, helpers.getCookieSecret())) {
        throw new CloudError(401, 'unauthorized', 'Password required');
      }
      await helpers.serveFolderAsset(req, res, resolved, req.params.noteId, String(req.params.name || ''));
    } catch (err) {
      next(err);
    }
  });

  // --- Single-Note Public Share ---
  router.get('/:token', async (req, res, next) => {
    try {
      const resolved = await resolveValidShare(req.params.token);
      if (!resolved) {
        const lang = pickLang(null, req);
        const t = getStrings(lang);
        res.status(404).type('text/html; charset=utf-8').send(wrapDocument(t.notFoundTitle, `<h1>${escapeHtml(t.noteNotFound)}</h1><p>${escapeHtml(t.invalidLink)}</p>`, { lang }));
        return;
      }
      const lang = pickLang(resolved.share, req);
      const t = getStrings(lang);
      const secret = helpers.getCookieSecret();
      const token = encodeURIComponent(resolved.share.token);
      if (!isAuthorizedShare(req, resolved.share, secret)) {
        res.status(401).type('text/html; charset=utf-8').send(passwordPageHtml(`/s/${token}`, { lang, isSection: false }));
        return;
      }
      const rewriteAsset = (rawUrl) => {
        const cleaned = safeDecode(String(rawUrl || '').split('?')[0].split('#')[0]) || String(rawUrl || '').split('?')[0].split('#')[0];
        const m = /(?:^|\/)_attachments\/([^/]+)$/i.exec(cleaned);
        if (!m) return null;
        return `/s/${token}/asset/${encodeURIComponent(m[1])}`;
      };
      const fm = parseFrontmatter(resolved.content);
      const noteTitle = fm.title || resolved.note.path.split('/').pop().replace(/\.md$/i, '');
      const origin = buildPublicOrigin(req, config);
      const meta = resolved.share.passwordHash
        ? { title: t.protectedNote, type: 'website', siteName: 'Monos Cloud' }
        : {
            title: noteTitle,
            description: extractPlainExcerpt(resolved.content, 180),
            type: 'article',
            url: origin ? `${origin}/s/${token}` : '',
            siteName: 'Monos Cloud',
          };
      const html = renderPrintableNote(
        { path: resolved.note.path, content: resolved.content },
        {
          footer: `${escapeHtml(t.sharedVia)} &nbsp;|&nbsp; <a href="/?copyShare=${token}&kind=note" style="color:var(--pub-accent);text-decoration:none;">${escapeHtml(t.copyNote)}</a>`,
          resolveImage: rewriteAsset,
          resolveLink: rewriteAsset,
          lang,
          meta,
          themeToggle: true,
          themeToggleLabel: t.theme,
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
      const fallbackLang = pickLang(null, req);
      if (!helpers.checkRateLimit(ip)) {
        res.status(429).type('text/html; charset=utf-8').send(passwordPageHtml(`/s/${encodeURIComponent(req.params.token)}`, {
          lang: fallbackLang,
          isSection: false,
          errorMessage: getStrings(fallbackLang).tooManyAttempts,
        }));
        return;
      }
      const resolved = await resolveValidShare(req.params.token);
      if (!resolved) {
        const t = getStrings(fallbackLang);
        res.status(404).type('text/html; charset=utf-8').send(wrapDocument(t.notFoundTitle, `<h1>${escapeHtml(t.noteNotFound)}</h1>`, { lang: fallbackLang }));
        return;
      }
      const lang = pickLang(resolved.share, req);
      const token = encodeURIComponent(resolved.share.token);
      if (resolved.share.passwordHash && !verifySharePassword(req.body?.password, resolved.share.passwordHash)) {
        res.status(403).type('text/html; charset=utf-8').send(passwordPageHtml(`/s/${token}`, {
          lang,
          isSection: false,
          errorMessage: getStrings(lang).wrongPassword,
        }));
        return;
      }
      if (resolved.share.passwordHash) {
        const name = cookieNameFor(resolved.share.token);
        const val = cookieValueFor(resolved.share.token, resolved.share.passwordHash, helpers.getCookieSecret());
        const secure = config?.isProduction ? '; Secure' : '';
        res.set('Set-Cookie', `${name}=${val}; HttpOnly; SameSite=Lax; Path=/s/${token}${secure}`);
      }
      res.redirect(303, `/s/${token}`);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:token/asset/:name', async (req, res, next) => {
    try {
      const resolved = await resolveValidShare(req.params.token);
      if (!resolved) throw new CloudError(404, 'not_found', 'Shared asset not found');
      if (!isAuthorizedShare(req, resolved.share, helpers.getCookieSecret())) {
        throw new CloudError(401, 'unauthorized', 'Password required');
      }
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

export function createCustomDomainMiddleware({ vaultRepo, objects, config, clock = () => Date.now() } = {}) {
  const helpers = createSharedHelpers({ vaultRepo, objects, config, clock });
  const reservedHosts = new Set(
    (Array.isArray(config?.allowedOrigins) ? config.allowedOrigins : [])
      .map((entry) => {
        try { return new URL(entry).hostname.toLowerCase(); } catch { return ''; }
      })
      .filter(Boolean),
  );
  const urlencoded = express.urlencoded({ extended: false, limit: '2kb' });

  return async (req, res, next) => {
    try {
      const host = String(req.hostname || req.headers.host || '').split(':')[0].trim().toLowerCase();
      if (!host || host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost') || reservedHosts.has(host)) {
        next();
        return;
      }
      if (req.path === '/api/cloud/health') {
        next();
        return;
      }
      const resolved = await helpers.resolveValidFolderShareByDomain(host);
      if (!resolved) {
        next();
        return;
      }

      res.set('Content-Security-Policy', SHARE_CSP);
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('X-Frame-Options', 'DENY');
      res.set('Referrer-Policy', 'no-referrer');

      const lang = pickLang(resolved.share, req);
      const t = getStrings(lang);

      if (req.method === 'POST' && req.path === '/') {
        urlencoded(req, res, async (err) => {
          if (err) { next(err); return; }
          try {
            const ip = String(req.ip || 'local');
            if (!helpers.checkRateLimit(ip)) {
              res.status(429).type('text/html; charset=utf-8').send(passwordPageHtml('/', {
                lang,
                isSection: true,
                errorMessage: t.tooManyAttempts,
              }));
              return;
            }
            if (resolved.share.passwordHash && !verifySharePassword(req.body?.password, resolved.share.passwordHash)) {
              res.status(403).type('text/html; charset=utf-8').send(passwordPageHtml('/', {
                lang,
                isSection: true,
                errorMessage: t.wrongPassword,
              }));
              return;
            }
            if (resolved.share.passwordHash) {
              const name = folderCookieNameFor(resolved.share.token);
              const val = cookieValueFor(`folder:${resolved.share.token}`, resolved.share.passwordHash, helpers.getCookieSecret());
              const secure = config?.isProduction ? '; Secure' : '';
              res.set('Set-Cookie', `${name}=${val}; HttpOnly; SameSite=Lax; Path=/${secure}`);
            }
            res.redirect(303, '/');
          } catch (innerErr) {
            next(innerErr);
          }
        });
        return;
      }

      if (req.method === 'GET' && req.path === '/') {
        if (!isAuthorizedFolderShare(req, resolved.share, helpers.getCookieSecret())) {
          res.status(401).type('text/html; charset=utf-8').send(passwordPageHtml('/', { lang, isSection: true }));
          return;
        }
        const query = typeof req.query.q === 'string' ? req.query.q : '';
        const activeEntry = query ? null : pickDefaultFolderEntry(resolved.entries);
        res.status(200).type('text/html; charset=utf-8').send(helpers.renderFolderSitePage({
          ...resolved,
          activeEntry,
          basePrefix: '',
          req,
          query,
        }));
        return;
      }

      const pageMatch = /^\/p\/([^/]+)$/.exec(req.path);
      if (req.method === 'GET' && pageMatch) {
        if (!isAuthorizedFolderShare(req, resolved.share, helpers.getCookieSecret())) {
          res.status(401).type('text/html; charset=utf-8').send(passwordPageHtml('/', { lang, isSection: true }));
          return;
        }
        const noteId = safeDecode(pageMatch[1]);
        const activeEntry = resolved.entries.find((e) => e.id === noteId);
        if (!activeEntry) {
          res.status(404).type('text/html; charset=utf-8').send(wrapDocument(t.notFoundTitle, `<h1>${escapeHtml(t.pageNotFound)}</h1>`, { lang }));
          return;
        }
        res.status(200).type('text/html; charset=utf-8').send(helpers.renderFolderSitePage({
          ...resolved,
          activeEntry,
          basePrefix: '',
          req,
        }));
        return;
      }

      const assetMatch = /^\/asset\/([^/]+)\/([^/]+)$/.exec(req.path);
      if (req.method === 'GET' && assetMatch) {
        if (!isAuthorizedFolderShare(req, resolved.share, helpers.getCookieSecret())) {
          throw new CloudError(401, 'unauthorized', 'Password required');
        }
        await helpers.serveFolderAsset(req, res, resolved, safeDecode(assetMatch[1]), safeDecode(assetMatch[2]));
        return;
      }

      res.status(404).type('text/html; charset=utf-8').send(wrapDocument(t.notFoundTitle, `<h1>${escapeHtml(t.pageNotFound)}</h1>`, { lang }));
    } catch (err) {
      next(err);
    }
  };
}
