import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudError } from '../errors.js';
import { hashPassword, validatePassword, verifyPassword } from './password.js';

const VALID_PASSWORD = 'correct-horse-battery-staple';

function isWeakPasswordError(err) {
  return (
    err instanceof CloudError &&
    err.status === 400 &&
    err.code === 'weak_password' &&
    typeof err.detail === 'string'
  );
}

test('hashPassword creates an Argon2id hash that verifies only the original password', async () => {
  const hash = await hashPassword(VALID_PASSWORD);

  assert.match(hash, /^\$argon2id\$/);
  assert.equal(await verifyPassword(hash, VALID_PASSWORD), true);
  assert.equal(await verifyPassword(hash, 'definitely-wrong-password'), false);
});

test('validatePassword accepts the inclusive 12 and 128 character boundaries', () => {
  assert.equal(validatePassword('a'.repeat(12)), undefined);
  assert.equal(validatePassword('b'.repeat(128)), undefined);
});

test('validatePassword rejects passwords outside 12–128 characters with 400 weak_password', () => {
  for (const password of ['', 'a'.repeat(11), 'a'.repeat(129)]) {
    assert.throws(
      () => validatePassword(password),
      isWeakPasswordError,
      `expected password length ${password.length} to be rejected`,
    );
  }
});

test('validatePassword rejects non-string passwords with 400 weak_password', () => {
  for (const password of [undefined, null, 42]) {
    assert.throws(() => validatePassword(password), isWeakPasswordError);
  }
});

test('hashPassword refuses to hash a weak password', async () => {
  await assert.rejects(() => hashPassword('short'), isWeakPasswordError);
});
