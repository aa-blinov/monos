import { writable } from 'svelte/store';
import {
  TINYASR_CORE_LANGS,
  TINYASR_LANG_OPTIONS,
  TINYASR_PACK_BYTES,
  allLidCandidates,
  isValidAsrLang,
  modelFileForLang,
  resolveLidLangToModelLang,
} from './tinyasr-languages.js';
import {
  TINYASR_CACHE_NAME,
  TINYASR_LANG_STORAGE_KEY,
  TINYASR_LAST_LANG_STORAGE_KEY,
  TINYASR_MODELS_BASE,
  TINYASR_MODEL_FILE,
  TINYASR_RECENT_LANGS_STORAGE_KEY,
  computeChunkRmsLevel,
  createTranscriptAccumulator,
  defaultAsrLang,
  pickDetectedLang,
  resampleLinear16k,
} from './tinyasr-transcript.js';

const LID_STEPS = [
  [1, 0.85],
  [2, 0.72],
  [4, 0.6],
];
const MAX_UTTERANCE_SAMPLES = 30 * 16000;
const MAX_RECENT_EXTRA_LANGS = 4;
const AUDIO_LEVEL_THROTTLE_MS = 80;
const AUDIO_LEVEL_DELTA = 0.06;

const INITIAL_STATE = Object.freeze({
  status: 'idle',
  lang: 'auto',
  detectedLang: '',
  downloadingLang: '',
  progress: 0,
  downloadedBytes: 0,
  totalBytes: 0,
  audioLevel: 0,
  micSilent: false,
  recentLangs: [],
  committedText: '',
  partialText: '',
  fullText: '',
  errorCode: '',
});

export function isInAppWebView(userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '') {
  const ua = String(userAgent || '');
  if (/\bMonosAndroid\b/i.test(ua)) return false;
  return /;\s*wv\)|\b(?:FBAN|FBAV|Instagram|Telegram|VKAndroidApp|MicroMessenger|Line\/|LinkedInApp|Twitter)\b/i.test(ua);
}

export function isTinyAsrSupported() {
  return (
    typeof window !== 'undefined'
    && typeof WebAssembly === 'object'
    && typeof Worker === 'function'
    && typeof DecompressionStream === 'function'
    && typeof navigator !== 'undefined'
    && Boolean(navigator.mediaDevices?.getUserMedia)
    && Boolean(window.AudioContext || window.webkitAudioContext)
  );
}

