import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";

// The Content-Security-Policy belongs to the production build: the app loads nothing
// from third parties and runs no inline script, so the policy only blocks what it
// should. In development it would also block design-review overlays and other dev
// tools that load scripts from localhost, so the dev server serves no policy.
const CONTENT_SECURITY_POLICY = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http: https:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self' ws://127.0.0.1:* ws://localhost:*; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'";

function contentSecurityPolicy() {
  return {
    name: "monos-content-security-policy",
    apply: "build",
    transformIndexHtml(html) {
      return html.replace("</head>", `    <meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY}" />\n  </head>`);
    },
  };
}

export default defineConfig({
  plugins: [svelte(), contentSecurityPolicy()],
  // Under vitest, Svelte would resolve to its server build, where onMount never runs.
  // Components in jsdom must get the browser build, as they do in the app.
  resolve: process.env.VITEST ? { conditions: ["browser"] } : undefined,
  test: {
    environment: "jsdom",
    // The threads pool was measured faster on a 14-core dev machine (13.1s vs 15.8s wall) but
    // fails on 4-core CI runners: oversubscribed workers starve the kit menu's exit animation
    // past the NoteBoard test's waitFor, twice in a row. Forks are the measured-green default
    // on both. isolate:false was also tried and rejected: without per-file environments 96
    // tests fail on uncleaned DOM/state leaking between files.
    // Collect bound, measured: ~140s summed import work across workers vs ~22s of tests. The
    // cost is per-worker Svelte compilation of the kit graph (one panel import alone collects
    // in ~8s; a Tiptap import is 11ms). Precompiling @monos/ui to JS for tests (1.5s once per
    // machine, aliased under VITEST) cut summed collect only to ~135s and wall to ~15.2s —
    // not beating the 15.8s forks baseline once its own compile is counted — so it was
    // reverted. Deps optimizer and worker caps were likewise measured neutral-to-worse.
    // Accepted bound: forks at ~16s wall for the 47-file suite.
    setupFiles: ["./src/test/setup.js"],
  },
  // Modules that are only imported when a feature is first used (the terminal, the map) are bundled at start. Left to
  // be found on first use, the dev server bundles them then and reloads the page, which drops what was on screen.
  optimizeDeps: {
    include: ['@xterm/xterm', '@xterm/addon-fit', '@xterm/addon-search', '@xterm/addon-web-links', 'd3-force'],
    // The kit ships Svelte source; the Svelte plugin compiles it, so Vite must
    // not pre-bundle it as plain JavaScript.
    exclude: ['@monos/ui'],
  },
  server: {
    // Loopback only: the API has no authentication, so the dev server must not be
    // reachable from other machines. Pass --host to share it on purpose.
    host: "localhost",
    proxy: {
      "/api": {
        target: process.env.VITE_API_URL || "http://127.0.0.1:8000",
        changeOrigin: true,
        rewrite: (path) => path,
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
  },
});
