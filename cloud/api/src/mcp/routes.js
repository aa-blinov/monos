import { randomBytes } from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { CloudError } from '../errors.js';
import { hashCode } from '../auth/codes.js';
import { requireOrigin, requireSession, requireVerified } from '../auth/middleware.js';
import { readValidClock } from '../auth/time.js';
import { asyncRoute } from '../http/route-helpers.js';
import { DEFAULT_MCP_SCOPE, canonicalOrigin, mcpResourceUrl, normalizeScopeString } from './oauth.js';

const toggleBody = z.object({ enabled: z.boolean() }).strict();
const createTokenBody = z.object({
  name: z.string().trim().min(1).max(80),
  scopes: z.array(z.enum(['mcp:read', 'mcp:write', 'mcp:admin'])).min(1).optional(),
}).strict();

function generateMcpToken() {
  const token = `mcp_${randomBytes(32).toString('base64url')}`;
  return {
    token,
    tokenHash: hashCode(token),
    tokenPrefix: token.slice(0, 12),
  };
}

function mcpEndpointUrl(req, config) {
  const origin = config?.allowedOrigins?.[0];
  if (origin) return `${origin}/mcp`;
  const host = req.get('host') || '127.0.0.1';
  return `${req.protocol}://${host}/mcp`;
}

function requireMcpRepo(repo) {
  if (typeof repo?.getMcpTokenConfig !== 'function' || typeof repo?.upsertMcpTokenConfig !== 'function') {
    throw new CloudError(500, 'mcp_unavailable', 'MCP token storage is unavailable');
  }
}

