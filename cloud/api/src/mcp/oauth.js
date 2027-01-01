import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { CloudError } from '../errors.js';
import { hashCode } from '../auth/codes.js';
import {
  authenticateSessionCookie,
  clearSessionCookie,
  rateLimit,
  sessionCookie,
} from '../auth/middleware.js';
import { readValidClock } from '../auth/time.js';
import { asyncRoute } from '../http/route-helpers.js';

export const MCP_SCOPES = Object.freeze(['mcp:read', 'mcp:write', 'mcp:admin']);
export const DEFAULT_MCP_SCOPE = 'mcp:read mcp:write mcp:admin';

export const OAUTH_CODE_TTL_MS = 5 * 60 * 1000;
export const OAUTH_ACCESS_TTL_MS = 60 * 60 * 1000;
export const OAUTH_REFRESH_TTL_MS = 90 * 24 * 60 * 60 * 1000;

const CSRF_COOKIE_NAME = 'monos_oauth_csrf';
const DOCS_URL = 'https://github.com/aa-blinov/monos/blob/master/docs/MCP.md';
const FORBIDDEN_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'about:']);
const ALLOWED_NATIVE_SCHEMES = new Set([
  'cursor:',
  'vscode:',
  'vscode-insiders:',
  'claude:',
  'codex:',
  'windsurf:',
  'zed:',
  'raycast:',
  'monos:',
  'antigravity:',
  'linear:',
]);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const PKCE_RE = /^[A-Za-z0-9\-._~]{43,128}$/;

const SCOPE_RANK = Object.freeze({
  'mcp:read': 1,
  'mcp:write': 2,
  'mcp:admin': 3,
});

export function normalizeScopeString(raw, { fallback = DEFAULT_MCP_SCOPE } = {}) {
  const tokens = String(raw || '')
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const recognized = new Set(tokens.filter((t) => MCP_SCOPES.includes(t)));
  if (recognized.size === 0) return fallback;
  if (recognized.has('mcp:admin')) return 'mcp:read mcp:write mcp:admin';
  if (recognized.has('mcp:write')) return 'mcp:read mcp:write';
  return 'mcp:read';
}

export function hasScope(grantedScopeStr, requiredScope) {
  if (!requiredScope) return true;
  const requiredRank = SCOPE_RANK[requiredScope] || 99;
  const tokens = String(grantedScopeStr || '')
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  let maxRank = 0;
  for (const t of tokens) {
    const r = SCOPE_RANK[t] || 0;
    if (r > maxRank) maxRank = r;
  }
  return maxRank >= requiredRank;
}

export function canonicalOrigin(req, config) {
  const configured = config?.allowedOrigins?.[0];
  if (configured) return configured.replace(/\/+$/, '');
  const host = req.get('host') || '127.0.0.1';
  return `${req.protocol}://${host}`.replace(/\/+$/, '');
}

export function mcpResourceUrl(req, config) {
  return `${canonicalOrigin(req, config)}/mcp`;
}

export function isAllowedResource(rawResource, req, config) {
  const trimmed = String(rawResource || '').trim();
  if (!trimmed) return true;
  try {
    const origin = canonicalOrigin(req, config);
    const parsed = new URL(trimmed);
    const normalized = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
    return normalized === origin || normalized === `${origin}/mcp`;
  } catch {
    return false;
  }
}

export function verifyPkceS256(verifier, challenge) {
  if (typeof verifier !== 'string' || typeof challenge !== 'string') return false;
  if (!PKCE_RE.test(verifier) || !PKCE_RE.test(challenge)) return false;
  const computed = createHash('sha256').update(verifier, 'ascii').digest('base64url');
  const a = Buffer.from(computed, 'utf8');
  const b = Buffer.from(challenge, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function safeEqualText(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || !left || !right) return false;
  const a = createHash('sha256').update(left, 'utf8').digest();
  const b = createHash('sha256').update(right, 'utf8').digest();
  return timingSafeEqual(a, b);
}

function isPrivateOrLocalIp(host) {
  const clean = String(host || '').toLowerCase();
  if (clean === 'localhost' || clean.endsWith('.localhost')) return true;
  if (clean === '[::1]' || clean === '::1') return true;
  if (/^\[?(?:fc|fd|fe80:)/i.test(clean)) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(clean);
  if (!v4) return false;
  const [a, b] = [Number(v4[1]), Number(v4[2])];
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

export function isValidRedirectUri(uri) {
  if (typeof uri !== 'string' || !uri || uri.length > 2048) return false;
  if (uri.includes('#')) return false;
  let parsed;
  try {
    parsed = new URL(uri);
  } catch {
    return false;
  }
  const proto = parsed.protocol.toLowerCase();
  if (FORBIDDEN_SCHEMES.has(proto)) return false;
  if (proto === 'https:') {
    return Boolean(parsed.hostname) && !isPrivateOrLocalIp(parsed.hostname);
  }
  if (proto === 'http:') {
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  }
  return ALLOWED_NATIVE_SCHEMES.has(proto) || proto.includes('.');
}

export function redirectUriMatches(registeredList, requestedUri) {
  if (!Array.isArray(registeredList) || !isValidRedirectUri(requestedUri)) return false;
  if (registeredList.includes(requestedUri)) return true;
  let reqUrl;
  try {
    reqUrl = new URL(requestedUri);
  } catch {
    return false;
  }
  if (reqUrl.protocol !== 'http:' || !LOOPBACK_HOSTS.has(reqUrl.hostname.toLowerCase())) {
    return false;
  }
  for (const candidate of registeredList) {
    try {
      const regUrl = new URL(candidate);
      if (
        regUrl.protocol === 'http:'
        && regUrl.hostname.toLowerCase() === reqUrl.hostname.toLowerCase()
        && regUrl.pathname === reqUrl.pathname
        && regUrl.search === reqUrl.search
      ) {
        return true;
      }
    } catch {
      // ignore malformed stored uri
    }
  }
  return false;
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function pickLocale(req) {
  const accept = String(req.get('accept-language') || '').toLowerCase();
  return accept.includes('ru') ? 'ru' : 'en';
}

function readCookieValue(cookieHeader, name) {
  if (typeof cookieHeader !== 'string') return null;
  let found = null;
  for (const seg of cookieHeader.split(';')) {
    const trimmed = seg.trim();
    const sep = trimmed.indexOf('=');
    if (sep === -1) continue;
    const key = trimmed.slice(0, sep).trim();
    if (key !== name) continue;
    if (found !== null) return null;
    try {
      found = decodeURIComponent(trimmed.slice(sep + 1).trim());
    } catch {
      return null;
    }
  }
  return found;
}

function setCsrfCookie(res, token, isProduction) {
  let value = `${CSRF_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/oauth; HttpOnly; SameSite=Lax; Max-Age=900`;
  if (isProduction) value += '; Secure';
  res.append('Set-Cookie', value);
}

function clearCsrfCookie(res, isProduction) {
  let value = `${CSRF_COOKIE_NAME}=; Path=/oauth; HttpOnly; SameSite=Lax; Expires=${new Date(0).toUTCString()}; Max-Age=0`;
  if (isProduction) value += '; Secure';
  res.append('Set-Cookie', value);
}

function oauthCors(req, res, next) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept, MCP-Protocol-Version');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
}

function setHtmlSecurityHeaders(res) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
  );
  res.setHeader('X-Frame-Options', 'DENY');
}

function redirectWithParams(res, baseUri, params) {
  const url = new URL(baseUri);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  res.redirect(302, url.toString());
}

function hiddenFieldsHtml(fields) {
  return Object.entries(fields)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`)
    .join('\n');
}

function displayRedirectHost(redirectUri) {
  try {
    const parsed = new URL(redirectUri);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.host;
    return `${parsed.protocol}//${parsed.hostname || parsed.pathname}`.slice(0, 80);
  } catch {
    return redirectUri.slice(0, 80);
  }
}

