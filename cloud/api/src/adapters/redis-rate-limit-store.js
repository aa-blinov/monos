import { CloudError } from '../errors.js';
import { assertValidEpochMs } from '../auth/time.js';

const DEFAULT_WINDOW_MS = 15 * 60 * 1000;

// Atomic fixed-window counter: increments key, sets expiry when created, and
// returns [count, pttlMs]. Safe across arbitrary concurrent API replicas.
const HIT_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return { current, ttl }
`;

export function createRedisRateLimitStore({ redis, prefix = 'monos:rl:', defaultWindowMs = DEFAULT_WINDOW_MS } = {}) {
  if (!redis || typeof redis.eval !== 'function') {
    throw new CloudError(500, 'invalid_rate_limit_config', 'Redis rate-limit store requires an ioredis client');
  }
  if (!Number.isInteger(defaultWindowMs) || defaultWindowMs <= 0) {
    throw new CloudError(500, 'invalid_rate_limit_config', 'defaultWindowMs must be a positive integer');
  }

  return {
    isMemoryAdapter: false,

    async hit(key, now, windowMs = defaultWindowMs) {
      if (typeof key !== 'string' || key.length === 0) {
        throw new CloudError(500, 'invalid_rate_limit_key', 'Rate-limit key must be a non-empty string');
      }
      assertValidEpochMs(now, 'invalid_rate_limit_clock', 'Rate-limit now must be a nonnegative safe-integer epoch');
      if (!Number.isInteger(windowMs) || windowMs <= 0) {
        throw new CloudError(500, 'invalid_rate_limit_config', 'windowMs must be a positive integer');
      }
      const res = await redis.eval(HIT_LUA, 1, `${prefix}${key}`, String(windowMs));
      const count = Number(res?.[0] ?? 1);
      const ttl = Math.max(0, Number(res?.[1] ?? windowMs));
      return { count, resetAt: now + ttl };
    },
  };
}
