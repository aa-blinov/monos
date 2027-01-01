import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { loadConfig, SESSION_TTL_MS } from '../config.js';
import { bootTestServer } from '../../support/test-server.js';
import { createMemoryAuthRepository } from '../../support/memory-auth-repository.js';
import { createMemoryVaultRepository } from '../../support/memory-vault-repository.js';
import { createMemoryNoteObjectStore } from '../../support/memory-note-object-store.js';
import { createMemoryRateLimitStore } from '../../support/memory-rate-limit-store.js';
import { createOutboxMailer } from '../../support/outbox-mailer.js';
import { hashCode } from '../auth/codes.js';
import { hashPassword } from '../auth/password.js';
import { computeTotp } from '../auth/totp.js';
import { isValidRedirectUri, redirectUriMatches } from './oauth.js';

const ORIGIN = 'https://cloud.example.test';
const NOW = 1_800_000_000_000;

function pkcePair() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier, 'ascii').digest('base64url');
  return { verifier, challenge };
}

function extractCookie(setCookies, name) {
  const list = Array.isArray(setCookies) ? setCookies : (setCookies ? [setCookies] : []);
  for (const raw of list) {
    const pair = raw.split(';')[0].trim();
    if (pair.startsWith(`${name}=`)) return pair;
  }
  return '';
}

function extractCsrf(html) {
  const match = /name="_csrf"\s+value="([^"]+)"/.exec(html);
  return match ? match[1] : '';
}

