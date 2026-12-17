import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const BACKEND_PORT = Number(process.env.E2E_BACKEND_PORT || 8120);
const BACKEND_URL = `http://127.0.0.1:${BACKEND_PORT}`;

// The production surface the dev project cannot see: the built page (CSP meta, hashed assets,
// service-worker registration) served by the backend itself from dist, with no Vite dev server in
// between. A subset on purpose — the full suite already ran against dev; this proves the shipped
// shape loads, saves and restores. Run at release time (Desktop Builds) via test:e2e:prod.
export default defineConfig({
  testDir: './e2e',
  testMatch: [/01-simple/, /06-trash-restore/],
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: BACKEND_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    {
      name: 'release-smoke',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: 'npm run build && node ./e2e/support/backend-fixture.mjs',
      env: {
        ...process.env,
        E2E_BACKEND_PORT: String(BACKEND_PORT),
        E2E_ALLOWED_ORIGIN: BACKEND_URL,
        FRONTEND_DIST: path.join(fileURLToPath(new URL('.', import.meta.url)), 'dist'),
      },
      url: `${BACKEND_URL}/health`,
      timeout: 300_000,
      reuseExistingServer: false,
    },
  ],
});
