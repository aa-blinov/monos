export const TINYASR_CACHE_NAME = 'monos-asr-models-v10';
export const TINYASR_MODELS_BASE = '/api/cloud/asr/models';
export const TINYASR_LANG_OPTIONS = Object.freeze(['auto', 'ru', 'en', 'uk']);
export const TINYASR_MODEL_FILE = 'en-ru-uk.tzf.gz';
export const TINYASR_LANG_STORAGE_KEY = 'monos.asr.lang';

export function defaultAsrLang(uiLocale) {
  return uiLocale === 'ru' ? 'ru' : 'en';
}

export function wordsToText(words) {
  if (!Array.isArray(words) || words.length === 0) return '';
  let out = '';
  let afterBreak = true;
  for (const word of words) {
    const token = typeof word?.text === 'string' ? word.text : '';
    if (!token) continue;
    if (token === '\n' || token === '\n\n') {
      out = `${out.replace(/[ \t]+$/g, '')}${token}`;
      afterBreak = true;
      continue;
    }
    if (!afterBreak && !word.join) {
      out += ' ';
    }
    out += token;
    afterBreak = false;
  }
  return out;
}

export function createTranscriptAccumulator() {
  let committedWords = [];
  let openWords = [];
  let tailWords = [];

  function applyEvents(events, { reset = false } = {}) {
    if (reset) {
      committedWords = [];
      openWords = [];
      tailWords = [];
    }
    for (const ev of Array.isArray(events) ? events : []) {
      if (!ev || typeof ev !== 'object') continue;
      if (ev.type === 'commit') {
        if (Array.isArray(ev.words)) committedWords.push(...ev.words);
        openWords = [];
        tailWords = [];
      } else if (ev.type === 'replace') {
        committedWords = Array.isArray(ev.words) ? [...ev.words] : [];
        openWords = [];
        tailWords = [];
      } else if (ev.type === 'partial') {
        openWords = Array.isArray(ev.open) ? ev.open : [];
        tailWords = Array.isArray(ev.tail) ? ev.tail : [];
      }
    }
    return snapshot();
  }

  function snapshot() {
    const committedText = wordsToText(committedWords);
    const liveWords = [...openWords, ...tailWords];
    const partialRaw = wordsToText(liveWords);
    const needsSpace = Boolean(
      committedText
      && partialRaw
      && !committedText.endsWith('\n')
      && !liveWords[0]?.join,
    );
    const partialText = partialRaw;
    const fullText = `${committedText}${needsSpace ? ' ' : ''}${partialText}`.trim();
    return {
      committedText,
      partialText,
      fullText,
      hasText: fullText.length > 0,
    };
  }

  function reset() {
    committedWords = [];
    openWords = [];
    tailWords = [];
    return snapshot();
  }

  return { applyEvents, snapshot, reset };
}

export function mergeInsertedDictation(existingText, selectionStart, selectionEnd, dictatedText) {
  const source = String(existingText ?? '');
  const clean = String(dictatedText ?? '').trim();
  const start = Math.max(0, Math.min(source.length, Number.isFinite(selectionStart) ? selectionStart : source.length));
  const end = Math.max(start, Math.min(source.length, Number.isFinite(selectionEnd) ? selectionEnd : start));
  if (!clean) {
    return { value: source, cursor: end };
  }
  const before = source.slice(0, start);
  const after = source.slice(end);
  const leadingSpace = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
  const trailingSpace = after.length > 0 && /^[\p{L}\p{N}]/u.test(after) ? ' ' : '';
  const inserted = `${leadingSpace}${clean}${trailingSpace}`;
  return {
    value: `${before}${inserted}${after}`,
    cursor: before.length + inserted.length,
  };
}

export function createInlineDictationRange(existingText, selectionStart, selectionEnd) {
  const source = String(existingText ?? '');
  const start = Math.max(0, Math.min(source.length, Number.isFinite(selectionStart) ? selectionStart : source.length));
  const end = Math.max(start, Math.min(source.length, Number.isFinite(selectionEnd) ? selectionEnd : start));
  const before = source.slice(0, start);
  const after = source.slice(end);
  return {
    start,
    end,
    originalReplaced: source.slice(start, end),
    leadingSpace: before.length > 0 && !/\s$/.test(before) ? ' ' : '',
    trailingSpace: after.length > 0 && /^[\p{L}\p{N}]/u.test(after) ? ' ' : '',
  };
}

