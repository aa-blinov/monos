import { defineConfig, devices } from '@playwright/test';

// The Cloud browser acceptance run: the real Vite + HTTP composition started by
// the root parent script (scripts/cloud-dev.mjs) — never a mocked stand, never
// the Local backend. Each spec file is a separate Playwright invocation with a
// fresh parent stand (reuseExistingServer: false), and tests within one file
// share that stand, so the one-shot bootstrap state and the five-hit auth-route
// budget cannot leak between files. workers: 1 and retries: 0 keep that budget
// deterministic; the frontend test:e2e:cloud script runs the two invocations
// sequentially.
//
// The E2E stand uses its own loopback ports (defaults below) so it never
// collides with a developer's manual stand on 5174/8001/8002; an occupied port
// fails the stand honestly instead of reusing a foreign process.

const WEB_PORT = Number(process.env.CLOUD_E2E_WEB_PORT || 5175);
const API_PORT = Number(process.env.CLOUD_E2E_API_PORT || 8011);
const OUTBOX_PORT = Number(process.env.CLOUD_E2E_OUTBOX_PORT || 8012);
const WEB_URL = `http://localhost:${WEB_PORT}`;

// The known test-only bootstrap token — non-secret by design: it exists only
// inside the ephemeral loopback stand this config starts. The same value goes
// to the parent (as CLOUD_BOOTSTRAP_TOKEN) and to the specs (as
// CLOUD_E2E_BOOTSTRAP_TOKEN); reports and final responses redact it.
const BOOTSTRAP_TOKEN = process.env.CLOUD_E2E_BOOTSTRAP_TOKEN || 'monos-cloud-e2e-bootstrap';

// Hand the stand coordinates and the token to the spec workers, which read
// process.env with these same defaults.
process.env.CLOUD_E2E_BOOTSTRAP_TOKEN = BOOTSTRAP_TOKEN;
process.env.CLOUD_E2E_WEB_PORT = String(WEB_PORT);
process.env.CLOUD_E2E_API_PORT = String(API_PORT);
process.env.CLOUD_E2E_OUTBOX_PORT = String(OUTBOX_PORT);

export default defineConfig({
  testDir: './e2e',
  // Only the two Cloud specs — the Local and desktop-build suites exclude them
  // by exact name in playwright.config.js, and the release config's narrow
  // testMatch never discovers them.
  testMatch: ['**/cloud-vertical-slice.spec.js', '**/cloud-auth-and-conflict.spec.js', '**/cloud-full-parity.spec.js', '**/cloud-platform-hardening.spec.js', '**/cloud-security.spec.js', '**/cloud-motion.spec.js'],
  timeout: 90_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: WEB_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    ...(process.env.PW_EXECUTABLE_PATH ? { launchOptions: { executablePath: process.env.PW_EXECUTABLE_PATH } } : {}),
  },
  projects: [
    {
      name: 'cloud-chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'node ../../scripts/cloud-dev.mjs',
    env: {
      ...process.env,
      CLOUD_WEB_PORT: String(WEB_PORT),
      CLOUD_PORT: String(API_PORT),
      CLOUD_OUTBOX_PORT: String(OUTBOX_PORT),
      CLOUD_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
    },
    // The parent prints MONOS_CLOUD_DEV_READY only after the API, outbox, and
    // web all answer; the web URL answering implies the other two are up,
    // because Vite starts only after both health checks pass.
    url: `${WEB_URL}/cloud.html`,
    timeout: 180_000,
    reuseExistingServer: false,
  },
});
