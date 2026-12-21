import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudError } from '../errors.js';
import { isValidEpochMs, assertValidEpochMs, readValidClock } from './time.js';

const NOW = 1_800_000_000_000;

function isCloudError(status, code) {
  return (err) => err instanceof CloudError && err.status === status && err.code === code && typeof err.detail === 'string';
}

test('isValidEpochMs accepts only finite safe-integer nonnegative epoch milliseconds', () => {
  for (const valid of [0, 1, NOW, Number.MAX_SAFE_INTEGER]) {
    assert.equal(isValidEpochMs(valid), true, `expected ${valid} to be valid`);
  }
  for (const invalid of [
    -1,
    1.5,
    NaN,
    Infinity,
    -Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    'now',
    undefined,
    null,
    {},
    [],
    true,
    1_800_000_000_000.5,
  ]) {
    assert.equal(isValidEpochMs(invalid), false, `expected ${String(invalid)} to be invalid`);
  }
});

test('assertValidEpochMs returns valid values and throws a fixed CloudError otherwise', () => {
  assert.equal(assertValidEpochMs(NOW, 'invalid_epoch', 'fixed detail'), NOW);
  assert.equal(assertValidEpochMs(0, 'invalid_epoch', 'fixed detail'), 0);
  for (const invalid of [-1, 1.5, NaN, Infinity, 'now', undefined, null]) {
    assert.throws(
      () => assertValidEpochMs(invalid, 'invalid_epoch', 'fixed detail'),
      isCloudError(500, 'invalid_epoch'),
      `expected ${String(invalid)} to be refused`,
    );
  }
  // The detail is exactly the fixed string; the invalid value is never echoed.
  try {
    assertValidEpochMs(NaN, 'invalid_epoch', 'fixed detail');
    assert.fail('expected a throw');
  } catch (err) {
    assert.equal(err.detail, 'fixed detail');
    assert.ok(!String(err.detail).includes('NaN'));
  }
});

test('assertValidEpochMs honors a caller-supplied code and detail', () => {
  assert.throws(
    () => assertValidEpochMs(-1, 'invalid_session_clock', 'Session clock must return a nonnegative safe-integer epoch'),
    isCloudError(500, 'invalid_session_clock'),
  );
});

test('readValidClock returns a valid clock result', () => {
  assert.equal(readValidClock(() => NOW, 'invalid_clock', 'fixed'), NOW);
  assert.equal(readValidClock(() => 0, 'invalid_clock', 'fixed'), 0);
});

test('readValidClock fails closed on malformed, fractional, negative, and throwing clocks', () => {
  for (const clock of [
    () => NaN,
    () => Infinity,
    () => -1,
    () => 1.5,
    () => 'now',
    () => undefined,
    () => null,
    () => {
      throw new Error('clock exploded with a secret path /Users/x');
    },
  ]) {
    assert.throws(
      () => readValidClock(clock, 'invalid_clock', 'fixed detail'),
      isCloudError(500, 'invalid_clock'),
      `expected clock returning ${(() => { try { return String(clock()); } catch { return 'throw'; } })()} to be refused`,
    );
  }
  // A throwing clock is converted to the fixed leak-free error, not the raw error.
  try {
    readValidClock(() => {
      throw new Error('secret /Users/x');
    }, 'invalid_clock', 'fixed detail');
    assert.fail('expected a throw');
  } catch (err) {
    assert.ok(err instanceof CloudError);
    assert.equal(err.code, 'invalid_clock');
    assert.equal(err.detail, 'fixed detail');
    assert.ok(!String(err.message).includes('/Users'));
  }
});

test('readValidClock refuses a non-function clock', () => {
  for (const clock of [undefined, null, 42, 'now', {}]) {
    assert.throws(() => readValidClock(clock, 'invalid_clock', 'fixed'), isCloudError(500, 'invalid_clock'));
  }
});
