// The preload bridges and the main process are two halves of one contract: every channel the page
// sends must have a handler in main/terminal, and every channel main sends must have a listener the
// preload registered. A typo in either half passes every other test and fails only at runtime, in
// the packaged app, where nobody is watching. This test reads both sides statically.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8');
const localPreload = read('preload.cjs');
const cloudPreload = read('cloud-preload.cjs');
const mainAndTerminal = `${read('main.cjs')}\n${read('terminal.cjs')}`;

const channels = (text, pattern) => new Set([...text.matchAll(pattern)].map((m) => m[1] || m[2]));

test('every channel the local and cloud preloads send has a handler in the main process', () => {
  const handledInMain = channels(mainAndTerminal, /ipcMain\.(?:handle|on)\(\s*(?:'([^']+)'|"([^"]+)")/g);
  for (const [name, source] of [['preload.cjs', localPreload], ['cloud-preload.cjs', cloudPreload]]) {
    const sentByPage = channels(source, /ipcRenderer\.(?:invoke|send)\(\s*(?:'([^']+)'|"([^"]+)")/g);
    const missing = [...sentByPage].filter((channel) => !handledInMain.has(channel)).sort();
    assert.deepEqual(missing, [], `${name} sends channels nobody handles: ${missing.join(', ')}`);
  }
});

test('every channel the main process sends has a listener in the local preload', () => {
  const sentByMain = channels(mainAndTerminal, /(?:webContents\.send|(?<![\w.])send)\(\s*(?:'([^']+)'|"([^"]+)")/g);
  const heardByPage = channels(localPreload, /listen\(\s*(?:'([^']+)'|"([^"]+)")/g);
  const missing = [...sentByMain].filter((channel) => !heardByPage.has(channel)).sort();
  assert.deepEqual(missing, [], `main sends channels the local preload never listens for: ${missing.join(', ')}`);
});

test('the local bridge surface is exactly the four known bridges', () => {
  const bridges = [...localPreload.matchAll(/exposeInMainWorld\((?:'([^']+)'|"([^"]+)")/g)].map((m) => m[1] || m[2]).sort();
  assert.deepEqual(bridges, ['monosDesktop', 'monosMenu', 'monosTerminal', 'monosWindow']);
});

test('the cloud preload exposes only monosDesktop and monosWindow with zero local shell/fs channels', () => {
  const bridges = [...cloudPreload.matchAll(/exposeInMainWorld\((?:'([^']+)'|"([^"]+)")/g)].map((m) => m[1] || m[2]).sort();
  assert.deepEqual(bridges, ['monosDesktop', 'monosWindow']);
  for (const forbidden of ['terminal:', 'agents:', 'reveal-in-finder', 'open-path', 'open-dropped-note', 'monosTerminal', 'monosMenu']) {
    assert.equal(cloudPreload.includes(forbidden), false, `cloud-preload.cjs must never reference ${forbidden}`);
  }
});

test('IPC channels are string literals on both sides of the bridge', () => {
  // A channel passed through a variable is invisible to the extraction above (both halves would agree
  // on the omission); refuse it at the source instead.
  const callSite = /\b(?:ipcRenderer\.(?:invoke|send)|ipcMain\.(?:handle|on)|webContents\.send|exposeInMainWorld)\(\s*(?![`'"])/;
  for (const [name, text] of [['preload.cjs', localPreload], ['cloud-preload.cjs', cloudPreload], ['main.cjs + terminal.cjs', mainAndTerminal]]) {
    const offenders = text.split('\n')
      .filter((line) => callSite.test(line) && !line.includes('webContents.send(channel'))
      .map((line) => line.trim());
    assert.deepEqual(offenders, [], `${name} passes a non-literal IPC channel: ${offenders.join(' | ')}`);
  }
});
