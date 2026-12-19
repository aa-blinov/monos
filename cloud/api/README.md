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
responses). Every configuration and startup error detail is a fixed string that never echoes raw
environment values — origins (which can embed credentials or query tokens), `NODE_ENV`, or the bootstrap
token — and the CLI prints only the machine-readable code, never the detail (final-fix M-1):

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

**Scope of the startup refusal (final-fix M-6).** It is specifically the production **CLI** startup
(`npm start` / `main()`) that refuses. Programmatic composition through `startServer({ ... })` with
explicit `isMemoryAdapter: false` adapters over plain loopback HTTP is only an accepted **non-deployment
composition mechanic** for tests and embedders — it is not a production deployment path, provides no TLS,
and makes no production-readiness claim. A real production deployment remains separate infrastructure.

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

- Passwords must contain 12–128 **JavaScript UTF-16 code units** (the `.length` of the string), not Unicode
  code points (final-fix M-6). A non-BMP character such as an emoji counts as **2** code units, so a password
  of 6 emoji is 12 code units and passes, while 64 emoji is 128 code units and passes but 65 emoji (130 code
  units) fails. This is the deliberate, reviewed product rule.
- Invite codes expire after 7 days; verification and recovery codes expire after 15 minutes; sessions
  expire after 30 days. Codes are single-use and stored only as SHA-256 hashes. All epoch values (`now`,
  `expiresAt`, `verifiedAt` comparisons) are validated as finite, nonnegative safe-integer milliseconds
  before any comparison or write (final-fix I-5).
- First-owner bootstrap is a one-time `POST /api/cloud/auth/bootstrap` protected by `CLOUD_BOOTSTRAP_TOKEN`;
  it closes permanently after the first owner exists (`403 bootstrap_closed`). An empty or whitespace
  configured or supplied token is refused in every environment, so two empty strings cannot create an owner
  (final-fix M-2); non-production bootstrap is disabled until a real token is configured.
- Bootstrap, invitation, code acceptance/verification, login, and recovery endpoints are rate-limited to 5
  attempts per 15 minutes per IP + canonical route. The limiter canonicalizes the request-target so
  origin-form and absolute-form spellings of one route share a bucket, and malformed targets fail closed
  (final-fix I-1).
- **Timing residual (final-fix I-3, accepted).** Argon2id work-factor equalization on login and generic
  `204` bodies do not eliminate timing side channels: verification/recovery mail timing can still differ
  between known and unknown accounts. This residual is formally accepted for this foundation and mitigated
  by rate limiting and monitoring; it is not claimed that timing cannot reveal account existence.

## Infrastructure still required

Before any production deployment, separate infrastructure plans must provide: a real persistent repository
(PostgreSQL per the approved design) enforcing the single-owner invariant and recovery reset atomically
across processes, a real mail provider (none is selected), distributed rate limiting, HTTPS deployment,
backups, and retention/deletion policy. The development memory adapters are single-process and their
rate-limit Map is unbounded; neither is acceptable in production.

## Authentication primitives

Passwords must contain 12–128 UTF-16 code units (see the rule above). `hashPassword` validates that boundary and uses `argon2.hash`; `verifyPassword` uses `argon2.verify`. The library's Argon2id default is retained (no `type` override), with these explicit parameters:

**argon2 native binary note (final-fix M-6).** `argon2` is a native Node addon. The committed lockfile pins a
release whose prebuilt binaries are verified on Node 22 (`v22.23.4`) and Node 26 (`v26.13.0`) — the two
runtimes this foundation's checks run on. Other Node targets or platforms without a matching prebuild may
require a local build toolchain (python3, make, and a C/C++ compiler) to compile the addon from source; that
is an environment concern, not a dependency change, and no root/Electron/frontend dependency or lockfile is
touched by this package.

| Parameter | Value |
| --- | --- |
| `memoryCost` | 65,536 KiB (64 MiB) |
| `timeCost` | 3 iterations |
| `parallelism` | 4 lanes |

One-time codes contain 32 random bytes encoded as base64url. Only their lowercase SHA-256 hex hashes are stored. Invite codes expire after 7 days; verification and recovery codes expire after 15 minutes. `createCode` accepts `now` and returns `expiresAt` as integer milliseconds since the Unix epoch, with `now` defaulting to `Date.now()`.

Raw passwords and one-time codes must never be logged.