async function startOAuthCloud(t) {
  const repo = createMemoryAuthRepository();
  const vaultRepo = createMemoryVaultRepository();
  const noteObjects = createMemoryNoteObjectStore();
  const mailer = createOutboxMailer();
  const rateLimitStore = createMemoryRateLimitStore();
  const config = loadConfig({
    NODE_ENV: 'development',
    CLOUD_ALLOWED_ORIGINS: ORIGIN,
    CLOUD_BOOTSTRAP_TOKEN: 'boot-secret',
  });
  let currentNow = NOW;
  const server = await bootTestServer({
    repo,
    mailer,
    rateLimitStore,
    vaultRepo,
    noteObjects,
    config,
    clock: () => currentNow,
  });
  t.after(() => server.stop());

  const password = 'StrongPassword!123';
  const passwordHash = await hashPassword(password);
  const owner = await repo.createUser({ email: 'owner@example.test', passwordHash, role: 'owner', verifiedAt: currentNow });

  async function mcpCall(token, method, params = {}) {
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    if (token !== null) headers.authorization = `Bearer ${token}`;
    const res = await fetch(`${server.base}/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const text = await res.text();
    let body = null;
    if ((res.headers.get('content-type') || '').includes('text/event-stream')) {
      const messages = text.split(/\r?\n\r?\n/).flatMap((frame) => {
        const data = frame.split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim())
          .join('\n');
        return data ? [JSON.parse(data)] : [];
      });
      body = messages.find((item) => item.id === 1) ?? messages[0] ?? null;
    } else {
      try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    }
    return { status: res.status, headers: res.headers, body };
  }

  async function callTool(token, name, args = {}) {
    const res = await mcpCall(token, 'tools/call', { name, arguments: args });
    assert.equal(res.status, 200, `tool ${name} HTTP ${res.status}: ${JSON.stringify(res.body)}`);
    const contentText = res.body?.result?.content?.[0]?.text;
    return { isError: Boolean(res.body?.result?.isError), payload: contentText ? JSON.parse(contentText) : null };
  }

  async function registerClient(body) {
    const res = await fetch(`${server.base}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  }

  async function authorizeViaForm({
    clientId,
    redirectUri,
    scope = 'mcp:read mcp:write mcp:admin',
    challenge,
    resource = `${ORIGIN}/mcp`,
    state = 'st-1',
    grantWrite = true,
    grantAdmin = true,
  }) {
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      scope,
      resource,
      state,
    });
    const getRes = await fetch(`${server.base}/oauth/authorize?${query}`, { redirect: 'manual' });
    assert.equal(getRes.status, 200);
    assert.match(getRes.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
    assert.equal(getRes.headers.get('access-control-allow-origin'), null);
    const loginHtml = await getRes.text();
    const csrf1 = extractCsrf(loginHtml);
    const csrfCookie1 = extractCookie(getRes.headers.getSetCookie(), 'monos_oauth_csrf');
    assert.ok(csrf1 && csrfCookie1);

    const loginBody = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      scope,
      resource,
      state,
      _csrf: csrf1,
      action: 'login',
      email: owner.email,
      password,
    });
    const loginRes = await fetch(`${server.base}/oauth/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: csrfCookie1 },
      body: loginBody,
      redirect: 'manual',
    });
    assert.equal(loginRes.status, 200);
    const consentHtml = await loginRes.text();
    assert.match(consentHtml, /owner@example\.test/);
    const csrf2 = extractCsrf(consentHtml);
    const cookies2 = loginRes.headers.getSetCookie();
    const csrfCookie2 = extractCookie(cookies2, 'monos_oauth_csrf');
    const sessionCookie = extractCookie(cookies2, 'monos_cloud_session');
    assert.ok(csrf2 && csrfCookie2 && sessionCookie);

    const approveParams = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      scope,
      resource,
      state,
      _csrf: csrf2,
      action: 'approve',
    });
    if (grantWrite) approveParams.set('scope_write', '1');
    if (grantAdmin) approveParams.set('scope_admin', '1');

    const approveRes = await fetch(`${server.base}/oauth/authorize`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: `${csrfCookie2}; ${sessionCookie}`,
      },
      body: approveParams,
      redirect: 'manual',
    });
    assert.equal(approveRes.status, 302);
    const location = new URL(approveRes.headers.get('location'));
    assert.equal(location.searchParams.get('state'), state);
    return { code: location.searchParams.get('code'), sessionCookie };
  }

  return { server, repo, owner, password, mailer, mcpCall, callTool, registerClient, authorizeViaForm, advance: (ms) => { currentNow += ms; } };
}

test('redirect URI validator enforces RFC 8252 and rejects dangerous schemes/private IPs', () => {
  assert.equal(isValidRedirectUri('https://claude.ai/api/mcp/auth_callback'), true);
  assert.equal(isValidRedirectUri('http://127.0.0.1:41234/callback'), true);
  assert.equal(isValidRedirectUri('http://localhost:8080/cb'), true);
  assert.equal(isValidRedirectUri('cursor://anysphere.cursor-retrieval/oauth'), true);
  assert.equal(isValidRedirectUri('com.anthropic.claude://callback'), true);

  assert.equal(isValidRedirectUri('javascript:alert(1)'), false);
  assert.equal(isValidRedirectUri('data:text/html,hi'), false);
  assert.equal(isValidRedirectUri('https://127.0.0.1/cb'), false);
  assert.equal(isValidRedirectUri('https://192.168.1.5/cb'), false);
  assert.equal(isValidRedirectUri('https://example.com/cb#frag'), false);
  assert.equal(isValidRedirectUri('http://evil.example/cb'), false);

  assert.equal(redirectUriMatches(['http://127.0.0.1:3000/callback'], 'http://127.0.0.1:49999/callback'), true);
  assert.equal(redirectUriMatches(['http://127.0.0.1:3000/callback'], 'http://127.0.0.1:49999/other'), false);
  assert.equal(redirectUriMatches(['https://claude.ai/cb'], 'https://evil.example/cb'), false);
});

test('well-known discovery endpoints, CORS, and 401 WWW-Authenticate resource_metadata', async (t) => {
  const { server, mcpCall } = await startOAuthCloud(t);
  for (const p of [
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-protected-resource/mcp',
    '/.well-known/oauth-authorization-server',
    '/.well-known/openid-configuration',
  ]) {
    const res = await fetch(`${server.base}${p}`);
    assert.equal(res.status, 200, p);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    const json = await res.json();
    if (p.includes('protected-resource')) {
      assert.equal(json.resource, `${ORIGIN}/mcp`);
      assert.deepEqual(json.authorization_servers, [ORIGIN]);
      assert.deepEqual(json.scopes_supported, ['mcp:read', 'mcp:write', 'mcp:admin']);
    } else {
      assert.equal(json.issuer, ORIGIN);
      assert.equal(json.authorization_endpoint, `${ORIGIN}/oauth/authorize`);
      assert.equal(json.token_endpoint, `${ORIGIN}/oauth/token`);
      assert.equal(json.registration_endpoint, `${ORIGIN}/oauth/register`);
      assert.equal(json.revocation_endpoint, `${ORIGIN}/oauth/revoke`);
      assert.deepEqual(json.code_challenge_methods_supported, ['S256']);
    }
    const opt = await fetch(`${server.base}${p}`, { method: 'OPTIONS' });
    assert.equal(opt.status, 204);
  }

  const challenge = await mcpCall(null, 'tools/list');
  assert.equal(challenge.status, 401);
  const www = challenge.headers.get('www-authenticate') || '';
  assert.match(www, /resource_metadata="https:\/\/cloud\.example\.test\/\.well-known\/oauth-protected-resource\/mcp"/);
  assert.match(www, /scope="mcp:read mcp:write mcp:admin"/);
});

test('full OAuth 2.1 DCR + PKCE + consent + MCP execution + refresh rotation + replay/reuse revocation + grants API', async (t) => {
  const { server, repo, owner, mcpCall, callTool, registerClient, authorizeViaForm, advance } = await startOAuthCloud(t);

  // Reject bad DCR metadata
  assert.equal((await registerClient({ redirect_uris: ['javascript:alert(1)'] })).status, 400);
  assert.equal((await registerClient({ redirect_uris: ['https://claude.ai/cb'], grant_types: ['implicit'] })).status, 400);

  // Register public client (Codex/Cursor loopback)
  const redirectUri = 'http://127.0.0.1:44444/callback';
  const reg = await registerClient({
    client_name: 'Claude Code',
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: 'none',
  });
  assert.equal(reg.status, 201);
  assert.match(reg.body.client_id, /^mco_cli_/);
  assert.equal('client_secret' in reg.body, false);
  const clientId = reg.body.client_id;

  // Unregistered redirect_uri must return 400 HTML and NEVER 302
  const badRedir = await fetch(`${server.base}/oauth/authorize?response_type=code&client_id=${clientId}&redirect_uri=https%3A%2F%2Fevil.example%2Fcb&code_challenge=${pkcePair().challenge}&code_challenge_method=S256`, { redirect: 'manual' });
  assert.equal(badRedir.status, 400);

  // Foreign resource returns invalid_target redirect to registered URI
  const foreignRes = await fetch(`${server.base}/oauth/authorize?response_type=code&client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${pkcePair().challenge}&code_challenge_method=S256&resource=https%3A%2F%2Fother.example%2Fmcp`, { redirect: 'manual' });
  assert.equal(foreignRes.status, 302);
  assert.equal(new URL(foreignRes.headers.get('location')).searchParams.get('error'), 'invalid_target');

  // Complete full authorize flow
  const { verifier, challenge } = pkcePair();
  const { code, sessionCookie } = await authorizeViaForm({ clientId, redirectUri, challenge });
  assert.match(code, /^mco_code_/);

  // Wrong PKCE verifier fails (and consumes the code)
  const { challenge: challenge2 } = pkcePair();
  const { verifier: badVerifier } = pkcePair();
  const { code: codeForBadPkce } = await authorizeViaForm({ clientId, redirectUri, challenge: challenge2 });
  const badExchange = await fetch(`${server.base}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      code: codeForBadPkce,
      redirect_uri: redirectUri,
      code_verifier: badVerifier,
    }),
  });
  assert.equal(badExchange.status, 400);
  assert.equal((await badExchange.json()).error, 'invalid_grant');

  // Valid exchange
  const tokenRes = await fetch(`${server.base}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    }),
  });
  assert.equal(tokenRes.status, 200);
  const tokens1 = await tokenRes.json();
  assert.match(tokens1.access_token, /^mco_at_/);
  assert.match(tokens1.refresh_token, /^mco_rt_/);
  assert.equal(tokens1.expires_in, 3600);
  assert.equal(tokens1.scope, 'mcp:read mcp:write mcp:admin');

  // Access token works on /mcp and creates an audit log entry
  const created = await callTool(tokens1.access_token, 'monos_create_note', {
    title: 'OAuth Note',
    content: 'Created via OAuth 2.1',
  });
  assert.equal(created.isError, false);
  const audit = await server.call('GET', '/api/cloud/mcp/audit', { headers: { cookie: sessionCookie } });
  assert.equal(audit.status, 200);
  assert.ok(audit.body.items.some((item) => item.tokenName === 'OAuth: Claude Code' && item.toolName === 'monos_create_note'));

  // Code replay MUST revoke the issued grant family!
  const replayRes = await fetch(`${server.base}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    }),
  });
  assert.equal(replayRes.status, 400);
  assert.equal((await mcpCall(tokens1.access_token, 'tools/list')).status, 401);

  // Confidential client (client_secret_basic) + refresh rotation + reuse revocation
  const confReg = await registerClient({
    client_name: 'Claude Web',
    redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
    token_endpoint_auth_method: 'client_secret_basic',
  });
  assert.equal(confReg.status, 201);
  assert.match(confReg.body.client_secret, /^mco_sec_/);
  const basicAuth = 'Basic ' + Buffer.from(`${encodeURIComponent(confReg.body.client_id)}:${encodeURIComponent(confReg.body.client_secret)}`).toString('base64');

  const p2 = pkcePair();
  const { code: confCode } = await authorizeViaForm({
    clientId: confReg.body.client_id,
    redirectUri: 'https://claude.ai/api/mcp/auth_callback',
    challenge: p2.challenge,
    grantWrite: false,
    grantAdmin: false,
  });
  const confTokRes = await fetch(`${server.base}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicAuth },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: confCode,
      redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
      code_verifier: p2.verifier,
    }),
  });
  assert.equal(confTokRes.status, 200);
  const confTokens1 = await confTokRes.json();
  assert.equal(confTokens1.scope, 'mcp:read');

  // Read-only OAuth token can read but cannot write
  assert.equal((await callTool(confTokens1.access_token, 'monos_list_notes')).isError, false);
  const deniedWrite = await callTool(confTokens1.access_token, 'monos_create_note', { title: 'Blocked' });
  assert.equal(deniedWrite.isError, true);
  assert.equal(deniedWrite.payload.code, 'insufficient_scope');

  // Refresh rotation issues fresh tokens and retires the old access token
  advance(3700 * 1000);
  assert.equal((await mcpCall(confTokens1.access_token, 'tools/list')).status, 401);
  const refreshRes = await fetch(`${server.base}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicAuth },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: confTokens1.refresh_token }),
  });
  assert.equal(refreshRes.status, 200);
  const confTokens2 = await refreshRes.json();
  assert.notEqual(confTokens2.refresh_token, confTokens1.refresh_token);
  assert.equal((await mcpCall(confTokens2.access_token, 'tools/list')).status, 200);

  // List active grants via management API
  const grantsRes = await server.call('GET', '/api/cloud/mcp/oauth/grants', { headers: { cookie: sessionCookie } });
  assert.equal(grantsRes.status, 200);
  assert.equal(grantsRes.body.grants.length, 1);
  assert.equal(grantsRes.body.grants[0].clientName, 'Claude Web');
  const grantId = grantsRes.body.grants[0].grantId;

  // Reuse old refresh token -> MUST revoke entire grant family!
  const reuseRes = await fetch(`${server.base}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicAuth },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: confTokens1.refresh_token }),
  });
  assert.equal(reuseRes.status, 400);
  assert.equal((await mcpCall(confTokens2.access_token, 'tools/list')).status, 401);
  assert.equal((await server.call('DELETE', `/api/cloud/mcp/oauth/grants/${grantId}`, { headers: { origin: ORIGIN, cookie: sessionCookie } })).status, 404);

  // RFC 7009 revoke + user disable revocation
  const p3 = pkcePair();
  const { code: code3 } = await authorizeViaForm({ clientId, redirectUri, challenge: p3.challenge });
  const tok3 = await (await fetch(`${server.base}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code: code3, redirect_uri: redirectUri, code_verifier: p3.verifier }),
  })).json();
  const revokeRes = await fetch(`${server.base}/oauth/revoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: tok3.refresh_token, client_id: clientId }),
  });
  assert.equal(revokeRes.status, 200);
  assert.equal((await mcpCall(tok3.access_token, 'tools/list')).status, 401);

  // Disabling user revokes active OAuth tokens
  const p4 = pkcePair();
  const { code: code4 } = await authorizeViaForm({ clientId, redirectUri, challenge: p4.challenge });
  const tok4 = await (await fetch(`${server.base}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code: code4, redirect_uri: redirectUri, code_verifier: p4.verifier }),
  })).json();
  assert.equal((await mcpCall(tok4.access_token, 'tools/list')).status, 200);
  await repo.setUserDisabled({ userId: owner.id, disabledAt: NOW + 10_000, now: NOW + 10_000 });
  assert.equal((await mcpCall(tok4.access_token, 'tools/list')).status, 401);
});

