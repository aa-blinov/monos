const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8');
const cloudPreload = read('cloud-preload.cjs');
const mainSource = read('main.cjs');

const channels = (text, pattern) => new Set([...text.matchAll(pattern)].map((m) => m[1] || m[2]));

test('every channel the cloud preload sends has a handler in the main process', () => {
  const handledInMain = channels(mainSource, /ipcMain\.(?:handle|on)\(\s*(?:'([^']+)'|"([^"]+)")/g);
  const sentByPage = channels(cloudPreload, /ipcRenderer\.(?:invoke|send)\(\s*(?:'([^']+)'|"([^"]+)")/g);
  const missing = [...sentByPage].filter((channel) => !handledInMain.has(channel)).sort();
  assert.deepEqual(missing, [], `cloud-preload.cjs sends channels nobody handles: ${missing.join(', ')}`);
});

test('every channel the main process sends has a listener in the cloud preload', () => {
  const sentByMain = channels(mainSource, /(?:webContents\.send|(?<![\w.])send)\(\s*(?:'([^']+)'|"([^"]+)")/g);
  const heardByPage = channels(cloudPreload, /listen\(\s*(?:'([^']+)'|"([^"]+)")/g);
  const missing = [...sentByMain].filter((channel) => !heardByPage.has(channel)).sort();
  assert.deepEqual(missing, [], `main.cjs sends channels cloud-preload.cjs never listens for: ${missing.join(', ')}`);
});

test('the cloud preload exposes only monosDesktop and monosWindow with zero local shell/fs channels', () => {
  const bridges = [...cloudPreload.matchAll(/exposeInMainWorld\((?:'([^']+)'|"([^"]+)")/g)].map((m) => m[1] || m[2]).sort();
  assert.deepEqual(bridges, ['monosDesktop', 'monosWindow']);
  for (const forbidden of ['terminal:', 'agents:', 'reveal-in-finder', 'open-path', 'open-dropped-note', 'switch-to-local', 'monosTerminal', 'monosMenu']) {
    assert.equal(cloudPreload.includes(forbidden), false, `cloud-preload.cjs must never reference ${forbidden}`);
  }
});

test('IPC channels are string literals on both sides of the bridge', () => {
  const callSite = /\b(?:ipcRenderer\.(?:invoke|send)|ipcMain\.(?:handle|on)|webContents\.send|exposeInMainWorld)\(\s*(?![`'"])/;
  for (const [name, text] of [['cloud-preload.cjs', cloudPreload], ['main.cjs', mainSource]]) {
    const offenders = text.split('\n')
      .filter((line) => callSite.test(line))
      .map((line) => line.trim());
    assert.deepEqual(offenders, [], `${name} passes a non-literal IPC channel: ${offenders.join(' | ')}`);
  }
});
