import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { buildVapidAuthHeader, encryptWebPushPayload, generateVapidKeys, sendWebPush } from './web-push.js';

test('VAPID generation, JWT auth header, and RFC 8291 encryption produce valid outputs', async () => {
  const vapid = generateVapidKeys();
  assert.equal(Buffer.from(vapid.publicKey, 'base64url').length, 65);
  assert.equal(Buffer.from(vapid.publicKey, 'base64url')[0], 0x04);

  const auth = buildVapidAuthHeader({
    endpoint: 'https://push.example.com/sub/1',
    subject: 'mailto:test@example.com',
    publicKey: vapid.publicKey,
    privateKeyJwk: vapid.privateKeyJwk,
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  assert.match(auth, /^vapid t=[^.]+\.[^.]+\.[^,]+, k=/);

  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const p256dh = ua.getPublicKey().toString('base64url');
  const authSecret = crypto.randomBytes(16).toString('base64url');

  const encrypted = encryptWebPushPayload({ payload: '{"title":"Hi"}', p256dh, auth: authSecret });
  assert.ok(encrypted.length > 86);

  const sent = await sendWebPush({
    subscription: { endpoint: 'https://push.example.com/sub/1', p256dh, auth: authSecret },
    payload: { title: 'Test' },
    vapid,
    fetchImpl: async () => ({ ok: false, status: 410 }),
  });
  assert.equal(sent.ok, false);
  assert.equal(sent.gone, true);
});

test('web-push blocks SSRF endpoints and oversize payloads (> 3993 bytes)', async () => {
  const vapid = generateVapidKeys();
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const p256dh = ua.getPublicKey().toString('base64url');
  const auth = crypto.randomBytes(16).toString('base64url');

  for (const badUrl of [
    'http://push.example.com/1',
    'https://127.0.0.1/hook',
    'https://169.254.169.254/latest/meta-data/',
    'https://10.0.0.5/hook',
    'https://[::1]/hook',
    'https://localhost/hook',
    'https://user:pass@push.example.com/1',
  ]) {
    const res = await sendWebPush({
      subscription: { endpoint: badUrl, p256dh, auth },
      payload: { title: 'Test' },
      vapid,
      fetchImpl: async () => { throw new Error('should_not_fetch'); },
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, 400);
  }

  assert.throws(() => encryptWebPushPayload({ payload: 'x'.repeat(4000), p256dh, auth }), /push_payload_too_large/);
});
