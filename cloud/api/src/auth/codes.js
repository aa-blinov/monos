import { createHash, randomBytes } from 'node:crypto';
import { CloudError } from '../errors.js';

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

  const code = randomBytes(32).toString('base64url');
  return {
    code,
    codeHash: hashCode(code),
    expiresAt: now + CODE_TTL_MS.get(purpose),
  };
}
