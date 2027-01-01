import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyInlineDictation,
  computeChunkRmsLevel,
  createInlineDictationRange,
  createTranscriptAccumulator,
  defaultAsrLang,
  extractDictationContext,
  joinTranscriptParts,
  mergeInsertedDictation,
  pickDetectedLang,
  resampleLinear16k,
  revertInlineDictation,
  selectSpeechFrames,
  wordsToText,
} from './tinyasr-transcript.js';

test('defaultAsrLang follows interface locale', () => {
  assert.equal(defaultAsrLang('ru'), 'ru');
  assert.equal(defaultAsrLang('en'), 'en');
  assert.equal(defaultAsrLang(undefined), 'en');
});

test('wordsToText joins words, respects join flag, and formats paragraph breaks', () => {
  assert.equal(wordsToText([]), '');
  assert.equal(
    wordsToText([
      { text: 'Привет,' },
      { text: 'мир!' },
      { text: '\n\n', join: true },
      { text: 'Второй' },
      { text: 'абзац' },
      { text: '.', join: true },
    ]),
    'Привет, мир!\n\nВторой абзац.',
  );
});

test('transcript accumulator handles commit, partial, replace, and reset', () => {
  const acc = createTranscriptAccumulator();
  assert.equal(acc.snapshot().hasText, false);

  acc.applyEvents([{ type: 'partial', open: [{ text: 'Тест' }], tail: [{ text: 'записи' }] }]);
  assert.equal(acc.snapshot().committedText, '');
  assert.equal(acc.snapshot().partialText, 'Тест записи');
  assert.equal(acc.snapshot().fullText, 'Тест записи');

  acc.applyEvents([{ type: 'commit', words: [{ text: 'Тест' }, { text: 'записи.' }] }]);
  assert.equal(acc.snapshot().committedText, 'Тест записи.');
  assert.equal(acc.snapshot().partialText, '');

  acc.applyEvents([{ type: 'partial', open: [{ text: 'Дальше' }], tail: [] }]);
  assert.equal(acc.snapshot().fullText, 'Тест записи. Дальше');

  acc.applyEvents([{
    type: 'replace',
    words: [{ text: 'Тест' }, { text: 'записи.' }, { text: '\n\n', join: true }, { text: 'Дальше.' }],
  }]);
  assert.equal(acc.snapshot().committedText, 'Тест записи.\n\nДальше.');
  assert.equal(acc.snapshot().partialText, '');

  assert.equal(acc.reset().fullText, '');
});

test('mergeInsertedDictation handles cursor spacing cleanly', () => {
  assert.deepEqual(mergeInsertedDictation('', 0, 0, 'Привет'), { value: 'Привет', cursor: 6 });
  assert.deepEqual(mergeInsertedDictation('Начало', 6, 6, 'продолжение'), { value: 'Начало продолжение', cursor: 18 });
  assert.deepEqual(mergeInsertedDictation('Начало ', 7, 7, 'продолжение'), { value: 'Начало продолжение', cursor: 18 });
  assert.deepEqual(mergeInsertedDictation('До после', 2, 3, 'и'), { value: 'До и после', cursor: 5 });
  assert.deepEqual(mergeInsertedDictation('Привет мир', 7, 10, 'всем'), { value: 'Привет всем', cursor: 11 });
  assert.deepEqual(mergeInsertedDictation('Привет мир', 6, 6, '   '), { value: 'Привет мир', cursor: 6 });
});

test('resampleLinear16k downsamples 48kHz to 16kHz cleanly', () => {
  const input = new Float32Array(4800).fill(0.5);
  const { output, state } = resampleLinear16k(input, 48000);
  assert.ok(output.length >= 1598 && output.length <= 1601, `expected ~1600 samples, got ${output.length}`);
  assert.ok(Math.abs(output[100] - 0.5) < 0.001);
  assert.ok(Number.isFinite(state.t));
});

test('selectSpeechFrames keeps loud segments and drops silence', () => {
  const pcm = new Float32Array(480 * 100);
  for (let i = 480 * 40; i < 480 * 50; i += 1) {
    pcm[i] = 0.2 * Math.sin(i * 0.1);
  }
  const speech = selectSpeechFrames(pcm);
  assert.ok(speech.length > 0 && speech.length < pcm.length);
  assert.equal(selectSpeechFrames(new Float32Array(480 * 10)).length, 0);
});

