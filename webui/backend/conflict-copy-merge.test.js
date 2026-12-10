import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeConflictCopy } from './conflict-copy-merge.js';

test('вставки двух копий в разных местах объединяются', () => {
  const result = mergeConflictCopy('zero\none\ntwo\nthree', 'one\ntwo\nthree\nfour');
  assert.deepEqual(result, { text: 'zero\none\ntwo\nthree\nfour', conflicts: 0 });
});

test('одинаковый текст и одинаковая вставка берутся один раз', () => {
  assert.deepEqual(mergeConflictCopy('one\ntwo', 'one\ntwo'), { text: 'one\ntwo', conflicts: 0 });
  assert.deepEqual(mergeConflictCopy('one\ntwo', 'zero\none\ntwo'), { text: 'zero\none\ntwo', conflicts: 0 });
});

test('разные правки одной строки становятся конфликтным регионом', () => {
  const result = mergeConflictCopy('one\ntwo\nthree', 'one\nTWO\nthree');
  assert.equal(result.conflicts, 1);
  assert.match(result.text, /^one\n<<<<<<< this device\ntwo\n=======\nTWO\n>>>>>>> conflict copy\nthree$/);
});

test('вставки в начале и конце сохраняются обе', () => {
  const result = mergeConflictCopy('one\ntwo\nthree', 'zero\none\ntwo\nthree\nfour');
  assert.deepEqual(result, { text: 'zero\none\ntwo\nthree\nfour', conflicts: 0 });
});

test('одностороннее удаление не стирает текст оригинала', () => {
  const result = mergeConflictCopy('one\ntwo\nthree', 'one\nthree');
  assert.deepEqual(result, { text: 'one\ntwo\nthree', conflicts: 0 });
});

test('CRLF оригинала сохраняется при вставке', () => {
  const result = mergeConflictCopy('one\r\ntwo\r\nthree', 'zero\r\none\r\ntwo\r\nthree');
  assert.deepEqual(result, { text: 'zero\r\none\r\ntwo\r\nthree', conflicts: 0 });
});

test('пустая копия не стирает оригинал, а пустой оригинал принимает копию', () => {
  assert.deepEqual(mergeConflictCopy('one\ntwo', ''), { text: 'one\ntwo', conflicts: 0 });
  assert.deepEqual(mergeConflictCopy('', 'one\ntwo'), { text: 'one\ntwo', conflicts: 0 });
});
