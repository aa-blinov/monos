import test from 'node:test';
import assert from 'node:assert/strict';
import { createVaultEventBus, runWithEventClientId } from './events.js';

test('vault event bus isolates users, caps listeners, and closes all streams', () => {
  const bus = createVaultEventBus({ maxPerUser: 2 });
  const a1 = [];
  const a2 = [];
  const a3 = [];
  const b1 = [];
  let closed = 0;

  bus.subscribe('user-a', (e) => a1.push(e), () => { closed += 1; });
  bus.subscribe('user-a', (e) => a2.push(e), () => { closed += 1; });
  // Third listener evicts the oldest one cleanly.
  bus.subscribe('user-a', (e) => a3.push(e), () => { closed += 1; });
  bus.subscribe('user-b', (e) => b1.push(e), () => { closed += 1; });

  assert.equal(closed, 1);
  assert.equal(bus.listenerCount('user-a'), 2);
  bus.publish('user-a', { kind: 'note_updated', noteId: 'n1' });

  assert.equal(a1.length, 0);
  assert.equal(a2.length, 1);
  assert.equal(a3.length, 1);
  assert.equal(b1.length, 0);

  bus.close();
  assert.equal(closed, 4);
  assert.equal(bus.listenerCount(), 0);
});

test('runWithEventClientId attaches clientId onto published vault events', () => {
  const bus = createVaultEventBus();
  const seen = [];
  bus.subscribe('user-a', (e) => seen.push(e));
  runWithEventClientId('tab-123', () => {
    bus.publish('user-a', { kind: 'note_updated', noteId: 'n1' });
  });
  bus.publish('user-a', { kind: 'note_updated', noteId: 'n2' });
  assert.equal(seen[0].clientId, 'tab-123');
  assert.equal(seen[1].clientId, undefined);
  bus.close();
});
