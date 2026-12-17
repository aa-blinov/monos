import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const port = Number(process.env.E2E_BACKEND_PORT || 8120);
const allowedOrigin = process.env.E2E_ALLOWED_ORIGIN || 'http://127.0.0.1:5178';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'monos-e2e-'));
const notesDir = path.join(root, 'notes');

function writeNote(relativePath, content) {
  const fullPath = path.join(notesDir, relativePath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content.trimStart(), 'utf-8');
}

fs.mkdirSync(notesDir, { recursive: true });
writeNote('Welcome.md', `---
title: "Welcome"
tags: ["release", "smoke", "mobile", "design", "review", "archive"]
---

Welcome to Monos.
This seeded note helps release smoke tests verify navigation and search.
`);
writeNote('Work/Alpha.md', `---
title: "Alpha"
tags: ["work"]
---

Alpha links to [[Welcome]] and mentions release checks.
`);
writeNote('Quick Notes/Seed.md', `---
title: "Seed"
tags: []
---

Seed quick note.
`);

try {
  execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
} catch {
  // Git-backed settings are not required for e2e smoke coverage.
}

process.env.NOTES_ROOT = root;
process.env.ALLOWED_ORIGINS = allowedOrigin;

// The seed, kept pristine beside the vault: every spec starts from it (prepareMonos posts to the
// control server below), so no spec inherits another spec's notes, settings or modes. The backend
// is stopped and started around the restore — its database file lives inside the vault being wiped.
const snapshotDir = `${root}-seed`;
fs.cpSync(root, snapshotDir, { recursive: true });

const { startServer, stopServer } = await import('../../../backend/index.js');

let resetting = null;
async function resetVault() {
  if (resetting) return resetting;
  resetting = (async () => {
    await stopServer();
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(root, { recursive: true });
    fs.cpSync(snapshotDir, root, { recursive: true });
    // The snapshot predates the first start, so it has no .data yet; the database module only
    // creates that folder at import time, which restarting in this process does not redo.
    fs.mkdirSync(path.join(root, '.data'), { recursive: true });
    // startServer registers signal handlers on every start; drop the previous round's so a long
    // suite does not accumulate listeners (and duplicate shutdowns).
    process.removeAllListeners('SIGINT');
    process.removeAllListeners('SIGTERM');
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    await startServer({ port });
    await fetch(`http://127.0.0.1:${port}/api/device`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'E2E' }),
    });
  })().finally(() => { resetting = null; });
  return resetting;
}

// The reset control channel lives on the port next door, before the backend starts, so it is
// listening before any spec can call it.
const control = http.createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/reset') {
    try {
      await resetVault();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end(String(error?.message || error));
    }
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise((resolve) => control.listen(port + 1, '127.0.0.1', resolve));

await startServer({ port });
// The device is named, as after a first launch: the question is covered by its own test.
await fetch(`http://127.0.0.1:${port}/api/device`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'E2E' }),
});
console.log(`MONOS_E2E_BACKEND_READY ${root}`);

async function shutdown() {
  control.close();
  await stopServer();
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(snapshotDir, { recursive: true, force: true });
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

setInterval(() => {}, 1 << 30);
