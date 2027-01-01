import test from 'node:test';
import assert from 'node:assert/strict';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  deletePasskey,
  isWebAuthnSupported,
  listPasskeys,
  registerPasskey,
  requestPasskeyLoginAssertion,
} from './webauthn.js';

test('base64url helpers round-trip bytes cleanly', () => {
  const bytes = new Uint8Array([0, 251, 255, 62, 63, 128]);
  const enc = bytesToBase64Url(bytes);
  assert.ok(!enc.includes('+') && !enc.includes('/') && !enc.includes('='));
  assert.deepEqual([...base64UrlToBytes(enc)], [...bytes]);
});

test('registerPasskey and requestPasskeyLoginAssertion invoke navigator.credentials', async () => {
  const origWin = globalThis.window;
  const origNav = globalThis.navigator;
  const origPub = globalThis.PublicKeyCredential;
  const origFetch = globalThis.fetch;
  const calls = [];
  try {
    globalThis.window = {};
    globalThis.PublicKeyCredential = function MockPKC() {};
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        credentials: {
          create: async () => ({
            response: {
              clientDataJSON: new Uint8Array([1, 2]).buffer,
              attestationObject: new Uint8Array([3, 4]).buffer,
              getTransports: () => ['internal'],
            },
          }),
          get: async () => ({
            id: 'cred-1',
            rawId: new Uint8Array([5]).buffer,
            response: {
              clientDataJSON: new Uint8Array([6]).buffer,
              authenticatorData: new Uint8Array([7]).buffer,
              signature: new Uint8Array([8]).buffer,
            },
          }),
        },
      },
    });
    globalThis.fetch = async (url, init) => {
      calls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/register/options')) {
        return new Response(JSON.stringify({ challengeToken: 'ct1', options: { challenge: 'AAEC', user: { id: 'AQ' }, excludeCredentials: [] } }), { status: 200 });
      }
      if (url.endsWith('/register/verify')) {
        return new Response(JSON.stringify({ passkey: { id: 'pk-1', name: 'Laptop' } }), { status: 201 });
      }
      if (url.endsWith('/login/options')) {
        return new Response(JSON.stringify({ challengeToken: 'ct2', options: { challenge: 'AAEC', allowCredentials: [] } }), { status: 200 });
      }
      return new Response(JSON.stringify({ user: { id: 'u1', email: 'a@b.c', role: 'owner', verifiedAt: 1 } }), { status: 200 });
    };

    assert.equal(isWebAuthnSupported(), true);
    const pk = await registerPasskey('Laptop', { password: 'pw', code: '123456' });
    assert.deepEqual(calls[0].body, { password: 'pw', code: '123456' });
    assert.equal(pk.id, 'pk-1');
    const auth = await requestPasskeyLoginAssertion();
    assert.equal(auth.user.id, 'u1');
    assert.equal(calls.length, 4);

    globalThis.fetch = async (url, init) => {
      if (init?.method === 'DELETE') return new Response(JSON.stringify({ ok: true }), { status: 200 });
      if (url.endsWith('/passkeys')) return new Response(JSON.stringify({ passkeys: [{ id: 'pk-1' }] }), { status: 200 });
      if (url.endsWith('/register/options')) {
        return new Response(JSON.stringify({ challengeToken: 'ct1', options: { challenge: 'AAEC', user: { id: 'AQ' }, excludeCredentials: [{ id: 'AQ' }] } }), { status: 200 });
      }
      return new Response(JSON.stringify({ challengeToken: 'ct2', options: { challenge: 'AAEC', allowCredentials: [{ id: 'AQ' }] } }), { status: 200 });
    };
    assert.deepEqual(await listPasskeys(), [{ id: 'pk-1' }]);
    assert.deepEqual(await deletePasskey('pk-1'), { ok: true });

    // Cancelled credential / assertion and missing getTransports
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        credentials: {
          create: async () => null,
          get: async () => null,
        },
      },
    });
    await assert.rejects(() => registerPasskey(''), /passkey_cancelled/);
    await assert.rejects(() => requestPasskeyLoginAssertion(''), /passkey_cancelled/);

    // Unsupported WebAuthn
    delete globalThis.window;
    assert.equal(isWebAuthnSupported(), false);
    await assert.rejects(() => registerPasskey('x'), /webauthn_unsupported/);
    await assert.rejects(() => requestPasskeyLoginAssertion('x'), /webauthn_unsupported/);
  } finally {
    globalThis.window = origWin;
    globalThis.PublicKeyCredential = origPub;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNav });
    globalThis.fetch = origFetch;
  }
});