async function defaultGunzip(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (view.length < 2 || view[0] !== 0x1f || view[1] !== 0x8b) {
    return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
  }
  if (typeof DecompressionStream !== 'function') {
    throw new Error('DecompressionStream unavailable');
  }
  const stream = new Blob([view]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

function defaultCreateWorker() {
  return new Worker(new URL('../workers/tinyasr.worker.js', import.meta.url), { type: 'module' });
}

function readStoredString(storage, key) {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeStoredString(storage, key, val) {
  try {
    storage?.setItem(key, val);
  } catch {
    // ignore storage failures
  }
}

function readStoredLang(storage, fallback) {
  const val = readStoredString(storage, TINYASR_LANG_STORAGE_KEY);
  return val && TINYASR_LANG_OPTIONS.includes(val) ? val : fallback;
}

function readStoredLastLang(storage, fallback) {
  const val = readStoredString(storage, TINYASR_LAST_LANG_STORAGE_KEY);
  return val && val !== 'auto' && isValidAsrLang(val) ? val : fallback;
}

function readStoredRecentLangs(storage) {
  const raw = readStoredString(storage, TINYASR_RECENT_LANGS_STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((code) => typeof code === 'string' && code !== 'auto' && !TINYASR_CORE_LANGS.includes(code) && isValidAsrLang(code))
      .slice(0, MAX_RECENT_EXTRA_LANGS);
  } catch {
    return [];
  }
}

function normalizeMicErrorCode(err, { userAgent = '', online = true } = {}) {
  const errName = String(err?.name || '');
  const message = String(err?.message || '');
  if (message === 'DecompressionStream unavailable') return 'unsupported';
  if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError' || errName === 'SecurityError') {
    if (isInAppWebView(userAgent)) return 'webview_mic';
    if (errName === 'SecurityError') return 'unsupported';
    return 'mic_denied';
  }
  if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') return 'mic_missing';
  if (errName === 'NotReadableError' || errName === 'TrackStartError') return 'mic_busy';
  if (message === 'model_offline' || (!online && (message.startsWith('model_http_') || errName === 'TypeError'))) {
    return 'offline';
  }
  if (message.startsWith('model_http_') || errName === 'TypeError') return 'model_load';
  return 'generic';
}

function normalizeContextInput(context, contextTitle) {
  if (context && typeof context === 'object') {
    return {
      title: String(context.title || contextTitle || '').trim(),
      description: String(context.description || '').trim(),
      caption: String(context.caption || '').trim(),
    };
  }
  return {
    title: String(contextTitle || '').trim(),
    description: '',
    caption: '',
  };
}

export function createTinyAsrController({
  fetchImpl = (...args) => globalThis.fetch(...args),
  cachesImpl = typeof caches !== 'undefined' ? caches : null,
  createWorker = defaultCreateWorker,
  getUserMedia = (constraints) => navigator.mediaDevices.getUserMedia(constraints),
  AudioContextCtor = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null,
  validateWasm = (bytes) => typeof WebAssembly !== 'undefined' && WebAssembly.validate(bytes),
  gunzip = defaultGunzip,
  storage = typeof localStorage !== 'undefined' ? localStorage : null,
  uiLocale = () => 'ru',
  wakeLock = typeof navigator !== 'undefined' ? navigator.wakeLock : null,
  doc = typeof document !== 'undefined' ? document : null,
  deviceMemory = typeof navigator !== 'undefined' ? Number(navigator.deviceMemory || 0) : 0,
  maxLoadedModels = null,
  userAgent = typeof navigator !== 'undefined' ? String(navigator.userAgent || '') : '',
  isOnline = () => (typeof navigator === 'undefined' || navigator.onLine !== false),
  workletUrl = '/asr-worklet.js',
  modelsBase = TINYASR_MODELS_BASE,
  stopTimeoutMs = 12000,
  idleWorkerReleaseMs = 120_000,
} = {}) {
  const resolvedMaxLoadedModels = Number.isInteger(maxLoadedModels) && maxLoadedModels >= 1
    ? maxLoadedModels
    : (deviceMemory > 0 && deviceMemory <= 4 ? 1 : 2);
  const errorCodeFor = (err) => normalizeMicErrorCode(err, { userAgent, online: isOnline() });
  const initialLang = readStoredLang(storage, 'auto');
  const initialRecentLangs = readStoredRecentLangs(storage);
  let state = { ...INITIAL_STATE, lang: initialLang, recentLangs: initialRecentLangs };
  const store = writable(state);

  function setState(patch) {
    state = { ...state, ...patch };
    store.set(state);
  }

  function rememberLang(code) {
    if (!code || code === 'auto' || !isValidAsrLang(code)) return;
    writeStoredString(storage, TINYASR_LAST_LANG_STORAGE_KEY, code);
    if (!TINYASR_CORE_LANGS.includes(code)) {
      const next = [code, ...state.recentLangs.filter((c) => c !== code)].slice(0, MAX_RECENT_EXTRA_LANGS);
      writeStoredString(storage, TINYASR_RECENT_LANGS_STORAGE_KEY, JSON.stringify(next));
      setState({ recentLangs: next });
    }
  }

  let worker = null;
  let idleReleaseTimer = null;
  let engineReady = false;
  let lidReady = false;
  let lidLangs = [];
  const loadedModels = new Set();
  let lidSeq = 0;
  const lidWaiters = new Map();
  let readyWaiter = null;
  let loadedWaiter = null;
  let lidReadyWaiter = null;
  let stoppedWaiter = null;
  let switchedWaiter = null;

  let activeAbort = null;
  let activeStream = null;
  let activeCtx = null;
  let prewarmedCtx = null;
  let activeNode = null;
  let activeSink = null;
  let activeSource = null;
  let wakeLockSentinel = null;
  let wakeLockRequesting = false;
  let visibilityHandler = null;
  let activeOnChange = null;
  let activeOnFinal = null;
  let activeOnCancel = null;
  let activeContext = { title: '', description: '', caption: '' };
  let activeLang = '';
  let activeModelFile = TINYASR_MODEL_FILE;
  let utteranceChunks = [];
  let utteranceSamples = 0;
  let runToken = 0;
  let lidStep = 0;
  let lidBusy = false;
  let lidConfirmed = false;
  let fallbackTried = false;
  let heardSamples = 0;
  let peakAmp = 0;
  let lastLevelAt = 0;
  let lastLevelValue = 0;
  let switchingModel = false;
  const acc = createTranscriptAccumulator();

  function clearUtteranceBuffer() {
    utteranceChunks = [];
    utteranceSamples = 0;
  }

  function pushUtteranceChunk(chunk) {
    const copy = chunk.slice();
    utteranceChunks.push(copy);
    utteranceSamples += copy.length;
    while (utteranceSamples > MAX_UTTERANCE_SAMPLES && utteranceChunks.length > 1) {
      const dropped = utteranceChunks.shift();
      utteranceSamples -= dropped.length;
    }
  }

  function attachWorker(w) {
    w.onmessage = (event) => {
      const msg = event.data || {};
      if (msg.type === 'ready') {
        engineReady = true;
        readyWaiter?.resolve();
        readyWaiter = null;
      } else if (msg.type === 'loaded') {
        if (msg.file) loadedModels.add(msg.file);
        loadedWaiter?.resolve();
        loadedWaiter = null;
      } else if (msg.type === 'evicted') {
        if (msg.file) loadedModels.delete(msg.file);
      } else if (msg.type === 'lidReady') {
        lidReady = true;
        lidLangs = Array.isArray(msg.langs) ? msg.langs : [];
        lidReadyWaiter?.resolve();
        lidReadyWaiter = null;
      } else if (msg.type === 'lidProbs') {
        const waiter = lidWaiters.get(msg.id);
        if (waiter) {
          lidWaiters.delete(msg.id);
          waiter({ probs: msg.probs || null, speechSamples: msg.speechSamples });
        }
      } else if (msg.type === 'switched') {
        switchedWaiter?.resolve();
        switchedWaiter = null;
      } else if (msg.type === 'events') {
        const snap = acc.applyEvents(msg.ev, { reset: Boolean(msg.reset) });
        if (msg.segmentEnd) {
          acc.freezeSegment({ includePartial: false });
        }
        const hadCommit = Array.isArray(msg.ev) && msg.ev.some((ev) => ev?.type === 'commit');
        if (hadCommit && state.lang === 'auto' && state.status === 'listening' && !msg.reset && !msg.segmentEnd) {
          // Prepare LID for the next utterance so speaking a different language after a pause re-detects cleanly.
          clearUtteranceBuffer();
          lidStep = 0;
          lidConfirmed = false;
        }
        if (state.status === 'listening' || state.status === 'finalizing' || state.status === 'downloading' || state.status === 'loading') {
          setState(snap);
          activeOnChange?.(snap);
        }
      } else if (msg.type === 'stopped') {
        stoppedWaiter?.resolve();
        stoppedWaiter = null;
      } else if (msg.type === 'error') {
        const err = new Error(msg.text || 'worker_error');
        if (readyWaiter) { readyWaiter.reject(err); readyWaiter = null; }
        if (loadedWaiter) { loadedWaiter.reject(err); loadedWaiter = null; }
        if (lidReadyWaiter) { lidReadyWaiter.reject(err); lidReadyWaiter = null; }
        if (switchedWaiter) { switchedWaiter.resolve(); switchedWaiter = null; }
        if (stoppedWaiter) { stoppedWaiter.resolve(); stoppedWaiter = null; }
        if (state.status !== 'idle') {
          detachVisibilityListener();
          releaseWakeLock();
          void releaseMic();
          setState({ status: 'error', errorCode: 'generic', downloadingLang: '', audioLevel: 0 });
        }
      }
    };
    w.onerror = () => {
      const err = new Error('worker_crash');
      if (readyWaiter) { readyWaiter.reject(err); readyWaiter = null; }
      if (loadedWaiter) { loadedWaiter.reject(err); loadedWaiter = null; }
      if (lidReadyWaiter) { lidReadyWaiter.reject(err); lidReadyWaiter = null; }
      if (switchedWaiter) { switchedWaiter.resolve(); switchedWaiter = null; }
      if (stoppedWaiter) { stoppedWaiter.resolve(); stoppedWaiter = null; }
      if (state.status !== 'idle') {
        detachVisibilityListener();
        releaseWakeLock();
        void releaseMic();
        setState({ status: 'error', errorCode: 'model_load', downloadingLang: '', audioLevel: 0 });
      }
    };
  }

  function clearIdleReleaseTimer() {
    if (idleReleaseTimer) {
      clearTimeout(idleReleaseTimer);
      idleReleaseTimer = null;
    }
  }

  function releaseMemory() {
    clearIdleReleaseTimer();
    if (!worker || state.status !== 'idle') return false;
    const stale = worker;
    worker = null;
    engineReady = false;
    lidReady = false;
    lidLangs = [];
    loadedModels.clear();
    lidWaiters.clear();
    readyWaiter = null;
    loadedWaiter = null;
    lidReadyWaiter = null;
    stoppedWaiter = null;
    switchedWaiter = null;
    try { stale.terminate?.(); } catch { /* ignore */ }
    return true;
  }

  function scheduleIdleRelease() {
    clearIdleReleaseTimer();
    if (!worker || !(idleWorkerReleaseMs > 0)) return;
    idleReleaseTimer = setTimeout(() => {
      idleReleaseTimer = null;
      releaseMemory();
    }, idleWorkerReleaseMs);
    idleReleaseTimer?.unref?.();
  }

  function ensureWorker() {
    clearIdleReleaseTimer();
    if (!worker) {
      worker = createWorker();
      attachWorker(worker);
    }
    return worker;
  }

  function waitForSlot(assign) {
    return new Promise((resolve, reject) => {
      assign({ resolve, reject });
    });
  }

  async function openCache() {
    if (!cachesImpl?.open) return null;
    try {
      return await cachesImpl.open(TINYASR_CACHE_NAME);
    } catch {
      return null;
    }
  }

  async function readCachedArtifact(cache, url) {
    if (!cache) return null;
    try {
      const hit = await cache.match(url);
      if (!hit?.ok) return null;
      return new Uint8Array(await hit.arrayBuffer());
    } catch {
      return null;
    }
  }

  async function fetchArtifact(name, cache, signal, onBytes, { bypassCache = false } = {}) {
    const url = `${modelsBase}/${name}`;
    if (!bypassCache) {
      const cached = await readCachedArtifact(cache, url);
      if (cached) {
        onBytes?.(cached.byteLength);
        return { bytes: cached, fromCache: true };
      }
    }
    if (!isOnline()) {
      throw new Error('model_offline');
    }
    const res = await fetchImpl(url, { credentials: 'same-origin', signal });
    if (!res?.ok) {
      throw new Error(`model_http_${res?.status ?? 0}`);
    }
    let bytes;
    if (res.body?.getReader) {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (signal?.aborted) {
          await reader.cancel().catch(() => {});
          throw new DOMException('Aborted', 'AbortError');
        }
        chunks.push(value);
        total += value.byteLength;
        onBytes?.(value.byteLength);
      }
      bytes = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        bytes.set(c, offset);
        offset += c.byteLength;
      }
    } else {
      bytes = new Uint8Array(await res.arrayBuffer());
      onBytes?.(bytes.byteLength);
    }
    const expectedLen = Number(res.headers?.get?.('content-length') || 0);
    if (Number.isFinite(expectedLen) && expectedLen > 0 && bytes.byteLength !== expectedLen) {
      throw new Error('model_http_incomplete');
    }
    if (cache && !signal?.aborted) {
      try {
        await cache.put(url, new Response(bytes, {
          status: 200,
          headers: { 'Content-Type': name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream' },
        }));
      } catch {
        // quota or private mode: still proceed with in-memory bytes
      }
    }
    return { bytes, fromCache: false };
  }

  async function fetchAndGunzip(name, cache, signal, onBytes) {
    const artifact = await fetchArtifact(name, cache, signal, onBytes);
    try {
      return await gunzip(artifact.bytes);
    } catch (err) {
      if (!artifact.fromCache || signal?.aborted || err?.message === 'DecompressionStream unavailable') {
        throw err;
      }
      try { await cache?.delete?.(`${modelsBase}/${name}`); } catch { /* ignore */ }
      onBytes?.(-artifact.bytes.byteLength);
      const fresh = await fetchArtifact(name, cache, signal, onBytes, { bypassCache: true });
      return gunzip(fresh.bytes);
    }
  }

  async function ensureEngineReady({ targetFile = TINYASR_MODEL_FILE, langLabel = '', wantLid = false, signal } = {}) {
    if (engineReady && loadedModels.has(targetFile) && (!wantLid || lidReady)) return;
    const cache = await openCache();
    const plannedFiles = [];
    if (!engineReady) {
      plannedFiles.push('tinyasr-relaxed.wasm', 'silero_vad.onnx.gz', 'tinypar.tpar.gz');
    }
    if (!loadedModels.has(targetFile)) {
      plannedFiles.push(targetFile);
    }
    if (wantLid && !lidReady) {
      plannedFiles.push('tinylid.bin.gz');
    }
    const totalBytes = plannedFiles.reduce((sum, f) => sum + (TINYASR_PACK_BYTES[f] || 0), 0);
    let downloadedBytes = 0;
    const reportBytes = (delta) => {
      downloadedBytes = Math.max(0, downloadedBytes + delta);
      const clampedTotal = Math.max(totalBytes, downloadedBytes, 1);
      setState({
        downloadedBytes,
        totalBytes: clampedTotal,
        progress: Math.min(100, Math.round((downloadedBytes / clampedTotal) * 100)),
      });
    };

    if (plannedFiles.length > 0) {
      setState({ status: 'downloading', downloadingLang: langLabel, progress: 0, downloadedBytes: 0, totalBytes });
    }

    let wasmBytes = null;
    let vadBuf = null;
    let paraBuf = null;
    let modelBuf = null;
    let lidBuf = null;

    if (!engineReady) {
      const relaxed = await fetchArtifact('tinyasr-relaxed.wasm', cache, signal, reportBytes);
      let chosen = relaxed.bytes;
      let isValid = false;
      try { isValid = Boolean(validateWasm(chosen)); } catch { isValid = false; }
      if (!isValid) {
        chosen = (await fetchArtifact('tinyasr.wasm', cache, signal, reportBytes)).bytes;
      }
      wasmBytes = chosen.buffer.slice(chosen.byteOffset, chosen.byteOffset + chosen.byteLength);
      vadBuf = await fetchAndGunzip('silero_vad.onnx.gz', cache, signal, reportBytes);
      try {
        paraBuf = await fetchAndGunzip('tinypar.tpar.gz', cache, signal, reportBytes);
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        paraBuf = null;
      }
    }

    if (!loadedModels.has(targetFile)) {
      modelBuf = await fetchAndGunzip(targetFile, cache, signal, reportBytes);
    }

    if (wantLid && !lidReady) {
      lidBuf = await fetchAndGunzip('tinylid.bin.gz', cache, signal, reportBytes);
    }

    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    setState({ status: 'loading', downloadingLang: langLabel, progress: 100 });
    const w = ensureWorker();

    if (!engineReady) {
      const readyPromise = waitForSlot((slot) => { readyWaiter = slot; });
      const transfers = [wasmBytes, vadBuf];
      if (paraBuf) transfers.push(paraBuf);
      w.postMessage({ type: 'init', wasm: wasmBytes, vad: vadBuf, para: paraBuf, maxLoadedModels: resolvedMaxLoadedModels }, transfers);
      await readyPromise;
    }

    if (!loadedModels.has(targetFile) && modelBuf) {
      const loadedPromise = waitForSlot((slot) => { loadedWaiter = slot; });
      w.postMessage({ type: 'loadModel', file: targetFile, buf: modelBuf }, [modelBuf]);
      await loadedPromise;
      loadedModels.add(targetFile);
    }

    if (wantLid && !lidReady && lidBuf) {
      const lidPromise = waitForSlot((slot) => { lidReadyWaiter = slot; });
      w.postMessage({ type: 'initLid', model: lidBuf }, [lidBuf]);
      await lidPromise;
    }
    setState({ downloadingLang: '' });
  }

  function dropPrewarmedCtx() {
    if (!prewarmedCtx) return;
    const stale = prewarmedCtx;
    prewarmedCtx = null;
    try { stale.close?.().catch?.(() => {}); } catch { /* ignore */ }
  }

  async function acquireWakeLock(token) {
    if (!wakeLock?.request || wakeLockSentinel || wakeLockRequesting) return;
    wakeLockRequesting = true;
    try {
      const sentinel = await wakeLock.request('screen');
      if (!sentinel) return;
      if (token !== runToken || state.status === 'idle' || state.status === 'error') {
        try { void sentinel.release?.()?.catch?.(() => {}); } catch { /* ignore */ }
        return;
      }
      wakeLockSentinel = sentinel;
      const onRelease = () => {
        if (wakeLockSentinel === sentinel) wakeLockSentinel = null;
      };
      if (typeof sentinel.addEventListener === 'function') {
        sentinel.addEventListener('release', onRelease);
      } else {
        sentinel.onrelease = onRelease;
      }
    } catch {
      // Wake Lock is best-effort and may be denied in battery-saver or unsupported browsers.
    } finally {
      wakeLockRequesting = false;
    }
  }

  function releaseWakeLock() {
    const sentinel = wakeLockSentinel;
    wakeLockSentinel = null;
    if (!sentinel) return;
    try {
      void sentinel.release?.()?.catch?.(() => {});
    } catch {
      // ignore release errors
    }
  }

  function detachVisibilityListener() {
    if (visibilityHandler && doc?.removeEventListener) {
      try { doc.removeEventListener('visibilitychange', visibilityHandler); } catch { /* ignore */ }
    }
    visibilityHandler = null;
  }

  function attachVisibilityListener(token) {
    detachVisibilityListener();
    if (!doc?.addEventListener) return;
    visibilityHandler = () => {
      if (doc.visibilityState !== 'visible' || token !== runToken) return;
      if (state.status !== 'listening' && state.status !== 'loading' && state.status !== 'downloading') return;
      void acquireWakeLock(token);
      if (activeCtx && (activeCtx.state === 'suspended' || activeCtx.state === 'interrupted')) {
        void activeCtx.resume?.().catch?.(() => {});
      }
    };
    doc.addEventListener('visibilitychange', visibilityHandler);
  }

  async function releaseMic() {
    if (activeNode) {
      try { activeNode.port && (activeNode.port.onmessage = null); } catch { /* ignore */ }
      try { activeNode.onaudioprocess = null; } catch { /* ignore */ }
      try { activeNode.disconnect(); } catch { /* ignore */ }
      activeNode = null;
    }
    if (activeSink) {
      try { activeSink.disconnect(); } catch { /* ignore */ }
      activeSink = null;
    }
    if (activeSource) {
      try { activeSource.disconnect(); } catch { /* ignore */ }
      activeSource = null;
    }
    if (activeStream) {
      activeStream.getTracks().forEach((t) => {
        try { t.onended = null; } catch { /* ignore */ }
        try { t.stop(); } catch { /* ignore */ }
      });
      activeStream = null;
    }
    if (activeCtx) {
      try { activeCtx.onstatechange = null; } catch { /* ignore */ }
      try { await activeCtx.close(); } catch { /* ignore */ }
      activeCtx = null;
    }
  }

  function concatChunks(chunks) {
    const len = chunks.reduce((sum, c) => sum + c.length, 0);
    const out = new Float32Array(len);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  }

  function detectLanguage(pcm, { minSpeechSamples = 0, candidates = '' } = {}) {
    if (!lidReady || !worker || !pcm.length) return Promise.resolve({ probs: null, speechSamples: 0 });
    const id = ++lidSeq;
    return new Promise((resolve) => {
      lidWaiters.set(id, (res) => resolve(res || { probs: null, speechSamples: 0 }));
      const copy = pcm.slice();
      worker.postMessage(
        { type: 'detectLang', id, pcm: copy, minSpeechSamples, candidates },
        [copy.buffer],
      );
    });
  }

  async function applyModelSwitch({ nextLang, preserveCommitted, replayUtterance, token, finish = false }) {
    const targetFile = modelFileForLang(nextLang);
    const wasListening = state.status === 'listening';
    const needLoad = !loadedModels.has(targetFile);
    switchingModel = true;
    try {
      if (needLoad) {
        await ensureEngineReady({
          targetFile,
          langLabel: nextLang,
          wantLid: state.lang === 'auto',
          signal: activeAbort?.signal,
        });
        if (token !== runToken) return;
      }
      activeModelFile = targetFile;
      activeLang = nextLang;
      if (preserveCommitted) {
        acc.freezeSegment({ includePartial: false });
        const switchedPromise = waitForSlot((slot) => { switchedWaiter = slot; });
        const timer = setTimeout(() => { switchedWaiter?.resolve(); switchedWaiter = null; }, stopTimeoutMs);
        worker?.postMessage({
          type: 'switchSession',
          file: targetFile,
          lang: nextLang,
          context: activeContext,
          contextTitle: activeContext.title,
        });
        await switchedPromise;
        clearTimeout(timer);
        clearUtteranceBuffer();
        if (token !== runToken) return;
        if (finish) {
          await stop();
        } else if (wasListening || needLoad) {
          setState({ status: 'listening', downloadingLang: '', detectedLang: state.lang === 'auto' ? nextLang : '' });
        }
        return;
      }
      if (replayUtterance) {
        const snapshotChunks = utteranceChunks.map((c) => c.slice());
        worker?.postMessage({
          type: 'replay',
          file: targetFile,
          lang: nextLang,
          context: activeContext,
          contextTitle: activeContext.title,
          chunks: snapshotChunks,
          finish,
        });
        if (!finish && (wasListening || needLoad) && token === runToken) {
          setState({ status: 'listening', downloadingLang: '', detectedLang: state.lang === 'auto' ? nextLang : '' });
        }
      }
    } catch (err) {
      if (err?.name === 'AbortError' || token !== runToken) return;
      detachVisibilityListener();
      releaseWakeLock();
      setState({ status: 'error', errorCode: errorCodeFor(err), downloadingLang: '', audioLevel: 0 });
    } finally {
      switchingModel = false;
    }
  }

  async function maybeAutoDetect(token) {
    if (state.lang !== 'auto' || !lidReady || lidBusy || switchingModel || lidStep >= LID_STEPS.length) return;
    const [sec, minProb] = LID_STEPS[lidStep];
    if (utteranceSamples < sec * 16000) return;
    const pcm = concatChunks(utteranceChunks);
    lidBusy = true;
    try {
      const candidates = allLidCandidates().join(',');
      const res = await detectLanguage(pcm, { minSpeechSamples: sec * 16000, candidates });
      if (token !== runToken || state.status !== 'listening' || state.lang !== 'auto') return;
      if (!res?.probs) return;
      lidStep += 1;
      const verdict = pickDetectedLang(res.probs, lidLangs, { minProb, allowed: null });
      if (!verdict || !verdict.sure) return;
      const resolvedLang = resolveLidLangToModelLang(verdict.lang);
      if (!resolvedLang) return;
      if (resolvedLang === activeLang) {
        lidConfirmed = true;
        rememberLang(resolvedLang);
        setState({ detectedLang: resolvedLang });
        return;
      }
      const hasCommitted = Boolean(acc.snapshot().activeCommittedText);
      const minSwitchProb = hasCommitted ? 0.88 : (lidConfirmed ? 0.8 : minProb);
      if (verdict.p < minSwitchProb) return;
      lidConfirmed = true;
      rememberLang(resolvedLang);
      setState({ detectedLang: resolvedLang });
      if (hasCommitted) {
        acc.freezeSegment({ includePartial: false });
      }
      await applyModelSwitch({
        nextLang: resolvedLang,
        preserveCommitted: false,
        replayUtterance: true,
        token,
      });
    } finally {
      lidBusy = false;
    }
  }

  function updateAudioMeter(chunk) {
    const level = computeChunkRmsLevel(chunk);
    const now = Date.now();
    if (now - lastLevelAt >= AUDIO_LEVEL_THROTTLE_MS || Math.abs(level - lastLevelValue) >= AUDIO_LEVEL_DELTA) {
      lastLevelAt = now;
      lastLevelValue = level;
      setState({ audioLevel: level });
    }
  }

  function onAudioChunk(chunk, token) {
    const active = state.status === 'listening' || switchingModel || state.status === 'downloading' || state.status === 'loading';
    if (token !== runToken || !active || !chunk?.length) return;
    let chunkPeak = 0;
    for (let i = 0; i < chunk.length; i += 1) {
      const a = Math.abs(chunk[i]);
      if (a > chunkPeak) chunkPeak = a;
    }
    if (chunkPeak > peakAmp) peakAmp = chunkPeak;
    if (chunkPeak >= 0.003 && state.micSilent) {
      setState({ micSilent: false });
    }
    heardSamples += chunk.length;
    if (heardSamples >= 2 * 16000 && peakAmp < 0.001 && state.status === 'listening') {
      if (!fallbackTried) {
        fallbackTried = true;
        heardSamples = 0;
        void openMic(false, token).catch(() => {});
      } else if (!state.micSilent) {
        setState({ micSilent: true });
      }
    }
    if (state.status === 'listening') {
      updateAudioMeter(chunk);
    }
    pushUtteranceChunk(chunk);
    if (!switchingModel && state.status === 'listening') {
      const transfer = chunk.slice();
      worker?.postMessage({ type: 'audio', pcm: transfer }, [transfer.buffer]);
      if (state.lang === 'auto') {
        void maybeAutoDetect(token);
      }
    }
  }

  async function openMic(raw, token) {
    await releaseMic();
    let stream;
    try {
      stream = await getUserMedia({
        audio: raw
          ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
          : true,
      });
    } catch (err) {
      if (raw && (err?.name === 'OverconstrainedError' || err?.name === 'TypeError')) {
        fallbackTried = true;
        stream = await getUserMedia({ audio: true });
      } else {
        throw err;
      }
    }
    if (token !== runToken) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    stream.getTracks().forEach((track) => {
      try {
        track.onended = () => {
          if (token === runToken && state.status === 'listening') {
            void stop();
          }
        };
      } catch {
        // ignore fake stream tracks
      }
    });
    const ctx = (raw && prewarmedCtx) ? prewarmedCtx : new AudioContextCtor();
    if (ctx === prewarmedCtx) prewarmedCtx = null;
    ctx.onstatechange = () => {
      if (token === runToken && state.status === 'listening' && (ctx.state === 'suspended' || ctx.state === 'interrupted')) {
        void ctx.resume?.().catch(() => {});
      }
    };
    activeStream = stream;
    activeCtx = ctx;
    const source = ctx.createMediaStreamSource(stream);
    activeSource = source;
    let sink = null;
    if (typeof ctx.createGain === 'function' && ctx.destination) {
      sink = ctx.createGain();
      if (sink.gain) sink.gain.value = 0;
      sink.connect(ctx.destination);
      activeSink = sink;
    }
    if (ctx.audioWorklet?.addModule && typeof AudioWorkletNode === 'function') {
      try {
        await ctx.audioWorklet.addModule(workletUrl);
        if (token !== runToken) return;
        const node = new AudioWorkletNode(ctx, 'monos-asr-resampler');
        node.port.onmessage = (ev) => onAudioChunk(ev.data, token);
        source.connect(node);
        if (sink) node.connect(sink);
        activeNode = node;
      } catch {
        attachScriptProcessor(ctx, source, token, sink);
      }
    } else {
      attachScriptProcessor(ctx, source, token, sink);
    }
    if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
      await ctx.resume();
    }
  }

  function attachScriptProcessor(ctx, source, token, sink = null) {
    const processor = ctx.createScriptProcessor(2048, 1, 1);
    let resampleState = { t: 0, prevRaw: 0, prevFiltered: 0 };
    let pending = [];
    processor.onaudioprocess = (ev) => {
      if (token !== runToken || state.status === 'idle' || state.status === 'finalizing' || state.status === 'error') return;
      const input = ev.inputBuffer.getChannelData(0);
      const res = resampleLinear16k(input, ctx.sampleRate, resampleState);
      resampleState = res.state;
      for (let i = 0; i < res.output.length; i += 1) pending.push(res.output[i]);
      if (pending.length >= 640) {
        const out = Float32Array.from(pending);
        pending = [];
        onAudioChunk(out, token);
      }
    };
    source.connect(processor);
    if (sink) {
      processor.connect(sink);
    } else if (ctx.destination) {
      processor.connect(ctx.destination);
    }
    activeNode = processor;
  }

  async function start({ lang, context = null, contextTitle = '', onChange = null, onFinal = null, onCancel = null } = {}) {
    if (!AudioContextCtor || typeof getUserMedia !== 'function') {
      setState({ status: 'error', errorCode: 'unsupported' });
      return;
    }
    const chosenLang = lang && TINYASR_LANG_OPTIONS.includes(lang) ? lang : state.lang;
    writeStoredString(storage, TINYASR_LANG_STORAGE_KEY, chosenLang);
    clearIdleReleaseTimer();
    const token = ++runToken;
    activeAbort?.abort();
    activeAbort = new AbortController();
    dropPrewarmedCtx();
    // Unlock AudioContext synchronously during the tap gesture for iOS Safari / standalone PWA.
    try {
      const warmed = new AudioContextCtor();
      prewarmedCtx = warmed;
      void warmed.resume?.().catch?.(() => {});
    } catch {
      prewarmedCtx = null;
    }
    activeOnChange = onChange;
    activeOnFinal = onFinal;
    activeOnCancel = onCancel;
    activeContext = normalizeContextInput(context, contextTitle);
    clearUtteranceBuffer();
    lidStep = 0;
    lidBusy = false;
    lidConfirmed = false;
    fallbackTried = false;
    heardSamples = 0;
    peakAmp = 0;
    lastLevelAt = 0;
    lastLevelValue = 0;
    switchingModel = false;
    acc.reset();

    const initialTargetLang = chosenLang === 'auto'
      ? readStoredLastLang(storage, defaultAsrLang(uiLocale()))
      : chosenLang;
    const targetFile = modelFileForLang(initialTargetLang);
    activeModelFile = targetFile;

    setState({
      status: 'loading',
      lang: chosenLang,
      detectedLang: '',
      downloadingLang: '',
      audioLevel: 0,
      micSilent: false,
      committedText: '',
      partialText: '',
      fullText: '',
      errorCode: '',
    });
    attachVisibilityListener(token);
    void acquireWakeLock(token);

    try {
      await ensureEngineReady({
        targetFile,
        langLabel: chosenLang === 'auto' ? '' : chosenLang,
        wantLid: chosenLang === 'auto',
        signal: activeAbort.signal,
      });
      if (token !== runToken) return;
      activeLang = initialTargetLang;
      setState({
        status: 'loading',
        detectedLang: chosenLang === 'auto' ? activeLang : '',
      });
      await openMic(true, token);
      if (token !== runToken) {
        detachVisibilityListener();
        releaseWakeLock();
        dropPrewarmedCtx();
        await releaseMic();
        return;
      }
      worker?.postMessage({
        type: 'start',
        file: targetFile,
        lang: activeLang,
        context: activeContext,
        contextTitle: activeContext.title,
      });
      setState({
        status: 'listening',
        downloadingLang: '',
        detectedLang: chosenLang === 'auto' ? activeLang : '',
      });
    } catch (err) {
      detachVisibilityListener();
      releaseWakeLock();
      dropPrewarmedCtx();
      await releaseMic();
      if (err?.name === 'AbortError' || token !== runToken) {
        if (token === runToken) setState({ status: 'idle', downloadingLang: '', audioLevel: 0, micSilent: false, errorCode: '' });
        return;
      }
      setState({
        status: 'error',
        errorCode: errorCodeFor(err),
        downloadingLang: '',
        audioLevel: 0,
        micSilent: false,
      });
    }
  }

  async function stop() {
    if (state.status !== 'listening' && state.status !== 'downloading' && state.status !== 'loading') return '';
    const token = runToken;
    const onFinal = activeOnFinal;
    const onChange = activeOnChange;
    setState({ status: 'finalizing', downloadingLang: '', audioLevel: 0, micSilent: false });
    await releaseMic();
    if (token !== runToken) return '';

    if (state.lang === 'auto' && lidReady && !lidConfirmed && utteranceChunks.length > 0 && utteranceSamples >= 8000) {
      const pcm = concatChunks(utteranceChunks);
      const candidates = allLidCandidates().join(',');
      const res = await detectLanguage(pcm, { minSpeechSamples: 8000, candidates });
      if (token !== runToken) return '';
      const verdict = pickDetectedLang(res?.probs, lidLangs, { minProb: 0.6, allowed: null });
      const resolvedLang = verdict?.sure ? resolveLidLangToModelLang(verdict.lang) : null;
      if (resolvedLang && resolvedLang !== activeLang && worker) {
        const targetFile = modelFileForLang(resolvedLang);
        if (loadedModels.has(targetFile)) {
          if (acc.snapshot().activeCommittedText) {
            acc.freezeSegment({ includePartial: false });
          }
          activeLang = resolvedLang;
          activeModelFile = targetFile;
          rememberLang(resolvedLang);
          const replayDone = waitForSlot((slot) => { stoppedWaiter = slot; });
          const timer = setTimeout(() => { stoppedWaiter?.resolve(); stoppedWaiter = null; }, stopTimeoutMs);
          worker.postMessage({
            type: 'replay',
            file: targetFile,
            lang: resolvedLang,
            context: activeContext,
            contextTitle: activeContext.title,
            chunks: utteranceChunks.map((c) => c.slice()),
            finish: true,
          });
          await replayDone;
          clearTimeout(timer);
          const finalSnap = acc.snapshot();
          onChange?.(finalSnap);
          activeOnChange = null;
          activeOnFinal = null;
          activeOnCancel = null;
          clearUtteranceBuffer();
          acc.reset();
          detachVisibilityListener();
          releaseWakeLock();
          setState({ status: 'idle', committedText: '', partialText: '', fullText: '', detectedLang: '', audioLevel: 0, micSilent: false });
          scheduleIdleRelease();
          if (onFinal) onFinal(finalSnap.fullText);
          return finalSnap.fullText;
        }
      }
    }

    if (worker) {
      const stopDone = waitForSlot((slot) => { stoppedWaiter = slot; });
      const timer = setTimeout(() => { stoppedWaiter?.resolve(); stoppedWaiter = null; }, stopTimeoutMs);
      worker.postMessage({ type: 'stop' });
      await stopDone;
      clearTimeout(timer);
    }
    const finalSnap = acc.snapshot();
    activeOnChange = null;
    activeOnFinal = null;
    activeOnCancel = null;
    clearUtteranceBuffer();
    acc.reset();
    detachVisibilityListener();
    releaseWakeLock();
    setState({ status: 'idle', committedText: '', partialText: '', fullText: '', detectedLang: '', audioLevel: 0, micSilent: false });
    scheduleIdleRelease();
    if (onFinal) onFinal(finalSnap.fullText);
    return finalSnap.fullText;
  }

  function cancel() {
    runToken += 1;
    const onCancel = activeOnCancel;
    activeOnChange = null;
    activeOnFinal = null;
    activeOnCancel = null;
    activeAbort?.abort();
    activeAbort = null;
    switchingModel = false;
    if (switchedWaiter) { switchedWaiter.resolve(); switchedWaiter = null; }
    if (stoppedWaiter) { stoppedWaiter.resolve(); stoppedWaiter = null; }
    detachVisibilityListener();
    releaseWakeLock();
    dropPrewarmedCtx();
    void releaseMic();
    worker?.postMessage({ type: 'cancel' });
    clearUtteranceBuffer();
    acc.reset();
    setState({
      status: 'idle',
      downloadingLang: '',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      audioLevel: 0,
      micSilent: false,
      committedText: '',
      partialText: '',
      fullText: '',
      detectedLang: '',
      errorCode: '',
    });
    scheduleIdleRelease();
    onCancel?.();
  }

  async function setLang(nextLang) {
    if (!TINYASR_LANG_OPTIONS.includes(nextLang)) return;
    writeStoredString(storage, TINYASR_LANG_STORAGE_KEY, nextLang);
    if (nextLang !== 'auto') rememberLang(nextLang);
    setState({ lang: nextLang });
    if (state.status !== 'listening' || !worker) return;
    const token = runToken;
    if (nextLang === 'auto') {
      const wasListening = state.status === 'listening';
      if (!lidReady) {
        switchingModel = true;
        try {
          await ensureEngineReady({
            targetFile: activeModelFile,
            langLabel: '',
            wantLid: true,
            signal: activeAbort?.signal,
          });
          if (token !== runToken) return;
        } catch (err) {
          if (err?.name === 'AbortError' || token !== runToken) return;
          detachVisibilityListener();
          releaseWakeLock();
          setState({ status: 'error', errorCode: errorCodeFor(err), downloadingLang: '', audioLevel: 0 });
          return;
        } finally {
          switchingModel = false;
        }
      }
      lidStep = 0;
      lidConfirmed = false;
      if (wasListening && token === runToken) {
        setState({ status: 'listening', downloadingLang: '', detectedLang: activeLang });
      }
      return;
    }
    if (nextLang === activeLang) {
      setState({ detectedLang: '' });
      return;
    }
    lidConfirmed = true;
    setState({ detectedLang: '' });
    const hasCommitted = Boolean(acc.snapshot().activeCommittedText);
    await applyModelSwitch({
      nextLang,
      preserveCommitted: hasCommitted,
      replayUtterance: !hasCommitted,
      token,
    });
  }

  function clearError() {
    if (state.status === 'error') {
      setState({ status: 'idle', errorCode: '', downloadingLang: '', audioLevel: 0, micSilent: false });
    }
  }

  return {
    subscribe: store.subscribe,
    getState: () => state,
    start,
    stop,
    cancel,
    setLang,
    clearError,
    releaseMemory,
  };
}

export const tinyAsr = createTinyAsrController({
  uiLocale: () => (typeof document !== 'undefined' && document.documentElement.lang === 'en' ? 'en' : 'ru'),
});

if (typeof window !== 'undefined') {
  window.__monosReleaseAsr = () => tinyAsr.releaseMemory();
}

export const asrState = { subscribe: tinyAsr.subscribe };