function renderOAuthPage({ locale, title, bodyHtml }) {
  return `<!doctype html>
<html lang="${locale}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} — Monos Cloud</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #fbf8f1;
      --card: #fffdf8;
      --line: #e4dccd;
      --ink: #221d18;
      --soft: #5f554b;
      --faint: #7c7166;
      --cta: #221d18;
      --cta-ink: #fbf8f1;
      --danger-bg: #fcebe8;
      --danger-ink: #8f2a1f;
      --input-bg: #ffffff;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #1e1c1a;
        --card: #272420;
        --line: #3d3730;
        --ink: #f2ece1;
        --soft: #beb3a3;
        --faint: #988d7e;
        --cta: #f2ece1;
        --cta-ink: #1e1c1a;
        --danger-bg: #3b201e;
        --danger-ink: #f4a49a;
        --input-bg: #1e1c1a;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
      background: var(--bg);
      color: var(--ink);
      font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .card {
      width: 100%;
      max-width: 440px;
      background: var(--card);
      border: 1px solid var(--line);
      border-radius: 14px;
      padding: 28px 24px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.08);
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 13px;
      font-weight: 600;
      color: var(--soft);
      margin-bottom: 18px;
    }
    .dot {
      width: 10px;
      height: 10px;
      border-radius: 999px;
      background: var(--ink);
    }
    h1 {
      margin: 0 0 8px;
      font-size: 22px;
      line-height: 1.25;
      letter-spacing: -0.02em;
    }
    .sub {
      margin: 0 0 18px;
      color: var(--soft);
      font-size: 14px;
    }
    .meta {
      background: var(--bg);
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 12px 14px;
      margin-bottom: 16px;
      font-size: 13px;
    }
    .meta-row {
      display: flex;
      justify-content: space-between;
      gap: 12px;
      padding: 3px 0;
    }
    .meta-label { color: var(--faint); }
    .meta-val { font-weight: 500; text-align: right; word-break: break-all; }
    .error {
      background: var(--danger-bg);
      color: var(--danger-ink);
      border-radius: 10px;
      padding: 10px 12px;
      font-size: 13px;
      margin-bottom: 14px;
    }
    label.field {
      display: block;
      margin-bottom: 12px;
      font-size: 13px;
      font-weight: 500;
      color: var(--soft);
    }
    label.field input {
      display: block;
      width: 100%;
      margin-top: 6px;
      padding: 10px 12px;
      border-radius: 9px;
      border: 1px solid var(--line);
      background: var(--input-bg);
      color: var(--ink);
      font: inherit;
    }
    .scopes {
      margin: 0 0 18px;
      padding: 0;
      list-style: none;
      border: 1px solid var(--line);
      border-radius: 10px;
      overflow: hidden;
    }
    .scopes li {
      padding: 11px 14px;
      border-bottom: 1px solid var(--line);
    }
    .scopes li:last-child { border-bottom: none; }
    .scope-row {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      cursor: pointer;
    }
    .scope-row input { margin-top: 3px; accent-color: var(--ink); }
    .scope-title { font-weight: 600; font-size: 13px; color: var(--ink); display: block; }
    .scope-desc { font-size: 12px; color: var(--faint); display: block; margin-top: 2px; }
    .actions {
      display: flex;
      justify-content: flex-end;
      gap: 10px;
      flex-wrap: wrap;
    }
    .btn {
      appearance: none;
      border: 1px solid var(--line);
      border-radius: 9px;
      padding: 9px 16px;
      font: 500 14px/1.2 inherit;
      cursor: pointer;
      background: transparent;
      color: var(--ink);
    }
    .btn-primary {
      background: var(--cta);
      border-color: var(--cta);
      color: var(--cta-ink);
    }
    .switch-row {
      margin-top: 14px;
      display: flex;
      justify-content: flex-end;
    }
    .link-btn {
      background: none;
      border: none;
      color: var(--faint);
      font: inherit;
      font-size: 13px;
      text-decoration: underline;
      cursor: pointer;
      padding: 2px 0;
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="brand"><span class="dot" aria-hidden="true"></span><span>Monos Cloud MCP</span></div>
    ${bodyHtml}
  </main>
</body>
</html>`;
}

