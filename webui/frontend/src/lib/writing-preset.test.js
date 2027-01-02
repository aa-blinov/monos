import assert from 'node:assert/strict';
import test from 'node:test';
import { WRITING_PRESET, applyWritingPreset } from './writing-preset.js';

// The preset is one set of values, not a list repeated at each place that offers it: a part added here reaches the
// Settings button and the button over the text without either of them being edited.
function spyStores() {
  /** @type {Record<string, string[]>} */
  const written = {};
  const stores = {};
  for (const key of Object.keys(WRITING_PRESET)) {
    written[key] = [];
    stores[key] = { set: (value) => written[key].push(value) };
  }
  return { stores, written };
}

test('пресет для письма: засечки, мера около 65 знаков, обычный интерлиньяж', () => {
  assert.equal(WRITING_PRESET.fontFamily, 'Source Serif 4');
  assert.equal(WRITING_PRESET.contentWidth, 'narrow');
  assert.equal(WRITING_PRESET.lineHeight, 'normal');
  assert.equal(WRITING_PRESET.editorFontSize, 'md');
});

test('пресет выставляет каждую свою часть ровно один раз', () => {
  const { stores, written } = spyStores();
  applyWritingPreset(stores);
  for (const key of Object.keys(WRITING_PRESET)) {
    assert.deepEqual(written[key], [WRITING_PRESET[key]], `${key} is written once`);
  }
});

test('стор, которого нет, не роняет нажатие', () => {
  const { stores } = spyStores();
  delete stores.lineHeight;
  assert.doesNotThrow(() => applyWritingPreset(stores));
});

test('пресет не уменьшает уже выбранный крупный кегль lg или xl', () => {
  for (const current of ['lg', 'xl']) {
    const { stores, written } = spyStores();
    stores.editorFontSize = {
      subscribe: (fn) => { fn(current); return () => {}; },
      set: (value) => written.editorFontSize.push(value),
    };
    applyWritingPreset(stores);
    assert.deepEqual(written.editorFontSize, [], `should preserve ${current}`);
  }
});
