import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudError } from '../errors.js';
import { isPublicUserShape, assertPublicUserShape, isVerifiedUserShape } from './user-record.js';

const NOW = 1_800_000_000_000;

function validUser(overrides = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'member@example.com',
    role: 'member',
    verifiedAt: NOW,
    passwordHash: '$argon2id$...',
    ...overrides,
  };
}

function isCloudError(status, code) {
  return (err) => err instanceof CloudError && err.status === status && err.code === code && typeof err.detail === 'string';
}

test('isPublicUserShape accepts a well-formed record, including explicit null verifiedAt', () => {
  assert.equal(isPublicUserShape(validUser()), true);
  assert.equal(isPublicUserShape(validUser({ verifiedAt: null })), true);
  // Prior ruling preserved: integer 0, negative, and future verifiedAt are accepted.
  assert.equal(isPublicUserShape(validUser({ verifiedAt: 0 })), true);
  assert.equal(isPublicUserShape(validUser({ verifiedAt: -5 })), true);
  assert.equal(isPublicUserShape(validUser({ verifiedAt: NOW + 10_000 })), true);
  // Extra internal fields (passwordHash) do not affect the public shape check.
  assert.equal(isPublicUserShape(validUser({ passwordHash: 'x', extra: 1 })), true);
});

test('isPublicUserShape rejects malformed records', () => {
  const bad = [
    undefined,
    null,
    42,
    'user',
    [],
    {},
    validUser({ id: undefined }),
    validUser({ id: 42 }),
    validUser({ email: null }),
    validUser({ email: 42 }),
    validUser({ role: undefined }),
    validUser({ role: 42 }),
    // non-integer verifiedAt fails the shape check
    validUser({ verifiedAt: undefined }),
    validUser({ verifiedAt: 'yes' }),
    validUser({ verifiedAt: NaN }),
    validUser({ verifiedAt: 1.5 }),
    validUser({ verifiedAt: {} }),
    validUser({ verifiedAt: true }),
  ];
  for (const record of bad) {
    assert.equal(isPublicUserShape(record), false, `expected ${JSON.stringify(record)} to be malformed`);
  }
});

test('isVerifiedUserShape requires an integer verifiedAt (null and non-integers are not verified)', () => {
  assert.equal(isVerifiedUserShape(validUser({ verifiedAt: NOW })), true);
  assert.equal(isVerifiedUserShape(validUser({ verifiedAt: 0 })), true);
  assert.equal(isVerifiedUserShape(validUser({ verifiedAt: -5 })), true);
  for (const verifiedAt of [null, undefined, 'yes', NaN, 1.5, {}, true]) {
    assert.equal(isVerifiedUserShape(validUser({ verifiedAt })), false, `expected ${String(verifiedAt)} to be unverified`);
  }
});

test('assertPublicUserShape returns valid records and throws a fixed leak-free error otherwise', () => {
  const user = validUser();
  assert.equal(assertPublicUserShape(user), user);
  for (const record of [undefined, null, {}, validUser({ id: 42 }), validUser({ verifiedAt: NaN }), validUser({ verifiedAt: 'x' })]) {
    assert.throws(
      () => assertPublicUserShape(record),
      isCloudError(500, 'invalid_user_record'),
      `expected ${JSON.stringify(record)} to be refused`,
    );
  }
  // The detail is fixed and never echoes the record or any secret field.
  try {
    assertPublicUserShape(validUser({ email: 'secret@example.com', verifiedAt: NaN }));
    assert.fail('expected a throw');
  } catch (err) {
    assert.equal(err.code, 'invalid_user_record');
    assert.ok(!String(err.detail).includes('secret@example.com'));
    assert.ok(!JSON.stringify(err).includes('passwordHash'));
  }
});
