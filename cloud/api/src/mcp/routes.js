import { randomBytes } from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { CloudError } from '../errors.js';
import { hashCode } from '../auth/codes.js';
import { requireOrigin, requireSession, requireVerified } from '../auth/middleware.js';
import { readValidClock } from '../auth/time.js';

const toggleBody = z.object({ enabled: z.boolean() }).strict();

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

function asyncRoute(handler) {
  return async (req, res, next) => {
    try {
      await handler(req, res, next);
    } catch (err) {
      next(err);
    }
  };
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

  return router;
}
