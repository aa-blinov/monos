// Which agent commands this computer has. The page sends the names it knows; this module answers with the
// ones that resolve. The shell is asked first, because it reads the person's profile and sees what their own
// terminal sees (nvm, Homebrew, ~/.local/bin); an app started from the Dock has a bare PATH. The folders of PATH
// and a few usual homes of CLIs are checked as well, in case the shell is slow or is not a POSIX one.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const SAFE_COMMAND = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_COMMANDS = 64;
const SHELL_TIMEOUT_MS = 4000;
const MARK = 'MONOS_FOUND:';
const POSIX_SHELLS = new Set(['zsh', 'bash', 'sh', 'dash', 'ksh']);

/** Names that are safe to hand to a shell as words: the page's list is data, never a command. */
function safeCommands(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((item) => typeof item === 'string' && SAFE_COMMAND.test(item)))].slice(0, MAX_COMMANDS);
}

function candidateDirs(env, home, platform) {
  const sep = platform === 'win32' ? ';' : ':';
  const fromPath = String(env.PATH || env.Path || '').split(sep).filter(Boolean);
  const usual = platform === 'win32'
    ? [path.join(env.APPDATA || '', 'npm'), path.join(env.LOCALAPPDATA || '', 'Programs')]
    : [
        '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin',
        path.join(home, '.local/bin'), path.join(home, '.claude/local'), path.join(home, '.bun/bin'),
        path.join(home, '.cargo/bin'), path.join(home, '.npm-global/bin'), path.join(home, 'go/bin'),
      ];
  return [...new Set([...fromPath, ...usual])].filter((dir) => dir && !dir.startsWith('.'));
}

function findInDirs(commands, dirs, { platform, fsLike }) {
  const extensions = platform === 'win32' ? ['.exe', '.cmd', '.bat', '.ps1', ''] : [''];
  const found = [];
  for (const command of commands) {
    const hit = dirs.some((dir) => extensions.some((ext) => {
      try {
        const file = path.join(dir, command + ext);
        fsLike.accessSync(file, fsLike.constants.X_OK);
        return fsLike.statSync(file).isFile();
      } catch {
        return false;
      }
    }));
    if (hit) found.push(command);
  }
  return found;
}

function findViaShell(commands, { shell, env, spawnImpl, timeoutMs }) {
  return new Promise((resolve) => {
    if (!shell || !POSIX_SHELLS.has(path.basename(shell))) return resolve([]);
    const script = `for c in "$@"; do command -v "$c" >/dev/null 2>&1 && echo "${MARK}$c"; done`;
    // -i as well as -l: a PATH set up in .zshrc or .bashrc (nvm, pnpm) is what the terminal tab has.
    // Spawned and collected by hand, with our own timer: execFile's timeout kills the shell, but its
    // callback waits for every inherited stdout pipe to close — a background job from an interactive
    // rc inherits the pipe and would hold the answer (and the page's agent list) past the budget.
    let child;
    try {
      child = (spawnImpl || spawn)(shell, ['-l', '-i', '-c', script, 'monos-detect', ...commands], { env, windowsHide: true });
    } catch {
      return resolve([]);
    }
    let out = '';
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const lines = out.split('\n');
      resolve(lines.filter((line) => line.startsWith(MARK)).map((line) => line.slice(MARK.length).trim()));
    };
    // This timer settles an awaited Promise, so it stays ref'ed until finish() clears it.
    // Unref'ing it would let the event loop drain first and Node would cancel the pending
    // answer: 'Promise resolution is still pending but the event loop has already resolved'.
    const timer = setTimeout(() => {
      finish();
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }, timeoutMs);
    child.stdout?.setEncoding?.('utf8');
    child.stdout?.on('data', (chunk) => {
      out += chunk;
      if (out.length > 65536) out = out.slice(-65536);
    });
    child.on('error', finish);
    child.on('close', finish);
  });
}

/**
 * @param {unknown} requested the commands the page asks about
 * @param {{ env?: object, shell?: string, platform?: string, home?: string, spawnImpl?: Function, fsLike?: object, timeoutMs?: number }} [options]
 * @returns {Promise<string[]>} the requested commands that exist here, in the order asked
 */
async function detectAgents(requested, options = {}) {
  const commands = safeCommands(requested);
  if (!commands.length) return [];
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const home = options.home || os.homedir();
  const viaDirs = findInDirs(commands, candidateDirs(env, home, platform), { platform, fsLike: options.fsLike || fs });
  const viaShell = platform === 'win32'
    ? []
    : await findViaShell(commands, {
        shell: options.shell || env.SHELL,
        env,
        spawnImpl: options.spawnImpl,
        timeoutMs: options.timeoutMs || SHELL_TIMEOUT_MS,
      });
  const found = new Set([...viaDirs, ...viaShell]);
  return commands.filter((command) => found.has(command));
}

module.exports = { detectAgents, safeCommands, candidateDirs };
