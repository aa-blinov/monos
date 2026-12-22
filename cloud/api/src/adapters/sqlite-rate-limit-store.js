import { CloudError } from '../errors.js';
import { isValidEpochMs } from '../auth/time.js';

const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const PRUNE_INTERVAL = 200;

function invalidInput(detail) {
  return new CloudError(500, 'invalid_rate_limit_store_input', detail);
}

function assertPositiveInteger(value, name) {
  if (!Number.isInteger(value) || value <= 0) {
    throw invalidInput(`${name} must be a positive integer`);
  }
}

export function createSqliteRateLimitStore(handle, defaultWindowMs = DEFAULT_WINDOW_MS) {
  assertPositiveInteger(defaultWindowMs, 'defaultWindowMs');
  const { db, runInTransaction } = handle;
  let hitsSincePrune = 0;

  const stmtGet = db.prepare('SELECT count, reset_at FROM rate_limits WHERE key = ?');
  const stmtUpsert = db.prepare(
    'INSERT INTO rate_limits (key, count, reset_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET count = excluded.count, reset_at = excluded.reset_at',
  );
  const stmtPrune = db.prepare('DELETE FROM rate_limits WHERE reset_at <= ?');

  return {
    isMemoryAdapter: false,

    hit(key, now, windowMs = defaultWindowMs) {
      if (typeof key !== 'string' || key.length === 0) {
        throw invalidInput('key must be a non-empty string');
      }
      if (!isValidEpochMs(now)) {
        throw invalidInput('now must be a nonnegative safe-integer epoch milliseconds');
      }
      assertPositiveInteger(windowMs, 'windowMs');

      return runInTransaction(() => {
        hitsSincePrune += 1;
        if (hitsSincePrune >= PRUNE_INTERVAL) {
          hitsSincePrune = 0;
          stmtPrune.run(now);
        }
        const existing = stmtGet.get(key);
        if (!existing || now >= existing.reset_at) {
          const resetAt = now + windowMs;
          stmtUpsert.run(key, 1, resetAt);
          return { count: 1, resetAt };
        }
        const nextCount = Number(existing.count) + 1;
        stmtUpsert.run(key, nextCount, existing.reset_at);
        return { count: nextCount, resetAt: existing.reset_at };
      });
    },
  };
}