export function applyInlineDictation(currentText, range, dictatedText) {
  const source = String(currentText ?? '');
  const start = Math.max(0, Math.min(source.length, range?.start ?? source.length));
  const end = Math.max(start, Math.min(source.length, range?.end ?? start));
  const clean = String(dictatedText ?? '').trim();
  const inserted = clean ? `${range?.leadingSpace || ''}${clean}${range?.trailingSpace || ''}` : '';
  return {
    value: `${source.slice(0, start)}${inserted}${source.slice(end)}`,
    cursor: start + inserted.length,
    nextRange: {
      start,
      end: start + inserted.length,
      originalReplaced: range?.originalReplaced ?? '',
      leadingSpace: range?.leadingSpace ?? '',
      trailingSpace: range?.trailingSpace ?? '',
    },
  };
}

export function revertInlineDictation(currentText, range) {
  const source = String(currentText ?? '');
  const start = Math.max(0, Math.min(source.length, range?.start ?? source.length));
  const end = Math.max(start, Math.min(source.length, range?.end ?? start));
  const original = String(range?.originalReplaced ?? '');
  return {
    value: `${source.slice(0, start)}${original}${source.slice(end)}`,
    cursor: start + original.length,
  };
}

export function resampleLinear16k(input, inputRate, state = { t: 0, prevRaw: 0, prevFiltered: 0 }) {
  const samples = input instanceof Float32Array ? input : Float32Array.from(input || []);
  const n = samples.length;
  if (n === 0 || !Number.isFinite(inputRate) || inputRate <= 0) {
    return { output: new Float32Array(0), state };
  }
  const ratio = inputRate / 16000;
  const filtered = new Float32Array(n);
  for (let j = 0; j < n; j += 1) {
    const a = j > 0 ? samples[j - 1] : state.prevRaw;
    const b = samples[j];
    const d = j + 1 < n ? samples[j + 1] : samples[j];
    filtered[j] = ratio >= 2 ? (a + b + d) / 3 : b;
  }
  const out = [];
  let t = state.t;
  while (t < n - 1) {
    const k = Math.floor(t);
    const frac = t - k;
    const a = k < 0 ? state.prevFiltered : filtered[k];
    out.push(a + (filtered[k + 1] - a) * frac);
    t += ratio;
  }
  return {
    output: Float32Array.from(out),
    state: {
      t: t - n,
      prevRaw: samples[n - 1],
      prevFiltered: filtered[n - 1],
    },
  };
}

export function selectSpeechFrames(pcm16k) {
  const hop = 480;
  const nf = Math.floor((pcm16k?.length || 0) / hop);
  if (nf === 0) return new Float32Array(0);
  const db = new Float32Array(nf);
  for (let f = 0; f < nf; f += 1) {
    let energy = 0;
    const start = f * hop;
    for (let i = start; i < start + hop; i += 1) {
      energy += pcm16k[i] * pcm16k[i];
    }
    db[f] = 10 * Math.log10(energy / hop + 1e-12);
  }
  const sorted = Float32Array.from(db).sort();
  const floor = sorted[Math.floor(nf * 0.1)];
  const thr = Math.max(floor + 12, -55);
  const pad = Math.round(0.2 / 0.03);
  const keep = new Uint8Array(nf);
  let keptFrames = 0;
  for (let f = 0; f < nf; f += 1) {
    if (db[f] > thr) {
      const from = Math.max(0, f - pad);
      const to = Math.min(nf - 1, f + pad);
      for (let g = from; g <= to; g += 1) {
        if (!keep[g]) {
          keep[g] = 1;
          keptFrames += 1;
        }
      }
    }
  }
  const out = new Float32Array(keptFrames * hop);
  let offset = 0;
  for (let f = 0; f < nf; f += 1) {
    if (keep[f]) {
      out.set(pcm16k.subarray(f * hop, (f + 1) * hop), offset);
      offset += hop;
    }
  }
  return out;
}

export function pickDetectedLang(probs, langs, { minProb = 0.6, allowed = ['ru', 'en', 'uk'] } = {}) {
  if (!probs || !Array.isArray(langs) || probs.length === 0 || langs.length === 0) return null;
  const allowSet = new Set(allowed);
  let topLang = null;
  let topProb = -1;
  for (let i = 0; i < Math.min(probs.length, langs.length); i += 1) {
    const p = Number(probs[i]);
    if (p > topProb) {
      topProb = p;
      topLang = langs[i];
    }
  }
  if (!topLang) return null;
  return {
    lang: topLang,
    p: topProb,
    sure: topProb >= minProb && allowSet.has(topLang),
  };
}
