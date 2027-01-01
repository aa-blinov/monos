// Single-threaded SIMD128 / Relaxed-SIMD TinyASR v10 Web Worker.
// Runs entirely in the browser with no SharedArrayBuffer / COOP / COEP requirement.
const BEAM = 1;
const DEFAULT_MAX_LOADED_MODELS = 2;
let maxLoadedModels = DEFAULT_MAX_LOADED_MODELS;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

let ex = null;
let memory = null;
let vad = null;
let para = null;
let lidHandle = 0;
let lidLangs = [];
const models = new Map();
const modelOrder = [];
let activeModel = 0;
let activeModelFile = '';
let session = 0;

function mem() {
  return new Uint8Array(memory.buffer);
}

function readCString(ptr) {
  if (!ptr) return '';
  const bytes = mem();
  let end = ptr;
  while (bytes[end]) end += 1;
  return decoder.decode(bytes.subarray(ptr, end));
}

function allocBytes(bytes) {
  const len = bytes.length;
  const ptr = ex.tinyasr_alloc(len);
  mem().set(bytes, ptr);
  return [ptr, len];
}

function allocCString(text) {
  return allocBytes(encoder.encode(`${text || ''}\0`));
}

function freeBuf(pair) {
  if (pair && pair[0]) {
    ex.tinyasr_dealloc(pair[0], pair[1]);
  }
}

function touchModel(file) {
  const idx = modelOrder.indexOf(file);
  if (idx !== -1) modelOrder.splice(idx, 1);
  modelOrder.push(file);
}

function evictToLimit(limit, protectedFile) {
  const pinnedActive = session ? activeModelFile : '';
  while (models.size > limit) {
    const candidate = modelOrder.find((name) => name !== protectedFile && name !== pinnedActive);
    if (!candidate) break;
    const handle = models.get(candidate);
    models.delete(candidate);
    const idx = modelOrder.indexOf(candidate);
    if (idx !== -1) modelOrder.splice(idx, 1);
    if (candidate === activeModelFile) {
      activeModel = 0;
      activeModelFile = '';
    }
    if (handle) {
      ex.tinyasr_free(handle);
    }
    self.postMessage({ type: 'evicted', file: candidate });
  }
}

function evictOverflowModels(protectedFile) {
  evictToLimit(maxLoadedModels, protectedFile);
}

function withPcm(samples, fn) {
  const byteLen = samples.length * 4;
  const ptr = ex.tinyasr_alloc(byteLen);
  try {
    new Float32Array(memory.buffer, ptr, samples.length).set(samples);
    return fn(ptr);
  } finally {
    ex.tinyasr_dealloc(ptr, byteLen);
  }
}

function normalizeContext(context, fallbackTitle) {
  if (context && typeof context === 'object') {
    return {
      title: String(context.title || fallbackTitle || '').trim(),
      description: String(context.description || '').trim(),
      caption: String(context.caption || '').trim(),
    };
  }
  return {
    title: String(fallbackTitle || '').trim(),
    description: '',
    caption: '',
  };
}

function applyContext(target, context, fallbackTitle, setter) {
  if (!target) return;
  const ctx = normalizeContext(context, fallbackTitle);
  if (!ctx.title && !ctx.description && !ctx.caption) return;
  const t = allocCString(ctx.title);
  const d = allocCString(ctx.description);
  const c = allocCString(ctx.caption);
  try {
    setter(target, t[0], d[0], c[0], 1.5);
  } finally {
    freeBuf(t);
    freeBuf(d);
    freeBuf(c);
  }
}

function loadModel(file, buf) {
  if (models.has(file)) {
    touchModel(file);
    return;
  }
  if (!session && models.size >= maxLoadedModels) {
    evictToLimit(Math.max(0, maxLoadedModels - 1), file);
  }
  const asr = allocBytes(new Uint8Array(buf));
  const vadBuf = allocBytes(vad);
  const errPtr = ex.tinyasr_alloc(256);
  let handle = 0;
  try {
    mem()[errPtr] = 0;
    handle = ex.tinyasr_load(asr[0], asr[1], vadBuf[0], vadBuf[1], errPtr, 256);
    if (!handle) {
      throw new Error(readCString(errPtr) || `Could not load ${file}`);
    }
  } finally {
    freeBuf(asr);
    freeBuf(vadBuf);
    ex.tinyasr_dealloc(errPtr, 256);
  }
  if (para && para.length > 0) {
    const paraBuf = allocBytes(para);
    const paraErr = ex.tinyasr_alloc(256);
    try {
      mem()[paraErr] = 0;
      ex.tinyasr_set_para(handle, paraBuf[0], paraBuf[1], paraErr, 256);
    } finally {
      freeBuf(paraBuf);
      ex.tinyasr_dealloc(paraErr, 256);
    }
  }
  models.set(file, handle);
  touchModel(file);
  evictOverflowModels(file);
}

