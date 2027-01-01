import test from 'node:test';
import assert from 'node:assert/strict';
import { createTinyAsrController } from './tinyasr.js';

function createFakeCache() {
  const map = new Map();
  return {
    async open() {
      return {
        async match(url) {
          const entry = map.get(url);
          if (!entry) return null;
          return new Response(entry, { status: 200 });
        },
        async put(url, res) {
          map.set(url, new Uint8Array(await res.arrayBuffer()));
        },
      };
    },
    size: () => map.size,
  };
}

function createFakeWorker() {
  const sent = [];
  const worker = {
    sent,
    onmessage: null,
    onerror: null,
    postMessage(msg) {
      sent.push(msg);
      queueMicrotask(() => {
        if (msg.type === 'init') {
          worker.onmessage?.({ data: { type: 'ready' } });
        } else if (msg.type === 'loadModel') {
          worker.onmessage?.({ data: { type: 'loaded', file: msg.file, ms: 1 } });
        } else if (msg.type === 'initLid') {
          worker.onmessage?.({ data: { type: 'lidReady', langs: ['ru', 'en', 'uk'] } });
        } else if (msg.type === 'start') {
          worker.onmessage?.({
            data: { type: 'events', ev: [{ type: 'partial', open: [{ text: 'Привет' }], tail: [] }] },
          });
        } else if (msg.type === 'stop') {
          worker.onmessage?.({
            data: { type: 'events', ev: [{ type: 'commit', words: [{ text: 'Привет,' }, { text: 'мир!' }] }] },
          });
          worker.onmessage?.({ data: { type: 'stopped' } });
        }
      });
    },
  };
  return worker;
}

class FakeAudioContext {
  constructor() {
    this.sampleRate = 16000;
    this.state = 'running';
    this.audioWorklet = null;
  }

  createMediaStreamSource() {
    return { connect() {}, disconnect() {} };
  }

  createScriptProcessor() {
    return { onaudioprocess: null, connect() {}, disconnect() {} };
  }

  get destination() {
    return {};
  }

  async resume() {}
  async close() {}
}

test('createTinyAsrController downloads once into CacheStorage, streams events, and delivers final text', async () => {
  const fakeCache = createFakeCache();
  const fakeWorker = createFakeWorker();
  const fetched = [];
  const memStorage = new Map();
  let stoppedTracks = 0;

  const controller = createTinyAsrController({
    cachesImpl: fakeCache,
    createWorker: () => fakeWorker,
    AudioContextCtor: FakeAudioContext,
    validateWasm: () => true,
    gunzip: async (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    storage: {
      getItem: (k) => memStorage.get(k) ?? null,
      setItem: (k, v) => memStorage.set(k, v),
    },
    getUserMedia: async () => ({
      getTracks: () => [{ stop: () => { stoppedTracks += 1; } }],
    }),
    fetchImpl: async (url) => {
      fetched.push(url);
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    },
  });

  let finalText = '';
  const updates = [];
  let canceled = 0;
  await controller.start({
    lang: 'ru',
    contextTitle: 'План проекта',
    onChange: (snap) => updates.push(snap.fullText),
    onFinal: (text) => { finalText = text; },
    onCancel: () => { canceled += 1; },
  });
  assert.equal(controller.getState().status, 'listening');
  assert.equal(fetched.length, 4);
  assert.equal(fakeCache.size(), 4);
  assert.equal(fakeWorker.sent.find((m) => m.type === 'start')?.contextTitle, 'План проекта');

  // Wait for partial event microtask.
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(controller.getState().partialText, 'Привет');
  assert.ok(updates.includes('Привет'));

  const result = await controller.stop();
  assert.equal(result, 'Привет, мир!');
  assert.equal(finalText, 'Привет, мир!');
  assert.ok(updates.includes('Привет, мир!'));
  assert.equal(canceled, 0);
  assert.equal(controller.getState().status, 'idle');
  assert.equal(stoppedTracks, 1);

  // Second run reuses loaded worker and CacheStorage (0 extra network fetches), and cancel fires onCancel.
  let secondCanceled = 0;
  await controller.start({ lang: 'en', onCancel: () => { secondCanceled += 1; } });
  assert.equal(fetched.length, 4);
  assert.equal(controller.getState().status, 'listening');
  controller.cancel();
  assert.equal(secondCanceled, 1);
  assert.equal(controller.getState().status, 'idle');
});

test('createTinyAsrController maps mic denial cleanly to errorCode mic_denied', async () => {
  const controller = createTinyAsrController({
    cachesImpl: createFakeCache(),
    createWorker: () => createFakeWorker(),
    AudioContextCtor: FakeAudioContext,
    validateWasm: () => true,
    gunzip: async (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    storage: null,
    fetchImpl: async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
    getUserMedia: async () => {
      const err = new Error('Permission denied');
      err.name = 'NotAllowedError';
      throw err;
    },
  });

  await controller.start({ lang: 'ru' });
  assert.equal(controller.getState().status, 'error');
  assert.equal(controller.getState().errorCode, 'mic_denied');
  controller.clearError();
  assert.equal(controller.getState().status, 'idle');
});

test('createTinyAsrController falls back to tinyasr.wasm when relaxed SIMD is rejected', async () => {
  const fetched = [];
  const controller = createTinyAsrController({
    cachesImpl: createFakeCache(),
    createWorker: () => createFakeWorker(),
    AudioContextCtor: FakeAudioContext,
    validateWasm: () => false,
    gunzip: async (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    storage: null,
    getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
    fetchImpl: async (url) => {
      fetched.push(url);
      return new Response(new Uint8Array([0, 97, 115, 109]), { status: 200 });
    },
  });

  await controller.start({ lang: 'auto' });
  assert.ok(fetched.some((u) => u.endsWith('/tinyasr-relaxed.wasm')));
  assert.ok(fetched.some((u) => u.endsWith('/tinyasr.wasm')));
  assert.ok(fetched.some((u) => u.endsWith('/tinylid.bin.gz')));
  controller.cancel();
});
