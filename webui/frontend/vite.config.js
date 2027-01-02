import { defineConfig } from "vite";
import { coverageConfigDefaults } from "vitest/config";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { svelteTesting } from "@testing-library/svelte/vite";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

// fileURLToPath, not URL.pathname: on Windows the pathname keeps a leading slash
// ("/E:/…"), the cache looks absent, and vitest falls back to compiling the whole
// kit from source in every worker.
const kitCacheIndex = fileURLToPath(new URL("./node_modules/.cache/monos-test-kit/index.js", import.meta.url));

// The cache is used only while it matches the kit on disk (version and a content hash over the kit
// sources, recomputed the same way scripts/precompile-test-kit.mjs stamps it). A bare `vitest run`
// after a kit update would otherwise test the old kit and report green; a stale cache now falls back
// to compiling the kit from source until the next `npm test` rebuilds it.
function kitCacheFresh() {
  try {
    const stamp = JSON.parse(readFileSync(new URL("./node_modules/.cache/monos-test-kit/stamp.json", import.meta.url), "utf8"));
    const kitDir = fileURLToPath(new URL("./node_modules/@monos/ui", import.meta.url));
    const kitVersion = JSON.parse(readFileSync(path.join(kitDir, "package.json"), "utf8")).version;
    const svelteVersion = JSON.parse(readFileSync(fileURLToPath(new URL("./node_modules/svelte/package.json", import.meta.url)), "utf8")).version;
    if (stamp.kitVersion !== kitVersion || stamp.svelteVersion !== svelteVersion) return false;
    const hash = createHash("sha256");
    const files = [];
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else files.push(path.relative(path.join(kitDir, "src"), full).split(path.sep).join("/"));
      }
    };
    walk(path.join(kitDir, "src"));
    for (const rel of files.sort()) {
      hash.update(rel);
      hash.update("\0");
      hash.update(readFileSync(path.join(kitDir, "src", rel)));
      hash.update("\0");
    }
    return stamp.kitHash === hash.digest("hex");
  } catch {
    return false;
  }
}

// The Content-Security-Policy belongs to the production build: the app loads nothing
// from third parties and runs no inline script, so the policy only blocks what it
// should. In development it would also block design-review overlays and other dev
// tools that load scripts from localhost, so the dev server serves no policy.
export const CONTENT_SECURITY_POLICY = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http: https:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self' wss: ws://127.0.0.1:* ws://localhost:*; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'";

// The version is the day and the commit, "2027.1.2 (af2cf2f)": nobody bumps it, so it cannot go stale.
// It lives in the page and in version.json, not in a script, or every chunk would get a new name on each deploy.
export function buildVersion(cwd = import.meta.dirname) {
  try {
    return execFileSync("git", ["log", "-1", "--abbrev=7", "--date=format-local:%Y.%-m.%-d", "--format=%cd (%h)"], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, TZ: "UTC" },
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    const now = new Date();
    return `${now.getUTCFullYear()}.${now.getUTCMonth() + 1}.${now.getUTCDate()}`;
  }
}

function appVersion() {
  const version = buildVersion();
  return {
    name: "monos-app-version",
    transformIndexHtml(html) {
      return html.replace("</head>", `  <meta name="monos-version" content="${version}" />\n  </head>`);
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "version.json", source: `${JSON.stringify({ version })}\n` });
    },
  };
}

function contentSecurityPolicy() {
  return {
    name: "monos-content-security-policy",
    apply: "build",
    transformIndexHtml(html) {
      return html.replace("</head>", `    <meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY}" />\n  </head>`);
    },
  };
}

