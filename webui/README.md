# Monos Web UI

The Svelte 5 client of Monos Cloud. The browser, the installable PWA, the Android app and the desktop client all run this build.

- **Entry:** `frontend/cloud.html`, built into `frontend/dist-cloud/` and served by the API
- **Stack:** Svelte 5, Vite, Tailwind, TipTap, `@monos/ui`
- **Server:** [`cloud/api`](../cloud/api/README.md), reached through `/api/cloud/*`

## Development

From the repository root, `npm run dev:cloud` starts the API, a mail outbox for sign-up codes and the web client on `http://localhost:5174`.

| Path | What it holds |
| --- | --- |
| `frontend/src/App.svelte` | The application shell and routes |
| `frontend/src/components/` | Interface components |
| `frontend/src/lib/` | Shared helpers, mapped in [docs/LIB.md](../docs/LIB.md) |
| `frontend/e2e/` | Playwright tests against the real development stand |

## Checks

```bash
npm run check:frontend
npm run test:frontend
npm run build:cloud
npm run test:e2e:cloud
```
