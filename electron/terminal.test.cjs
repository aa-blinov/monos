// The terminal session lifecycle against a fake pty: spawn in the checked folder, data flushed to
// the page, write/resize/process delegation, and kill that forgets the session and escalates. The
// main process itself (window, menu) stays covered by the bridge contract test and acceptance.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { registerTerminal } = require('./terminal.cjs');

const ORIGIN = 'http://127.0.0.1:8120';

function fakeProc() {
  const proc = new EventEmitter();
  proc.pid = process.pid; // alive for the escalation check in kill
  proc.kills = [];
  proc.destroyed = false;
  proc.writes = [];
  proc.resizes = [];
  proc.process = '/bin/zsh';
  proc.onData = (cb) => { proc._onData = cb; };
  proc.onExit = (cb) => { proc._onExit = cb; };
  proc.write = (data) => proc.writes.push(data);
  proc.resize = (cols, rows) => proc.resizes.push([cols, rows]);
  proc.kill = (signal) => proc.kills.push(signal || 'SIGHUP');
  proc.destroy = () => { proc.destroyed = true; };
  proc.emitData = (data) => proc._onData?.(data);
  proc.emitExit = (code) => proc._onExit?.({ exitCode: code });
  return proc;
}

function setup({ ptyImpl, cwd } = {}) {
  const notesDir = cwd || fs.mkdtempSync(path.join(os.tmpdir(), 'monos-terminal-'));
  const sent = [];
  const win = {
    webContents: { send: (channel, ...args) => sent.push([channel, ...args]) },
    isDestroyed: () => false,
  };
  const handlers = new Map();
  const listeners = new Map();
  const ipcMain = {
    handle: (channel, fn) => handlers.set(channel, fn),
    on: (channel, fn) => listeners.set(channel, fn),
  };
  const procs = [];
  const defaultPty = {
    spawn: (file, args, options) => {
      const proc = fakeProc();
      proc.file = file;
      proc.args = args;
      proc.options = options;
      procs.push(proc);
      return proc;
    },
  };
  const killAll = registerTerminal({
    ipcMain,
    getWindow: () => win,
    getOrigin: () => ORIGIN,
    getCwd: () => notesDir,
    ptyImpl: ptyImpl || defaultPty,
    killEscalationMs: 20,
  });
  const event = (sender = win.webContents) => ({ sender, senderFrame: { url: `${ORIGIN}/` } });
  return { notesDir, sent, win, handlers, listeners, procs, event, killAll };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('create spawns in the folder, reports it, and data flows both ways', async () => {
  const { notesDir, handlers, listeners, procs, sent, event, killAll } = setup();
  fs.mkdirSync(path.join(notesDir, 'Work'), { recursive: true });
  const created = handlers.get('terminal:create')(event(), { cols: 100, rows: 30, folder: 'Work' });
  assert.equal(procs.length, 1);
  assert.equal(procs[0].options.cwd, path.join(notesDir, 'Work'));
  assert.equal(procs[0].options.cols, 100);
  assert.equal(created.folder, 'Work');

  listeners.get('terminal:write')(event(), created.id, 'ls\n');
  assert.deepEqual(procs[0].writes, ['ls\n']);
  listeners.get('terminal:resize')(event(), created.id, 120, 40);
  assert.deepEqual(procs[0].resizes, [[120, 40]]);
  assert.deepEqual(handlers.get('terminal:process')(event(), created.id), { process: 'zsh', shell: path.basename(procs[0].file) });

  procs[0].emitData('hello');
  await sleep(30);
  assert.deepEqual(sent.at(-1), ['terminal:data', created.id, 'hello']);

  procs[0].emitExit(3);
  assert.deepEqual(sent.at(-1), ['terminal:exit', created.id, 3]);
  assert.equal(handlers.get('terminal:process')(event(), created.id), null, 'session forgotten on exit');
  killAll();
});

test('kill forgets the session at once and escalates a process that ignores the first signal', async () => {
  const { handlers, listeners, procs, event, killAll } = setup();
  const created = handlers.get('terminal:create')(event(), {});
  listeners.get('terminal:kill')(event(), created.id);
  assert.equal(handlers.get('terminal:process')(event(), created.id), null, 'session gone immediately');
  await sleep(60);
  assert.ok(procs[0].kills.includes('SIGKILL'), `kills: ${procs[0].kills}`);
  assert.equal(procs[0].destroyed, true);
  killAll();
});

test('a folder that is gone is refused instead of spawning the shell at home', () => {
  const { notesDir, handlers, procs, event, killAll } = setup();
  fs.mkdirSync(path.join(notesDir, 'Gone'), { recursive: true });
  fs.rmSync(path.join(notesDir, 'Gone'), { recursive: true, force: true });
  // resolveSessionCwd falls back to the notes folder for a missing name; a notes folder that itself
  // is gone (deleted under the running app) must not spawn anywhere.
  const missing = setup({ cwd: path.join(notesDir, 'no-such-root') });
  assert.throws(() => missing.handlers.get('terminal:create')(missing.event(), {}), /Folder is gone/);
  assert.equal(missing.procs.length, 0);
  assert.equal(procs.length, 0);
  killAll();
  missing.killAll();
});

test('another window or another origin cannot drive a shell', () => {
  const { handlers, event, killAll } = setup();
  const stranger = { /* a different webContents: a child window, a navigated frame */ };
  assert.throws(() => handlers.get('terminal:create')({ sender: stranger, senderFrame: { url: `${ORIGIN}/` } }, {}), /Not allowed/);
  assert.throws(
    () => handlers.get('terminal:create')({ sender: event().sender, senderFrame: { url: 'https://evil.example/' } }, {}),
    /Not allowed/,
  );
  killAll();
});

test('killAll ends every session', async () => {
  const { handlers, procs, event, killAll } = setup();
  handlers.get('terminal:create')(event(), {});
  handlers.get('terminal:create')(event(), {});
  killAll();
  await sleep(60);
  assert.equal(procs.length, 2);
  assert.ok(procs.every((proc) => proc.destroyed), 'both pty masters destroyed');
});
