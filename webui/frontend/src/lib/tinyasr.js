import { writable } from 'svelte/store';
import {
  TINYASR_CACHE_NAME,
  TINYASR_LANG_OPTIONS,
  TINYASR_LANG_STORAGE_KEY,
  TINYASR_MODELS_BASE,
  TINYASR_MODEL_FILE,
  createTranscriptAccumulator,
  defaultAsrLang,
  pickDetectedLang,
  resampleLinear16k,
  selectSpeechFrames,
} from './tinyasr-transcript.js';

const ARTIFACT_SIZES = {
  'tinyasr.wasm': 885977,
  'tinyasr-relaxed.wasm': 881201,
  'silero_vad.onnx.gz': 1936861,
  'tinypar.tpar.gz': 714826,
  'tinylid.bin.gz': 3877996,
  'en-ru-uk.tzf.gz': 33400935,
};

const LID_STEPS = [
  [1, 0.85],
  [2, 0.75],
  [5, 0.6],
];

const INITIAL_STATE = Object.freeze({
  status: 'idle',
  lang: 'auto',
  detectedLang: '',
  progress: 0,
  downloadedBytes: 0,
  totalBytes: 0,
  committedText: '',
  partialText: '',
  fullText: '',
  errorCode: '',
});

export function isTinyAsrSupported() {
  return (
    typeof window !== 'undefined'
    && typeof WebAssembly === 'object'
    && typeof Worker === 'function'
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

function readStoredLang(storage, fallback) {
  try {
    const val = storage?.getItem(TINYASR_LANG_STORAGE_KEY);
    if (val && TINYASR_LANG_OPTIONS.includes(val)) return val;
  } catch {
    // ignore storage failures
  }
  return fallback;
}

function writeStoredLang(storage, lang) {
  try {
    storage?.setItem(TINYASR_LANG_STORAGE_KEY, lang);
  } catch {
    // ignore storage failures
  }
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
  workletUrl = '/asr-worklet.js',
  modelsBase = TINYASR_MODELS_BASE,
  stopTimeoutMs = 5000,
} = {}) {
  let state = { ...INITIAL_STATE, lang: readStoredLang(storage, 'auto') };
  const store = writable(state);

  function setState(patch) {
    state = { ...state, ...patch };
    store.set(state);
  }

  let worker = null;
  let engineReady = false;
  let modelLoaded = false;
  let lidReady = false;
  let lidLangs = [];
  let lidSeq = 0;
  const lidWaiters = new Map();
  let readyWaiter = null;
  let loadedWaiter = null;
  let lidReadyWaiter = null;
  let stoppedWaiter = null;

  let activeAbort = null;
  let activeStream = null;
  let activeCtx = null;
  let activeNode = null;
  let activeSource = null;
  let activeOnChange = null;
  let activeOnFinal = null;
  let activeOnCancel = null;
  let activeContextTitle = '';
  let activeLang = '';
  let recChunks = [];
  let runToken = 0;
  let lidStep = 0;
  let lidBusy = false;
  let lidConfirmed = false;
  let fallbackTried = false;
  let heardSamples = 0;
  let peakAmp = 0;
  const acc = createTranscriptAccumulator();

  function attachWorker(w) {
    w.onmessage = (event) => {
      const msg = event.data || {};
      if (msg.type === 'ready') {
        engineReady = true;
        readyWaiter?.resolve();
        readyWaiter = null;
      } else if (msg.type === 'loaded') {
        modelLoaded = true;
        loadedWaiter?.resolve();
        loadedWaiter = null;
      } else if (msg.type === 'lidReady') {
        lidReady = true;
        lidLangs = Array.isArray(msg.langs) ? msg.langs : [];
        lidReadyWaiter?.resolve();
        lidReadyWaiter = null;
      } else if (msg.type === 'lidProbs') {
        const waiter = lidWaiters.get(msg.id);
        if (waiter) {
          lidWaiters.delete(msg.id);
          waiter(msg.probs || null);
        }
      } else if (msg.type === 'events') {
        const snap = acc.applyEvents(msg.ev, { reset: Boolean(msg.reset) });
        if (state.status === 'listening' || state.status === 'finalizing') {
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
        if (stoppedWaiter) { stoppedWaiter.resolve(); stoppedWaiter = null; }
        if (state.status !== 'idle') {
          void releaseMic();
          setState({ status: 'error', errorCode: 'generic' });
        }
      }
    };
    w.onerror = () => {
      const err = new Error('worker_crash');
      if (readyWaiter) { readyWaiter.reject(err); readyWaiter = null; }
      if (loadedWaiter) { loadedWaiter.reject(err); loadedWaiter = null; }
      if (lidReadyWaiter) { lidReadyWaiter.reject(err); lidReadyWaiter = null; }
      if (stoppedWaiter) { stoppedWaiter.resolve(); stoppedWaiter = null; }
      if (state.status !== 'idle') {
        void releaseMic();
        setState({ status: 'error', errorCode: 'model_load' });
      }
    };
  }

  function ensureWorker() {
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

  async function fetchArtifact(name, cache, signal, onBytes) {
    const url = `${modelsBase}/${name}`;
    const cached = await readCachedArtifact(cache, url);
    if (cached) {
      onBytes?.(cached.byteLength);
      return cached;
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
    return bytes;
  }

  async function ensureEngineReady(wantLid, signal) {
    if (engineReady && modelLoaded && (!wantLid || lidReady)) return;
    const cache = await openCache();
    const plannedFiles = [];
    if (!engineReady) {
      plannedFiles.push('tinyasr-relaxed.wasm', 'silero_vad.onnx.gz', 'tinypar.tpar.gz');
    }
    if (!modelLoaded) {
      plannedFiles.push(TINYASR_MODEL_FILE);
    }
    if (wantLid && !lidReady) {
      plannedFiles.push('tinylid.bin.gz');
    }
    const totalBytes = plannedFiles.reduce((sum, f) => sum + (ARTIFACT_SIZES[f] || 0), 0);
    let downloadedBytes = 0;
    const reportBytes = (delta) => {
      downloadedBytes += delta;
      const clampedTotal = Math.max(totalBytes, downloadedBytes, 1);
      setState({
        downloadedBytes,
        totalBytes: clampedTotal,
        progress: Math.min(100, Math.round((downloadedBytes / clampedTotal) * 100)),
      });
    };

    if (plannedFiles.length > 0) {
      setState({ status: 'downloading', progress: 0, downloadedBytes: 0, totalBytes });
    }

    let wasmBytes = null;
    let vadBuf = null;
    let paraBuf = null;
    let modelBuf = null;
    let lidBuf = null;

    if (!engineReady) {
      const relaxed = await fetchArtifact('tinyasr-relaxed.wasm', cache, signal, reportBytes);
      let chosen = relaxed;
      let isValid = false;
      try { isValid = Boolean(validateWasm(relaxed)); } catch { isValid = false; }
      if (!isValid) {
        chosen = await fetchArtifact('tinyasr.wasm', cache, signal, reportBytes);
      }
      wasmBytes = chosen.buffer.slice(chosen.byteOffset, chosen.byteOffset + chosen.byteLength);
      const vadGz = await fetchArtifact('silero_vad.onnx.gz', cache, signal, reportBytes);
      vadBuf = await gunzip(vadGz);
      try {
        const paraGz = await fetchArtifact('tinypar.tpar.gz', cache, signal, reportBytes);
        paraBuf = await gunzip(paraGz);
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        paraBuf = null;
      }
    }

    if (!modelLoaded) {
      const modelGz = await fetchArtifact(TINYASR_MODEL_FILE, cache, signal, reportBytes);
      modelBuf = await gunzip(modelGz);
    }

    if (wantLid && !lidReady) {
      const lidGz = await fetchArtifact('tinylid.bin.gz', cache, signal, reportBytes);
      lidBuf = await gunzip(lidGz);
    }

    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    setState({ status: 'loading', progress: 100 });
    const w = ensureWorker();

    if (!engineReady) {
      const readyPromise = waitForSlot((slot) => { readyWaiter = slot; });
      const transfers = [wasmBytes, vadBuf];
      if (paraBuf) transfers.push(paraBuf);
      w.postMessage({ type: 'init', wasm: wasmBytes, vad: vadBuf, para: paraBuf }, transfers);
      await readyPromise;
    }

    if (!modelLoaded) {
      const loadedPromise = waitForSlot((slot) => { loadedWaiter = slot; });
      w.postMessage({ type: 'loadModel', file: TINYASR_MODEL_FILE, buf: modelBuf }, [modelBuf]);
      await loadedPromise;
    }

    if (wantLid && !lidReady && lidBuf) {
      const lidPromise = waitForSlot((slot) => { lidReadyWaiter = slot; });
      w.postMessage({ type: 'initLid', model: lidBuf }, [lidBuf]);
      await lidPromise;
    }
  }

  async function releaseMic() {
    if (activeNode) {
      try { activeNode.port && (activeNode.port.onmessage = null); } catch { /* ignore */ }
      try { activeNode.onaudioprocess = null; } catch { /* ignore */ }
      try { activeNode.disconnect(); } catch { /* ignore */ }
      activeNode = null;
    }
    if (activeSource) {
      try { activeSource.disconnect(); } catch { /* ignore */ }
      activeSource = null;
    }
    if (activeStream) {
      activeStream.getTracks().forEach((t) => {
        try { t.stop(); } catch { /* ignore */ }
      });
      activeStream = null;
    }
    if (activeCtx) {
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

  function detectLanguage(pcm) {
    if (!lidReady || !worker || !pcm.length) return Promise.resolve(null);
    const id = ++lidSeq;
    return new Promise((resolve) => {
      lidWaiters.set(id, (probs) => resolve(probs));
      const copy = pcm.slice();
      worker.postMessage({ type: 'detectLang', id, pcm: copy }, [copy.buffer]);
    });
  }

  async function maybeAutoDetect(token) {
    if (state.lang !== 'auto' || !lidReady || lidBusy || lidStep >= LID_STEPS.length) return;
    const [sec, minProb] = LID_STEPS[lidStep];
    const totalLen = recChunks.reduce((sum, c) => sum + c.length, 0);
    if (totalLen < sec * 16000) return;
    const speech = selectSpeechFrames(concatChunks(recChunks));
    if (speech.length < sec * 16000) return;
    lidBusy = true;
    try {
      const probs = await detectLanguage(speech.slice(0, sec * 16000));
      if (token !== runToken || state.status !== 'listening') return;
      lidStep += 1;
      const verdict = pickDetectedLang(probs, lidLangs, { minProb });
      if (!verdict || !verdict.sure) return;
      if (verdict.lang === activeLang) {
        lidConfirmed = true;
        setState({ detectedLang: verdict.lang });
        return;
      }
      if (lidConfirmed && verdict.p < 0.8) return;
      lidConfirmed = true;
      activeLang = verdict.lang;
      setState({ detectedLang: verdict.lang });
      worker?.postMessage({
        type: 'replay',
        file: TINYASR_MODEL_FILE,
        lang: verdict.lang,
        contextTitle: activeContextTitle,
        chunks: recChunks.map((c) => c.slice()),
        finish: false,
      });
    } finally {
      lidBusy = false;
    }
  }

  function onAudioChunk(chunk, token) {
    if (token !== runToken || state.status !== 'listening' || !chunk?.length) return;
    for (let i = 0; i < chunk.length; i += 1) {
      const a = Math.abs(chunk[i]);
      if (a > peakAmp) peakAmp = a;
    }
    heardSamples += chunk.length;
    if (heardSamples >= 2 * 16000 && peakAmp < 0.001 && !fallbackTried) {
      fallbackTried = true;
      heardSamples = 0;
      void openMic(false, token).catch(() => {});
    }
    recChunks.push(chunk.slice());
    const transfer = chunk.slice();
    worker?.postMessage({ type: 'audio', pcm: transfer }, [transfer.buffer]);
    if (state.lang === 'auto') {
      void maybeAutoDetect(token);
    }
  }

  async function openMic(raw, token) {
    await releaseMic();
    const stream = await getUserMedia({
      audio: raw
        ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
        : true,
    });
    if (token !== runToken) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    const ctx = new AudioContextCtor();
    activeStream = stream;
    activeCtx = ctx;
    const source = ctx.createMediaStreamSource(stream);
    activeSource = source;
    if (ctx.audioWorklet?.addModule) {
      try {
        await ctx.audioWorklet.addModule(workletUrl);
        if (token !== runToken) return;
        const node = new AudioWorkletNode(ctx, 'monos-asr-resampler');
        node.port.onmessage = (ev) => onAudioChunk(ev.data, token);
        source.connect(node);
        activeNode = node;
      } catch {
        attachScriptProcessor(ctx, source, token);
      }
    } else {
      attachScriptProcessor(ctx, source, token);
    }
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
  }

  function attachScriptProcessor(ctx, source, token) {
    const processor = ctx.createScriptProcessor(2048, 1, 1);
    let resampleState = { t: 0, prevRaw: 0, prevFiltered: 0 };
    let pending = [];
    processor.onaudioprocess = (ev) => {
      if (token !== runToken || state.status !== 'listening') return;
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
    processor.connect(ctx.destination);
    activeNode = processor;
  }

  async function start({ lang, contextTitle = '', onChange = null, onFinal = null, onCancel = null } = {}) {
    if (!AudioContextCtor || typeof getUserMedia !== 'function') {
      setState({ status: 'error', errorCode: 'unsupported' });
      return;
    }
    const chosenLang = lang && TINYASR_LANG_OPTIONS.includes(lang) ? lang : state.lang;
    writeStoredLang(storage, chosenLang);
    const token = ++runToken;
    activeAbort?.abort();
    activeAbort = new AbortController();
    activeOnChange = onChange;
    activeOnFinal = onFinal;
    activeOnCancel = onCancel;
    activeContextTitle = String(contextTitle || '');
    recChunks = [];
    lidStep = 0;
    lidBusy = false;
    lidConfirmed = false;
    fallbackTried = false;
    heardSamples = 0;
    peakAmp = 0;
    acc.reset();
    setState({
      lang: chosenLang,
      detectedLang: '',
      committedText: '',
      partialText: '',
      fullText: '',
      errorCode: '',
    });

    try {
      await ensureEngineReady(chosenLang === 'auto', activeAbort.signal);
      if (token !== runToken) return;
      activeLang = chosenLang === 'auto' ? defaultAsrLang(uiLocale()) : chosenLang;
      setState({
        status: 'listening',
        detectedLang: chosenLang === 'auto' ? activeLang : '',
      });
      await openMic(true, token);
      if (token !== runToken) {
        await releaseMic();
        return;
      }
      worker?.postMessage({
        type: 'start',
        file: TINYASR_MODEL_FILE,
        lang: activeLang,
        contextTitle: activeContextTitle,
      });
    } catch (err) {
      await releaseMic();
      if (err?.name === 'AbortError' || token !== runToken) {
        if (token === runToken) setState({ status: 'idle', errorCode: '' });
        return;
      }
      const errName = String(err?.name || '');
      const errorCode = (errName === 'NotAllowedError' || errName === 'PermissionDeniedError')
        ? 'mic_denied'
        : String(err?.message || '').startsWith('model_http_') || errName === 'TypeError'
          ? 'model_load'
          : 'generic';
      setState({ status: 'error', errorCode });
    }
  }

  async function stop() {
    if (state.status !== 'listening') return '';
    const token = runToken;
    const onFinal = activeOnFinal;
    setState({ status: 'finalizing' });
    await releaseMic();
    if (token !== runToken) return '';

    if (state.lang === 'auto' && lidReady && !lidConfirmed && recChunks.length > 0) {
      const speech = selectSpeechFrames(concatChunks(recChunks));
      const sec = speech.length / 16000;
      if (sec >= 0.5 && sec <= 30) {
        const probs = await detectLanguage(speech);
        const verdict = pickDetectedLang(probs, lidLangs, { minProb: 0.6 });
        if (verdict?.sure && verdict.lang !== activeLang && worker) {
          activeLang = verdict.lang;
          const replayDone = waitForSlot((slot) => { stoppedWaiter = slot; });
          const timer = setTimeout(() => { stoppedWaiter?.resolve(); stoppedWaiter = null; }, stopTimeoutMs);
          worker.postMessage({
            type: 'replay',
            file: TINYASR_MODEL_FILE,
            lang: activeLang,
            contextTitle: activeContextTitle,
            chunks: recChunks.map((c) => c.slice()),
            finish: true,
          });
          await replayDone;
          clearTimeout(timer);
          const finalText = acc.snapshot().fullText;
          activeOnChange = null;
          activeOnFinal = null;
          activeOnCancel = null;
          recChunks = [];
          acc.reset();
          setState({ status: 'idle', committedText: '', partialText: '', fullText: '', detectedLang: '' });
          if (onFinal) onFinal(finalText);
          return finalText;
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
    const finalText = acc.snapshot().fullText;
    activeOnChange = null;
    activeOnFinal = null;
    activeOnCancel = null;
    recChunks = [];
    acc.reset();
    setState({ status: 'idle', committedText: '', partialText: '', fullText: '', detectedLang: '' });
    if (onFinal) onFinal(finalText);
    return finalText;
  }

  function cancel() {
    runToken += 1;
    const onCancel = activeOnCancel;
    activeOnChange = null;
    activeOnFinal = null;
    activeOnCancel = null;
    activeAbort?.abort();
    activeAbort = null;
    if (stoppedWaiter) { stoppedWaiter.resolve(); stoppedWaiter = null; }
    void releaseMic();
    worker?.postMessage({ type: 'cancel' });
    recChunks = [];
    acc.reset();
    setState({
      status: 'idle',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      committedText: '',
      partialText: '',
      fullText: '',
      detectedLang: '',
      errorCode: '',
    });
    onCancel?.();
  }

  async function setLang(nextLang) {
    if (!TINYASR_LANG_OPTIONS.includes(nextLang)) return;
    writeStoredLang(storage, nextLang);
    setState({ lang: nextLang });
    if (state.status !== 'listening' || !worker) return;
    if (nextLang === 'auto') {
      if (!lidReady) {
        try {
          await ensureEngineReady(true, activeAbort?.signal);
        } catch {
          return;
        }
      }
      lidStep = 0;
      lidConfirmed = false;
      setState({ detectedLang: activeLang });
      return;
    }
    if (nextLang === activeLang) return;
    activeLang = nextLang;
    lidConfirmed = true;
    setState({ detectedLang: '' });
    worker.postMessage({
      type: 'replay',
      file: TINYASR_MODEL_FILE,
      lang: nextLang,
      contextTitle: activeContextTitle,
      chunks: recChunks.map((c) => c.slice()),
      finish: false,
    });
  }

  function clearError() {
    if (state.status === 'error') {
      setState({ status: 'idle', errorCode: '' });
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
  };
}

export const tinyAsr = createTinyAsrController({
  uiLocale: () => (typeof document !== 'undefined' && document.documentElement.lang === 'en' ? 'en' : 'ru'),
});

export const asrState = { subscribe: tinyAsr.subscribe };
