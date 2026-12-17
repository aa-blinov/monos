import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

// fileURLToPath, not URL.pathname: on Windows the pathname keeps a leading slash
// ("/E:/…"), the cache looks absent, and vitest falls back to compiling the whole
// kit from source in every worker.
const kitCacheIndex = fileURLToPath(new URL("./node_modules/.cache/monos-test-kit/index.js", import.meta.url));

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
  resolve: process.env.VITEST
    ? {
        conditions: ["browser"],
        // Precompiled kit (scripts/precompile-test-kit.mjs, run by the test script): aliased only
        // when the cache exists, so a bare `vitest run` without it falls back to compiling the
        // kit from source — slower, but never broken.
        alias: existsSync(kitCacheIndex)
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
