import test from 'node:test';
import assert from 'node:assert/strict';
import { keyboardIsUp, watchKeyboard } from './keyboard-state.js';

test('the keyboard is up only with a focused field and a visible area that lost a keyboard of height', () => {
  assert.equal(keyboardIsUp({ layoutHeight: 844, visibleHeight: 500, editableFocused: true }), true);
  assert.equal(keyboardIsUp({ layoutHeight: 844, visibleHeight: 500, editableFocused: false }), false);
  assert.equal(keyboardIsUp({ layoutHeight: 844, visibleHeight: 800, editableFocused: true }), false);
});

test('the root is marked while the keyboard is up and cleared when it goes', () => {
  const listeners = {};
  const viewport = { height: 844, addEventListener: (name, fn) => { listeners[name] = fn; }, removeEventListener() {} };
  const attributes = new Set();
  const styles = new Map();
  const doc = {
    activeElement: { matches: () => true },
    documentElement: {
      setAttribute: (name) => attributes.add(name),
      removeAttribute: (name) => attributes.delete(name),
      style: {
        setProperty: (name, value) => styles.set(name, value),
        removeProperty: (name) => styles.delete(name),
      },
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const stop = watchKeyboard({ innerHeight: 844, visualViewport: viewport }, doc);
  viewport.height = 480.4;
  listeners.resize();
  assert.equal(attributes.has('data-keyboard'), true);
  assert.equal(styles.get('--visual-viewport-height'), '480px');
  viewport.height = 844;
  listeners.resize();
  assert.equal(attributes.has('data-keyboard'), false);
  assert.equal(styles.has('--visual-viewport-height'), false);
  viewport.height = 500;
  listeners.resize();
  stop();
  assert.equal(attributes.has('data-keyboard'), false);
  assert.equal(styles.has('--visual-viewport-height'), false);
});

test('a browser without a visual viewport is left alone', () => {
  assert.equal(typeof watchKeyboard({ innerHeight: 800 }, {}), 'function');
});

test('a focused dialog field updates visual viewport height without marking data-keyboard', () => {
  const listeners = {};
  const viewport = { height: 844, addEventListener: (name, fn) => { listeners[name] = fn; }, removeEventListener() {} };
  const attributes = new Set(['data-keyboard']);
  const styles = new Map();
  const doc = {
    activeElement: { matches: () => true, closest: (sel) => sel.includes('[role="dialog"]') },
    documentElement: {
      setAttribute: (name) => attributes.add(name),
      removeAttribute: (name) => attributes.delete(name),
      style: {
        setProperty: (name, value) => styles.set(name, value),
        removeProperty: (name) => styles.delete(name),
      },
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const stop = watchKeyboard({ innerHeight: 844, visualViewport: viewport }, doc);
  viewport.height = 460;
  listeners.resize();
  assert.equal(attributes.has('data-keyboard'), false);
  assert.equal(styles.get('--visual-viewport-height'), '460px');
  stop();
  assert.equal(styles.has('--visual-viewport-height'), false);
});