// The Cloud dev server answers every HTML history route (/login, /notes/<id>, …)
// with cloud.html, the way the Local dev server answers them with index.html.
// Files, /api and the entry itself pass through untouched. The production build
// needs no rewrite: the host serves dist-cloud/cloud.html for those routes.
export const CLOUD_WEB_MANIFEST = {
  id: "/",
  name: "Monos Cloud",
  short_name: "Monos",
  description: "Your notes in the browser",
  start_url: "/",
  scope: "/",
  display: "standalone",
  background_color: "#fbf8f1",
  theme_color: "#fbf8f1",
  icons: [
    { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    { src: "/icon.svg", sizes: "any", type: "image/svg+xml" },
  ],
};

const BASE_CLOUD_SHELL_URLS = [
  "/",
  "/cloud.html",
  "/cloud.webmanifest",
  "/theme-init.js",
  "/asr-worklet.js",
  "/favicon.ico",
  "/apple-touch-icon.png",
  "/brand-mark.png?v=4",
  "/brand-mark-dark.png?v=4",
  "/icon.svg",
  "/icon.svg?v=4",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
  "/fonts/manrope-latin.woff2",
  "/fonts/manrope-cyrillic.woff2",
  "/fonts/golos-text-latin.woff2",
  "/fonts/golos-text-cyrillic.woff2",
];

const CORE_CLOUD_ASSET_RE = /^(cloud|App|NotePage|RichEditor|CloudAuthView|EmptyState|Checkbox|CreateNoteModal|SearchResults|CommandPalette|QuickNoteSavedModal|OfflineConflictsModal|SplitMarkdownEditor|motion|note-mode|sidebar-utils|search|properties|chevron-left|minus|collab-identity)-.+\.(js|css)$/;

export function buildCloudServiceWorker(outDir = null) {
  const urls = new Set(BASE_CLOUD_SHELL_URLS);
  let htmlContent = "";
  if (outDir) {
    const htmlPath = path.join(outDir, "cloud.html");
    if (existsSync(htmlPath)) {
      htmlContent = readFileSync(htmlPath, "utf8");
      for (const match of htmlContent.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) {
        urls.add(match[1]);
      }
    }
    const assetsDir = path.join(outDir, "assets");
    if (existsSync(assetsDir)) {
      for (const name of readdirSync(assetsDir)) {
        if (CORE_CLOUD_ASSET_RE.test(name)) urls.add(`/assets/${name}`);
      }
      // Walk static relative ES imports transitively so core views (board, note,
      // editor) work cold-offline without precaching heavy dynamic chunks
      // (mermaid, elk, cytoscape, katex, CloudSettings).
      const visited = new Set();
      const queue = [...urls].filter((u) => u.startsWith("/assets/") && u.endsWith(".js"));
      const staticImportRe = /(?:from|(?<![\w$])import)\s*["']\.\/([^"']+\.js)["']/g;
      while (queue.length > 0) {
        const rel = queue.pop();
        if (visited.has(rel)) continue;
        visited.add(rel);
        const full = path.join(assetsDir, rel.slice("/assets/".length));
        if (!existsSync(full)) continue;
        const src = readFileSync(full, "utf8");
        for (const match of src.matchAll(staticImportRe)) {
          const dep = `/assets/${match[1]}`;
          if (!urls.has(dep) && existsSync(path.join(assetsDir, match[1]))) {
            urls.add(dep);
            queue.push(dep);
          }
        }
      }
    }
  }
  const shellUrls = [...urls].sort();
  const buildHash = createHash("sha256").update(`${shellUrls.join("\n")}\n${htmlContent}`).digest("hex").slice(0, 8);
  return `// Monos Cloud service worker: caches only the static app shell and assets.
// API routes (/api/*, /mcp) and Range requests are never stored in Cache API;
// note mirrors live in user-scoped IndexedDB and are wiped on logout or 401.
const SHELL_CACHE = 'monos-cloud-shell-${buildHash}';
const ATTACH_CACHE = 'monos-cloud-attachments-v1';
const SHELL_URLS = ${JSON.stringify(shellUrls)};

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => Promise.allSettled(SHELL_URLS.map((u) => cache.add(u))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL_CACHE && k !== ATTACH_CACHE && k.startsWith('monos-cloud-')).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'CLEAR_CACHE' || event.data?.type === 'CLEAR_PRIVATE_CACHE') {
    event.waitUntil(
      caches.delete(ATTACH_CACHE).finally(() => {
        try { event.ports?.[0]?.postMessage({ ok: true }); } catch { /* ignore */ }
      }),
    );
  }
});

self.addEventListener('push', (event) => {
  let payload = { title: 'Monos Cloud', body: 'Reminder', url: '/tasks' };
  try {
    if (event.data) payload = { ...payload, ...event.data.json() };
  } catch {
    const text = event.data?.text?.();
    if (text) payload.body = text;
  }
  event.waitUntil(
    self.registration.showNotification(payload.title || 'Monos Cloud', {
      body: payload.body || '',
      tag: payload.tag || 'monos-cloud-reminder',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { url: payload.url || '/tasks' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: false }).then(async (clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          if (typeof client.navigate === 'function') {
            await client.navigate(targetUrl).catch(() => null);
          }
          return client.focus();
        }
      }
      return self.clients.openWindow(targetUrl);
    }),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  if (req.headers.has('range')) return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith('/src/') || url.pathname.startsWith('/node_modules/') || url.pathname.startsWith('/@')) return;

  if (url.pathname === '/api/cloud/attachments/thumb' || url.pathname === '/api/cloud/attachments/raw') {
    event.respondWith(
      caches.open(ATTACH_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        const refresh = fetch(req).then(async (res) => {
          if (res.status === 401) {
            await caches.delete(ATTACH_CACHE);
            return res;
          }
          if (res.status === 403 || res.status === 404) {
            await cache.delete(req);
            return res;
          }
          const len = Number(res.headers.get('content-length') || 0);
          if (res.ok && (!len || len <= 15 * 1024 * 1024)) {
            cache.put(req, res.clone()).catch(() => {});
          }
          return res;
        }).catch(() => cached || Response.error());
        if (cached) {
          event.waitUntil(refresh.catch(() => {}));
          return cached;
        }
        return refresh;
      }),
    );
    return;
  }

  if (url.pathname.startsWith('/api/') || url.pathname === '/version.json' || url.pathname === '/mcp' || url.pathname.startsWith('/oauth/') || url.pathname === '/oauth' || url.pathname.startsWith('/.well-known/') || url.pathname.startsWith('/s/') || url.pathname.startsWith('/f/')) return;

  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      const cached = await cache.match('/cloud.html');
      const net = fetch(req)
        .then((res) => {
          const ct = String(res.headers.get('content-type') || '').toLowerCase();
          if (res.ok && ct.includes('text/html')) {
            cache.put('/cloud.html', res.clone()).catch(() => {});
          }
          return res;
        });
      if (!cached) {
        return net.catch(() => Response.error());
      }
      // Race the network against a 4s deadline so lie-fi opens the cached shell instead of hanging.
      let timer = null;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve(cached), 4000);
      });
      return Promise.race([net.catch(() => cached), timeout]).finally(() => {
        if (timer) clearTimeout(timer);
      });
    })());
    return;
  }

  event.respondWith(
    caches.open(SHELL_CACHE).then(async (cache) => {
      const cached = await cache.match(req);
      if (cached && url.pathname.startsWith('/assets/')) return cached;
      const net = fetch(req)
        .then((res) => {
          const ct = String(res.headers.get('content-type') || '').toLowerCase();
          if (res.ok && !ct.includes('text/html')) {
            cache.put(req, res.clone()).catch(() => {});
          }
          return res;
        })
        .catch(() => cached || Response.error());
      return cached || net;
    }),
  );
});

const SW_SYNC_ORDER = { create: 0, upload_attachment: 1, update: 2, rename: 3, move: 4, delete: 5 };

function swOpenOfflineDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('monos-cloud-offline', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('queue')) db.createObjectStore('queue');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function swIdbGet(db, store, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => reject(req.error);
  });
}

function swIdbPut(db, store, key, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function swIdbDel(db, store, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function swIdbAll(db, store) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const os = tx.objectStore(store);
    const keysReq = os.getAllKeys();
    const valsReq = os.getAll();
    tx.oncomplete = () => {
      const keys = keysReq.result || [];
      const vals = valsReq.result || [];
      resolve(keys.map((k, i) => [String(k), vals[i]]));
    };
    tx.onerror = () => reject(tx.error);
  });
}

// An expired session drops what can be read, never the unsent queue or the conflict drafts.
function swDropReadable(db) {
  return new Promise((resolve) => {
    const tx = db.transaction('kv', 'readwrite');
    const store = tx.objectStore('kv');
    const keysReq = store.getAllKeys();
    keysReq.onsuccess = () => {
      for (const key of keysReq.result || []) {
        if (!/^(conflict|created):/.test(String(key))) store.delete(key);
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

function swHash(text) {
  const raw = String(text || '');
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function swCopyPaths(basePath) {
  const clean = String(basePath || '').replace(/^notes\\/?/, '');
  const dot = clean.lastIndexOf('.');
  const stem = dot > clean.lastIndexOf('/') ? clean.slice(0, dot) : clean;
  const ext = dot > clean.lastIndexOf('/') ? clean.slice(dot) : '.md';
  const out = [clean];
  for (let i = 1; i <= 50; i += 1) {
    out.push(i === 1 ? stem + ' (conflict copy)' + ext : stem + ' (conflict copy ' + i + ')' + ext);
  }
  return out;
}

async function swAskClientToSync() {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clients) {
    const acked = await new Promise((resolve) => {
      const ch = new MessageChannel();
      const timer = setTimeout(() => resolve(false), 4000);
      ch.port1.onmessage = () => { clearTimeout(timer); resolve(true); };
      try { client.postMessage({ type: 'MONOS_TRIGGER_SYNC' }, [ch.port2]); } catch { clearTimeout(timer); resolve(false); }
    });
    if (acked) return true;
  }
  return false;
}

async function swFlushOfflineQueue() {
  let db = null;
  let shouldRetry = false;
  try {
    db = await swOpenOfflineDb();
    const session = await swIdbGet(db, 'kv', 'session');
    const userId = session && session.user && session.user.id;
    if (!userId) return;
    const entries = (await swIdbAll(db, 'queue'))
      .filter((pair) => pair[1] && pair[1].userId === userId)
      .sort((a, b) => {
        const ao = SW_SYNC_ORDER[a[1].op] ?? 2;
        const bo = SW_SYNC_ORDER[b[1].op] ?? 2;
        return ao !== bo ? ao - bo : Number(a[1].updatedAt || 0) - Number(b[1].updatedAt || 0);
      });
    for (let idx = 0; idx < entries.length; idx += 1) {
      const key = entries[idx][0];
      const item = entries[idx][1];
      try {
        if (item.op === 'create') {
          const candidates = swCopyPaths(item.portablePath || (item.localId + '.md'));
          const baseKey = 'offline-create-' + item.localId;
          let suffixed = false;
          let hash = '';
          let resData = null;
          for (let i = 0; i < candidates.length; i += 1) {
            const headers = { 'Content-Type': 'application/json' };
            if (suffixed) headers['Idempotency-Key'] = i === 0 ? baseKey + '-' + hash : baseKey + '-' + hash + '-' + i;
            else if (i === 0) headers['Idempotency-Key'] = baseKey;
            const res = await fetch('/api/cloud/notes', {
              method: 'POST',
              credentials: 'same-origin',
              headers,
              body: JSON.stringify({ path: candidates[i], content: item.content }),
            });
            if (res.status === 401) {
              await swDropReadable(db);
              await caches.delete(ATTACH_CACHE);
              return;
            }
            const body = await res.json().catch(() => ({}));
            if (res.ok) { resData = body; break; }
            if (body && body.code === 'idempotency_in_progress') { shouldRetry = true; break; }
            if (res.status === 409 && body && body.code === 'idempotency_key_reused' && !suffixed) {
              suffixed = true;
              hash = swHash(item.content);
              i = -1;
              continue;
            }
            if (res.status === 409 && body && body.code === 'note_exists') continue;
            shouldRetry = true;
            break;
          }
          if (!resData || !resData.note) continue;
          const serverId = resData.note.id;
          const serverVersion = resData.note.version || '';
          const localId = item.localId || item.noteId;
          const current = await swIdbGet(db, 'queue', key);
          await swIdbPut(db, 'kv', 'created:' + userId + ':' + localId, serverId);
          await swIdbDel(db, 'queue', key);
          await swIdbDel(db, 'kv', 'note:' + userId + ':' + localId);
          const followUp = async (op, fields) => {
            const followKey = userId + ':' + op + ':' + serverId;
            const followItem = Object.assign({ op, userId, noteId: serverId, updatedAt: Date.now() }, fields);
            await swIdbPut(db, 'queue', followKey, followItem);
            entries.push([followKey, followItem]);
          };
          // The draft was deleted while its POST was in flight: the note must not come back from the server.
          if (!current) {
            await followUp('delete', { permanent: false });
            continue;
          }
          const serverPath = resData.note.path || item.portablePath;
          const curPath = String(current.portablePath || '');
          const sentPath = String(item.portablePath || '');
          const baseOf = (raw) => raw.slice(raw.lastIndexOf('/') + 1);
          const dirOf = (raw) => raw.slice(0, Math.max(0, raw.lastIndexOf('/')));
          if (baseOf(curPath) !== baseOf(sentPath)) {
            await followUp('rename', { newName: baseOf(curPath).replace(/\\.md$/i, ''), oldPath: serverPath });
          }
          if (dirOf(curPath) !== dirOf(sentPath)) {
            await followUp('move', { target: dirOf(curPath), oldPath: serverPath });
          }
          if (current.content !== item.content && serverVersion) {
            await swIdbPut(db, 'queue', userId + ':' + serverId, {
              op: 'update',
              userId,
              noteId: serverId,
              content: current.content,
              baseVersion: serverVersion,
              path: resData.note.path || item.portablePath,
              title: resData.note.name || '',
              updatedAt: current.updatedAt,
            });
          }
          const allQ = await swIdbAll(db, 'queue');
          for (const pair of allQ) {
            if (pair[1] && pair[1].userId === userId && pair[1].op === 'upload_attachment' && pair[1].noteId === localId) {
              const moved = Object.assign({}, pair[1], { noteId: serverId });
              await swIdbPut(db, 'queue', pair[0], moved);
              for (let j = idx + 1; j < entries.length; j += 1) {
                if (entries[j][0] === pair[0]) entries[j] = [pair[0], moved];
              }
            }
          }
        } else if (item.op === 'upload_attachment') {
          const noteEntry = await swIdbGet(db, 'queue', userId + ':' + item.noteId);
          if (noteEntry && noteEntry.op === 'create') { shouldRetry = true; continue; }
          item.noteId = (await swIdbGet(db, 'kv', 'created:' + userId + ':' + item.noteId)) || item.noteId;
          const form = new FormData();
          form.append('name', item.name);
          form.append('file', item.blob, item.name);
          const res = await fetch('/api/cloud/attachments?noteId=' + encodeURIComponent(item.noteId), {
            method: 'POST',
            credentials: 'same-origin',
            body: form,
          });
          if (res.status === 401) {
            await swDropReadable(db);
            await caches.delete(ATTACH_CACHE);
            return;
          }
          if (!res.ok) {
            if (res.status !== 404 && res.status !== 410) { shouldRetry = true; continue; }
            await swIdbDel(db, 'queue', key);
            continue;
          }
          const body = await res.json().catch(() => ({}));
          if (body && body.relativePath && item.relativePath && body.relativePath !== item.relativePath) {
            const noteKey = userId + ':' + item.noteId;
            let source = await swIdbGet(db, 'queue', noteKey);
            if (!source) {
              // The note already went out with the old link: read it back and save it once more.
              const noteRes = await fetch('/api/cloud/notes/' + encodeURIComponent(item.noteId), { credentials: 'same-origin' });
              const note = noteRes.ok ? (await noteRes.json().catch(() => ({}))).note : null;
              if (note && !note.locked && !note.e2ee) {
                source = {
                  op: 'update', userId, noteId: item.noteId, content: note.content, baseVersion: note.version,
                  path: note.path || '', title: note.name || '', updatedAt: Date.now(),
                };
              }
            }
            if (source && typeof source.content === 'string' && source.content.includes(item.relativePath)) {
              const nextNote = Object.assign({}, source, { content: source.content.split(item.relativePath).join(body.relativePath) });
              await swIdbPut(db, 'queue', noteKey, nextNote);
              const at = entries.findIndex((pair, j) => j > idx && pair[0] === noteKey);
              if (at === -1) entries.push([noteKey, nextNote]);
              else entries[at] = [noteKey, nextNote];
            }
          }
          await swIdbDel(db, 'queue', key);
        } else if (item.op === 'update') {
          const res = await fetch('/api/cloud/notes/' + encodeURIComponent(item.noteId), {
            method: 'PUT',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: item.content, baseVersion: item.baseVersion }),
          });
          if (res.status === 401) {
            await swDropReadable(db);
            await caches.delete(ATTACH_CACHE);
            return;
          }
          const body = await res.json().catch(() => ({}));
          if (res.ok) {
            const newVersion = (body && body.note && body.note.version) || '';
            const current = await swIdbGet(db, 'queue', key);
            if (!current || (current.updatedAt === item.updatedAt && current.content === item.content)) {
              await swIdbDel(db, 'queue', key);
            } else if (newVersion) {
              await swIdbPut(db, 'queue', key, Object.assign({}, current, { baseVersion: newVersion }));
            }
          } else if (body && body.code === 'idempotency_in_progress') {
            shouldRetry = true;
          } else if ((body && body.code === 'note_changed') || ([404, 409, 410].includes(res.status) && !(body && String(body.code || '').startsWith('idempotency_')))) {
            const latest = await swIdbGet(db, 'queue', key);
            if (!latest) continue;
            const detectedAt = Date.now();
            await swIdbPut(db, 'kv', 'conflict:' + userId + ':' + item.noteId + ':' + detectedAt, Object.assign({}, latest, {
              path: item.path || (item.noteId + '.md'),
              title: item.title || item.noteId,
              excerpt: '',
              detectedAt,
            }));
            const current = await swIdbGet(db, 'queue', key);
            if (current && current.updatedAt === latest.updatedAt && current.content === latest.content) {
              await swIdbDel(db, 'queue', key);
            }
          } else {
            shouldRetry = true;
          }
        } else if (item.op === 'rename') {
          const res = await fetch('/api/cloud/notes/' + encodeURIComponent(item.noteId) + '/rename', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ newName: item.newName }),
          });
          if (res.status === 401) {
            await swDropReadable(db);
            await caches.delete(ATTACH_CACHE);
            return;
          }
          if (res.ok || res.status === 404 || res.status === 410) await swIdbDel(db, 'queue', key);
          else shouldRetry = true;
        } else if (item.op === 'move') {
          const res = await fetch('/api/cloud/notes/' + encodeURIComponent(item.noteId) + '/move', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ target: item.target }),
          });
          if (res.status === 401) {
            await swDropReadable(db);
            await caches.delete(ATTACH_CACHE);
            return;
          }
          if (res.ok || res.status === 404 || res.status === 410) await swIdbDel(db, 'queue', key);
          else shouldRetry = true;
        } else if (item.op === 'delete') {
          const res = await fetch('/api/cloud/notes/' + encodeURIComponent(item.noteId) + (item.permanent ? '?permanent=1' : ''), {
            method: 'DELETE',
            credentials: 'same-origin',
          });
          if (res.status === 401) {
            await swDropReadable(db);
            await caches.delete(ATTACH_CACHE);
            return;
          }
          if (res.ok || res.status === 404 || res.status === 410) {
            await swIdbDel(db, 'queue', key);
            await swIdbDel(db, 'kv', 'note:' + userId + ':' + item.noteId);
          } else {
            shouldRetry = true;
          }
        }
      } catch {
        shouldRetry = true;
      }
    }
  } finally {
    if (db) {
      try { db.close(); } catch { /* ignore */ }
    }
  }
  if (shouldRetry) throw new Error('monos_bg_sync_retry');
}

async function runSwBackgroundSync() {
  const handledByClient = await swAskClientToSync();
  if (handledByClient) return;
  if (navigator && navigator.locks && typeof navigator.locks.request === 'function') {
    await navigator.locks.request('monos-offline-flush', swFlushOfflineQueue);
    return;
  }
  await swFlushOfflineQueue();
}

self.addEventListener('sync', (event) => {
  if (event.tag === 'monos-offline-sync') {
    event.waitUntil(runSwBackgroundSync());
  }
});
`;
}

export const CLOUD_SERVICE_WORKER = buildCloudServiceWorker();

export function writeCloudWebManifest(outDir) {
  writeFileSync(path.join(outDir, "cloud.webmanifest"), `${JSON.stringify(CLOUD_WEB_MANIFEST, null, 2)}\n`, "utf8");
}

export function writeCloudServiceWorker(outDir) {
  writeFileSync(path.join(outDir, "cloud-sw.js"), buildCloudServiceWorker(outDir), "utf8");
}

function cloudHistoryFallback() {
  return {
    name: "monos-cloud-history-fallback",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.method !== "GET" && req.method !== "HEAD") return next();
        const url = (req.url || "").split("?")[0];
        if (url === "/cloud.webmanifest") {
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
          res.end(`${JSON.stringify(CLOUD_WEB_MANIFEST, null, 2)}\n`);
          return;
        }
        if (url === "/cloud-sw.js") {
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/javascript; charset=utf-8");
          res.setHeader("Cache-Control", "no-cache");
          res.end(CLOUD_SERVICE_WORKER);
          return;
        }
        if (
          url === "/cloud.html" ||
          url.startsWith("/api/") ||
          url.startsWith("/src/") ||
          url.startsWith("/node_modules/") ||
          url.startsWith("/@")
        ) {
          return next();
        }
        const last = url.split("/").pop() || "";
        if (last.includes(".")) return next(); // a file request: asset, icon, …
        if (!String(req.headers.accept || "").includes("text/html")) return next();
        req.url = "/cloud.html";
        next();
      });
    },
  };
}