function createWithLang(make, lang) {
  const langBuf = allocCString(lang);
  const errPtr = ex.tinyasr_alloc(512);
  try {
    mem()[errPtr] = 0;
    const ptr = make(langBuf[0], errPtr, 512);
    if (!ptr) {
      throw new Error(readCString(errPtr) || 'Could not start recognition');
    }
    return ptr;
  } finally {
    freeBuf(langBuf);
    ex.tinyasr_dealloc(errPtr, 512);
  }
}

function startSession(lang, context, contextTitle) {
  session = createWithLang(
    (langPtr, errPtr, errLen) => ex.tinyasr_session_new(activeModel, langPtr, ex.tinyasr_clock(), BEAM, 0, errPtr, errLen),
    lang,
  );
  applyContext(session, context, contextTitle, (s, t, d, c, sc) => ex.tinyasr_session_set_context(s, t, d, c, sc));
}

function finishSession({ segmentEnd = false } = {}) {
  if (!session) return;
  const raw = readCString(ex.tinyasr_session_finish(session));
  const ev = raw ? JSON.parse(raw) : [];
  ex.tinyasr_session_free(session);
  session = 0;
  self.postMessage({ type: 'events', ev, segmentEnd });
}

function dropSession() {
  if (!session) return;
  ex.tinyasr_session_free(session);
  session = 0;
}