test('OAuth authorize CSRF mismatch fails closed and client_secret_post works', async (t) => {
  const { server, repo, owner, password, registerClient } = await startOAuthCloud(t);
  const reg = await registerClient({
    client_name: 'PostClient',
    redirect_uris: ['https://app.example.com/callback'],
    token_endpoint_auth_method: 'client_secret_post',
  });
  const { challenge } = pkcePair();
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: reg.body.client_id,
    redirect_uri: 'https://app.example.com/callback',
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  const getRes = await fetch(`${server.base}/oauth/authorize?${query}`);
  const csp = String(getRes.headers.get('content-security-policy') || '');
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /form-action/);
  const csrfCookie = extractCookie(getRes.headers.getSetCookie(), 'monos_oauth_csrf');
  // Re-opening /oauth/authorize in another tab reuses the existing valid CSRF cookie.
  const getRes2 = await fetch(`${server.base}/oauth/authorize?${query}`, {
    headers: { cookie: csrfCookie },
  });
  assert.equal(extractCookie(getRes2.headers.getSetCookie(), 'monos_oauth_csrf'), csrfCookie);

  const badCsrf = await fetch(`${server.base}/oauth/authorize`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: csrfCookie },
    body: new URLSearchParams({
      ...Object.fromEntries(query),
      _csrf: 'wrong-csrf-token',
      action: 'login',
      email: owner.email,
      password,
    }),
  });
  assert.equal(badCsrf.status, 401);

  // Authenticated user with bad CSRF re-renders the consent screen (still 401), not the login screen.
  const rawSess = 'oauth-csrf-test-session';
  await repo.createSession({ userId: owner.id, tokenHash: hashCode(rawSess), expiresAt: NOW + SESSION_TTL_MS });
  const sessionCookie = `monos_cloud_session=${rawSess}`;
  const badCsrfAuthed = await fetch(`${server.base}/oauth/authorize`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: `${csrfCookie}; ${sessionCookie}` },
    body: new URLSearchParams({
      ...Object.fromEntries(query),
      _csrf: 'wrong-csrf-token',
      action: 'approve',
    }),
  });
  assert.equal(badCsrfAuthed.status, 401);
  const badCsrfHtml = await badCsrfAuthed.text();
  assert.match(badCsrfHtml, /value="approve"/);
  assert.equal((await fetch(`${server.base}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: reg.body.client_id,
      client_secret: 'wrong-secret',
      code: 'mco_code_missing',
      redirect_uri: 'https://app.example.com/callback',
      code_verifier: pkcePair().verifier,
    }),
  })).status, 401);
  const badGrant = await fetch(`${server.base}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: reg.body.client_id,
      client_secret: reg.body.client_secret,
      code: 'mco_code_missing',
      redirect_uri: 'https://app.example.com/callback',
      code_verifier: pkcePair().verifier,
    }),
  });
  assert.equal(badGrant.status, 400);
  assert.equal((await badGrant.json()).error, 'invalid_grant');
});

