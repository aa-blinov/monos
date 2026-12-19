import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { CloudError } from '../errors.js';
import { createCode, hashCode } from './codes.js';

const NOW = 1_800_000_000_000;

test('createCode generates distinct 32-byte base64url codes', () => {
  const first = createCode({ purpose: 'invite', now: NOW });
  const second = createCode({ purpose: 'invite', now: NOW });

  assert.notEqual(first.code, second.code);
  assert.match(first.code, /^[A-Za-z0-9_-]{43}$/);
  assert.match(second.code, /^[A-Za-z0-9_-]{43}$/);
});

test('createCode stores only the SHA-256 hex hash of the raw code', () => {
  const { code, codeHash } = createCode({ purpose: 'verification', now: NOW });

  assert.match(codeHash, /^[0-9a-f]{64}$/);
  assert.equal(codeHash, createHash('sha256').update(code).digest('hex'));
  assert.ok(!codeHash.includes(code));
});

test('hashCode returns the SHA-256 hex digest', () => {
  assert.equal(
    hashCode('test'),
    '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
  );
});

test('invite codes expire exactly seven days after now', () => {
  const { expiresAt } = createCode({ purpose: 'invite', now: NOW });

  assert.equal(expiresAt, 1_800_604_800_000);
  assert.ok(Number.isInteger(expiresAt));
});

test('verification and recovery codes expire exactly fifteen minutes after now', () => {
  for (const purpose of ['verification', 'recovery']) {
    const { expiresAt } = createCode({ purpose, now: NOW });

    assert.equal(expiresAt, 1_800_000_900_000, `expected ${purpose} expiry`);
    assert.ok(Number.isInteger(expiresAt));
  }
});

test('createCode defaults now to Date.now()', (t) => {
  t.mock.method(Date, 'now', () => NOW);

  const { expiresAt } = createCode({ purpose: 'verification' });

  assert.equal(expiresAt, 1_800_000_900_000);
});

test('createCode rejects purposes other than invite, verification, and recovery', () => {
  for (const purpose of [undefined, null, '', 'session', '__proto__']) {
    assert.throws(
      () => createCode({ purpose, now: NOW }),
      (err) =>
        err instanceof CloudError && err.status === 400 && err.code === 'invalid_code_purpose',
      `expected purpose ${JSON.stringify(purpose)} to be rejected`,
    );
  }
});

// --- I-5: createCode validates now and the computed expiresAt ---

test('createCode rejects an invalid now with a fixed invalid_epoch error', () => {
  // `undefined` is excluded: it selects the documented Date.now() default.
  for (const now of [NaN, Infinity, -Infinity, -1, 1.5, 'now', null, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(
      () => createCode({ purpose: 'verification', now }),
      (err) => err instanceof CloudError && err.status === 500 && err.code === 'invalid_epoch',
      `expected now ${String(now)} to be rejected`,
    );
  }
});

test('createCode rejects an overflowed or non-integer computed expiresAt', () => {
  // now + TTL must stay a nonnegative safe integer; a now near the safe-integer
  // ceiling overflows the computed expiry and must be refused, not stored.
  const ceiling = Number.MAX_SAFE_INTEGER;
  for (const now of [ceiling, ceiling - 1000, ceiling - 15 * 60 * 1000 + 1]) {
    assert.throws(
      () => createCode({ purpose: 'verification', now }),
      (err) => err instanceof CloudError && err.status === 500 && err.code === 'invalid_epoch',
      `expected overflowing now ${now} to be rejected`,
    );
  }
  // A now whose expiry still fits is accepted and yields an integer expiresAt.
  const ok = createCode({ purpose: 'verification', now: ceiling - 15 * 60 * 1000 });
  assert.ok(Number.isSafeInteger(ok.expiresAt));
});

test('createCode returns an integer expiresAt for a valid now', () => {
  for (const purpose of ['invite', 'verification', 'recovery']) {
    const { expiresAt } = createCode({ purpose, now: NOW });
    assert.ok(Number.isSafeInteger(expiresAt) && expiresAt >= 0, `expected valid expiresAt for ${purpose}`);
  }
});