function oauthCopy(locale) {
  if (locale === 'ru') {
    return {
      errorTitle: 'Не удалось начать авторизацию',
      loginTitle: 'Вход для подключения AI-клиента',
      loginHint: (client) => `Войдите в аккаунт Monos Cloud, чтобы подключить «${client}»`,
      email: 'Эл. почта',
      password: 'Пароль',
      signIn: 'Войти и продолжить',
      cancel: 'Отмена',
      consentTitle: 'Разрешить доступ к Monos Cloud?',
      consentHint: (client) => `Приложение «${client}» запрашивает доступ к вашему хранилищу заметок`,
      clientLabel: 'Клиент',
      redirectLabel: 'Перенаправление',
      accountLabel: 'Аккаунт',
      allow: 'Разрешить',
      deny: 'Отклонить',
      switchAccount: 'Сменить аккаунт',
      scopeReadTitle: 'Чтение (mcp:read)',
      scopeReadDesc: 'Поиск, чтение заметок, дерева папок, задач, тегов, графа и вложений',
      scopeWriteTitle: 'Изменение (mcp:write)',
      scopeWriteDesc: 'Создание и правка заметок, папок, тегов, задач, комментариев, ссылок и вложений',
      scopeAdminTitle: 'Администрирование и удаление (mcp:admin)',
      scopeAdminDesc: 'Безвозвратное удаление заметок, папок и расширенные действия с хранилищем',
      invalidCredentials: 'Неверная почта или пароль',
      unverifiedEmail: 'Подтвердите эл. почту в Monos Cloud перед подключением MCP',
      csrfError: 'Сессия формы истекла, попробуйте снова',
      genericError: 'Не удалось выполнить вход, попробуйте снова',
      mfaTitle: 'Код подтверждения',
      mfaHint: 'Введите код из приложения или резервный код',
      mfaCode: 'Код',
      mfaInvalid: 'Код не подошёл или уже использован, введите следующий',
      mfaExpired: 'Время на ввод кода вышло, войдите ещё раз',
    };
  }
  return {
    errorTitle: 'Authorization request rejected',
    loginTitle: 'Sign in to connect AI client',
    loginHint: (client) => `Sign in to your Monos Cloud account to connect “${client}”`,
    email: 'Email',
    password: 'Password',
    signIn: 'Sign in and continue',
    cancel: 'Cancel',
    consentTitle: 'Allow access to Monos Cloud?',
    consentHint: (client) => `“${client}” is requesting access to your note vault`,
    clientLabel: 'Client',
    redirectLabel: 'Redirect host',
    accountLabel: 'Account',
    allow: 'Allow',
    deny: 'Deny',
    switchAccount: 'Switch account',
    scopeReadTitle: 'Read access (mcp:read)',
    scopeReadDesc: 'Search and read notes, folders, tasks, tags, graph, and attachments',
    scopeWriteTitle: 'Write access (mcp:write)',
    scopeWriteDesc: 'Create and edit notes, folders, tags, tasks, comments, shares, and attachments',
    scopeAdminTitle: 'Admin and permanent delete (mcp:admin)',
    scopeAdminDesc: 'Permanently delete notes or folders and manage vault-level actions',
    invalidCredentials: 'Invalid email or password',
    unverifiedEmail: 'Verify your email in Monos Cloud before connecting MCP',
    csrfError: 'Form session expired, please try again',
    genericError: 'Could not sign in, please try again',
    mfaTitle: 'Verification code',
    mfaHint: 'Enter the code from your authenticator app or a recovery code',
    mfaCode: 'Code',
    mfaInvalid: 'The code is wrong or was already used, enter the next one',
    mfaExpired: 'The time to enter the code ran out, sign in again',
  };
}

function renderError(res, status, locale, message) {
  const t = oauthCopy(locale);
  setHtmlSecurityHeaders(res);
  res.status(status).send(renderOAuthPage({
    locale,
    title: t.errorTitle,
    bodyHtml: `<h1>${escapeHtml(t.errorTitle)}</h1><div class="error" role="alert">${escapeHtml(message)}</div>`,
  }));
}

function renderLoginScreen(res, { locale, client, params, csrfToken, error = '' }) {
  const t = oauthCopy(locale);
  setHtmlSecurityHeaders(res);
  res.status(error ? 401 : 200).send(renderOAuthPage({
    locale,
    title: t.loginTitle,
    bodyHtml: `
      <h1>${escapeHtml(t.loginTitle)}</h1>
      <p class="sub">${escapeHtml(t.loginHint(client.clientName))}</p>
      <div class="meta">
        <div class="meta-row"><span class="meta-label">${escapeHtml(t.clientLabel)}</span><span class="meta-val">${escapeHtml(client.clientName)}</span></div>
        <div class="meta-row"><span class="meta-label">${escapeHtml(t.redirectLabel)}</span><span class="meta-val">${escapeHtml(displayRedirectHost(params.redirect_uri))}</span></div>
      </div>
      ${error ? `<div class="error" role="alert">${escapeHtml(error)}</div>` : ''}
      <form method="post" action="/oauth/authorize">
        ${hiddenFieldsHtml({ ...params, _csrf: csrfToken })}
        <label class="field">${escapeHtml(t.email)}
          <input type="email" name="email" autocomplete="email" required>
        </label>
        <label class="field">${escapeHtml(t.password)}
          <input type="password" name="password" autocomplete="current-password" required>
        </label>
        <div class="actions">
          <button class="btn" type="submit" name="action" value="deny" formnovalidate>${escapeHtml(t.cancel)}</button>
          <button class="btn btn-primary" type="submit" name="action" value="login">${escapeHtml(t.signIn)}</button>
        </div>
      </form>
    `,
  }));
}

