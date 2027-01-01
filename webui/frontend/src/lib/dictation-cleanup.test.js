import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanupDictationText } from './dictation-cleanup.js';

test('cleanupDictationText removes fillers, maps spoken punctuation, dedupes stutters, and capitalizes', () => {
  assert.equal(cleanupDictationText(''), '');
  assert.equal(
    cleanupDictationText('эээ привет запятая я я хочу проверить проект. как дела вопросительный знак'),
    'Привет, я хочу проверить проект. Как дела?',
  );
  assert.equal(
    cleanupDictationText('um first point. second point. third point. fourth point. fifth point'),
    'First point. Second point. Third point.\n\nFourth point. Fifth point.',
  );
  assert.equal(
    cleanupDictationText('пункт один новая строка пункт два'),
    'Пункт один\nПункт два.',
  );
});

test('cleanupDictationText leaves ordinary words, times and addresses alone', () => {
  assert.equal(cleanupDictationText('у меня вопрос по проекту'), 'У меня вопрос по проекту.');
  assert.equal(cleanupDictationText('точка зрения за этот period'), 'Точка зрения за этот period.');
  assert.equal(cleanupDictationText('встреча в 10:30 на example.com цена 3,5'), 'Встреча в 10:30 на example.com цена 3,5.');
  assert.equal(cleanupDictationText('смотри https://a.ru/x,y!z сейчас'), 'Смотри https://a.ru/x,y!z сейчас.');
  assert.equal(cleanupDictationText('как бы то ни было'), 'Как бы то ни было.');
});
