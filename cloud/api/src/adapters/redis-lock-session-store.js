const DEFAULT_TTL_SECONDS = 24 * 60 * 60;

function serializeLockSession(lockSession) {
  if (!lockSession || typeof lockSession !== 'object') return null;
  return {
    params: lockSession.params,
    keyB64: Buffer.isBuffer(lockSession.key) ? lockSession.key.toString('base64') : null,
    saltB64: Buffer.isBuffer(lockSession.salt) ? lockSession.salt.toString('base64') : null,
  };
}

function deserializeLockSession(raw) {
  if (!raw || typeof raw !== 'object' || !raw.keyB64 || !raw.saltB64) return null;
  return {
    params: raw.params,
    key: Buffer.from(raw.keyB64, 'base64'),
    salt: Buffer.from(raw.saltB64, 'base64'),
  };
}

export function createRedisLockSessionStore({ redis, prefix = 'monos:lock:', ttlSeconds = DEFAULT_TTL_SECONDS } = {}) {
  const itemKey = (sessionKey, vaultId, noteId) => `${prefix}item:${sessionKey}:${vaultId}:${noteId}`;
  const sessionIndexKey = (sessionKey) => `${prefix}sess:${sessionKey}`;
  const vaultIndexKey = (sessionKey, vaultId) => `${prefix}sv:${sessionKey}:${vaultId}`;
  const userIndexKey = (userId) => `${prefix}user:${userId}`;

  async function removeEntries(keys) {
    if (!keys.length) return;
    const rawValues = await redis.mget(...keys);
    const pipe = redis.pipeline();
    for (let i = 0; i < keys.length; i += 1) {
      pipe.del(keys[i]);
      if (!rawValues[i]) continue;
      try {
        const entry = JSON.parse(rawValues[i]);
        pipe.srem(sessionIndexKey(entry.sessionKey), keys[i]);
        pipe.srem(vaultIndexKey(entry.sessionKey, entry.vaultId), keys[i]);
        pipe.srem(userIndexKey(entry.userId), keys[i]);
      } catch {
        // ignore malformed entry
      }
    }
    await pipe.exec();
  }

  return {
    async setLockSession({ userId, sessionKey, vaultId, noteId, lockSession }) {
      const k = itemKey(sessionKey, vaultId, noteId);
      const sKey = sessionIndexKey(sessionKey);
      const vKey = vaultIndexKey(sessionKey, vaultId);
      const uKey = userIndexKey(userId);
      const payload = JSON.stringify({
        userId,
        sessionKey,
        vaultId,
        noteId,
        lockSession: serializeLockSession(lockSession),
      });
      await redis.pipeline()
        .set(k, payload, 'EX', ttlSeconds)
        .sadd(sKey, k)
        .expire(sKey, ttlSeconds)
        .sadd(vKey, k)
        .expire(vKey, ttlSeconds)
        .sadd(uKey, k)
        .expire(uKey, ttlSeconds)
        .exec();
    },

    async getLockSession({ sessionKey, vaultId, noteId }) {
      const raw = await redis.get(itemKey(sessionKey, vaultId, noteId));
      if (!raw) return null;
      try {
        return deserializeLockSession(JSON.parse(raw)?.lockSession);
      } catch {
        return null;
      }
    },

    async deleteLockSession({ sessionKey, vaultId, noteId }) {
      await removeEntries([itemKey(sessionKey, vaultId, noteId)]);
    },

    async clearLockSessionsForSession({ sessionKey }) {
      const keys = await redis.smembers(sessionIndexKey(sessionKey));
      await removeEntries(keys);
      await redis.del(sessionIndexKey(sessionKey));
    },

    async clearLockSessionsForUser({ userId }) {
      const keys = await redis.smembers(userIndexKey(userId));
      await removeEntries(keys);
      await redis.del(userIndexKey(userId));
    },

    async listActiveLockSessionsForVault({ sessionKey, vaultId }) {
      const vKey = vaultIndexKey(sessionKey, vaultId);
      const keys = await redis.smembers(vKey);
      if (!keys.length) return [];
      const rawValues = await redis.mget(...keys);
      const out = [];
      const stale = [];
      for (let i = 0; i < keys.length; i += 1) {
        if (!rawValues[i]) {
          stale.push(keys[i]);
          continue;
        }
        try {
          const parsed = JSON.parse(rawValues[i]);
          const lockSession = deserializeLockSession(parsed?.lockSession);
          if (!lockSession) { stale.push(keys[i]); continue; }
          out.push({ ...parsed, lockSession });
        } catch {
          stale.push(keys[i]);
        }
      }
      if (stale.length) await redis.srem(vKey, ...stale);
      return out;
    },
  };
}