function renderMfaScreen(res, { locale, params, csrfToken, challengeToken, error = '' }) {
  const t = oauthCopy(locale);
  setHtmlSecurityHeaders(res);
  res.status(error ? 401 : 200).send(renderOAuthPage({
    locale,
    title: t.mfaTitle,
    bodyHtml: `
      <h1>${escapeHtml(t.mfaTitle)}</h1>
      <p class="sub">${escapeHtml(t.mfaHint)}</p>
      ${error ? `<div class="error" role="alert">${escapeHtml(error)}</div>` : ''}
      <form method="post" action="/oauth/authorize">
        ${hiddenFieldsHtml({ ...params, _csrf: csrfToken, challenge_token: challengeToken })}
        <label class="field">${escapeHtml(t.mfaCode)}
          <input type="text" name="mfa_code" autocomplete="one-time-code" autofocus required>
        </label>
        <div class="actions">
          <button class="btn" type="submit" name="action" value="deny" formnovalidate>${escapeHtml(t.cancel)}</button>
          <button class="btn btn-primary" type="submit" name="action" value="mfa">${escapeHtml(t.signIn)}</button>
        </div>
      </form>
    `,
  }));
}

function renderConsentScreen(res, { locale, client, user, params, requestedScope, csrfToken, error = '', status = 200 }) {
  const t = oauthCopy(locale);
  const allowWrite = hasScope(requestedScope, 'mcp:write');
  const allowAdmin = hasScope(requestedScope, 'mcp:admin');
  setHtmlSecurityHeaders(res);
  res.status(status).send(renderOAuthPage({
    locale,
    title: t.consentTitle,
    bodyHtml: `
      <h1>${escapeHtml(t.consentTitle)}</h1>
      <p class="sub">${escapeHtml(t.consentHint(client.clientName))}</p>
      <div class="meta">
        <div class="meta-row"><span class="meta-label">${escapeHtml(t.clientLabel)}</span><span class="meta-val">${escapeHtml(client.clientName)}</span></div>
        <div class="meta-row"><span class="meta-label">${escapeHtml(t.redirectLabel)}</span><span class="meta-val">${escapeHtml(displayRedirectHost(params.redirect_uri))}</span></div>
        <div class="meta-row"><span class="meta-label">${escapeHtml(t.accountLabel)}</span><span class="meta-val">${escapeHtml(user.email)}</span></div>
      </div>
      ${error ? `<div class="error" role="alert">${escapeHtml(error)}</div>` : ''}
      <form method="post" action="/oauth/authorize">
        ${hiddenFieldsHtml({ ...params, _csrf: csrfToken })}
        <ul class="scopes">
          <li>
            <label class="scope-row">
              <input type="checkbox" checked disabled>
              <span><span class="scope-title">${escapeHtml(t.scopeReadTitle)}</span><span class="scope-desc">${escapeHtml(t.scopeReadDesc)}</span></span>
            </label>
          </li>
          ${allowWrite ? `
          <li>
            <label class="scope-row">
              <input type="checkbox" name="scope_write" value="1" checked>
              <span><span class="scope-title">${escapeHtml(t.scopeWriteTitle)}</span><span class="scope-desc">${escapeHtml(t.scopeWriteDesc)}</span></span>
            </label>
          </li>` : ''}
          ${allowAdmin ? `
          <li>
            <label class="scope-row">
              <input type="checkbox" name="scope_admin" value="1" checked>
              <span><span class="scope-title">${escapeHtml(t.scopeAdminTitle)}</span><span class="scope-desc">${escapeHtml(t.scopeAdminDesc)}</span></span>
            </label>
          </li>` : ''}
        </ul>
        <div class="actions">
          <button class="btn" type="submit" name="action" value="deny">${escapeHtml(t.deny)}</button>
          <button class="btn btn-primary" type="submit" name="action" value="approve">${escapeHtml(t.allow)}</button>
        </div>
        <div class="switch-row">
          <button class="link-btn" type="submit" name="action" value="switch_account">${escapeHtml(t.switchAccount)}</button>
        </div>
      </form>
    `,
  }));
}

function readOAuthParams(src) {
  return {
    response_type: typeof src?.response_type === 'string' ? src.response_type : '',
    client_id: typeof src?.client_id === 'string' ? src.client_id.trim() : '',
    redirect_uri: typeof src?.redirect_uri === 'string' ? src.redirect_uri.trim() : '',
    code_challenge: typeof src?.code_challenge === 'string' ? src.code_challenge.trim() : '',
    code_challenge_method: typeof src?.code_challenge_method === 'string' ? src.code_challenge_method.trim() : '',
    state: typeof src?.state === 'string' ? src.state : '',
    scope: typeof src?.scope === 'string' ? src.scope.trim() : '',
    resource: typeof src?.resource === 'string' ? src.resource.trim() : '',
  };
}

