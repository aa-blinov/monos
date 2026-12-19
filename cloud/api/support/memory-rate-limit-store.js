import { CloudError } from '../src/errors.js';

// Default fixed-window length for two-argument hit(key, now) calls: 15 minutes,
// matching the global rate-limit constraint. rateLimit always passes its own
// windowMs explicitly, so this default only serves direct two-argument callers.
const DEFAULT_WINDOW_MS = 15 * 60 * 1000;

function invalidInput(detail) {
  return new CloudError(500, 'invalid_rate_limit_store_input', detail);
}

function assertPositiveInteger(value, name) {
  if (!Number.isInteger(value) || value <= 0) {
    throw invalidInput(`${name} must be a positive integer`);
  }
}

// Test/development-only fixed-window rate-limit store. The Map is owned by
// this closure and lives only in support/; production composition refuses the
// isMemoryAdapter: true marker, and no production code imports this module.
//
// hit(key, now) stays two-argument compatible and uses the default window; an
// optional third windowMs overrides it for the window being created. Windows
// are fixed: when no entry exists or now >= resetAt, a new window starts with
// count = 1 and resetAt = now + windowMs; otherwise the count increments and
// the existing resetAt is retained. Returned records are copies so callers
// cannot mutate store state, and keys are fully isolated from each other.
export function createMemoryRateLimitStore(defaultWindowMs = DEFAULT_WINDOW_MS) {
  assertPositiveInteger(defaultWindowMs, 'defaultWindowMs');
  const entries = new Map();

  return {
    isMemoryAdapter: true,

    hit(key, now, windowMs = defaultWindowMs) {
      if (typeof key !== 'string' || key.length === 0) {
        throw invalidInput('key must be a non-empty string');
      }
      if (typeof now !== 'number' || !Number.isFinite(now)) {
        throw invalidInput('now must be a finite number');
      }
      assertPositiveInteger(windowMs, 'windowMs');

      const existing = entries.get(key);
      if (!existing || now >= existing.resetAt) {
        const entry = { count: 1, resetAt: now + windowMs };
        entries.set(key, entry);
        return { ...entry };
      }
      existing.count += 1;
      return { ...existing };
    },
  };
}