test('OAuth refresh supports downscoping, refuses expansion without revoking grant, and rate-limits /oauth/token', async (t) => {
  const { server, registerClient, authorizeViaForm } = await startOAuthCloud(t);
  const redirectUri = 'http://127.0.0.1:41234/callback';
  const reg = await registerClient({
    client_name: 'ScopeTester',
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: 'none',
  });
  const clientId = reg.body.client_id;
  const p = pkcePair();
  const { code } = await authorizeViaForm({ clientId, redirectUri, challenge: p.challenge, grantWrite: true, grantAdmin: false });
  const tok1 = await (await fetch(`${server.base}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      redirect_uri: redirectUri,
      code_verifier: p.verifier,
    }),
  })).json();
  assert.equal(tok1.scope, 'mcp:read mcp:write');

  // Trying to expand to mcp:admin returns 400 invalid_scope WITHOUT revoking the grant
  const expand = await fetch(`${server.base}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: tok1.refresh_token,
      scope: 'mcp:read mcp:write mcp:admin',
    }),
  });
  assert.equal(expand.status, 400);
  assert.equal((await expand.json()).error, 'invalid_scope');

  // Downscoping to mcp:read still succeeds because the grant was preserved
  const down = await fetch(`${server.base}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: tok1.refresh_token,
      scope: 'mcp:read',
    }),
  });
  assert.equal(down.status, 200);
  assert.equal(down.headers.get('x-ratelimit-limit'), '60');
  const tok2 = await down.json();
  assert.equal(tok2.scope, 'mcp:read');

  // Rate limit triggers 429 on /oauth/token after 60 hits in 5 min (3 already used)
  let rlRes = null;
  for (let i = 0; i < 58; i += 1) {
    rlRes = await fetch(`${server.base}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code: 'missing', redirect_uri: redirectUri, code_verifier: p.verifier }),
    });
  }
  assert.equal(rlRes.status, 429);
  assert.ok(Number(rlRes.headers.get('retry-after')) >= 1);
});

