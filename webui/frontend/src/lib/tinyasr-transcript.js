import {
  TINYASR_LANG_OPTIONS,
  TINYASR_PACK_BYTES,
  modelFileForLang,
} from './tinyasr-languages.js';

export { TINYASR_LANG_OPTIONS, TINYASR_PACK_BYTES, modelFileForLang };

export const TINYASR_CACHE_NAME = 'monos-asr-models-v10';
export const TINYASR_MODELS_BASE = '/api/cloud/asr/models';
export const TINYASR_MODEL_FILE = 'en-ru-uk.tzf.gz';
export const TINYASR_LANG_STORAGE_KEY = 'monos.asr.lang';
export const TINYASR_LAST_LANG_STORAGE_KEY = 'monos.asr.lastLang';
export const TINYASR_RECENT_LANGS_STORAGE_KEY = 'monos.asr.recentLangs';

const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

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

export function joinTranscriptParts(first, second) {
  const a = String(first ?? '');
  const b = String(second ?? '');
  if (!a) return b;
  if (!b) return a;
  if (/\s$/.test(a) || /^\s/.test(b)) return `${a}${b}`;
  const lastChar = a[a.length - 1];
  const nextChar = b[0];
  if (CJK_CHAR_RE.test(lastChar) && CJK_CHAR_RE.test(nextChar)) {
    return `${a}${b}`;
  }
  return `${a} ${b}`;
}

export function createTranscriptAccumulator() {
  let frozenPrefix = '';
  let committedWords = [];
  let openWords = [];
  let tailWords = [];

  function activeCommittedText() {
    return wordsToText(committedWords);
  }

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

  function freezeSegment({ includePartial = true } = {}) {
    const active = snapshot();
    let segmentText = active.activeCommittedText;
    if (includePartial && active.partialText) {
      segmentText = active.partialJoin && segmentText && !segmentText.endsWith('\n')
        ? `${segmentText}${active.partialText}`
        : joinTranscriptParts(segmentText, active.partialText);
    }
    const cleanSegment = segmentText.trim();
    if (cleanSegment) {
      frozenPrefix = joinTranscriptParts(frozenPrefix, cleanSegment).trim();
    }
    committedWords = [];
    openWords = [];
    tailWords = [];
    return snapshot();
  }

  function snapshot() {
    const activeCommitted = activeCommittedText();
    const liveWords = [...openWords, ...tailWords];
    const partialRaw = wordsToText(liveWords);
    const partialJoin = Boolean(liveWords[0]?.join);
    const committedText = joinTranscriptParts(frozenPrefix, activeCommitted);
    let activeText = activeCommitted;
    if (partialRaw) {
      activeText = partialJoin && activeCommitted && !activeCommitted.endsWith('\n')
        ? `${activeCommitted}${partialRaw}`
        : joinTranscriptParts(activeCommitted, partialRaw);
    }
    const fullText = joinTranscriptParts(frozenPrefix, activeText).trim();
    return {
      frozenText: frozenPrefix,
      activeCommittedText: activeCommitted,
      committedText,
      partialText: partialRaw,
      partialJoin,
      fullText,
      hasText: fullText.length > 0,
      hasActiveText: activeText.trim().length > 0,
    };
  }

  function reset() {
    frozenPrefix = '';
    committedWords = [];
    openWords = [];
    tailWords = [];
    return snapshot();
  }

  return { applyEvents, freezeSegment, snapshot, reset };
}

export function computeChunkRmsLevel(samples) {
  if (!samples?.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i];
    sum += v * v;
  }
  const rms = Math.sqrt(sum / samples.length);
  // Map typical mic speech RMS (~0.005..0.15) smoothly onto 0..1.
  return Math.max(0, Math.min(1, rms / 0.12));
}

export function extractDictationContext(text, cursorPos, maxChars = 400) {
  const source = String(text ?? '');
  if (!source) return '';
  const pos = Number.isFinite(cursorPos) ? Math.max(0, Math.min(source.length, cursorPos)) : source.length;
  const start = Math.max(0, pos - maxChars);
  return source.slice(start, pos).replace(/\s+/g, ' ').trim();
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
  const allowSet = allowed ? new Set(allowed) : null;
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
  const notOther = topLang !== 'other';
  return {
    lang: topLang,
    p: topProb,
    sure: notOther && topProb >= minProb && (!allowSet || allowSet.has(topLang)),
  };
}
