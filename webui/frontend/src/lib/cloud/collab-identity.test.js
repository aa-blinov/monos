import test from 'node:test';
import assert from 'node:assert/strict';
import { COLLAB_PALETTE, collabColorFor, collabDisplayName } from './collab-identity.js';

test('collabColorFor is deterministic and always returns a palette entry', () => {
  assert.ok(Array.isArray(COLLAB_PALETTE) && COLLAB_PALETTE.length > 0);
  const first = collabColorFor('user-42');
  const second = collabColorFor('user-42');
  assert.equal(first, second);
  assert.ok(COLLAB_PALETTE.includes(first));
  assert.ok(COLLAB_PALETTE.includes(collabColorFor('')));
});

test('collabDisplayName extracts the local part of an email or falls back to Guest', () => {
  assert.equal(collabDisplayName('yan@blinov.monster'), 'yan');
  assert.equal(collabDisplayName('  monos  '), 'monos');
  assert.equal(collabDisplayName(''), 'Guest');
});
