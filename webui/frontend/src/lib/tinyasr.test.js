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

function createFakeWorker({ commitOnStart = false } = {}) {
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
          worker.onmessage?.({ data: { type: 'lidReady', langs: ['ru', 'en', 'uk', 'de'] } });
        } else if (msg.type === 'start') {
          if (commitOnStart) {
            worker.onmessage?.({
              data: { type: 'events', ev: [{ type: 'commit', words: [{ text: 'Привет,' }, { text: 'мир.' }] }] },
            });
          } else {
            worker.onmessage?.({
              data: { type: 'events', ev: [{ type: 'partial', open: [{ text: 'Привет' }], tail: [] }] },
            });
          }
        } else if (msg.type === 'switchSession') {
          worker.onmessage?.({ data: { type: 'switched', lang: msg.lang, file: msg.file } });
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
    this.processor = null;
    this.onstatechange = null;
  }

  createMediaStreamSource() {
    return { connect() {}, disconnect() {} };
  }

  createScriptProcessor() {
    this.processor = { onaudioprocess: null, connect() {}, disconnect() {} };
    return this.processor;
  }

  get destination() {
    return {};
  }

  async resume() { this.state = 'running'; }
  async close() { this.state = 'closed'; }
}

function makeMemoryStorage() {
  const mem = new Map();
  return {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, v),
  };
}

test('createTinyAsrController downloads once into CacheStorage, streams events, and delivers final text', async () => {
  const fakeCache = createFakeCache();
  const fakeWorker = createFakeWorker();
  const fetched = [];
  const storage = makeMemoryStorage();
  let stoppedTracks = 0;

  const controller = createTinyAsrController({
    cachesImpl: fakeCache,
    createWorker: () => fakeWorker,
    AudioContextCtor: FakeAudioContext,
    validateWasm: () => true,
    gunzip: async (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    storage,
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
    context: { title: 'План проекта', description: 'tags: design', caption: 'Предыдущий абзац' },
    onChange: (snap) => updates.push(snap.fullText),
    onFinal: (text) => { finalText = text; },
    onCancel: () => { canceled += 1; },
  });
  assert.equal(controller.getState().status, 'listening');
  assert.equal(fetched.length, 4);
  assert.equal(fakeCache.size(), 4);
  assert.equal(fakeWorker.sent.find((m) => m.type === 'start')?.context?.title, 'План проекта');
  assert.equal(fakeWorker.sent.find((m) => m.type === 'start')?.context?.caption, 'Предыдущий абзац');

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

  let secondCanceled = 0;
  await controller.start({ lang: 'en', onCancel: () => { secondCanceled += 1; } });
  assert.equal(fetched.length, 4);
  assert.equal(controller.getState().status, 'listening');
  controller.cancel();
  assert.equal(secondCanceled, 1);
  assert.equal(controller.getState().status, 'idle');
});

test('createTinyAsrController maps mic denial, missing mic, and busy mic cleanly', async () => {
  for (const [errName, expectedCode] of [
    ['NotAllowedError', 'mic_denied'],
    ['NotFoundError', 'mic_missing'],
    ['NotReadableError', 'mic_busy'],
  ]) {
    const controller = createTinyAsrController({
      cachesImpl: createFakeCache(),
      createWorker: () => createFakeWorker(),
      AudioContextCtor: FakeAudioContext,
      validateWasm: () => true,
      gunzip: async (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      storage: null,
      fetchImpl: async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
      getUserMedia: async () => {
        const err = new Error('mic failed');
        err.name = errName;
        throw err;
      },
    });
    await controller.start({ lang: 'ru' });
    assert.equal(controller.getState().status, 'error');
    assert.equal(controller.getState().errorCode, expectedCode);
    controller.clearError();
    assert.equal(controller.getState().status, 'idle');
  }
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

test('mid-session ru -> auto loads tinylid and restores listening status', async () => {
  const fetched = [];
  const fakeWorker = createFakeWorker();
  const controller = createTinyAsrController({
    cachesImpl: createFakeCache(),
    createWorker: () => fakeWorker,
    AudioContextCtor: FakeAudioContext,
    validateWasm: () => true,
    gunzip: async (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    storage: makeMemoryStorage(),
    getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
    fetchImpl: async (url) => {
      fetched.push(url);
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    },
  });

  await controller.start({ lang: 'ru' });
  assert.equal(controller.getState().status, 'listening');
  assert.equal(fetched.some((u) => u.endsWith('/tinylid.bin.gz')), false);

  await controller.setLang('auto');
  assert.equal(fetched.some((u) => u.endsWith('/tinylid.bin.gz')), true);
  assert.equal(controller.getState().status, 'listening');
  assert.equal(controller.getState().lang, 'auto');
  controller.cancel();
});

test('manual mid-session switch downloads extra pack, freezes committed text, and uses switchSession', async () => {
  const fetched = [];
  const fakeWorker = createFakeWorker({ commitOnStart: true });
  const storage = makeMemoryStorage();
  const controller = createTinyAsrController({
    cachesImpl: createFakeCache(),
    createWorker: () => fakeWorker,
    AudioContextCtor: FakeAudioContext,
    validateWasm: () => true,
    gunzip: async (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    storage,
    getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
    fetchImpl: async (url) => {
      fetched.push(url);
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    },
  });

  await controller.start({ lang: 'ru' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(controller.getState().committedText, 'Привет, мир.');

  await controller.setLang('de');
  assert.ok(fetched.some((u) => u.endsWith('/fr-de.tzf.gz')));
  assert.equal(controller.getState().status, 'listening');
  assert.ok(controller.getState().recentLangs.includes('de'));
  const switched = fakeWorker.sent.find((m) => m.type === 'switchSession');
  assert.ok(switched);
  assert.equal(switched.file, 'fr-de.tzf.gz');
  assert.equal(switched.lang, 'de');
  assert.equal(controller.getState().fullText, 'Привет, мир.');
  controller.cancel();
});

test('track.onended finalizes gracefully and silent mic triggers fallback then micSilent', async () => {
  const fakeWorker = createFakeWorker();
  const contexts = [];
  class TrackingAudioContext extends FakeAudioContext {
    constructor() {
      super();
      contexts.push(this);
    }
  }
  const tracks = [];
  let finalized = false;
  const controller = createTinyAsrController({
    cachesImpl: createFakeCache(),
    createWorker: () => fakeWorker,
    AudioContextCtor: TrackingAudioContext,
    validateWasm: () => true,
    gunzip: async (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    storage: makeMemoryStorage(),
    getUserMedia: async () => {
      const track = { onended: null, stop() {} };
      tracks.push(track);
      return { getTracks: () => [track] };
    },
    fetchImpl: async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }),
  });

  await controller.start({ lang: 'ru', onFinal: () => { finalized = true; } });
  const pushZeros = async (ctx) => {
    const zeros = new Float32Array(2048);
    for (let i = 0; i < 18; i += 1) {
      if (!ctx.processor?.onaudioprocess) break;
      ctx.processor.onaudioprocess({ inputBuffer: { getChannelData: () => zeros } });
    }
    await new Promise((r) => setTimeout(r, 15));
  };
  await pushZeros(contexts[0]);
  assert.ok(contexts.length >= 2, 'should reopen mic without raw constraints');
  await pushZeros(contexts[1]);
  assert.equal(controller.getState().micSilent, true);

  tracks[tracks.length - 1].onended?.();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(finalized, true);
  assert.equal(controller.getState().status, 'idle');
});
