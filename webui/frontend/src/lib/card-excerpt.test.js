import test from 'node:test';
import assert from 'node:assert/strict';
import { cardExcerpt, trimCardExcerpt } from './card-excerpt.js';

test('cardExcerpt: заголовки и пункты списка разделены, предложения идут через пробел', () => {
  assert.equal(cardExcerpt('# Цель\n\nВыпустить версию 2.0.\n\n## Шаги\n\n- [x] Собрать отзывы\n- [ ] Починить'), 'Цель: Выпустить версию 2.0. Шаги: Собрать отзывы, Починить');
  assert.equal(cardExcerpt('- [ ] молоко\n- [ ] хлеб\n- [x] кофе'), 'молоко, хлеб, кофе');
  assert.equal(cardExcerpt('1. «Мастер и Маргарита»\n2. «Пикник на обочине»'), '«Мастер и Маргарита», «Пикник на обочине»');
});

test('cardExcerpt: код, правило таблицы, выноска и шапка не попадают в карточку', () => {
  assert.equal(cardExcerpt('```js\nconst a = 1;\n```\n\n| Пункт | Статус |\n|---|---|\n| Тесты | ок |'), 'Пункт – Статус, Тесты – ок');
  assert.equal(cardExcerpt('Обсудили сроки.\n\n> [!note] Решение\n> Релиз в пятницу.'), 'Обсудили сроки. Решение, Релиз в пятницу.');
  assert.equal(cardExcerpt('---\ntitle: X\nstatus: ok\n---\nТекст'), 'Текст');
});

test('cardExcerpt: ссылки, выделение и картинки читаются как текст', () => {
  assert.equal(cardExcerpt('См. [[План запуска|план]] и [[Идеи#Блог]], **важно** и `код`. ![x](a.png)'), 'См. план и Идеи, важно и код.');
  assert.equal(cardExcerpt('snake_case_name stays'), 'snake_case_name stays');
});

test('cardExcerpt: длинный текст обрезается многоточием без двойных точек', () => {
  const result = cardExcerpt('слово '.repeat(100), 40);
  assert.ok(result.length <= 40);
  assert.ok(result.endsWith('…'));
  const dotted = cardExcerpt('Первое предложение. Второе предложение.', 20);
  assert.equal(dotted.endsWith('.…'), false);
  assert.ok(dotted.endsWith('…'));
});

test('cardExcerpt: убирает первый заголовок, если он повторяет имя карточки', () => {
  assert.equal(cardExcerpt('# Запуск Monos Cloud\n\nКороткий план запуска.', 240, 'Запуск Monos Cloud'), 'Короткий план запуска.');
  assert.equal(cardExcerpt('#   запуск   monos cloud\n\nКороткий план.', 240, 'Запуск Monos Cloud'), 'Короткий план.');
  assert.equal(cardExcerpt('# Другой заголовок\n\nТекст.', 240, 'Запуск Monos Cloud'), 'Другой заголовок: Текст.');
  assert.equal(cardExcerpt('# Запуск Monos Cloud\n\nТекст.'), 'Запуск Monos Cloud: Текст.');
  assert.equal(cardExcerpt('Запуск Monos Cloud: Короткий план запуска.', 240, 'Запуск Monos Cloud'), 'Короткий план запуска.');
  assert.equal(cardExcerpt('Как выбрать тему? Берите светлую.', 240, 'Как выбрать тему?'), 'Берите светлую.');
  assert.equal(cardExcerpt('Важно! Проверить перед релизом.', 240, 'Важно!'), 'Проверить перед релизом.');
  assert.equal(cardExcerpt('Итоги дня. Всё успели.', 240, 'Итоги дня.'), 'Всё успели.');
});

test('cardExcerpt: не режет слово пополам при обрезке', () => {
  const ru = cardExcerpt('Это ваше личное облачное хранилище заметок и автоматического сохранения текста.', 42);
  assert.equal(ru, 'Это ваше личное облачное хранилище…');
  const en = cardExcerpt('This is a private cloud notebook that saves automatically every single time.', 38);
  assert.equal(en, 'This is a private cloud notebook that…');
  const longToken = cardExcerpt('оченьдлинноенеразрывноесловобезпробеловизнаков', 20);
  assert.equal(longToken.length, 20);
  assert.ok(longToken.endsWith('…'));
});

test('trimCardExcerpt: завершает по предложению или целому слову без обрыва', () => {
  const sentence = 'Это ваше личное облачное хранилище заметок. Всё сохраняется автоматически по мере ввода текста.';
  assert.equal(trimCardExcerpt(sentence, 104), sentence);
  assert.equal(trimCardExcerpt(`${sentence} И ещё один длинный абзац в конце.`, 104), sentence);
  const noPeriod = 'Редактор хранит чистый Markdown с YAML свойствами сверху чтобы заметки всегда оставались переносимыми и удобными';
  const trimmed = trimCardExcerpt(noPeriod, 68);
  assert.ok(trimmed.endsWith('…'));
  assert.ok(!trimmed.endsWith('сво…'));
  assert.ok(noPeriod.startsWith(trimmed.slice(0, -1)));
});
