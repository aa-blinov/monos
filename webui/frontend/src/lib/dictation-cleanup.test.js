import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanupDictationText } from './dictation-cleanup.js';

test('cleanupDictationText removes fillers, maps spoken punctuation, dedupes stutters, and capitalizes', () => {
  assert.equal(cleanupDictationText(''), '');
  assert.equal(
    cleanupDictationText('эээ привет запятая я я хочу проверить проект точка как дела вопрос'),
    'Привет, я хочу проверить проект. Как дела?',
  );
  assert.equal(
    cleanupDictationText('um first point period second point period third point period fourth point period fifth point'),
    'First point. Second point. Third point.\n\nFourth point. Fifth point.',
  );
  assert.equal(
    cleanupDictationText('пункт один новая строка пункт два'),
    'Пункт один\nПункт два.',
  );
});
