import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DICTATION_LANG_ORDER,
  hasAltMod,
  hasPrimaryMod,
  matchesCodeOrKey,
  nextDictationLang,
  resolveEditorShortcut,
} from './keyboard-shortcuts.js';

const baseCtx = {
  hasOpenModal: false,
  dictationStatus: 'idle',
  dictationAvailable: true,
  sourceAvailable: true,
  showFormatToolbarToggle: true,
  outlineAvailable: true,
  showCommentsButton: true,
};

test('hasPrimaryMod and hasAltMod separate Ctrl/Cmd from Alt', () => {
  assert.equal(hasPrimaryMod({ ctrlKey: true, altKey: false }), true);
  assert.equal(hasPrimaryMod({ metaKey: true, altKey: false }), true);
  assert.equal(hasPrimaryMod({ ctrlKey: true, altKey: true }), false);
  assert.equal(hasAltMod({ altKey: true, ctrlKey: false, metaKey: false, shiftKey: false }), true);
  assert.equal(hasAltMod({ altKey: true, shiftKey: true }), false);
  assert.equal(hasAltMod({ altKey: true, ctrlKey: true }), false);
});

test('matchesCodeOrKey handles Cyrillic layouts via code and synthetic events via key', () => {
  assert.equal(matchesCodeOrKey({ code: 'KeyM', key: 'ь' }, 'KeyM', 'm'), true);
  assert.equal(matchesCodeOrKey({ code: 'KeyS', key: 'ы' }, 'KeyS', 's'), true);
  assert.equal(matchesCodeOrKey({ code: '', key: 'M' }, 'KeyM', 'm'), true);
  assert.equal(matchesCodeOrKey({ code: 'KeyK', key: 'л' }, 'KeyM', 'm'), false);
});

test('nextDictationLang cycles auto -> ru -> en -> uk -> auto and includes recent extra langs', () => {
  assert.deepEqual(DICTATION_LANG_ORDER, ['auto', 'ru', 'en', 'uk']);
  assert.equal(nextDictationLang('auto'), 'ru');
  assert.equal(nextDictationLang('ru'), 'en');
  assert.equal(nextDictationLang('en'), 'uk');
  assert.equal(nextDictationLang('uk'), 'auto');
  assert.equal(nextDictationLang('uk', ['de', 'ja']), 'de');
  assert.equal(nextDictationLang('de', ['de', 'ja']), 'ja');
  assert.equal(nextDictationLang('ja', ['de', 'ja']), 'auto');
  assert.equal(nextDictationLang('unknown'), 'auto');
});

test('resolveEditorShortcut resolves Ctrl/Cmd+S and Ctrl/Cmd+Enter', () => {
  assert.equal(resolveEditorShortcut({ ctrlKey: true, code: 'KeyS', key: 'ы' }, baseCtx), 'save');
  assert.equal(resolveEditorShortcut({ metaKey: true, code: 'KeyS', key: 's' }, { ...baseCtx, hasOpenModal: true }), 'save');
  assert.equal(resolveEditorShortcut({ ctrlKey: true, key: 'Enter' }, baseCtx), null);
  assert.equal(
    resolveEditorShortcut({ ctrlKey: true, key: 'Enter' }, { ...baseCtx, dictationStatus: 'listening' }),
    'dictation-finish',
  );
  assert.equal(
    resolveEditorShortcut({ ctrlKey: true, key: 'Enter' }, { ...baseCtx, dictationStatus: 'listening', hasOpenModal: true }),
    null,
  );
});

test('resolveEditorShortcut resolves browser-safe Alt editor shortcuts on RU and EN layouts', () => {
  assert.equal(resolveEditorShortcut({ altKey: true, code: 'KeyM', key: 'ь' }, baseCtx), 'dictation-toggle');
  assert.equal(
    resolveEditorShortcut({ altKey: true, code: 'KeyM', key: 'm' }, { ...baseCtx, dictationAvailable: false }),
    null,
  );
  assert.equal(
    resolveEditorShortcut({ altKey: true, code: 'KeyM', key: 'm' }, { ...baseCtx, dictationAvailable: false, dictationStatus: 'listening' }),
    'dictation-toggle',
  );
  assert.equal(resolveEditorShortcut({ altKey: true, code: 'KeyL', key: 'д' }, baseCtx), null);
  assert.equal(
    resolveEditorShortcut({ altKey: true, code: 'KeyL', key: 'д' }, { ...baseCtx, dictationStatus: 'listening' }),
    'dictation-next-lang',
  );
  assert.equal(resolveEditorShortcut({ altKey: true, code: 'KeyS', key: 'ы' }, baseCtx), 'toggle-split');
  assert.equal(resolveEditorShortcut({ altKey: true, code: 'KeyT', key: 'е' }, baseCtx), 'toggle-format-toolbar');
  assert.equal(resolveEditorShortcut({ altKey: true, code: 'KeyO', key: 'щ' }, baseCtx), 'toggle-outline');
  assert.equal(resolveEditorShortcut({ altKey: true, code: 'KeyC', key: 'с' }, baseCtx), 'toggle-comments');
  assert.equal(resolveEditorShortcut({ altKey: true, code: 'KeyS', key: 's' }, { ...baseCtx, hasOpenModal: true }), null);
  assert.equal(resolveEditorShortcut({ altKey: true, code: 'KeyS', key: 's', isComposing: true }, baseCtx), null);
  assert.equal(resolveEditorShortcut({ altKey: true, code: 'KeyS', key: 's', defaultPrevented: true }, baseCtx), null);
});
