import test from 'node:test';
import assert from 'node:assert/strict';
import { isoDate, isoMonth, isoStamp } from './date-format.js';

const day = new Date(2026, 9, 14, 8, 40, 12);

test('a date that becomes a file name is ISO in both languages', () => {
  assert.equal(isoDate(day), '2026-10-14');
  assert.equal(isoDate(new Date(2026, 0, 5)), '2026-01-05', 'the day keeps its leading zero');
});

test('ISO dates sort by year, then month, then day — the reason they are used', () => {
  const names = [new Date(2026, 9, 2), new Date(2026, 9, 10), new Date(2025, 11, 31), new Date(2026, 0, 5)]
    .map((date) => `День ${isoDate(date)}`)
    .sort();
  assert.deepEqual(names, ['День 2025-12-31', 'День 2026-01-05', 'День 2026-10-02', 'День 2026-10-10']);
});

test('months follow the same shape', () => {
  assert.equal(isoMonth(day), '2026-10');
  assert.equal(isoMonth(new Date(2026, 0, 5)), '2026-01');
});

test('note stamp keeps the time with dashes and the seconds', () => {
  assert.equal(isoStamp(day), '2026-10-14 08-40-12');
});

test('no colons in the stamp, because file names cannot hold them', () => {
  assert.doesNotMatch(isoStamp(day), /:/);
});

test('relativeDay: сегодня и вчера словами, в этом году без года, раньше — с годом', async () => {
  const { relativeDay } = await import('./date-format.js');
  const words = { today: 'Сегодня', yesterday: 'Вчера' };
  const now = new Date(2026, 9, 16, 12, 0);
  assert.equal(relativeDay(new Date(2026, 9, 16, 7, 54), 'ru', words, now), 'Сегодня, 07:54');
  assert.equal(relativeDay(new Date(2026, 9, 15, 18, 10), 'ru', words, now), 'Вчера, 18:10');
  assert.match(relativeDay(new Date(2026, 9, 12, 9, 0), 'ru', words, now), /^12 окт\.?$/);
  assert.match(relativeDay(new Date(2025, 2, 3), 'ru', words, now), /^3 мар\.? 2025/);
  assert.equal(relativeDay('', 'ru', words, now), '');
});

test('interfaceDateTime: по-русски дата с временем читается как фраза', async () => {
  const { interfaceDateTime } = await import('./date-format.js');
  const moment = new Date(2026, 9, 19, 21, 22);
  assert.equal(interfaceDateTime(moment, 'ru'), '19 окт. в 21:22');
  assert.equal(interfaceDateTime(moment, 'en'), 'Oct 19, 09:22 PM');
  assert.equal(interfaceDateTime('', 'ru'), '');
  assert.equal(interfaceDateTime('not a date', 'ru'), '');
});