export function createMcpManagementRouter({ repo, config, clock = () => Date.now() } = {}) {
  const router = express.Router();
  const session = requireSession(repo, { clock });
  const verified = requireVerified();
  const origin = requireOrigin(config);

  function readNow() {
    return readValidClock(clock, 'invalid_clock', 'Service clock must return a nonnegative safe-integer epoch');
  }

  router.get(
    '/',
    session,
    verified,
    asyncRoute(async (req, res) => {
      requireMcpRepo(repo);
      const record = await repo.getMcpTokenConfig(req.auth.user.id);
      res.json({
        enabled: Boolean(record?.enabled),
        hasToken: Boolean(record?.tokenHash),
        tokenPrefix: record?.tokenPrefix ?? null,
        url: mcpEndpointUrl(req, config),
        updatedAt: record?.updatedAt ?? null,
      });
    }),
  );

  router.put(
    '/',
    session,
    verified,
    origin,
    asyncRoute(async (req, res) => {
      requireMcpRepo(repo);
      const parsed = toggleBody.safeParse(req.body);
      if (!parsed.success) {
        throw new CloudError(400, 'invalid_request', 'Invalid request body');
      }
      const userId = req.auth.user.id;
      const now = readNow();
      const existing = await repo.getMcpTokenConfig(userId);
      let issuedToken = null;
      let tokenHash = existing?.tokenHash ?? null;
      let tokenPrefix = existing?.tokenPrefix ?? null;

      if (parsed.data.enabled && !tokenHash) {
        const fresh = generateMcpToken();
        issuedToken = fresh.token;
        tokenHash = fresh.tokenHash;
        tokenPrefix = fresh.tokenPrefix;
      }

      const saved = await repo.upsertMcpTokenConfig({
        userId,
        enabled: parsed.data.enabled,
        tokenHash,
        tokenPrefix,
        now,
      });

      res.json({
        enabled: Boolean(saved.enabled),
        hasToken: Boolean(saved.tokenHash),
        tokenPrefix: saved.tokenPrefix ?? null,
        token: issuedToken,
        url: mcpEndpointUrl(req, config),
        updatedAt: saved.updatedAt,
      });
    }),
  );

  router.post(
    '/token',
    session,
    verified,
    origin,
    asyncRoute(async (req, res) => {
      requireMcpRepo(repo);
      const userId = req.auth.user.id;
      const now = readNow();
      const fresh = generateMcpToken();
      const saved = await repo.upsertMcpTokenConfig({
        userId,
        enabled: true,
        tokenHash: fresh.tokenHash,
        tokenPrefix: fresh.tokenPrefix,
        now,
      });

      res.json({
        enabled: Boolean(saved.enabled),
        hasToken: Boolean(saved.tokenHash),
        tokenPrefix: saved.tokenPrefix ?? null,
        token: fresh.token,
        url: mcpEndpointUrl(req, config),
        updatedAt: saved.updatedAt,
      });
    }),
  );

  router.get(
    '/tokens',
    session,
    verified,
    asyncRoute(async (req, res) => {
      const tokens = typeof repo?.listMcpTokens === 'function' ? await repo.listMcpTokens(req.auth.user.id) : [];
      res.json({ tokens });
    }),
  );

  router.post(
    '/tokens',
    session,
    verified,
    origin,
    asyncRoute(async (req, res) => {
      if (typeof repo?.createMcpToken !== 'function') {
        throw new CloudError(500, 'mcp_unavailable', 'MCP token storage is unavailable');
      }
      const parsed = createTokenBody.safeParse(req.body);
      if (!parsed.success) {
        throw new CloudError(400, 'invalid_request', 'Invalid token name');
      }
      const fresh = generateMcpToken();
      const scopes = parsed.data.scopes ? normalizeScopeString(parsed.data.scopes.join(' ')) : DEFAULT_MCP_SCOPE;
      const record = await repo.createMcpToken({
        userId: req.auth.user.id,
        name: parsed.data.name,
        tokenHash: fresh.tokenHash,
        tokenPrefix: fresh.tokenPrefix,
        scopes,
        now: readNow(),
      });
      res.status(201).json({ token: fresh.token, record, url: mcpEndpointUrl(req, config) });
    }),
  );

  router.delete(
    '/tokens/:id',
    session,
    verified,
    origin,
    asyncRoute(async (req, res) => {
      if (typeof repo?.revokeMcpToken !== 'function') {
        throw new CloudError(500, 'mcp_unavailable', 'MCP token storage is unavailable');
      }
      const ok = await repo.revokeMcpToken({ userId: req.auth.user.id, tokenId: req.params.id, now: readNow() });
      if (!ok) throw new CloudError(404, 'not_found', 'Token not found');
      res.json({ revoked: true });
    }),
  );

  router.get(
    '/audit',
    session,
    verified,
    asyncRoute(async (req, res) => {
      const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 50));
      const items = typeof repo?.listMcpAudit === 'function' ? await repo.listMcpAudit({ userId: req.auth.user.id, limit }) : [];
      res.json({ items });
    }),
  );

  router.get(
    '/oauth/grants',
    session,
    verified,
    asyncRoute(async (req, res) => {
      const issuer = canonicalOrigin(req, config);
      const resourceUrl = mcpResourceUrl(req, config);
      const grants = typeof repo?.listOAuthGrants === 'function'
        ? await repo.listOAuthGrants(req.auth.user.id, readNow())
        : [];
      res.json({
        grants,
        issuer,
        resourceUrl,
        metadataUrl: `${issuer}/.well-known/oauth-protected-resource/mcp`,
      });
    }),
  );

  router.delete(
    '/oauth/grants/:grantId',
    session,
    verified,
    origin,
    asyncRoute(async (req, res) => {
      if (typeof repo?.revokeOAuthGrant !== 'function') {
        throw new CloudError(500, 'oauth_unavailable', 'OAuth grant storage is unavailable');
      }
      const ok = await repo.revokeOAuthGrant({ userId: req.auth.user.id, grantId: req.params.grantId, now: readNow() });
      if (!ok) throw new CloudError(404, 'not_found', 'OAuth grant not found');
      res.json({ revoked: true });
    }),
  );

  return router;
}