function parseTokenClientCredentials(req) {
  const auth = String(req.get('authorization') || '');
  if (/^Basic\s+/i.test(auth)) {
    const encoded = auth.slice(6).trim();
    try {
      const decoded = Buffer.from(encoded, 'base64').toString('utf8');
      const sep = decoded.indexOf(':');
      if (sep !== -1) {
        return {
          clientId: decodeURIComponent(decoded.slice(0, sep)),
          clientSecret: decodeURIComponent(decoded.slice(sep + 1)),
          method: 'client_secret_basic',
        };
      }
    } catch {
      return { clientId: '', clientSecret: '', method: 'invalid' };
    }
  }
  const clientId = typeof req.body?.client_id === 'string' ? req.body.client_id.trim() : '';
  const clientSecret = typeof req.body?.client_secret === 'string' ? req.body.client_secret : '';
  return { clientId, clientSecret, method: clientSecret ? 'client_secret_post' : 'none' };
}

function verifyClientCredentials(client, creds) {
  if (!client) return false;
  if (client.tokenEndpointAuthMethod === 'none') {
    return creds.clientId === client.clientId;
  }
  if (!client.clientSecretHash || !creds.clientSecret) return false;
  return safeEqualText(hashCode(creds.clientSecret), client.clientSecretHash);
}

const dcrSchema = z.object({
  client_name: z.string().trim().min(1).max(120).optional(),
  redirect_uris: z.array(z.string().min(1).max(2048)).min(1).max(10),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
  token_endpoint_auth_method: z.enum(['none', 'client_secret_post', 'client_secret_basic']).optional(),
  scope: z.string().max(256).optional(),
  client_uri: z.string().url().max(512).optional(),
  logo_uri: z.string().url().max(512).optional(),
});

export function createMcpWellKnownRouter({ config } = {}) {
  const router = express.Router();
  router.use(oauthCors);

  function protectedResourceDoc(req) {
    return {
      resource: mcpResourceUrl(req, config),
      authorization_servers: [canonicalOrigin(req, config)],
      scopes_supported: [...MCP_SCOPES],
      bearer_methods_supported: ['header'],
      resource_name: 'Monos Cloud MCP',
      resource_documentation: DOCS_URL,
    };
  }

  function authServerDoc(req) {
    const issuer = canonicalOrigin(req, config);
    return {
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      revocation_endpoint: `${issuer}/oauth/revoke`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      code_challenge_methods_supported: ['S256'],
      scopes_supported: [...MCP_SCOPES],
      service_documentation: DOCS_URL,
      client_id_metadata_document_supported: false,
    };
  }

  router.get('/oauth-protected-resource', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(protectedResourceDoc(req));
  });

  router.get('/oauth-protected-resource/mcp', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(protectedResourceDoc(req));
  });

  router.get('/oauth-authorization-server', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(authServerDoc(req));
  });

  router.get('/openid-configuration', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(authServerDoc(req));
  });

  return router;
}

