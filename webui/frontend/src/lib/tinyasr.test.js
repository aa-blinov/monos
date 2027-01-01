import test from 'node:test';
import assert from 'node:assert/strict';
import { createTinyAsrController, isInAppWebView } from './tinyasr.js';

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
        async delete(url) {
          map.delete(url);
        },
      };
    },
    size: () => map.size,
    seed: (url, bytes) => map.set(url, new Uint8Array(bytes)),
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

test('wake lock is acquired on start, re-acquired on visibilitychange with suspended ctx resume, and released on stop/cancel', async () => {
  let requests = 0;
  let releases = 0;
  const sentinels = [];
  const wakeLock = {
    async request(type) {
      assert.equal(type, 'screen');
      requests += 1;
      const listeners = new Set();
      const sentinel = {
        released: false,
        addEventListener(name, fn) { if (name === 'release') listeners.add(fn); },
        async release() {
          if (this.released) return;
          this.released = true;
          releases += 1;
          for (const fn of listeners) fn();
        },
      };
      sentinels.push(sentinel);
      return sentinel;
    },
  };
  const listeners = new Map();
  const doc = {
    visibilityState: 'visible',
    addEventListener(name, fn) { listeners.set(name, fn); },
    removeEventListener(name, fn) { if (listeners.get(name) === fn) listeners.delete(name); },
  };
  const contexts = [];
  class TrackingCtx extends FakeAudioContext {
    constructor() {
      super();
      this.resumes = 0;
      contexts.push(this);
    }

    async resume() {
      this.resumes += 1;
      this.state = 'running';
    }
  }
  const controller = createTinyAsrController({
    cachesImpl: createFakeCache(),
    createWorker: () => createFakeWorker(),
    AudioContextCtor: TrackingCtx,
    validateWasm: () => true,
    gunzip: async (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    storage: makeMemoryStorage(),
    wakeLock,
    doc,
    getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
    fetchImpl: async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }),
  });

  await controller.start({ lang: 'ru' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(requests, 1);
  assert.equal(releases, 0);
  assert.equal(listeners.has('visibilitychange'), true);

  // Simulate Android locking/hiding the tab and releasing the wake lock.
  await sentinels[0].release();
  assert.equal(releases, 1);
  contexts[contexts.length - 1].state = 'suspended';
  const beforeResumes = contexts[contexts.length - 1].resumes;
  doc.visibilityState = 'visible';
  listeners.get('visibilitychange')?.();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(requests, 2);
  assert.ok(contexts[contexts.length - 1].resumes > beforeResumes);

  await controller.stop();
  assert.equal(releases, 2);
  assert.equal(listeners.has('visibilitychange'), false);

  await controller.start({ lang: 'ru' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(requests, 3);
  controller.cancel();
  assert.equal(releases, 3);
  assert.equal(listeners.has('visibilitychange'), false);
});

test('offline mode runs cached models without fetch and fails fast with offline for uncached models', async () => {
  const fakeCache = createFakeCache();
  let online = true;
  const fetched = [];
  const controller = createTinyAsrController({
    cachesImpl: fakeCache,
    createWorker: () => createFakeWorker(),
    AudioContextCtor: FakeAudioContext,
    validateWasm: () => true,
    gunzip: async (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    storage: makeMemoryStorage(),
    isOnline: () => online,
    getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
    fetchImpl: async (url) => {
      fetched.push(url);
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    },
  });

  await controller.start({ lang: 'ru' });
  assert.equal(controller.getState().status, 'listening');
  await controller.stop();
  const countAfterSeed = fetched.length;

  online = false;
  await controller.start({ lang: 'ru' });
  assert.equal(controller.getState().status, 'listening');
  assert.equal(fetched.length, countAfterSeed);
  await controller.stop();

  const coldController = createTinyAsrController({
    cachesImpl: createFakeCache(),
    createWorker: () => createFakeWorker(),
    AudioContextCtor: FakeAudioContext,
    validateWasm: () => true,
    gunzip: async (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    storage: makeMemoryStorage(),
    isOnline: () => false,
    getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
    fetchImpl: async () => {
      throw new Error('fetch should not be called offline');
    },
  });
  await coldController.start({ lang: 'ru' });
  assert.equal(coldController.getState().status, 'error');
  assert.equal(coldController.getState().errorCode, 'offline');
});

test('truncated downloads are not cached and corrupt cached gzip self-heals on retry', async () => {
  const truncatedCache = createFakeCache();
  const truncatedController = createTinyAsrController({
    cachesImpl: truncatedCache,
    createWorker: () => createFakeWorker(),
    AudioContextCtor: FakeAudioContext,
    validateWasm: () => true,
    gunzip: async (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    storage: makeMemoryStorage(),
    getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
    fetchImpl: async () => new Response(new Uint8Array([1, 2]), {
      status: 200,
      headers: { 'Content-Length': '10' },
    }),
  });
  await truncatedController.start({ lang: 'ru' });
  assert.equal(truncatedController.getState().status, 'error');
  assert.equal(truncatedController.getState().errorCode, 'model_load');
  assert.equal(truncatedCache.size(), 0);

  const healCache = createFakeCache();
  healCache.seed('/api/cloud/asr/models/silero_vad.onnx.gz', new Uint8Array([0x1f, 0x8b, 0xff]));
  const refetched = [];
  const healController = createTinyAsrController({
    cachesImpl: healCache,
    createWorker: () => createFakeWorker(),
    AudioContextCtor: FakeAudioContext,
    validateWasm: () => true,
    gunzip: async (bytes) => {
      if (bytes[2] === 0xff) throw new Error('corrupt gzip');
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
    storage: makeMemoryStorage(),
    getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
    fetchImpl: async (url) => {
      refetched.push(url);
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    },
  });
  await healController.start({ lang: 'ru' });
  assert.equal(healController.getState().status, 'listening');
  assert.equal(refetched.filter((u) => u.endsWith('/silero_vad.onnx.gz')).length, 1);
  healController.cancel();
});

test('in-app WebView maps mic permission denial and SecurityError to webview_mic', async () => {
  const tgUa = 'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36';
  const chromeUa = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36';
  assert.equal(isInAppWebView(tgUa), true);
  assert.equal(isInAppWebView('Telegram Android'), true);
  assert.equal(isInAppWebView(chromeUa), false);

  for (const [ua, errName, expected] of [
    [tgUa, 'NotAllowedError', 'webview_mic'],
    [tgUa, 'SecurityError', 'webview_mic'],
    [chromeUa, 'NotAllowedError', 'mic_denied'],
    [chromeUa, 'SecurityError', 'unsupported'],
  ]) {
    const controller = createTinyAsrController({
      cachesImpl: createFakeCache(),
      createWorker: () => createFakeWorker(),
      AudioContextCtor: FakeAudioContext,
      validateWasm: () => true,
      gunzip: async (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      storage: null,
      userAgent: ua,
      fetchImpl: async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
      getUserMedia: async () => {
        const err = new Error('blocked');
        err.name = errName;
        throw err;
      },
    });
    await controller.start({ lang: 'ru' });
    assert.equal(controller.getState().errorCode, expected);
  }
});

test('OverconstrainedError retries default audio constraints and connects processor via silent GainNode', async () => {
  const calls = [];
  const connectedTo = [];
  let gainValue = null;
  let sinkDisconnected = false;
  class GainAudioContext extends FakeAudioContext {
    createGain() {
      const sink = {
        gain: {
          set value(v) { gainValue = v; },
          get value() { return gainValue; },
        },
        connect(target) { connectedTo.push(['sink', target]); },
        disconnect() { sinkDisconnected = true; },
      };
      return sink;
    }

    createScriptProcessor() {
      this.processor = {
        onaudioprocess: null,
        connect(target) { connectedTo.push(['processor', target]); },
        disconnect() {},
      };
      return this.processor;
    }
  }
  const controller = createTinyAsrController({
    cachesImpl: createFakeCache(),
    createWorker: () => createFakeWorker(),
    AudioContextCtor: GainAudioContext,
    validateWasm: () => true,
    gunzip: async (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    storage: makeMemoryStorage(),
    getUserMedia: async (constraints) => {
      calls.push(constraints);
      if (calls.length === 1) {
        const err = new Error('overconstrained');
        err.name = 'OverconstrainedError';
        throw err;
      }
      return { getTracks: () => [{ stop() {} }] };
    },
    fetchImpl: async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }),
  });

  await controller.start({ lang: 'ru' });
  assert.equal(controller.getState().status, 'listening');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].audio, true);
  assert.equal(gainValue, 0);
  assert.equal(connectedTo.some(([from]) => from === 'processor'), true);
  assert.equal(connectedTo.some(([from]) => from === 'sink'), true);
  await controller.stop();
  assert.equal(sinkDisconnected, true);
});

test('deviceMemory selects maxLoadedModels for worker init', async () => {
  for (const [deviceMemory, expectedLimit] of [[2, 1], [4, 1], [8, 2]]) {
    const fakeWorker = createFakeWorker();
    const controller = createTinyAsrController({
      cachesImpl: createFakeCache(),
      createWorker: () => fakeWorker,
      AudioContextCtor: FakeAudioContext,
      validateWasm: () => true,
      gunzip: async (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      storage: makeMemoryStorage(),
      deviceMemory,
      getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
      fetchImpl: async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }),
    });
    await controller.start({ lang: 'ru' });
    assert.equal(fakeWorker.sent.find((m) => m.type === 'init')?.maxLoadedModels, expectedLimit);
    controller.cancel();
  }
});

test('idle worker is terminated automatically after timeout and on releaseMemory, and MonosAndroid UA is not treated as restricted WebView', async () => {
  assert.equal(isInAppWebView('Mozilla/5.0 (Linux; Android 15; Pixel 9; wv) AppleWebKit/537.36 Chrome/131.0 Mobile MonosAndroid/1.30.0'), false);
  let terminated = 0;
  const controller = createTinyAsrController({
    cachesImpl: createFakeCache(),
    createWorker: () => {
      const w = createFakeWorker();
      w.terminate = () => { terminated += 1; };
      return w;
    },
    AudioContextCtor: FakeAudioContext,
    validateWasm: () => true,
    gunzip: async (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    storage: makeMemoryStorage(),
    idleWorkerReleaseMs: 25,
    getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
    fetchImpl: async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }),
  });

  await controller.start({ lang: 'ru' });
  assert.equal(controller.releaseMemory(), false, 'active worker is never terminated mid-dictation');
  controller.cancel();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(terminated, 1, 'idle worker is terminated to reclaim WASM memory');
  assert.equal(controller.releaseMemory(), false);
});
