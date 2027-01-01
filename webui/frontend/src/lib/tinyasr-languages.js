// Shared catalog of TinyASR v10 language packs and language metadata.
// Native names live here (not in strings.js enText) so UI copy invariants stay clean.

export const TINYASR_CORE_LANGS = Object.freeze(['auto', 'ru', 'en', 'uk']);

export const TINYASR_PACK_BYTES = Object.freeze({
  'tinyasr.wasm': 885977,
  'tinyasr-relaxed.wasm': 881201,
  'silero_vad.onnx.gz': 1936861,
  'tinypar.tpar.gz': 714826,
  'tinylid.bin.gz': 3877996,
  'en-ru-uk.tzf.gz': 33400935,
  'fr-de.tzf.gz': 32274593,
  'en-es-it-pt.tzf.gz': 32201841,
  'pl-cs-sk.tzf.gz': 31813763,
  'tr-az.tzf.gz': 31313496,
  'nl-sv-no-da-is-af.tzf.gz': 38278216,
  'kk-ky.tzf.gz': 37766858,
  'be.tzf.gz': 36771925,
  'ka-hy.tzf.gz': 36813389,
  'uz.tzf.gz': 34192838,
  'bg-sr-hr-bs-sl-mk.tzf.gz': 36792910,
  'hu-fi-et.tzf.gz': 37774766,
  'ro-sq.tzf.gz': 36809390,
  'lt-lv.tzf.gz': 36807639,
  'el.tzf.gz': 35845004,
  'ja.tzf.gz': 38764152,
  'ko.tzf.gz': 37771646,
  'zh.tzf.gz': 37248428,
  'ar.tzf.gz': 31288180,
  'he.tzf.gz': 37799563,
  'hi-mr-ur.tzf.gz': 31845582,
  'vi.tzf.gz': 36794068,
  'id-ms.tzf.gz': 31307736,
  'fa.tzf.gz': 35815690,
  'th-lo.tzf.gz': 36804870,
});

function langEntry(code, short, label, file, { core = false, lidAlias = false } = {}) {
  return Object.freeze({ code, short, label, file, core, lidAlias });
}

export const TINYASR_LANGUAGES = Object.freeze([
  // Core preloaded pack (en-ru-uk.tzf.gz)
  langEntry('ru', 'RU', 'Русский', 'en-ru-uk.tzf.gz', { core: true }),
  langEntry('en', 'EN', 'English', 'en-ru-uk.tzf.gz', { core: true }),
  langEntry('uk', 'UK', 'Українська', 'en-ru-uk.tzf.gz', { core: true }),

  // Extended packs downloaded lazily on demand and cached in S3 + CacheStorage
  langEntry('de', 'DE', 'Deutsch', 'fr-de.tzf.gz'),
  langEntry('fr', 'FR', 'Français', 'fr-de.tzf.gz'),
  langEntry('es', 'ES', 'Español', 'en-es-it-pt.tzf.gz'),
  langEntry('it', 'IT', 'Italiano', 'en-es-it-pt.tzf.gz'),
  langEntry('pt', 'PT', 'Português', 'en-es-it-pt.tzf.gz'),
  langEntry('pl', 'PL', 'Polski', 'pl-cs-sk.tzf.gz'),
  langEntry('cs', 'CS', 'Čeština', 'pl-cs-sk.tzf.gz'),
  langEntry('sk', 'SK', 'Slovenčina', 'pl-cs-sk.tzf.gz'),
  langEntry('tr', 'TR', 'Türkçe', 'tr-az.tzf.gz'),
  langEntry('az', 'AZ', 'Azərbaycan', 'tr-az.tzf.gz'),
  langEntry('nl', 'NL', 'Nederlands', 'nl-sv-no-da-is-af.tzf.gz'),
  langEntry('sv', 'SV', 'Svenska', 'nl-sv-no-da-is-af.tzf.gz'),
  langEntry('no-Bokmål', 'NO', 'Norsk', 'nl-sv-no-da-is-af.tzf.gz'),
  langEntry('da', 'DA', 'Dansk', 'nl-sv-no-da-is-af.tzf.gz'),
  langEntry('kk', 'KK', 'Қазақша', 'kk-ky.tzf.gz'),
  langEntry('ky', 'KY', 'Кыргызча', 'kk-ky.tzf.gz'),
  langEntry('be', 'BE', 'Беларуская', 'be.tzf.gz'),
  langEntry('ka', 'KA', 'ქართული', 'ka-hy.tzf.gz'),
  langEntry('hy', 'HY', 'Հայերեն', 'ka-hy.tzf.gz'),
  langEntry('uz-Latn', 'UZ', 'Oʻzbekcha', 'uz.tzf.gz'),
  langEntry('uz-Cyrl', 'UZ', 'Ўзбекча', 'uz.tzf.gz', { lidAlias: true }),
  langEntry('bg', 'BG', 'Български', 'bg-sr-hr-bs-sl-mk.tzf.gz'),
  langEntry('sr', 'SR', 'Српски', 'bg-sr-hr-bs-sl-mk.tzf.gz'),
  langEntry('hr', 'HR', 'Hrvatski', 'bg-sr-hr-bs-sl-mk.tzf.gz'),
  langEntry('sl', 'SL', 'Slovenščina', 'bg-sr-hr-bs-sl-mk.tzf.gz'),
  langEntry('hu', 'HU', 'Magyar', 'hu-fi-et.tzf.gz'),
  langEntry('fi', 'FI', 'Suomi', 'hu-fi-et.tzf.gz'),
  langEntry('et', 'ET', 'Eesti', 'hu-fi-et.tzf.gz'),
  langEntry('ro', 'RO', 'Română', 'ro-sq.tzf.gz'),
  langEntry('lt', 'LT', 'Lietuvių', 'lt-lv.tzf.gz'),
  langEntry('lv', 'LV', 'Latviešu', 'lt-lv.tzf.gz'),
  langEntry('el', 'EL', 'Ελληνικά', 'el.tzf.gz'),
  langEntry('ja', 'JA', '日本語', 'ja.tzf.gz'),
  langEntry('ko', 'KO', '한국어', 'ko.tzf.gz'),
  langEntry('zh-Hans', 'ZH', '中文 (简体)', 'zh.tzf.gz'),
  langEntry('zh-Hant', 'ZH', '中文 (繁體)', 'zh.tzf.gz', { lidAlias: true }),
  langEntry('ar', 'AR', 'العربية', 'ar.tzf.gz'),
  langEntry('he', 'HE', 'עברית', 'he.tzf.gz'),
  langEntry('hi', 'HI', 'हिन्दी', 'hi-mr-ur.tzf.gz'),
  langEntry('vi', 'VI', 'Tiếng Việt', 'vi.tzf.gz'),
  langEntry('id', 'ID', 'Bahasa Indonesia', 'id-ms.tzf.gz'),
  langEntry('fa', 'FA', 'فارسی', 'fa.tzf.gz'),
  langEntry('th', 'TH', 'ไทย', 'th-lo.tzf.gz'),
]);