export function createMcpOAuthRouter({
  repo,
  authService,
  config,
  rateLimitStore,
  clock = () => Date.now(),
} = {}) {
  const router = express.Router();
  const registerLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    clock,
    store: rateLimitStore,
  });
  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    clock,
    store: rateLimitStore,
  });
  const tokenLimiter = rateLimitStore
    ? rateLimit({
      windowMs: 5 * 60 * 1000,
      max: 60,
      clock,
      store: rateLimitStore,
    })
    : (_req, _res, next) => next();

  function readNow() {
    return readValidClock(clock, 'invalid_clock', 'Service clock must return a nonnegative safe-integer epoch');
  }

  function oauthError(res, status, error, description) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.status(status).json({ error, error_description: description });
  }

  async function validateAuthorizeRequest(req, params, locale) {
    if (typeof repo?.findOAuthClient !== 'function') {
      return { ok: false, status: 500, message: 'OAuth storage is unavailable' };
    }
    const client = params.client_id ? await repo.findOAuthClient(params.client_id) : null;
    if (!client) {
      return {
        ok: false,
        status: 400,
        message: locale === 'ru' ? 'Неизвестный OAuth-клиент' : 'Unknown OAuth client',
      };
    }
    if (!params.redirect_uri || !redirectUriMatches(client.redirectUris, params.redirect_uri)) {
      return {
        ok: false,
        status: 400,
        message: locale === 'ru' ? 'Недопустимый redirect_uri для этого клиента' : 'Invalid redirect_uri for this client',
      };
    }
    return { ok: true, client };
  }

  function validateAuthorizeProtocolParams(params, req) {
    if (params.response_type !== 'code') {
      return { error: 'unsupported_response_type', desc: 'Only response_type=code is supported' };
    }
    if (!PKCE_RE.test(params.code_challenge) || params.code_challenge_method !== 'S256') {
      return { error: 'invalid_request', desc: 'PKCE with code_challenge_method=S256 is required' };
    }
    if (!isAllowedResource(params.resource, req, config)) {
      return { error: 'invalid_target', desc: 'Requested resource does not match this MCP server' };
    }
    return null;
  }

  router.use('/register', oauthCors);
  router.use('/token', oauthCors);
  router.use('/revoke', oauthCors);

  router.post(
    '/register',
    registerLimiter,
    asyncRoute(async (req, res) => {
      if (typeof repo?.createOAuthClient !== 'function') {
        throw new CloudError(500, 'oauth_unavailable', 'OAuth client storage is unavailable');
      }
      const parsed = dcrSchema.safeParse(req.body);
      if (!parsed.success) {
        return oauthError(res, 400, 'invalid_client_metadata', 'Invalid client registration metadata');
      }
      const data = parsed.data;
      for (const uri of data.redirect_uris) {
        if (!isValidRedirectUri(uri)) {
          return oauthError(res, 400, 'invalid_redirect_uri', 'Redirect URI is not allowed');
        }
      }
      const grantTypes = data.grant_types?.length ? data.grant_types : ['authorization_code', 'refresh_token'];
      if (grantTypes.some((g) => g !== 'authorization_code' && g !== 'refresh_token')) {
        return oauthError(res, 400, 'invalid_client_metadata', 'Unsupported grant_type');
      }
      const responseTypes = data.response_types?.length ? data.response_types : ['code'];
      if (responseTypes.some((r) => r !== 'code')) {
        return oauthError(res, 400, 'invalid_client_metadata', 'Unsupported response_type');
      }
      const authMethod = data.token_endpoint_auth_method || 'none';
      const clientId = `mco_cli_${randomBytes(18).toString('base64url')}`;
      const rawSecret = authMethod === 'none' ? null : `mco_sec_${randomBytes(32).toString('base64url')}`;
      const now = readNow();
      const scope = normalizeScopeString(data.scope);
      const saved = await repo.createOAuthClient({
        clientId,
        clientSecretHash: rawSecret ? hashCode(rawSecret) : null,
        clientName: data.client_name || 'MCP Client',
        redirectUris: data.redirect_uris,
        grantTypes,
        responseTypes,
        tokenEndpointAuthMethod: authMethod,
        scope,
        clientUri: data.client_uri ?? null,
        logoUri: data.logo_uri ?? null,
        now,
      });

      res.setHeader('Cache-Control', 'no-store');
      res.status(201).json({
        client_id: saved.clientId,
        ...(rawSecret ? { client_secret: rawSecret, client_secret_expires_at: 0 } : {}),
        client_id_issued_at: Math.floor(saved.createdAt / 1000),
        client_name: saved.clientName,
        redirect_uris: saved.redirectUris,
        grant_types: saved.grantTypes,
        response_types: saved.responseTypes,
        token_endpoint_auth_method: saved.tokenEndpointAuthMethod,
        scope: saved.scope,
      });
    }),
  );

  router.get(
    '/authorize',
    asyncRoute(async (req, res) => {
      const locale = pickLocale(req);
      const params = readOAuthParams(req.query);
      const check = await validateAuthorizeRequest(req, params, locale);
      if (!check.ok) {
        return renderError(res, check.status, locale, check.message);
      }
      const protoErr = validateAuthorizeProtocolParams(params, req);
      if (protoErr) {
        return redirectWithParams(res, params.redirect_uri, {
          error: protoErr.error,
          error_description: protoErr.desc,
          state: params.state,
        });
      }
      const existingCsrf = readCookieValue(req.headers?.cookie, CSRF_COOKIE_NAME);
      const csrfToken = existingCsrf && /^[A-Za-z0-9_-]{24,64}$/.test(existingCsrf)
        ? existingCsrf
        : randomBytes(24).toString('base64url');
      setCsrfCookie(res, csrfToken, config.isProduction);
      try {
        const auth = await authenticateSessionCookie({
          cookieHeader: req.headers?.cookie,
          repo,
          clock,
          requireVerifiedUser: true,
        });
        return renderConsentScreen(res, {
          locale,
          client: check.client,
          user: auth.user,
          params,
          requestedScope: normalizeScopeString(params.scope),
          csrfToken,
        });
      } catch {
        return renderLoginScreen(res, { locale, client: check.client, params, csrfToken });
      }
    }),
  );

  router.post(
    '/authorize',
    (req, res, next) => (['login', 'mfa'].includes(req.body?.action) ? loginLimiter(req, res, next) : next()),
    asyncRoute(async (req, res) => {
      const locale = pickLocale(req);
      const t = oauthCopy(locale);
      const params = readOAuthParams(req.body);
      const check = await validateAuthorizeRequest(req, params, locale);
      if (!check.ok) {
        return renderError(res, check.status, locale, check.message);
      }
      const protoErr = validateAuthorizeProtocolParams(params, req);
      if (protoErr) {
        return redirectWithParams(res, params.redirect_uri, {
          error: protoErr.error,
          error_description: protoErr.desc,
          state: params.state,
        });
      }
      const csrfCookie = readCookieValue(req.headers?.cookie, CSRF_COOKIE_NAME);
      const csrfField = typeof req.body?._csrf === 'string' ? req.body._csrf : '';
      if (!csrfCookie || !csrfField || !safeEqualText(csrfCookie, csrfField)) {
        const nextCsrf = randomBytes(24).toString('base64url');
        setCsrfCookie(res, nextCsrf, config.isProduction);
        try {
          const auth = await authenticateSessionCookie({
            cookieHeader: req.headers?.cookie,
            repo,
            clock,
            requireVerifiedUser: true,
          });
          return renderConsentScreen(res, {
            locale,
            client: check.client,
            user: auth.user,
            params,
            requestedScope: normalizeScopeString(params.scope),
            csrfToken: nextCsrf,
            error: t.csrfError,
            status: 401,
          });
        } catch {
          return renderLoginScreen(res, {
            locale,
            client: check.client,
            params,
            csrfToken: nextCsrf,
            error: t.csrfError,
          });
        }
      }

      const action = typeof req.body?.action === 'string' ? req.body.action : '';
      if (action === 'deny') {
        clearCsrfCookie(res, config.isProduction);
        return redirectWithParams(res, params.redirect_uri, { error: 'access_denied', state: params.state });
      }

      if (action === 'switch_account') {
        res.append('Set-Cookie', clearSessionCookie({ secure: config.isProduction, isProduction: config.isProduction }));
        const nextCsrf = randomBytes(24).toString('base64url');
        setCsrfCookie(res, nextCsrf, config.isProduction);
        return renderLoginScreen(res, { locale, client: check.client, params, csrfToken: nextCsrf });
      }

      if (action === 'login' || action === 'mfa') {
        const challengeToken = typeof req.body?.challenge_token === 'string' ? req.body.challenge_token : '';
        const email = typeof req.body?.email === 'string' ? req.body.email : '';
        const password = typeof req.body?.password === 'string' ? req.body.password : '';
        const nextCsrf = randomBytes(24).toString('base64url');
        setCsrfCookie(res, nextCsrf, config.isProduction);
        try {
          const userAgent = req.get('user-agent') || '';
          const answer = action === 'mfa'
            ? await authService.verifyMfaLogin({ challengeToken, code: String(req.body?.mfa_code ?? ''), userAgent })
            : await authService.login({ email, password, userAgent });
          if (answer.mfaRequired) {
            return renderMfaScreen(res, { locale, params, csrfToken: nextCsrf, challengeToken: answer.challengeToken });
          }
          const { user, sessionToken, expiresAt } = answer;
          res.append(
            'Set-Cookie',
            sessionCookie({
              token: sessionToken,
              expiresAt,
              secure: config.isProduction,
              isProduction: config.isProduction,
            }),
          );
          if (!Number.isInteger(user.verifiedAt)) {
            return renderLoginScreen(res, {
              locale,
              client: check.client,
              params,
              csrfToken: nextCsrf,
              error: t.unverifiedEmail,
            });
          }
          return renderConsentScreen(res, {
            locale,
            client: check.client,
            user,
            params,
            requestedScope: normalizeScopeString(params.scope),
            csrfToken: nextCsrf,
          });
        } catch (err) {
          const code = err instanceof CloudError ? err.code : '';
          if (action === 'mfa' && (code === 'invalid_mfa_code' || code === 'mfa_code_used' || code === 'invalid_credentials')) {
            return renderMfaScreen(res, { locale, params, csrfToken: nextCsrf, challengeToken, error: t.mfaInvalid });
          }
          const msg = { invalid_credentials: t.invalidCredentials, invalid_mfa_challenge: t.mfaExpired }[code] || t.genericError;
          return renderLoginScreen(res, {
            locale,
            client: check.client,
            params,
            csrfToken: nextCsrf,
            error: msg,
          });
        }
      }

      if (action === 'approve') {
        let auth;
        try {
          auth = await authenticateSessionCookie({
            cookieHeader: req.headers?.cookie,
            repo,
            clock,
            requireVerifiedUser: true,
          });
        } catch {
          const nextCsrf = randomBytes(24).toString('base64url');
          setCsrfCookie(res, nextCsrf, config.isProduction);
          return renderLoginScreen(res, { locale, client: check.client, params, csrfToken: nextCsrf });
        }
        const requestedScope = normalizeScopeString(params.scope);
        const grantedParts = ['mcp:read'];
        if (hasScope(requestedScope, 'mcp:write') && req.body?.scope_write === '1') {
          grantedParts.push('mcp:write');
        }
        if (hasScope(requestedScope, 'mcp:admin') && req.body?.scope_admin === '1') {
          if (!grantedParts.includes('mcp:write')) grantedParts.push('mcp:write');
          grantedParts.push('mcp:admin');
        }
        const finalScope = normalizeScopeString(grantedParts.join(' '), { fallback: 'mcp:read' });
        const now = readNow();
        const rawCode = `mco_code_${randomBytes(32).toString('base64url')}`;
        const resource = params.resource || mcpResourceUrl(req, config);
        await repo.createOAuthCode({
          codeHash: hashCode(rawCode),
          grantId: randomUUID(),
          clientId: check.client.clientId,
          userId: auth.user.id,
          redirectUri: params.redirect_uri,
          codeChallenge: params.code_challenge,
          codeChallengeMethod: 'S256',
          scope: finalScope,
          resource,
          expiresAt: now + OAUTH_CODE_TTL_MS,
          now,
        });
        clearCsrfCookie(res, config.isProduction);
        return redirectWithParams(res, params.redirect_uri, { code: rawCode, state: params.state });
      }

      return renderError(res, 400, locale, 'Unsupported authorization action');
    }),
  );

  router.post(
    '/token',
    tokenLimiter,
    asyncRoute(async (req, res) => {
      const grantType = typeof req.body?.grant_type === 'string' ? req.body.grant_type : '';
      const creds = parseTokenClientCredentials(req);
      if (!creds.clientId || creds.method === 'invalid') {
        return oauthError(res, 401, 'invalid_client', 'Client authentication failed');
      }
      const client = await repo.findOAuthClient(creds.clientId);
      if (!verifyClientCredentials(client, creds)) {
        return oauthError(res, 401, 'invalid_client', 'Client authentication failed');
      }
      const now = readNow();

      if (grantType === 'authorization_code') {
        const rawCode = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
        const redirectUri = typeof req.body?.redirect_uri === 'string' ? req.body.redirect_uri.trim() : '';
        const verifier = typeof req.body?.code_verifier === 'string' ? req.body.code_verifier.trim() : '';
        const resource = typeof req.body?.resource === 'string' ? req.body.resource.trim() : '';
        if (!rawCode || !redirectUri || !verifier) {
          return oauthError(res, 400, 'invalid_request', 'Missing code, redirect_uri, or code_verifier');
        }
        if (resource && !isAllowedResource(resource, req, config)) {
          return oauthError(res, 400, 'invalid_target', 'Requested resource does not match this MCP server');
        }
        const consumed = await repo.consumeOAuthCode({ codeHash: hashCode(rawCode), now });
        if (consumed.status !== 'ok') {
          return oauthError(res, 400, 'invalid_grant', 'Authorization code is invalid, expired, or already used');
        }
        const record = consumed.code;
        if (record.clientId !== client.clientId || record.redirectUri !== redirectUri) {
          return oauthError(res, 400, 'invalid_grant', 'Authorization code does not match client or redirect_uri');
        }
        if (!verifyPkceS256(verifier, record.codeChallenge)) {
          return oauthError(res, 400, 'invalid_grant', 'PKCE verification failed');
        }
        const user = await repo.findUserById(record.userId);
        const disabled = typeof repo.isUserDisabled === 'function' ? await repo.isUserDisabled(record.userId) : false;
        if (!user || disabled || !Number.isInteger(user.verifiedAt)) {
          return oauthError(res, 400, 'invalid_grant', 'Account is inactive or unverified');
        }
        const accessToken = `mco_at_${randomBytes(32).toString('base64url')}`;
        const refreshToken = `mco_rt_${randomBytes(32).toString('base64url')}`;
        await repo.createOAuthToken({
          id: randomUUID(),
          grantId: record.grantId,
          userId: user.id,
          clientId: client.clientId,
          clientName: client.clientName,
          accessTokenHash: hashCode(accessToken),
          refreshTokenHash: hashCode(refreshToken),
          scope: record.scope,
          resource: record.resource || mcpResourceUrl(req, config),
          accessExpiresAt: now + OAUTH_ACCESS_TTL_MS,
          refreshExpiresAt: now + OAUTH_REFRESH_TTL_MS,
          now,
        });
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Pragma', 'no-cache');
        return res.status(200).json({
          access_token: accessToken,
          token_type: 'Bearer',
          expires_in: Math.floor(OAUTH_ACCESS_TTL_MS / 1000),
          refresh_token: refreshToken,
          scope: record.scope,
        });
      }

      if (grantType === 'refresh_token') {
        const rawRefresh = typeof req.body?.refresh_token === 'string' ? req.body.refresh_token.trim() : '';
        const requestedScope = typeof req.body?.scope === 'string' ? req.body.scope.trim() : '';
        const resource = typeof req.body?.resource === 'string' ? req.body.resource.trim() : '';
        if (!rawRefresh) {
          return oauthError(res, 400, 'invalid_request', 'Missing refresh_token');
        }
        if (resource && !isAllowedResource(resource, req, config)) {
          return oauthError(res, 400, 'invalid_target', 'Requested resource does not match this MCP server');
        }
        let normalizedReq = null;
        if (requestedScope) {
          normalizedReq = normalizeScopeString(requestedScope, { fallback: '' });
          if (!normalizedReq) {
            return oauthError(res, 400, 'invalid_scope', 'Requested scope is invalid');
          }
        }
        const nextAccessToken = `mco_at_${randomBytes(32).toString('base64url')}`;
        const nextRefreshToken = `mco_rt_${randomBytes(32).toString('base64url')}`;
        const rotated = await repo.rotateOAuthRefreshToken({
          refreshTokenHash: hashCode(rawRefresh),
          nextId: randomUUID(),
          nextAccessTokenHash: hashCode(nextAccessToken),
          nextRefreshTokenHash: hashCode(nextRefreshToken),
          nextScope: normalizedReq || null,
          expectedClientId: client.clientId,
          nextAccessExpiresAt: now + OAUTH_ACCESS_TTL_MS,
          nextRefreshExpiresAt: now + OAUTH_REFRESH_TTL_MS,
          now,
        });
        if (rotated.status === 'invalid_scope') {
          return oauthError(res, 400, 'invalid_scope', 'Cannot expand scope on refresh');
        }
        if (rotated.status === 'client_mismatch') {
          return oauthError(res, 400, 'invalid_grant', 'Refresh token does not belong to this client');
        }
        if (rotated.status !== 'ok') {
          return oauthError(res, 400, 'invalid_grant', 'Refresh token is invalid, expired, or revoked');
        }
        const user = await repo.findUserById(rotated.token.userId);
        const disabled = typeof repo.isUserDisabled === 'function' ? await repo.isUserDisabled(rotated.token.userId) : false;
        if (!user || disabled || !Number.isInteger(user.verifiedAt)) {
          await repo.revokeOAuthGrant({ userId: rotated.token.userId, grantId: rotated.token.grantId, now });
          return oauthError(res, 400, 'invalid_grant', 'Account is inactive or unverified');
        }
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Pragma', 'no-cache');
        return res.status(200).json({
          access_token: nextAccessToken,
          token_type: 'Bearer',
          expires_in: Math.floor(OAUTH_ACCESS_TTL_MS / 1000),
          refresh_token: nextRefreshToken,
          scope: rotated.token.scope,
        });
      }

      return oauthError(res, 400, 'unsupported_grant_type', 'Supported grant types are authorization_code and refresh_token');
    }),
  );

  router.post(
    '/revoke',
    tokenLimiter,
    asyncRoute(async (req, res) => {
      const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
      if (token && typeof repo?.revokeOAuthTokenByHash === 'function') {
        const creds = parseTokenClientCredentials(req);
        let clientId = null;
        if (creds.clientId && typeof repo.findOAuthClient === 'function') {
          const client = await repo.findOAuthClient(creds.clientId);
          if (client && verifyClientCredentials(client, creds)) {
            clientId = client.clientId;
          } else if (client && client.tokenEndpointAuthMethod !== 'none') {
            return oauthError(res, 401, 'invalid_client', 'Client authentication failed');
          }
        }
        await repo.revokeOAuthTokenByHash({ tokenHash: hashCode(token), clientId, now: readNow() });
      }
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({});
    }),
  );

  return router;
}
