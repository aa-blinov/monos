import test from 'node:test';
import assert from 'node:assert/strict';

import { taskProgress, formatTaskProgress } from './note-stats.js';

test('пустая заметка не показывает прогресс', () => {
  assert.deepEqual(taskProgress(''), { total: 0, done: 0, percent: 0, isComplete: false });
  assert.deepEqual(taskProgress(null), { total: 0, done: 0, percent: 0, isComplete: false });
  assert.equal(formatTaskProgress(taskProgress('просто текст'), {}), '');
});

test('считает выполненные и общие задачи', () => {
  const md = ['- [x] первая', '- [ ] вторая', '- [x] третья'].join('\n');
  assert.deepEqual(taskProgress(md), { total: 3, done: 2, percent: 67, isComplete: false });
});

test('понимает заглавную X и вложенность', () => {
  const md = ['- [X] верхняя', '  - [ ] вложенная', '    - [x] глубокая'].join('\n');
  assert.deepEqual(taskProgress(md), { total: 3, done: 2, percent: 67, isComplete: false });
});

test('понимает нумерованные и зачёркнутые маркеры', () => {
  const md = ['1. [ ] раз', '* [x] два', '+ [ ] три'].join('\n');
  assert.deepEqual(taskProgress(md), { total: 3, done: 1, percent: 33, isComplete: false });
});

test('считает задачи в цитате', () => {
  const md = ['> - [ ] из цитаты', '> - [x] тоже из цитаты'].join('\n');
  assert.deepEqual(taskProgress(md), { total: 2, done: 1, percent: 50, isComplete: false });
});

test('не путает обычный список с задачей', () => {
  const md = ['- пункт без галочки', '- [ ] а вот задача', '[x] без маркера списка'].join('\n');
  assert.deepEqual(taskProgress(md), { total: 1, done: 0, percent: 0, isComplete: false });
});

test('не считает задачи внутри блока кода', () => {
  const md = ['- [ ] настоящая', '', '```md', '- [x] пример из документации', '- [ ] ещё пример', '```'].join('\n');
  assert.deepEqual(taskProgress(md), { total: 1, done: 0, percent: 0, isComplete: false });
});

test('полностью выполненный список помечается завершённым', () => {
  const md = ['- [x] одна', '- [X] две'].join('\n');
  assert.deepEqual(taskProgress(md), { total: 2, done: 2, percent: 100, isComplete: true });
});

test('процент округляется к целому', () => {
  const md = ['- [x] a', '- [ ] b', '- [ ] c'].join('\n');
  assert.equal(taskProgress(md).percent, 33);
});

test('формат строки собирает долю и проценты', () => {
  const strings = { percent: (value) => `${value}%` };
  assert.equal(formatTaskProgress(taskProgress('- [x] a\n- [ ] b'), strings), '1/2, 50%');
  assert.equal(formatTaskProgress(taskProgress('- [ ] a'), strings), '0/1, 0%');
});

import { wordStats, formatReadingTime } from './note-stats.js';

test('wordStats считает слова через пробелы и переносы', () => {
  const stats = wordStats('hello world foo bar');
  assert.equal(stats.words, 4);
});

test('wordStats пустая строка → нули', () => {
  assert.deepEqual(wordStats(''), { words: 0, chars: 0, charsNoSpaces: 0, readingMinutes: 0 });
});

test('wordStats null/undefined → нули', () => {
  assert.deepEqual(wordStats(null), { words: 0, chars: 0, charsNoSpaces: 0, readingMinutes: 0 });
  assert.deepEqual(wordStats(undefined), { words: 0, chars: 0, charsNoSpaces: 0, readingMinutes: 0 });
});

test('wordStats считает chars (с пробелами и без)', () => {
  const stats = wordStats('hi world');
  assert.equal(stats.chars, 8);
  assert.equal(stats.charsNoSpaces, 7);
});

test('wordStats игнорирует markdown-разметку для счёта слов (грубо)', () => {
  // # heading **bold** [link](url) → считаем по whitespace
  const stats = wordStats('# heading **bold** [link](url)');
  // 4 whitespace-separated tokens
  assert.equal(stats.words, 4);
});

test('readingMinutes: 200 слов = 1 минута', () => {
  const text = Array(200).fill('word').join(' ');
  const stats = wordStats(text);
  assert.equal(stats.readingMinutes, 1);
});

test('readingMinutes: 500 слов = 3 минуты (округление вверх)', () => {
  const text = Array(500).fill('word').join(' ');
  const stats = wordStats(text);
  assert.equal(stats.readingMinutes, 3);
});

test('readingMinutes: 50 слов → 1 минута (минимум)', () => {
  const text = Array(50).fill('word').join(' ');
  const stats = wordStats(text);
  assert.equal(stats.readingMinutes, 1);
});

test('readingMinutes: 0 слов → 0 минут', () => {
  const stats = wordStats('');
  assert.equal(stats.readingMinutes, 0);
});

test('formatReadingTime: < 1 мин → "< 1 min"', () => {
  assert.equal(formatReadingTime(0), '< 1 min');
  assert.equal(formatReadingTime(0.5), '< 1 min');
});

test('formatReadingTime: целые минуты', () => {
  assert.equal(formatReadingTime(1), '1 min read');
  assert.equal(formatReadingTime(5), '5 min read');
  assert.equal(formatReadingTime(120), '120 min read');
});