// Task 7: the Cloud artifact is not a PWA. Vite copies public/ verbatim into
// every build output, so the Cloud build removes the two Local PWA files from
// its own output directory after the copy (Vite copies public/ in prepareOutDir
// before the bundle is written, and closeBundle runs last). The source public/
// files and the entire Local build are never touched — this is build
// configuration, not a deletion of source files or a manual cleaning of
// generated directories. Exported so the boundary is exercisable directly
// against a temporary output directory in src/lib/cloud/session.test.js.
export function removeCloudPwaArtifacts(outDir) {
  for (const name of ["sw.js", "manifest.webmanifest"]) {
    rmSync(path.join(outDir, name), { force: true });
  }
}

export function pruneCloudDesktopAssets(outDir) {
  rmSync(path.join(outDir, "fonts", "symbols-nerd-font-mono.ttf"), { force: true });
}

const PRECOMPRESS_EXT_RE = /\.(?:js|css|html|svg|webmanifest|json)$/i;
const PRECOMPRESS_MIN_BYTES = 1024;

export function precompressCloudStaticAssets(outDir) {
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile() || !PRECOMPRESS_EXT_RE.test(entry.name)) continue;
      const raw = readFileSync(full);
      if (raw.length < PRECOMPRESS_MIN_BYTES) continue;
      const br = brotliCompressSync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 9 } });
      if (br.length < raw.length) writeFileSync(`${full}.br`, br);
      const gz = gzipSync(raw, { level: 9 });
      if (gz.length < raw.length) writeFileSync(`${full}.gz`, gz);
    }
  };
  walk(outDir);
}