self.onmessage = (event) => {
  const msg = event.data || {};
  try {
    if (msg.type === 'init') {
      if (Number.isInteger(msg.maxLoadedModels) && msg.maxLoadedModels >= 1) {
        maxLoadedModels = msg.maxLoadedModels;
      }
      const mod = new WebAssembly.Module(msg.wasm);
      const instance = new WebAssembly.Instance(mod, {
        env: { now: () => performance.now() / 1000 },
      });
      ex = instance.exports;
      memory = ex.memory;
      vad = new Uint8Array(msg.vad);
      para = msg.para ? new Uint8Array(msg.para) : null;
      self.postMessage({ type: 'ready' });
      return;
    }
    if (msg.type === 'loadModel') {
      const t0 = performance.now();
      loadModel(msg.file, msg.buf);
      self.postMessage({ type: 'loaded', file: msg.file, ms: Math.round(performance.now() - t0) });
      return;
    }
    if (msg.type === 'initLid') {
      if (lidHandle) {
        self.postMessage({ type: 'lidReady', langs: lidLangs });
        return;
      }
      const bytes = new Uint8Array(msg.model);
      const ptr = ex.tinylid_alloc(bytes.length);
      try {
        mem().set(bytes, ptr);
        lidHandle = ex.tinylid_load(ptr, bytes.length);
      } finally {
        ex.tinylid_dealloc(ptr, bytes.length);
      }
      if (!lidHandle) {
        throw new Error('Could not load language detector');
      }
      if (vad && vad.length > 0 && typeof ex.tinylid_set_vad === 'function') {
        const vadPtr = ex.tinylid_alloc(vad.length);
        try {
          mem().set(vad, vadPtr);
          ex.tinylid_set_vad(lidHandle, vadPtr, vad.length);
        } finally {
          ex.tinylid_dealloc(vadPtr, vad.length);
        }
      }
      const count = ex.tinylid_num_languages(lidHandle);
      lidLangs = [];
      for (let i = 0; i < count; i += 1) {
        lidLangs.push(readCString(ex.tinylid_language(lidHandle, i)));
      }
      self.postMessage({ type: 'lidReady', langs: lidLangs });
      return;
    }
    if (msg.type === 'start') {
      finishSession();
      activeModel = models.get(msg.file) || 0;
      if (!activeModel) throw new Error(`Model not loaded: ${msg.file}`);
      activeModelFile = msg.file;
      touchModel(msg.file);
      evictOverflowModels(msg.file);
      startSession(msg.lang, msg.context, msg.contextTitle);
      self.postMessage({ type: 'started', lang: msg.lang, file: msg.file });
      return;
    }
    if (msg.type === 'switchSession') {
      finishSession({ segmentEnd: true });
      activeModel = models.get(msg.file) || 0;
      if (!activeModel) throw new Error(`Model not loaded: ${msg.file}`);
      activeModelFile = msg.file;
      touchModel(msg.file);
      evictOverflowModels(msg.file);
      startSession(msg.lang, msg.context, msg.contextTitle);
      self.postMessage({ type: 'switched', lang: msg.lang, file: msg.file });
      return;
    }
    if (msg.type === 'audio') {
      if (!session || !msg.pcm?.length) return;
      const raw = withPcm(msg.pcm, (ptr) => readCString(ex.tinyasr_session_push(session, ptr, msg.pcm.length)));
      if (raw) {
        self.postMessage({ type: 'events', ev: JSON.parse(raw) });
      }
      return;
    }
    if (msg.type === 'replay') {
      dropSession();
      activeModel = models.get(msg.file) || 0;
      if (!activeModel) throw new Error(`Model not loaded: ${msg.file}`);
      activeModelFile = msg.file;
      touchModel(msg.file);
      evictOverflowModels(msg.file);
      startSession(msg.lang, msg.context, msg.contextTitle);
      const collected = [];
      for (const chunk of msg.chunks || []) {
        if (!chunk?.length) continue;
        const raw = withPcm(chunk, (ptr) => readCString(ex.tinyasr_session_push(session, ptr, chunk.length)));
        if (raw) collected.push(...JSON.parse(raw));
      }
      self.postMessage({ type: 'events', reset: true, ev: collected });
      if (msg.finish) {
        finishSession();
        self.postMessage({ type: 'stopped' });
      }
      return;
    }
    if (msg.type === 'detectLang') {
      if (!lidHandle || !msg.pcm?.length) {
        self.postMessage({ type: 'lidProbs', id: msg.id, probs: null, speechSamples: 0 });
        return;
      }
      const n = lidLangs.length;
      const audioByteLen = msg.pcm.length * 4;
      const outByteLen = n * 4;
      const audioPtr = ex.tinylid_alloc(audioByteLen);
      const speechPtr = typeof ex.tinylid_speech === 'function' ? ex.tinylid_alloc(audioByteLen) : 0;
      const outPtr = ex.tinylid_alloc(outByteLen);
      let probs = null;
      let speechSamples = msg.pcm.length;
      try {
        new Float32Array(memory.buffer, audioPtr, msg.pcm.length).set(msg.pcm);
        let targetPtr = audioPtr;
        if (speechPtr) {
          const written = Number(ex.tinylid_speech(lidHandle, audioPtr, msg.pcm.length, speechPtr));
          if (written >= 0) {
            speechSamples = written;
            targetPtr = speechPtr;
          }
        }
        const minSamples = Number(msg.minSpeechSamples || 0);
        if (speechSamples > 0 && speechSamples >= minSamples) {
          const rc = ex.tinylid_predict(lidHandle, targetPtr, speechSamples, 16000, 0, outPtr);
          if (rc === 0) {
            if (msg.candidates && typeof ex.tinylid_restrict === 'function') {
              const candBytes = encoder.encode(`${msg.candidates}\0`);
              const candPtr = ex.tinylid_alloc(candBytes.length);
              try {
                mem().set(candBytes, candPtr);
                ex.tinylid_restrict(lidHandle, outPtr, candPtr, outPtr);
              } finally {
                ex.tinylid_dealloc(candPtr, candBytes.length);
              }
            }
            probs = new Float32Array(memory.buffer, outPtr, n).slice();
          }
        }
      } finally {
        ex.tinylid_dealloc(audioPtr, audioByteLen);
        if (speechPtr) ex.tinylid_dealloc(speechPtr, audioByteLen);
        ex.tinylid_dealloc(outPtr, outByteLen);
      }
      self.postMessage({ type: 'lidProbs', id: msg.id, probs, speechSamples });
      return;
    }
    if (msg.type === 'stop') {
      finishSession();
      self.postMessage({ type: 'stopped' });
      return;
    }
    if (msg.type === 'cancel') {
      dropSession();
      self.postMessage({ type: 'cancelled' });
      return;
    }
    if (msg.type === 'transcribeFile') {
      dropSession();
      const modelPtr = models.get(msg.file) || 0;
      if (!modelPtr) throw new Error(`Model not loaded: ${msg.file}`);
      const f = createWithLang(
        (langPtr, errPtr, errLen) => ex.tinyasr_file_new(modelPtr, langPtr, BEAM, errPtr, errLen),
        msg.lang,
      );
      const words = [];
      let detectedLang = msg.lang;
      try {
        applyContext(f, msg.context, msg.contextTitle, (h, t, d, c, sc) => ex.tinyasr_file_set_context(h, t, d, c, sc));
        const drain = () => {
          for (;;) {
            const ptr = ex.tinyasr_file_next(f);
            if (!ptr) break;
            words.push(...JSON.parse(readCString(ptr)));
          }
        };
        const pcm = msg.pcm || new Float32Array(0);
        for (let off = 0; off < pcm.length; off += 80000) {
          const chunk = pcm.subarray(off, Math.min(off + 80000, pcm.length));
          withPcm(chunk, (ptr) => ex.tinyasr_file_push(f, ptr, chunk.length));
          drain();
        }
        ex.tinyasr_file_finish(f);
        drain();
        detectedLang = readCString(ex.tinyasr_file_lang(f)) || msg.lang;
      } finally {
        ex.tinyasr_file_free(f);
      }
      self.postMessage({ type: 'fileDone', words, lang: detectedLang });
    }
  } catch (err) {
    self.postMessage({ type: 'error', text: String(err?.message || err) });
  }
};
