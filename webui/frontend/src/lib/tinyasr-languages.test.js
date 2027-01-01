import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TINYASR_CORE_LANGS,
  TINYASR_LANGUAGES,
  TINYASR_LANG_OPTIONS,
  TINYASR_PACK_BYTES,
  allLidCandidates,
  buildQuickCycleLangs,
  getAsrLangMeta,
  isValidAsrLang,
  modelFileForLang,
  resolveLidLangToModelLang,
} from './tinyasr-languages.js';

test('catalog covers core and extended packs with pinned byte sizes and unique codes', () => {
  assert.deepEqual(TINYASR_CORE_LANGS, ['auto', 'ru', 'en', 'uk']);
  assert.ok(TINYASR_LANGUAGES.length >= 40);
  const seen = new Set();
  for (const lang of TINYASR_LANGUAGES) {
    assert.ok(!seen.has(lang.code), `duplicate lang code: ${lang.code}`);
    seen.add(lang.code);
    assert.ok(lang.short.length >= 2 && lang.short.length <= 3, lang.code);
    assert.ok(lang.label.length > 0, lang.code);
    assert.ok(TINYASR_PACK_BYTES[lang.file] > 1_000_000, `missing size for ${lang.file}`);
  }
  assert.equal(TINYASR_LANG_OPTIONS[0], 'auto');
  assert.equal(TINYASR_LANG_OPTIONS.length, TINYASR_LANGUAGES.length + 1);
});

test('lookup, validation, and LID base code resolution work accurately', () => {
  assert.equal(isValidAsrLang('auto'), true);
  assert.equal(isValidAsrLang('de'), true);
  assert.equal(isValidAsrLang('zh-Hans'), true);
  assert.equal(isValidAsrLang('xx-invalid'), false);
  assert.equal(modelFileForLang('de'), 'fr-de.tzf.gz');
  assert.equal(modelFileForLang('ja'), 'ja.tzf.gz');
  assert.equal(modelFileForLang('unknown'), 'en-ru-uk.tzf.gz');
  assert.equal(getAsrLangMeta('auto'), null);
  assert.equal(getAsrLangMeta('fr')?.short, 'FR');

  assert.equal(resolveLidLangToModelLang('zh'), 'zh-Hans');
  assert.equal(resolveLidLangToModelLang('no'), 'no-Bokmål');
  assert.equal(resolveLidLangToModelLang('uz'), 'uz-Latn');
  assert.equal(resolveLidLangToModelLang('de'), 'de');
  assert.equal(resolveLidLangToModelLang('other'), null);
  assert.equal(resolveLidLangToModelLang(''), null);

  const candidates = allLidCandidates();
  assert.ok(candidates.includes('ru'));
  assert.ok(candidates.includes('zh-Hans'));
  assert.ok(!candidates.includes('zh-Hant'));
  assert.ok(!candidates.includes('uz-Cyrl'));
});

test('buildQuickCycleLangs keeps core order and appends unique recent extra languages', () => {
  assert.deepEqual(buildQuickCycleLangs('ru', []), ['auto', 'ru', 'en', 'uk']);
  assert.deepEqual(buildQuickCycleLangs('ru', ['de', 'ja', 'ru', 'bad']), ['auto', 'ru', 'en', 'uk', 'de', 'ja']);
  assert.deepEqual(buildQuickCycleLangs('fr', ['de']), ['auto', 'ru', 'en', 'uk', 'de', 'fr']);
});