test('OAuth sign-in asks an account with two factors for the code', async (t) => {
  const fixture = await startOAuthCloud(t);
  const secret = 'GEZDGNBVGY3TQOJQ';
  await fixture.repo.setUserTotp({ userId: fixture.owner.id, secret, enabledAt: NOW, recoveryCodesJson: '[]' });
  const redirectUri = 'http://127.0.0.1:9999/cb';
  const { body: client } = await fixture.registerClient({ client_name: 'Agent', redirect_uris: [redirectUri], token_endpoint_auth_method: 'none' });
  const params = {
    response_type: 'code', client_id: client.client_id, redirect_uri: redirectUri, code_challenge: pkcePair().challenge,
    code_challenge_method: 'S256', scope: 'mcp:read', resource: `${ORIGIN}/mcp`, state: 's',
  };
  let res = await fetch(`${fixture.server.base}/oauth/authorize?${new URLSearchParams(params)}`);
  let html = await res.text();
  const step = async (fields) => {
    const cookie = extractCookie(res.headers.getSetCookie(), 'monos_oauth_csrf');
    res = await fetch(`${fixture.server.base}/oauth/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
      body: new URLSearchParams({ ...params, _csrf: extractCsrf(html), ...fields }),
      redirect: 'manual',
    });
    html = await res.text();
  };
  const session = () => extractCookie(res.headers.getSetCookie(), 'monos_cloud_session');

  await step({ action: 'login', email: fixture.owner.email, password: fixture.password });
  assert.equal(res.status, 200);
  assert.match(html, /name="mfa_code"/);
  assert.equal(session(), '');
  const challengeToken = /name="challenge_token"\s+value="([^"]+)"/.exec(html)[1];

  await step({ action: 'mfa', challenge_token: challengeToken, mfa_code: '000000' });
  assert.equal(res.status, 401);
  assert.match(html, /name="mfa_code"/);

  await step({ action: 'mfa', challenge_token: challengeToken, mfa_code: computeTotp(secret, NOW) });
  assert.equal(res.status, 200);
  assert.ok(session());
  assert.match(html, /value="approve"/);
});