export const TINYASR_LANG_OPTIONS = Object.freeze([
  'auto',
  ...TINYASR_LANGUAGES.map((entry) => entry.code),
]);

const BY_CODE = new Map(TINYASR_LANGUAGES.map((entry) => [entry.code, entry]));

const LID_BASE_TO_MODEL_CODE = Object.freeze({
  zh: 'zh-Hans',
  'zh-cn': 'zh-Hans',
  'zh-tw': 'zh-Hant',
  no: 'no-Bokmål',
  nb: 'no-Bokmål',
  nn: 'no-Bokmål',
  uz: 'uz-Latn',
});

export function isValidAsrLang(code) {
  if (code === 'auto') return true;
  return BY_CODE.has(code);
}

export function getAsrLangMeta(code) {
  if (!code || code === 'auto') return null;
  return BY_CODE.get(code) || null;
}

export function modelFileForLang(code) {
  const meta = getAsrLangMeta(code);
  return meta ? meta.file : 'en-ru-uk.tzf.gz';
}

export function resolveLidLangToModelLang(lidCode) {
  if (typeof lidCode !== 'string' || !lidCode) return null;
  const trimmed = lidCode.trim();
  if (BY_CODE.has(trimmed)) return trimmed;
  const lower = trimmed.toLowerCase();
  if (LID_BASE_TO_MODEL_CODE[lower]) return LID_BASE_TO_MODEL_CODE[lower];
  const base = lower.split(/[-_]/)[0];
  if (LID_BASE_TO_MODEL_CODE[base]) return LID_BASE_TO_MODEL_CODE[base];
  for (const entry of TINYASR_LANGUAGES) {
    if (!entry.lidAlias && entry.code.toLowerCase() === base) return entry.code;
  }
  return null;
}

export function allLidCandidates() {
  return TINYASR_LANGUAGES.filter((entry) => !entry.lidAlias).map((entry) => entry.code);
}

export function buildQuickCycleLangs(currentLang, recentLangs = []) {
  const cycle = [...TINYASR_CORE_LANGS];
  const seen = new Set(cycle);
  for (const code of Array.isArray(recentLangs) ? recentLangs : []) {
    if (code && code !== 'auto' && BY_CODE.has(code) && !seen.has(code)) {
      cycle.push(code);
      seen.add(code);
    }
  }
  if (currentLang && currentLang !== 'auto' && BY_CODE.has(currentLang) && !seen.has(currentLang)) {
    cycle.push(currentLang);
  }
  return cycle;
}
