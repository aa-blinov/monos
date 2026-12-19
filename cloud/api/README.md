# Monos Cloud API

Provider-neutral Cloud identity service: invite-only email/password accounts, verified email, server-side
sessions, and recovery. This package is the identity foundation only — Cloud vault notes, PWA clients, the
offline replica, parity operations, and export/import are later plans and do not exist here. The full HTTP
contract is documented in [docs/CLOUD-API.md](../../docs/CLOUD-API.md).

## Running a local development server

Development startup is an explicit opt-in. From the repository root:

```bash
CLOUD_ALLOW_DEV_ADAPTERS=1 npm --prefix cloud/api start
```

or from this directory: `CLOUD_ALLOW_DEV_ADAPTERS=1 npm start`. The opt-in value must be exactly `1`; any
other value (including `true`) refuses startup. Without the opt-in the CLI exits non-zero and never opens a
listener.

Behavior of the development server:

- It binds `127.0.0.1` only. There is no host option, so it cannot be exposed to the network by
  configuration.
- It uses an ephemeral port by default and prints the bound URL to stdout, for example
  `monos-cloud-api listening on http://127.0.0.1:63470 (development adapters, loopback only)`.
- `CLOUD_PORT` is an optional override: a decimal integer from 0 to 65535 (`0` means ephemeral). An invalid
  value refuses startup before listen.
- `SIGINT`/`SIGTERM` close the listener and release the port.
- `NODE_ENV`, `CLOUD_ALLOWED_ORIGINS` (comma-separated exact origins), and `CLOUD_BOOTSTRAP_TOKEN` are read
  through `loadConfig`, the same configuration path production uses.

Importing `src/server.js` (in tests or for programmatic composition) never opens a listener. Programmatic
startup uses `startServer({ repo, mailer, rateLimitStore, config, clock, port })`, which requires explicit
adapters, calls `createApp` before `listen`, binds loopback only, and returns an idempotent `stop()`.

Startup refusal codes (stable, leak-free `CloudError` codes; all are composition failures, not HTTP
responses):

| Code | When |
| --- | --- |
| `dev_adapters_not_opted_in` | Non-production CLI startup without exactly `CLOUD_ALLOW_DEV_ADAPTERS=1`. |
| `production_entry_point_unavailable` | Any production CLI startup, even with the opt-in: no real adapters or HTTPS deployment exist yet. |
| `invalid_cloud_port` | `CLOUD_PORT` (or a programmatic `port`) is not an integer from 0 to 65535. |
| `missing_production_config` | From `loadConfig`: production origins or bootstrap secret are missing. |
| `invalid_allowed_origins` | From `loadConfig`: a wildcard, non-exact, non-HTTP(S), or non-HTTPS-production origin. |
| `invalid_config` | From `createApp`: the config was not produced by `loadConfig`. |
| `invalid_adapter_contract` | From `createApp`: an adapter is missing or its `isMemoryAdapter` marker is not a boolean. |
| `development_adapters_forbidden` | From `createApp`: a memory adapter is composed under `NODE_ENV=production`. |

Production CLI startup refuses before listen until real adapters and an HTTPS deployment exist. No provider
is selected and no silent fallback exists; this foundation is not claimed as production-deployable.

## Adapters and composition boundaries

`createApp({ repo, mailer, rateLimitStore, config, clock })` composes only explicit adapters and only a
config produced by `loadConfig`. Every repository, mailer, and rate-limit store declares a boolean
`isMemoryAdapter` marker: unmarked or non-boolean adapters fail `invalid_adapter_contract` in every
environment, and production accepts only explicit `false`.

The implementations under `support/` — `createMemoryAuthRepository`, `createOutboxMailer`, and
`createMemoryRateLimitStore` — declare `isMemoryAdapter: true` and are development/test-only. The outbox
mailer records messages in memory so tests can complete invite/verify/recovery flows; it sends no email. No
production repository, mailer, or rate-limit provider is selected or invented. No production code path
imports the support modules: the CLI entry point loads them only inside the opted-in development branch,
and production startup refuses before that branch is reached.

Cloud has no Local filesystem, Git, terminal, LAN, MCP, or Electron bridge access; Local and Cloud remain
independent.

## Expiry, bootstrap, and password rules

- Passwords must contain 12–128 characters (see the primitive parameters below).
- Invite codes expire after 7 days; verification and recovery codes expire after 15 minutes; sessions
  expire after 30 days. Codes are single-use and stored only as SHA-256 hashes.
- First-owner bootstrap is a one-time `POST /api/cloud/auth/bootstrap` protected by `CLOUD_BOOTSTRAP_TOKEN`;
  it closes permanently after the first owner exists (`403 bootstrap_closed`).
- Bootstrap, invitation, code acceptance/verification, login, and recovery endpoints are rate-limited to 5
  attempts per 15 minutes per IP + route.

## Infrastructure still required

Before any production deployment, separate infrastructure plans must provide: a real persistent repository
(PostgreSQL per the approved design) enforcing the single-owner invariant and recovery reset atomically
across processes, a real mail provider (none is selected), distributed rate limiting, HTTPS deployment,
backups, and retention/deletion policy. The development memory adapters are single-process and their
rate-limit Map is unbounded; neither is acceptable in production.

## Authentication primitives

Passwords must contain 12–128 characters. `hashPassword` validates that boundary and uses `argon2.hash`; `verifyPassword` uses `argon2.verify`. The library's Argon2id default is retained (no `type` override), with these explicit parameters:

| Parameter | Value |
| --- | --- |
| `memoryCost` | 65,536 KiB (64 MiB) |
| `timeCost` | 3 iterations |
| `parallelism` | 4 lanes |

One-time codes contain 32 random bytes encoded as base64url. Only their lowercase SHA-256 hex hashes are stored. Invite codes expire after 7 days; verification and recovery codes expire after 15 minutes. `createCode` accepts `now` and returns `expiresAt` as integer milliseconds since the Unix epoch, with `now` defaulting to `Date.now()`.

Raw passwords and one-time codes must never be logged.
