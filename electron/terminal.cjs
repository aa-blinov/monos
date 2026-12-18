// The agent terminal: real shells for the window, run by this (main) process with node-pty.
//
// The shell never leaves this device. The page reaches it only through the preload bridge
// (window.monosTerminal), over IPC that answers this app's own window and nothing else; the backend
// has no terminal route, so a browser or a phone that opens the notes over Wi-Fi has no way in.
const fs = require('node:fs');
const path = require('node:path');
const { resolveSessionCwd } = require('./terminal-cwd.cjs');
const { detectAgents } = require('./agent-detect.cjs');

const MAX_SESSIONS = 8;
// Output is sent to the page at most once a frame: a busy agent writes thousands of small chunks.
const FLUSH_MS = 16;

function defaultShell() {
  if (process.platform === 'win32') return { file: process.env.COMSPEC || 'powershell.exe', args: [] };
  // A login shell reads the person's profile: an app started from the Dock or Finder has a bare PATH,
  // and their agent CLI would not be found without it.
  return { file: process.env.SHELL || (fs.existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/bash'), args: ['-l'] };
}

function shellEnv() {
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Monos', MONOS_TERMINAL: '1' };
  // Apps started from the Dock get no locale; without one, shells and CLIs mangle non-ASCII text.
  if (!env.LANG && process.platform !== 'win32') env.LANG = 'en_US.UTF-8';
  // The packaged app's own ELECTRON_* variables would make a node-based CLI start as Electron.
  delete env.ELECTRON_RUN_AS_NODE;
  // Started from inside another Claude Code session (a terminal running it, an agent's tools), the app inherits
  // that session's markers; the agent launched here would take itself for a sub-session and stop keeping its
  // transcript. The terminal here is the person's own: it starts clean of them.
  for (const key of Object.keys(env)) {
    if (key === 'CLAUDECODE' || key.startsWith('CLAUDE_CODE_')) delete env[key];
  }
  return env;
}

/**
 * @param {{ ipcMain: Electron.IpcMain, getWindow: () => Electron.BrowserWindow | null, getOrigin: () => string, getCwd: () => string }} options
 */
function safeRealpath(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return target;
  }
}

function registerTerminal({ ipcMain, getWindow, getOrigin, getCwd, ptyImpl = null, killEscalationMs = 1000 }) {
  let pty = null;
  const sessions = new Map();
  let nextId = 1;

  // Only this app's window, showing this app's page, may drive a shell.
  function trusted(event) {
    const win = getWindow();
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return false;
    try {
      return new URL(event.senderFrame?.url || '').origin === getOrigin();
    } catch {
      return false;
    }
  }

  // Kill means the shell and whatever it started are gone, the session is forgotten at once, and a
  // program that ignores the first signal is escalated to SIGKILL instead of outliving its tab.
  function killSession(session) {
    if (!session) return;
    if (session.timer) clearTimeout(session.timer);
    const proc = session.proc;
    try { proc.kill(); } catch { /* already gone */ }
    const pid = proc.pid;
    setTimeout(() => {
      // The session's own exit is the word: if it exited, signalling its old pid a second later could
      // hit an unrelated process that reused the number. Only a session that has not exited is escalated.
      if (!session.exited) {
        let escalated = false;
        // On POSIX a shell that ignores SIGHUP leaves its foreground program behind outside the pty
        // master; the process group (−pid) takes the lot. Never our own group (the fake-pty tests run
        // with pid === process.pid), and never on Windows, where negative pids are not groups.
        if (process.platform !== 'win32' && pid && pid !== process.pid) {
          try { process.kill(-pid, 'SIGKILL'); escalated = true; } catch { /* not a group leader: fall through */ }
        }
        if (!escalated) {
          try { proc.kill('SIGKILL'); } catch { /* already gone */ }
        }
      }
      try { proc.destroy?.(); } catch { /* already gone */ }
    }, killEscalationMs).unref?.();
  }

  function send(channel, ...args) {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
  }

  ipcMain.handle('terminal:create', (event, options = {}) => {
    if (!trusted(event)) throw new Error('Not allowed');
    if (sessions.size >= MAX_SESSIONS) throw new Error('Too many terminals');
    pty ??= ptyImpl || require('node-pty');
    const { file, args } = defaultShell();
    const root = getCwd();
    const cwd = resolveSessionCwd(root, options.folder);
    // A folder that vanished between the check and the spawn is a failure the page shows, never a
    // silent change of workplace: an agent started at home edits home files while the tab says vault.
    if (!fs.existsSync(cwd)) throw new Error('Folder is gone');
    const id = nextId++;
    const proc = pty.spawn(file, args, {
      name: 'xterm-256color',
      cols: Math.max(20, Math.min(500, Number(options.cols) || 80)),
      rows: Math.max(5, Math.min(200, Number(options.rows) || 24)),
      cwd,
      env: shellEnv(),
    });
    const session = { proc, buffer: '', timer: null, shell: file, exited: false };
    proc.onData((data) => {
      session.buffer += data;
      if (session.timer) return;
      session.timer = setTimeout(() => {
        session.timer = null;
        const chunk = session.buffer;
        session.buffer = '';
        send('terminal:data', id, chunk);
      }, FLUSH_MS);
    });
    proc.onExit(({ exitCode }) => {
      session.exited = true;
      if (session.timer) clearTimeout(session.timer);
      if (session.buffer) send('terminal:data', id, session.buffer);
      sessions.delete(id);
      send('terminal:exit', id, exitCode);
    });
    sessions.set(id, session);
    const realCwd = safeRealpath(cwd);
    const realRoot = safeRealpath(root);
    return {
      id,
      cwd: path.basename(realCwd),
      root,
      folder: path.relative(realRoot, realCwd).split(path.sep).join('/'),
      shell: path.basename(file),
    };
  });

  ipcMain.on('terminal:write', (event, id, data) => {
    if (!trusted(event) || typeof data !== 'string') return;
    sessions.get(id)?.proc.write(data);
  });

  ipcMain.on('terminal:resize', (event, id, cols, rows) => {
    if (!trusted(event)) return;
    const session = sessions.get(id);
    if (!session) return;
    try {
      session.proc.resize(Math.max(20, Math.min(500, cols | 0)), Math.max(5, Math.min(200, rows | 0)));
    } catch {
      // the shell exited between the resize and now
    }
  });

  // What runs in the foreground now: the shell, or a program started in it (an agent). The page decides from
  // this whether to start the agent or to type into the one that is already running.
  ipcMain.handle('terminal:process', (event, id) => {
    if (!trusted(event)) return null;
    const session = sessions.get(id);
    if (!session) return null;
    try {
      return { process: path.basename(String(session.proc.process || '')), shell: path.basename(session.shell) };
    } catch {
      return null;
    }
  });

  // Which of the agents the page knows are installed here; the names are checked as plain words before they
  // reach a shell (`agent-detect.cjs`).
  ipcMain.handle('agents:detect', (event, commands) => {
    if (!trusted(event)) return [];
    return detectAgents(commands, { env: shellEnv() });
  });

  ipcMain.on('terminal:kill', (event, id) => {
    if (!trusted(event)) return;
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    killSession(session);
  });

  /** Ends every shell: the window closed or the app quits. */
  return function killAll() {
    for (const session of sessions.values()) killSession(session);
    sessions.clear();
  };
}

module.exports = { registerTerminal, shellEnv };
