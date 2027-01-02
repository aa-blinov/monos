import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig } from '../cloud/api/src/config.js';
import { startServer } from '../cloud/api/src/server.js';
import { createMemoryAuthRepository } from '../cloud/api/support/memory-auth-repository.js';
import { createMemoryVaultRepository } from '../cloud/api/support/memory-vault-repository.js';
import { createMemoryNoteObjectStore } from '../cloud/api/support/memory-note-object-store.js';
import { createMemoryRateLimitStore } from '../cloud/api/support/memory-rate-limit-store.js';
import { createOutboxMailer } from '../cloud/api/support/outbox-mailer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const frontendDir = path.join(repoRoot, 'webui', 'frontend');
const outputDir = path.join(repoRoot, 'site', 'media');

const API_PORT = 8137;
const WEB_PORT = 5187;
const API_URL = `http://127.0.0.1:${API_PORT}`;
const WEB_URL = `http://localhost:${WEB_PORT}`;
const BOOTSTRAP_TOKEN = randomBytes(24).toString('base64url');
const OWNER_EMAIL = 'demo@monos.example';
const OWNER_PASSWORD = 'demo-password-2027';
const COLLAB_EMAIL = 'partner@monos.example';

async function waitForUrl(url, timeoutMs = 60_000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Wait for server readiness.
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function seedCloudVault(page, mailer) {
  // 1. Bootstrap owner account via UI so session cookies are set in the browser.
  await page.goto(`${WEB_URL}/bootstrap`);
  await page.getByTestId('cloud-bootstrap-form').waitFor({ timeout: 30_000 });
  await page.locator('#cloud-bootstrap-token').fill(BOOTSTRAP_TOKEN);
  await page.locator('#cloud-bootstrap-email').fill(OWNER_EMAIL);
  await page.locator('#cloud-bootstrap-password').fill(OWNER_PASSWORD);
  await page.locator('[data-testid="cloud-bootstrap-form"] button[type="submit"]').click();
  await page.getByTestId('cloud-app-host').waitFor({ timeout: 30_000 });

  const headers = { origin: WEB_URL };

  // 2. Create folders.
  for (const folder of ['notes/Product', 'notes/Engineering', 'notes/Research', 'notes/Daily']) {
    await page.request.post(`${WEB_URL}/api/cloud/folders`, { headers, data: { path: folder } });
  }

  // 3. Seed notes.
  const notes = [
    {
      path: 'Product/Launch Plan.md',
      content: `---
title: "Launch Plan"
tags: ["product", "cloud", "release"]
category: "Product"
status: "active"
monos-favorite: true
---

## Monos Cloud launch

Ship a calm, self-hosted cloud notes workspace backed by PostgreSQL 16, Redis 7, SeaweedFS S3, and a BullMQ worker.

- [x] Multi-replica API behind Traefik with Redis pub/sub
- [x] Automated off-site Backblaze B2 backups
- [x] Public links and real-time Yjs co-editing
- [ ] Publish updated landing page and Cloud screenshots

Related: [[Design Principles]] and [[Cloud Architecture]]
`,
    },
    {
      path: 'Product/Design Principles.md',
      content: `---
title: "Design Principles"
tags: ["design", "ux", "focus"]
category: "Product"
status: "done"
---

Monos should feel quiet, fast, and predictable across desktop web, mobile PWA, and the thin Electron shell.

## Principles

- Six editorial palettes in light and dark modes with WCAG AA contrast
- Right-aligned controls and one focused action per view
- Zero telemetry and bundled Cyrillic/Latin typography
`,
    },
    {
      path: 'Engineering/Cloud Architecture.md',
      content: `---
title: "Cloud Architecture"
tags: ["architecture", "postgres", "redis"]
category: "Engineering"
status: "active"
---

## Runtime stack

Stateless Express API replicas share PostgreSQL 16 (\`pg_trgm\` search), Redis 7 (SSE pub/sub, lock sessions, rate limits), and SeaweedFS S3 object storage.

## Background worker

A dedicated BullMQ worker handles PDF/image OCR, WebP thumbnails, due-date reminders, and periodic garbage collection.
`,
    },
    {
      path: 'Engineering/Security Notes.md',
      content: `---
title: "Security Notes"
tags: ["security", "encryption", "mcp"]
category: "Engineering"
status: "active"
---

Accounts use Argon2id password hashing and HttpOnly session cookies. Optional AES-256-GCM locked notes unlock in memory only and are never returned to MCP tokens or offline caches.
`,
    },
    {
      path: 'Research/OCR Pipeline.md',
      content: `---
title: "OCR Pipeline"
tags: ["research", "ocr", "search"]
category: "Research"
status: "draft"
---

Uploaded PDFs and screenshots are queued on BullMQ and indexed with \`tesseract-ocr\` and \`pdftoppm\` so every phrase becomes searchable through \`pg_trgm\`.
`,
    },
    {
      path: 'Research/Web Clipper Guide.md',
      content: `---
title: "Web Clipper Guide"
tags: ["clipper", "workflow", "cloud"]
category: "Research"
status: "done"
---

The Manifest V3 browser extension posts articles, selections, bookmarks, and screenshots straight to \`/api/cloud/clip\` with inline images saved into S3 attachments.
`,
    },
    {
      path: 'Daily/Weekly Review.md',
      content: `---
title: "Weekly Review"
tags: ["review", "planning"]
category: "Daily"
status: "done"
---

## Highlights

- Migrated production to PostgreSQL 16, Redis 7, and SeaweedFS S3
- Verified load balancing across two stateless API replicas
- Configured daily Backblaze B2 backups for database and media
`,
    },
  ];

  const createdByPath = new Map();
  for (const n of notes) {
    const res = await page.request.post(`${WEB_URL}/api/cloud/notes`, { headers, data: n });
    if (!res.ok()) {
      throw new Error(`Failed to seed note ${n.path}: ${res.status()} ${await res.text()}`);
    }
    const json = await res.json();
    createdByPath.set(n.path, json.note);
  }

  // 4. Seed a custom template.
  await page.request.post(`${WEB_URL}/api/cloud/templates`, {
    headers,
    data: {
      title: 'Release Retro',
      description: 'Reusable retrospective sheet for cloud deployments and product milestones.',
      category: 'Product',
      tags: ['release', 'retro'],
      content: '# {{title}}\n\nDate: {{date}}\n\n## Shipped\n- \n\n## Metrics\n- \n\n## Follow-ups\n- [ ] ',
    },
  });

  // 5. Create verified collaborator accounts, share folders, and publish a note + section.
  for (const [email, password] of [
    [COLLAB_EMAIL, 'partner-password-2027'],
    ['reviewer@monos.example', 'reviewer-password-2027'],
  ]) {
    const userRes = await page.request.post(`${WEB_URL}/api/cloud/auth/admin/users`, {
      headers,
      data: { email, password },
    });
    if (!userRes.ok()) {
      throw new Error(`Failed to create collaborator ${email}: ${userRes.status()} ${await userRes.text()}`);
    }
  }
  const launchNote = createdByPath.get('Product/Launch Plan.md');
  if (launchNote?.id) {
    await page.request.post(`${WEB_URL}/api/cloud/notes/${launchNote.id}/share`, {
      headers,
      data: { lang: 'en' },
    });
  }
  const shareRes = await page.request.post(`${WEB_URL}/api/cloud/shares/folders`, {
    headers,
    data: {
      folderPath: 'Product',
      email: COLLAB_EMAIL,
      permission: 'write',
    },
  });
  if (!shareRes.ok()) {
    throw new Error(`Failed to share folder: ${shareRes.status()} ${await shareRes.text()}`);
  }
  const shareEngRes = await page.request.post(`${WEB_URL}/api/cloud/shares/folders`, {
    headers,
    data: {
      folderPath: 'Engineering',
      email: 'reviewer@monos.example',
      permission: 'comment',
    },
  });
  if (!shareEngRes.ok()) {
    throw new Error(`Failed to share Engineering folder: ${shareEngRes.status()} ${await shareEngRes.text()}`);
  }
  const pubRes = await page.request.post(`${WEB_URL}/api/cloud/shares/public-folders`, {
    headers,
    data: {
      folderPath: 'Product',
      title: 'Product Handbook',
      allowCopy: true,
      lang: 'en',
    },
  });
  if (!pubRes.ok()) {
    throw new Error(`Failed to publish folder: ${pubRes.status()} ${await pubRes.text()}`);
  }

  // Suppress unused warning; mailer captures dev invite messages in memory.
  void mailer;
  return { launchNote };
}

async function main() {
  fs.mkdirSync(outputDir, { recursive: true });
  const config = loadConfig({
    NODE_ENV: 'development',
    CLOUD_ALLOWED_ORIGINS: `http://localhost:${WEB_PORT},http://127.0.0.1:${WEB_PORT}`,
    CLOUD_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
  });

  const mailer = createOutboxMailer();
  const api = await startServer({
    repo: createMemoryAuthRepository(),
    mailer,
    rateLimitStore: createMemoryRateLimitStore(),
    vaultRepo: createMemoryVaultRepository(),
    noteObjects: createMemoryNoteObjectStore(),
    config,
    port: API_PORT,
  });

  const viteProcess = spawn(process.execPath, [
    path.join(frontendDir, 'node_modules', 'vite', 'bin', 'vite.js'),
    '--mode',
    'cloud',
    '--host',
    'localhost',
    '--port',
    String(WEB_PORT),
    '--strictPort',
  ], {
    cwd: frontendDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_ENV: 'development',
      VITE_CLOUD_API_URL: API_URL,
    },
  });

  let browser;
  try {
    await waitForUrl(`${API_URL}/api/cloud/health`);
    await waitForUrl(`${WEB_URL}/cloud.html`);

    const playwright = await import(pathToFileURL(path.join(frontendDir, 'node_modules', 'playwright', 'index.js')).href);
    const { chromium } = playwright.default || playwright;
    browser = await chromium.launch(process.env.MONOS_CHROMIUM_PATH
      ? { executablePath: process.env.MONOS_CHROMIUM_PATH }
      : undefined);

    const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 });
    await page.addInitScript(() => {
      localStorage.setItem('locale', 'en');
      localStorage.setItem('theme', 'washi');
      localStorage.setItem('themeMode', 'light');
      localStorage.setItem('darkMode', 'false');
      localStorage.setItem('noteView', 'board');
      localStorage.setItem('boardColumns', '3');
      // The pictures promise notes as cards, and by default the board shows folders first.
      localStorage.setItem('boardBrowseFolders', 'false');
      localStorage.setItem('editMode', 'rich');
    });

    const { launchNote } = await seedCloudVault(page, mailer);

    // 1. Dashboard (board view with sidebar closed for a calm wide canvas)
    await page.goto(`${WEB_URL}/`);
    await page.getByTestId('board-new-note').waitFor({ timeout: 20_000 });
    const closeSidebar = page.getByRole('button', { name: 'Close sidebar' }).first();
    if (await closeSidebar.isVisible().catch(() => false)) {
      await closeSidebar.click();
    }
    await page.mouse.move(4, 480);
    await page.waitForTimeout(500);
    await page.screenshot({
      path: path.join(outputDir, 'monos-dashboard.png'),
      clip: { x: 0, y: 0, width: 1440, height: 960 },
    });

    // 2. Search results
    await page.goto(`${WEB_URL}/`);
    await page.getByTestId('board-new-note').waitFor({ timeout: 20_000 });
    const searchInput = page.getByPlaceholder('Search').first();
    await searchInput.fill('cloud');
    await page.waitForTimeout(800);
    await searchInput.blur();
    await page.mouse.move(4, 480);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(outputDir, 'monos-search.png'), fullPage: false });

    // 3. Quick switcher
    await page.goto(`${WEB_URL}/`);
    await page.getByTestId('board-new-note').waitFor({ timeout: 20_000 });
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('ControlOrMeta+O');
    await page.waitForTimeout(400);
    await page.keyboard.type('launch');
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(outputDir, 'monos-quick-switcher.png'), fullPage: false });
    await page.keyboard.press('Escape');

    // 4. Editor
    const openSidebar = page.getByRole('button', { name: 'Open sidebar' }).first();
    if (await openSidebar.isVisible().catch(() => false)) {
      await openSidebar.click();
    }
    await page.goto(`${WEB_URL}/notes/${launchNote.id}`);
    await page.locator('[placeholder="Note Title"]').waitFor({ timeout: 30_000 });
    await page.getByRole('heading', { name: 'Monos Cloud launch' }).waitFor({ timeout: 30_000 });
    await page.mouse.move(4, 480);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(outputDir, 'monos-editor.png'), fullPage: false });

    // 5. Sharing & published sections
    await page.goto(`${WEB_URL}/shared`);
    await page.getByTestId('shared-folders-view').waitFor({ timeout: 20_000 });
    await page.mouse.move(4, 480);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(outputDir, 'monos-sharing.png'), fullPage: false });

    // 6. Templates
    await page.goto(`${WEB_URL}/templates`);
    await page.getByRole('heading', { name: 'Templates', exact: true }).waitFor({ timeout: 20_000 });
    await page.mouse.move(4, 480);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(outputDir, 'monos-templates.png'), fullPage: false });

    // 7. Settings (Appearance & six palettes)
    await page.goto(`${WEB_URL}/settings`);
    await page.getByTestId('cloud-settings-appearance').waitFor({ timeout: 20_000 });
    await page.getByTestId('cloud-settings-appearance').scrollIntoViewIfNeeded();
    await page.mouse.move(4, 480);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(outputDir, 'monos-settings.png'), fullPage: false });

    // 8. Mobile (390×844)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${WEB_URL}/`);
    await page.getByTestId('mobile-fab-create').waitFor({ timeout: 20_000 });
    await page.mouse.move(4, 420);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(outputDir, 'monos-mobile.png'), fullPage: false });
  } finally {
    await browser?.close();
    viteProcess.kill('SIGTERM');
    await api.stop();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
