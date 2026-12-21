import { CloudError } from '../errors.js';

// Shared epoch-milliseconds contract for every time-based comparison or write
// in the identity boundary. An epoch value is valid only when it is a finite,
// nonnegative safe integer: Number.isSafeInteger already excludes NaN,
// Infinity, fractions, and values beyond 2^53-1, and the >= 0 check excludes
// negative epochs. Comparing or storing an invalid epoch (for example a NaN or
// fractional `now`) could make an `expiresAt <= now` check false and let an
// expired session or code appear valid, so every boundary validates before it
// compares or writes. Callers choose the fixed, leak-free CloudError code so
// each boundary keeps its documented machine-readable error.

// Returns true only for a finite, nonnegative safe-integer epoch milliseconds.
export function isValidEpochMs(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

// Returns the value when it is a valid epoch; otherwise throws a fixed
// CloudError carrying the caller's code and detail. The invalid value itself is
// never echoed into the error, so a malformed clock or record cannot leak
// through the detail string.
export function assertValidEpochMs(
  value,
  code = 'invalid_epoch',
  detail = 'Epoch milliseconds must be a nonnegative safe integer',
) {
  if (!isValidEpochMs(value)) {
    throw new CloudError(500, code, detail);
  }
  return value;
}

// Reads an injected clock and validates its result before any clock-dependent
// operation. A non-function clock, a clock returning a malformed epoch, or a
// clock that throws is a misconfiguration: it fails closed with the caller's
// fixed CloudError rather than propagating a raw error (which could leak a
// path) or silently succeeding.
export function readValidClock(
  clock,
  code = 'invalid_clock',
  detail = 'Clock must return a nonnegative safe-integer epoch',
) {
  if (typeof clock !== 'function') {
    throw new CloudError(500, code, detail);
  }
  let now;
  try {
    now = clock();
  } catch {
    throw new CloudError(500, code, detail);
  }
  return assertValidEpochMs(now, code, detail);
}
