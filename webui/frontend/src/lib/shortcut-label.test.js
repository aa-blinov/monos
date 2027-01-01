import test from 'node:test';
import assert from 'node:assert/strict';
import { platformKeys, shortcutLabel } from './shortcut-label.js';

test('вне macOS подпись остаётся как написана', () => {
  assert.equal(shortcutLabel('Ctrl+K', false), 'Ctrl+K');
  assert.equal(shortcutLabel('Ctrl+Shift+F', false), 'Ctrl+Shift+F');
  assert.equal(shortcutLabel('Alt+M', false), 'Alt+M');
});

test('на macOS Ctrl становится ⌘, Shift становится ⇧, Alt становится ⌥', () => {
  assert.equal(shortcutLabel('Ctrl+K', true), '⌘K');
  assert.equal(shortcutLabel('Ctrl+Shift+F', true), '⌘⇧F');
  assert.equal(shortcutLabel('Ctrl+S', true), '⌘S');
  assert.equal(shortcutLabel('Alt+M', true), '⌥M');
  assert.equal(shortcutLabel('Alt+L', true), '⌥L');
});

test('platformKeys переводит ⌥ в Alt+ вне macOS', () => {
  assert.equal(platformKeys('⌥M', true), '⌥M');
  assert.equal(platformKeys('⌥M', false), 'Alt+M');
  assert.equal(platformKeys('⌘N или ⌥N', false), 'Ctrl+N или Alt+N');
});

test('пустое значение не падает', () => {
  assert.equal(shortcutLabel('', true), '');
  assert.equal(shortcutLabel(undefined, false), '');
});

test('detectPlatform называет систему, на которой открыта страница', async () => {
  const { detectPlatform } = await import('./shortcut-label.js');
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const set = (platform) => Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { platform, userAgent: '' } });
  try {
    set('MacIntel');
    assert.equal(detectPlatform(), 'mac');
    set('Win32');
    assert.equal(detectPlatform(), 'windows');
    set('Linux x86_64');
    assert.equal(detectPlatform(), 'linux');
  } finally {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else delete globalThis.navigator;
  }
});