test('pickDetectedLang validates probability threshold and allowed languages', () => {
  assert.deepEqual(pickDetectedLang([0.9, 0.05, 0.05], ['ru', 'en', 'de'], { minProb: 0.85 }), {
    lang: 'ru',
    p: 0.9,
    sure: true,
  });
  assert.deepEqual(pickDetectedLang([0.6, 0.4], ['ru', 'en'], { minProb: 0.85 }), {
    lang: 'ru',
    p: 0.6,
    sure: false,
  });
  assert.deepEqual(pickDetectedLang([0.95, 0.05], ['de', 'ru'], { minProb: 0.85 }), {
    lang: 'de',
    p: 0.95,
    sure: false,
  });
  assert.equal(pickDetectedLang(null, ['ru']), null);
});

test('inline dictation range helpers insert, update, shrink, and revert cleanly', () => {
  const initial = 'Начало конец';
  const r0 = createInlineDictationRange(initial, 6, 7);
  assert.deepEqual(r0, {
    start: 6,
    end: 7,
    originalReplaced: ' ',
    leadingSpace: ' ',
    trailingSpace: ' ',
  });

  const step1 = applyInlineDictation(initial, r0, 'привет');
  assert.equal(step1.value, 'Начало привет конец');
  assert.equal(step1.cursor, 14);

  const step2 = applyInlineDictation(step1.value, step1.nextRange, 'привет мир');
  assert.equal(step2.value, 'Начало привет мир конец');

  const step3 = applyInlineDictation(step2.value, step2.nextRange, 'ок');
  assert.equal(step3.value, 'Начало ок конец');

  const empty = applyInlineDictation(step3.value, step3.nextRange, '   ');
  assert.equal(empty.value, 'Началоконец');

  const reverted = revertInlineDictation(step2.value, step2.nextRange);
  assert.equal(reverted.value, initial);
  assert.equal(reverted.cursor, 7);

  const replaceWord = createInlineDictationRange('Привет мир', 7, 10);
  const replaced = applyInlineDictation('Привет мир', replaceWord, 'всем');
  assert.equal(replaced.value, 'Привет всем');
  assert.deepEqual(revertInlineDictation(replaced.value, replaced.nextRange), {
    value: 'Привет мир',
    cursor: 10,
  });
});

test('accumulator freezeSegment preserves earlier languages across mid-dictation switches', () => {
  const acc = createTranscriptAccumulator();
  acc.applyEvents([{ type: 'commit', words: [{ text: 'Привет,' }, { text: 'мир.' }] }]);
  const frozen = acc.freezeSegment();
  assert.equal(frozen.frozenText, 'Привет, мир.');
  assert.equal(frozen.activeCommittedText, '');
  assert.equal(frozen.fullText, 'Привет, мир.');

  acc.applyEvents([{ type: 'partial', open: [{ text: 'Hello' }], tail: [] }]);
  assert.equal(acc.snapshot().fullText, 'Привет, мир. Hello');

  // Replay reset clears only the active segment, never frozenPrefix.
  acc.applyEvents([{ type: 'commit', words: [{ text: 'Hello' }, { text: 'world.' }] }], { reset: true });
  assert.equal(acc.snapshot().fullText, 'Привет, мир. Hello world.');
  assert.equal(acc.snapshot().committedText, 'Привет, мир. Hello world.');

  acc.freezeSegment();
  assert.equal(acc.snapshot().fullText, 'Привет, мир. Hello world.');
  acc.reset();
  assert.equal(acc.snapshot().fullText, '');
});

test('joinTranscriptParts, computeChunkRmsLevel, and extractDictationContext handle edge cases', () => {
  assert.equal(joinTranscriptParts('Привет.', 'Hello'), 'Привет. Hello');
  assert.equal(joinTranscriptParts('Привет.\n', 'Hello'), 'Привет.\nHello');
  assert.equal(joinTranscriptParts('日本語', 'テスト'), '日本語テスト');
  assert.equal(computeChunkRmsLevel(new Float32Array(0)), 0);
  assert.equal(computeChunkRmsLevel(new Float32Array(100).fill(0)), 0);
  assert.ok(computeChunkRmsLevel(new Float32Array(100).fill(0.06)) > 0.4);
  assert.equal(computeChunkRmsLevel(new Float32Array(100).fill(1)), 1);
  assert.equal(extractDictationContext('a'.repeat(500) + '  hello   world', 515, 20), 'aaaaa hello world');
  assert.equal(extractDictationContext('', 0), '');
});