// The Cloud-build-only boundary plugin. Wired into the Cloud mode alone, so the
// Local build and dev server never run this cleanup.
function cloudArtifactBoundary() {
  let outDir = null;
  return {
    name: "monos-cloud-artifact-boundary",
    apply: "build",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      if (outDir) {
        removeCloudPwaArtifacts(outDir);
        pruneCloudDesktopAssets(outDir);
        writeCloudWebManifest(outDir);
        writeCloudServiceWorker(outDir);
        precompressCloudStaticAssets(outDir);
      }
    },
  };
}

// Task 4: the Cloud web entry is a separate Vite mode. `vite --mode cloud`
// serves cloud.html and proxies only /api/cloud to the Cloud API;
// `vite build --mode cloud` emits cloud.html -> dist-cloud. Every other mode
// keeps the Local entry (index.html -> dist) exactly as it was.
export default defineConfig(() => {
  return {
    plugins: [svelte(), ...(process.env.VITEST ? [svelteTesting({ autoCleanup: false })] : []), contentSecurityPolicy(), appVersion(), cloudHistoryFallback(), cloudArtifactBoundary()],
    // Under vitest, Svelte would resolve to its server build, where onMount never runs.
    // Components in jsdom must get the browser build, as they do in the app.
    resolve: process.env.VITEST
      ? {
          conditions: ["browser"],
          // Precompiled kit (scripts/precompile-test-kit.mjs, run by the test script): aliased only
          // when the cache exists, so a bare `vitest run` without it falls back to compiling the
          // kit from source — slower, but never broken.
          alias: existsSync(kitCacheIndex) && kitCacheFresh()
            ? [{ find: /^@monos\/ui$/, replacement: kitCacheIndex }]
            : undefined,
        }
      : undefined,
    test: {
      environment: "jsdom",
      // The threads pool was measured faster on a 14-core dev machine (13.1s vs 15.8s wall) but
      // fails on 4-core CI runners: oversubscribed workers starve the kit menu's exit animation
      // past the NoteBoard test's waitFor, twice in a row. Forks are the measured-green default
      // on both. isolate:false was also tried and rejected: without per-file environments 96
      // tests fail on uncleaned DOM/state leaking between files.
      // Collect, measured: ~140s summed import work across workers vs ~22s of tests. The cost is
      // per-worker Svelte compilation of the kit graph (one panel import alone collects in ~8s;
      // a Tiptap import is 11ms). The test script precompiles the kit to JS once per machine
      // (scripts/precompile-test-kit.mjs; stamp-cached, ~0.2s when fresh, ~1.6s cold) with a
      // barrel of only the exports the app imports, and vitest aliases to it when present:
      // summed collect ~126s, wall ~14.8s warm against the ~15.8–16.9s forks-from-source runs.
      // Threads, isolate:false, deps optimizer, externalize and worker caps were all measured
      // rejected around this (see git history) — forks with the precompiled kit is the keeper.
      // The warm-cache steady state (and this bound) was explicitly accepted by the user on
      // 2026-12-11; see AGENTS.md, "Measured bounds accepted by the user".
      setupFiles: ["./src/test/setup.js"],
      deps: { inline: [/monos-test-kit/] },
      // Report-only until now had no floor: these thresholds sit a few points under the measured
      // component-suite coverage (lines and statements 68.5, branches 60.7, functions 44.7) so a drop
      // fails CI without demanding heroics from ordinary changes. Raise them as coverage grows.
      // App.test.js is not in this run: the thresholds were measured on the components suite alone,
      // and App.svelte's shell is exercised behaviourally by e2e. CI still runs App.test.js, without
      // coverage instrumentation (see .github/workflows/ci.yml).
      coverage: {
        provider: "v8",
        // The Cloud build writes dist-cloud, which Vitest's default dist exclude
        // does not cover, and Web Worker scripts under src/workers/ cannot execute
        // inside jsdom component tests (they are exercised against real WASM/Chrome).
        exclude: [...coverageConfigDefaults.exclude, "**/dist-cloud/**", "**/src/workers/**"],
        thresholds: { lines: 60, branches: 50, functions: 38, statements: 60 },
      },
    },
    // Dynamic routes in Svelte markup are invisible to the dependency scanner.
    // Their packages belong in this hashed include list: first-use discovery
    // reloads the page, and changing the list's membership invalidates warm Vite metadata.
    // Add every new lazy-route package here rather than relying on entries,
    // which Vite does not include in that hash.
    optimizeDeps: {
      include: [
        'd3-force',
        'yjs',
        'y-protocols/sync',
        'y-protocols/awareness',
        'lib0/encoding',
        'lib0/decoding',
        '@tiptap/core',
        '@tiptap/extension-collaboration',
        '@tiptap/extension-collaboration-caret',
        '@tiptap/extension-code-block-lowlight',
        '@tiptap/extension-image',
        '@tiptap/extension-paragraph',
        '@tiptap/extension-placeholder',
        '@tiptap/extension-table',
        '@tiptap/extension-task-item',
        '@tiptap/extension-task-list',
        '@tiptap/pm/model',
        '@tiptap/pm/state',
        '@tiptap/pm/view',
        '@tiptap/starter-kit',
        'katex',
        'lowlight',
        'mermaid',
        'prosemirror-markdown',
        'prosemirror-search',
        'tiptap-markdown',
      ],
      // The kit ships Svelte source; the Svelte plugin compiles it, so Vite must
      // not pre-bundle it as plain JavaScript.
      exclude: ['@monos/ui'],
    },
    server: {
      // Loopback only: the API has no authentication, so the dev server must not be
      // reachable from other machines. Pass --host to share it on purpose.
      host: "localhost",
      proxy: {
        "/api/cloud": {
          target: process.env.VITE_CLOUD_API_URL || "http://127.0.0.1:8001",
          changeOrigin: true,
          ws: true,
        },
      },
    },
    build: {
      outDir: "dist-cloud",
      sourcemap: false,
      rollupOptions: { input: fileURLToPath(new URL("./cloud.html", import.meta.url)) },
    },
  };
});
