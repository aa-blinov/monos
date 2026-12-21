import { createHash, randomBytes } from 'node:crypto';
import { CloudError } from '../errors.js';
import { assertValidEpochMs } from './time.js';

const CODE_TTL_MS = new Map([
  ['invite', 7 * 24 * 60 * 60 * 1000],
  ['verification', 15 * 60 * 1000],
  ['recovery', 15 * 60 * 1000],
]);

export function hashCode(code) {
  return createHash('sha256').update(code).digest('hex');
}

export function createCode({ purpose, now = Date.now() }) {
  if (!CODE_TTL_MS.has(purpose)) {
    throw new CloudError(400, 'invalid_code_purpose', 'Invalid code purpose');
  }
  // I-5: validate `now` independently, then validate the computed expiry so an
  // invalid clock or an overflowed/non-integer expiresAt is refused with a
  // fixed CloudError rather than stored or compared.
  assertValidEpochMs(now, 'invalid_epoch', 'createCode now must be a nonnegative safe-integer epoch milliseconds');
  const expiresAt = now + CODE_TTL_MS.get(purpose);
  assertValidEpochMs(expiresAt, 'invalid_epoch', 'createCode expiresAt must be a nonnegative safe-integer epoch milliseconds');

  const code = randomBytes(32).toString('base64url');
  return {
    code,
    codeHash: hashCode(code),
    expiresAt,
  };
}
