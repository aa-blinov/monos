// The preload bridge and the main process are two halves of one contract: every channel the page
// sends must have a handler in main/terminal, and every channel main sends must have a listener the
// preload registered. A typo in either half passes every other test and fails only at runtime, in
// the packaged app, where nobody is watching. This test reads both sides statically.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8');
const preload = read('preload.cjs');
const mainAndTerminal = `${read('main.cjs')}\n${read('terminal.cjs')}`;

const channels = (text, pattern) => new Set([...text.matchAll(pattern)].map((m) => m[1]));

test('every channel the page sends has a handler in the main process', () => {
  const sentByPage = channels(preload, /ipcRenderer\.(?:invoke|send)\(\s*'([^']+)'/g);
  const handledInMain = channels(mainAndTerminal, /ipcMain\.(?:handle|on)\(\s*'([^']+)'/g);
  const missing = [...sentByPage].filter((channel) => !handledInMain.has(channel)).sort();
  assert.deepEqual(missing, [], `preload sends channels nobody handles: ${missing.join(', ')}`);
});

test('every channel the main process sends has a listener in the preload', () => {
  const sentByMain = channels(mainAndTerminal, /(?:webContents\.send|(?<![\w.])send)\(\s*'([^']+)'/g);
  const heardByPage = channels(preload, /listen\(\s*'([^']+)'/g);
  const missing = [...sentByMain].filter((channel) => !heardByPage.has(channel)).sort();
  assert.deepEqual(missing, [], `main sends channels the preload never listens for: ${missing.join(', ')}`);
});

test('the bridge surface is exactly the three known bridges', () => {
  const bridges = [...preload.matchAll(/exposeInMainWorld\('([^']+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(bridges, ['monosMenu', 'monosTerminal', 'monosWindow']);
});
