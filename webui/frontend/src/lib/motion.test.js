import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { panelSide, scrollBehavior, sidePanel } from './motion.js';
import { globalOverlayMotion } from '../../svelte.config.js';

const withWindow = (win, fn) => {
  globalThis.window = win;
  try {
    return fn();
  } finally {
    delete globalThis.window;
  }
};

test('scrollBehavior: без window (сборка, тесты) — плавно', () => {
  assert.equal(scrollBehavior(), 'smooth');
});

test('scrollBehavior: без запроса меньше движения — плавно', () => {
  withWindow({ matchMedia: () => ({ matches: false }) }, () => {
    assert.equal(scrollBehavior(), 'smooth');
  });
});

test('scrollBehavior: при prefers-reduced-motion: reduce — сразу, без анимации', () => {
  withWindow({
    matchMedia: (query) => ({ matches: query === '(prefers-reduced-motion: reduce)' }),
  }, () => {
    assert.equal(scrollBehavior(), 'auto');
  });
});

test('panelSide: панель над подвалом растёт вверх, под шапкой вниз', () => {
  assert.equal(panelSide('mobile-property-panel absolute bottom-full left-0'), 'top');
  assert.equal(panelSide('absolute top-full right-0'), 'bottom');
  assert.equal(panelSide(), 'bottom');
});

test('sidePanel: рядом со страницей проявляется, поверх неё выезжает от края', () => {
  const media = (covers) => ({ matchMedia: (query) => ({ matches: covers && !/reduced-motion/.test(query) }) });
  withWindow(media(false), () => assert.match(sidePanel({}).css(0, 1), /opacity/));
  withWindow(media(true), () => assert.match(sidePanel({}).css(0, 1), /translateX/));
  // Меньше движения: состояние меняется сразу.
  withWindow({ matchMedia: () => ({ matches: true }) }, () => assert.equal(sidePanel({}).duration, 0));
});

test('диалоги кита играют вход и выход, кто бы их ни смонтировал', () => {
  for (const name of ['Modal', 'BottomSheet', 'Drawer']) {
    const filename = fileURLToPath(new URL(`../../node_modules/@monos/ui/src/components/${name}.svelte`, import.meta.url));
    const { code } = globalOverlayMotion.markup({ content: readFileSync(filename, 'utf8'), filename });
    const motions = code.match(/\b(in|out):(fade|rise|sheet)[|\w]*/g);
    assert.equal(motions.length, 4, `${name}: фон и панель, вход и выход`);
    assert.ok(motions.every((motion) => motion.endsWith('|global')), `${name}: ${motions}`);
  }
  assert.equal(globalOverlayMotion.markup({ content: 'in:fade', filename: '/src/components/Menu.svelte' }), undefined);
});

// Одна система держится только пока мимо неё нельзя пройти: своя длительность, кривая или keyframes в компоненте
// валят этот тест, а не вкус ревьюера.
test('ни один компонент не заводит своё движение', () => {
  const src = fileURLToPath(new URL('..', import.meta.url));
  const files = readdirSync(src, { recursive: true }).filter((file) => file.endsWith('.svelte') && !file.includes('__mocks__'));
  assert.ok(files.length > 60);
  const rules = [
    [/from 'svelte\/(transition|animate|motion|easing)'/, 'движение берут из lib/motion.js'],
    [/@monos\/ui\/motion|import \{[^}]*\b(pop|rise|fade|collapse|listFlip|sheet)\b[^}]*\} from '@monos\/ui'/, 'движение берут из lib/motion.js'],
    [/\stransition:[a-z]+[\s=|>{]/, 'in: и out: вместо transition:'],
    [/\bduration-(\d|\[)/, 'duration-fast, duration-base или ничего'],
    [/[\s"'`]ease-(in|out|linear|in-out|\[)[\s"'`]/, 'кривые кита: ease-ui-out, ease-ui-in, ease-ui-in-out'],
    [/@keyframes/, 'keyframes живут в app.css'],
    [/(transition|animation):[^;]*(\d+m?s\b|cubic-bezier|(?<!-)\bease\b(?!-))/, 'длительность и кривая из токенов'],
  ];
  const broken = [];
  for (const file of files) {
    const text = readFileSync(`${src}/${file}`, 'utf8');
    for (const [pattern, advice] of rules) {
      const found = text.match(pattern);
      if (found) broken.push(`${file}: «${found[0].trim()}» (${advice})`);
    }
    for (const name of ['pop', 'rise', 'fade', 'collapse', 'sidePanel']) {
      if (new RegExp(`\\sout:${name}\\b`).test(text) && !/\sin:/.test(text)) broken.push(`${file}: out:${name} без входа`);
    }
  }
  assert.deepEqual(broken, []);
});

// Лендинг не собирается вместе с приложением и не видит кита, поэтому держит копию токенов. Копия расходится молча.
test('лендинг двигается на тех же токенах, что приложение', () => {
  const site = readFileSync(new URL('../../../../site/style.css', import.meta.url), 'utf8');
  const kit = readFileSync(new URL('../../node_modules/@monos/ui/src/styles/tokens.css', import.meta.url), 'utf8');
  const token = (css, name) => css.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1].trim();
  for (const name of ['--ui-duration-fast', '--ui-duration-base', '--ui-ease-out']) {
    assert.ok(token(kit, name), name);
    assert.equal(token(site, name), token(kit, name), name);
  }
  const raw = site.split('\n').filter((line) => /(transition|animation)[^;]*(\d+ms|\bease\b(?!-))/.test(line.replace(/var\([^)]*\)/g, '')));
  assert.deepEqual(raw, []);
});
