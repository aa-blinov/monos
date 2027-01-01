import { createHash } from 'node:crypto';
import { CloudError } from '../errors.js';

export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._-]{8,128}$/;

function canonicalize(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => canonicalize(item, seen));
  const out = {};
  for (const key of Object.keys(value).sort()) {
    out[key] = canonicalize(value[key], seen);
  }
  return out;
}

function hashSha256(text) {
  return createHash('sha256').update(String(text)).digest('hex');
}

export function createIdempotencyMiddleware({
  redis = null,
  clock = () => Date.now(),
  ttlMs = 10 * 60 * 1000,
  maxKeys = 2000,
} = {}) {
  const useRedis = Boolean(
    redis
    && typeof redis.get === 'function'
    && typeof redis.set === 'function'
    && typeof redis.del === 'function',
  );
  const memory = new Map();

  function pruneMemory(now) {
    for (const [k, v] of memory.entries()) {
      if (v.expiresAt <= now) memory.delete(k);
    }
    if (memory.size > maxKeys) memory.clear();
  }

  async function acquirePending(key, entry, now) {
    if (useRedis) {
      const ok = await redis.set(key, JSON.stringify(entry), 'PX', ttlMs, 'NX');
      return ok === 'OK' || ok === true;
    }
    pruneMemory(now);
    const existing = memory.get(key);
    if (existing && existing.expiresAt > now) return false;
    memory.set(key, { ...entry, expiresAt: now + ttlMs });
    return true;
  }

  async function readEntry(key, now) {
    if (useRedis) {
      const raw = await redis.get(key);
      if (!raw) return null;
      try { return JSON.parse(raw); } catch { return null; }
    }
    const existing = memory.get(key);
    if (!existing) return null;
    if (existing.expiresAt <= now) {
      memory.delete(key);
      return null;
    }
    return existing;
  }

  async function saveDone(key, entry, now) {
    if (useRedis) {
      await redis.set(key, JSON.stringify(entry), 'PX', ttlMs);
      return;
    }
    pruneMemory(now);
    memory.set(key, { ...entry, expiresAt: now + ttlMs });
  }

  async function release(key) {
    if (useRedis) {
      await redis.del(key);
      return;
    }
    memory.delete(key);
  }

  return async (req, res, next) => {
    const rawHeader = req.get?.('idempotency-key') ?? req.headers?.['idempotency-key'];
    if (rawHeader === undefined || rawHeader === '') {
      next();
      return;
    }
    const idempKey = String(rawHeader).trim();
    if (!IDEMPOTENCY_KEY_RE.test(idempKey)) {
      next(new CloudError(400, 'invalid_idempotency_key', 'Idempotency-Key must be 8-128 URL-safe characters'));
      return;
    }

    const userId = String(req.auth?.user?.id || 'anon');
    const method = String(req.method || 'POST').toUpperCase();
    const fullPath = `${req.baseUrl || ''}${req.path || ''}`.replace(/\/+$/, '') || '/';
    const storageKey = `monos:idem:${userId}:${method}:${fullPath}:${hashSha256(idempKey)}`;
    const bodyHash = hashSha256(JSON.stringify(canonicalize(req.body ?? null)));
    const now = clock();

    try {
      const acquired = await acquirePending(storageKey, { state: 'pending', hash: bodyHash }, now);
      if (!acquired) {
        const existing = await readEntry(storageKey, now);
        if (!existing || existing.state === 'pending') {
          next(new CloudError(409, 'idempotency_in_progress', 'A request with this Idempotency-Key is already in progress'));
          return;
        }
        if (existing.hash !== bodyHash) {
          next(new CloudError(409, 'idempotency_key_reused', 'Idempotency-Key was already used with a different request payload'));
          return;
        }
        res.setHeader('Idempotency-Replayed', 'true');
        res.status(existing.status).json(existing.body);
        return;
      }

      let finalized = false;
      const originalJson = res.json.bind(res);
      res.json = (payload) => {
        if (!finalized) {
          finalized = true;
          const status = res.statusCode || 200;
          if (status < 500) {
            void Promise.resolve(saveDone(storageKey, {
              state: 'done',
              hash: bodyHash,
              status,
              body: payload,
            }, clock())).catch(() => {});
          } else {
            void Promise.resolve(release(storageKey)).catch(() => {});
          }
        }
        return originalJson(payload);
      };

      res.once('close', () => {
        if (!finalized) {
          finalized = true;
          void Promise.resolve(release(storageKey)).catch(() => {});
        }
      });

      next();
    } catch (err) {
      next(err);
    }
  };
}
