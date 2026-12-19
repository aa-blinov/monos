# Monos Cloud API

The exact HTTP contract of the Cloud identity foundation (`cloud/api`), as implemented and tested in Tasks
1–8 of the approved identity plan. This document describes identity routes only: Cloud vault notes,
attachments, parity operations, export/import, PWA clients, and the offline replica are later plans and do
not exist. Any `/api` route not listed here answers `404 not_found`. For local startup, adapter boundaries,
and startup refusal codes, see [cloud/api/README.md](../cloud/api/README.md).

Every error answer has the same JSON shape: `{ "detail": string, "code": string }`. Unexpected failures
never expose stacks, secrets, or local paths.

## Composition and configuration

- `createApp({ repo, mailer, rateLimitStore, config, clock })` composes only explicit adapters and only a
  config produced by `loadConfig(env)`; omitted, forged, or tampered configs fail `invalid_config`.
- Every repo, mailer, and rate-limit adapter declares a boolean `isMemoryAdapter`. Unmarked or non-boolean
  adapters fail `invalid_adapter_contract` in every environment; production accepts only explicit `false`
  and refuses memory adapters with `development_adapters_forbidden` before any listener opens.
- `loadConfig` reads `NODE_ENV` (development, test, production), `CLOUD_ALLOWED_ORIGINS` (comma-separated
  exact origins, no wildcards), and `CLOUD_BOOTSTRAP_TOKEN`. Production refuses missing origins or bootstrap
  secret (`missing_production_config`) and non-HTTPS origins (`invalid_allowed_origins`).
- `src/server.js` is the explicit entry point: `startServer` for programmatic composition (explicit
  adapters, `createApp` before `listen`, loopback only) and a CLI `main` that selects the development
  memory/outbox adapters only after exactly `CLOUD_ALLOW_DEV_ADAPTERS=1` in a non-production environment.
  Production CLI startup refuses before listen (`production_entry_point_unavailable`); no provider or
  silent fallback exists.

## Route summary

All routes are mounted under `/api/cloud`. Bodies are JSON; every listed POST requires an exact allowed
`Origin` header unless noted otherwise.

| Method | Path | Body / auth | Success |
| --- | --- | --- | --- |
| GET | `/api/cloud/health` | none | `200 { "status": "ok" }` |
| POST | `/api/cloud/auth/bootstrap` | `{ bootstrapToken, email, password }` + Origin + rate limit | `201 { user }` + session cookie |
| POST | `/api/cloud/auth/invitations` | `{ email }` + owner session + Origin + rate limit | `204` empty |
| POST | `/api/cloud/auth/accept-invite` | `{ code, password }` + Origin + rate limit | `204` empty (no session) |
| POST | `/api/cloud/auth/verify-email` | `{ code }` + Origin + rate limit | `200 { user }` + session cookie |
| POST | `/api/cloud/auth/verification/request` | `{ email }` + Origin + rate limit | `204` empty, always generic |
| POST | `/api/cloud/auth/login` | `{ email, password }` + Origin + rate limit | `200 { user }` + session cookie |
| POST | `/api/cloud/auth/logout` | session + Origin; no rate limit | `204` empty + cleared cookie |
| GET | `/api/cloud/auth/me` | session; no Origin, no rate limit | `200 { user }` |
| POST | `/api/cloud/auth/recovery/request` | `{ email }` + Origin + rate limit | `204` empty, always generic |
| POST | `/api/cloud/auth/recovery/confirm` | `{ code, password }` + Origin + rate limit | `204` empty (no session) |

`{ user }` is always exactly the public DTO `{ id, email, role, verifiedAt }`. Password hashes, raw
invite/verification/recovery codes, session tokens, and token hashes never appear in any response body.

## Guards

- **Origin.** Cookie-authenticated mutations require an `Origin` header that exactly matches one entry of
  `CLOUD_ALLOWED_ORIGINS` (plain string membership; no wildcards, normalization, or forwarded-header
  trust). A missing, non-string, or foreign Origin fails `403 origin`. `GET /api/cloud/auth/me` and
  `GET /api/cloud/health` do not require an Origin.
- **Session.** `requireSession` parses only the `monos_cloud_session` cookie from the raw `Cookie` header
  (no cookie-parser), hashes the token with SHA-256 before any repository lookup, and attaches
  `req.auth = { session, user }` only after both records exist. Missing, malformed, duplicate, empty,
  unknown, expired, or revoked tokens all fail the same `401 unauthorized`.
- **Verified.** `requireVerified` fails closed with `401 unauthorized` when auth is absent, then rejects a
  non-integer `verifiedAt` with `403 email_not_verified`. An invited but unverified account can use only
  the authentication, verification, and recovery routes.
- **Owner.** `requireOwner` fails closed with `401 unauthorized` when auth is absent, then rejects any role
  other than exact `owner` with `403 owner_required`.
- **Invitations chain.** `POST /api/cloud/auth/invitations` composes requireSession → requireVerified →
  requireOwner → Origin → rate limit, and passes `req.auth.user` as the actor.

## Request body validation (strict structural zod)

Every body-bearing route validates a strict structural zod object schema: wrong types, missing fields, and
unknown keys fail closed. The schemas deliberately add no email-format, password-length, or code-format
refinements; the domain service remains the authority for those rules and their error codes.

Structural failure mappings are fixed and leak-free (zod issue details are never forwarded):

- `bootstrap`, `invitations`, `accept-invite`, `verify-email`, `recovery/confirm`: `400` with
  `{ "detail": "Invalid request body", "code": "invalid_request" }`.
- `login`: the same generic `401` as a credential failure —
  `{ "detail": "Invalid email or password", "code": "invalid_credentials" }`.
- `verification/request` and `recovery/request`: every structural failure (wrong types, missing fields,
  unknown keys, malformed email values) collapses to the same empty `204` as an unknown account, so
  structural probes cannot become an account-enumeration oracle.

Body-parser errors are separate from zod mappings: malformed JSON and strict primitive (non-object) bodies
answer `400 { "detail": "Request body must be valid JSON", "code": "invalid_json" }`; bodies over the 10 kb
identity limit answer `413 { "detail": "Request body is too large", "code": "payload_too_large" }`.

## Generic 204 behavior

- `verification/request` and `recovery/request` always answer an empty `204` for known, unknown, malformed,
  and structurally invalid email input; mail is sent only when an account actually needs it. Recovery
  includes unverified users (recovery is how they regain access); verification request does not mail
  already-verified users.
- `invitations`, `accept-invite`, `recovery/confirm`, and `logout` answer an empty `204` on success.
- `accept-invite` creates an unverified member and mails a verification code; it deliberately creates no
  session. `recovery/confirm` issues no session either — the user must log in again.

## Route semantics

- **bootstrap.** One-time first-owner initialization protected by `CLOUD_BOOTSTRAP_TOKEN` (compared as
  fixed-length SHA-256 digests with a timing-safe equality). The atomic repository operation
  `createFirstOwner` enforces the single-owner invariant; once an owner exists, every later attempt fails
  `403 bootstrap_closed` (an invalid token fails `403 invalid_bootstrap_token` while bootstrap is open).
  Success creates a session and answers `201 { user }` + cookie.
- **invitations.** Owner-only. Creates a 7-day invite code record and sends it through the mailer; returns
  no code.
- **accept-invite.** Consumes a valid invite code atomically, then creates the unverified member. Inputs
  are validated before consumption so a weak password never burns a valid invite; if user creation fails
  afterwards (for example a duplicate email, `409 email_already_exists`), the invite is consumed and a new
  one is required. Replayed, expired, or wrong-purpose codes fail `400 invalid_code`.
- **verify-email.** Consumes a valid 15-minute verification code, marks the user verified, then creates a
  session: `200 { user }` + cookie.
- **login.** One generic `401 invalid_credentials` for unknown email, malformed input, wrong password, and
  malformed stored hash. The unknown-email path performs an awaited Argon2id verify against a fixed valid
  dummy hash with identical cost parameters, so timing does not reveal account existence. Credentials are
  verified before the verification check: an unverified account with correct credentials fails
  `403 email_not_verified`. Success returns the user plus a fresh session: `200 { user }` + cookie.
- **logout.** After requireSession, the handler revokes exactly `req.auth.session.tokenHash` directly
  through the repository (no second validation). It answers `204` and clears the session cookie on success
  and on `401`/`403` failures alike, while the JSON error body stays unchanged. No rate limit applies.
- **me.** Returns the public DTO of `req.auth.user`: `200 { user }`. No Origin check and no rate limit.
- **recovery/request.** Always generic `204` (see above); sends a 15-minute recovery code only for an
  existing user.
- **recovery/confirm.** Validates inputs, hashes the new password, then calls the single atomic repository
  operation `resetPasswordAndRevokeAccess({ codeHash, passwordHash, now })`: it consumes the presented
  recovery code, updates the password, revokes every session of the user, and revokes every other
  outstanding recovery code for that user in one indivisible step. Missing, wrong-purpose, expired,
  replayed, and missing-user codes return the generic `400 invalid_code` with no partial writes;
  verification codes and other users' records are never touched. Hashing before code validation means
  invalid attempts incur Argon2 cost; the route rate limit is the mandatory mitigation.

## Session cookie

- Name: `monos_cloud_session`. Host-only: no `Domain` attribute is ever emitted.
- Set on bootstrap, verify-email, and login success: `Path=/`, `HttpOnly`, `SameSite=Lax`,
  `Expires=<UTC date>` (sessions live 30 days), and `Secure` exactly when the config is production. The
  token value is URI-encoded; session tokens never appear in URLs or persistent browser storage.
- Cleared on logout (success and `401`/`403`): empty value with `Path=/`, `HttpOnly`, `SameSite=Lax`,
  `Expires=Thu, 01 Jan 1970 00:00:00 GMT`, `Max-Age=0`, and `Secure` exactly when production.
- Both cookie helpers require an explicit boolean `isProduction`; production refuses a non-Secure cookie
  with the server error `insecure_production_cookie`.

## Rate limiting

Eight routes are limited — bootstrap, invitations, accept-invite, verify-email, verification/request,
login, recovery/request, recovery/confirm. Logout and `GET /me` are unlimited. Each limited route
constructs exactly one limiter with a fixed 15-minute window and max 5 hits; hit 6 and later answer
`429 { "detail": "Too many requests", "code": "too_many_requests" }` with a `Retry-After` header derived
from the window reset (whole seconds, minimum 1).

The bucket key is `JSON.stringify([ip, method, pathname])`: the IP from `req.ip` (socket address fallback,
then `unknown`), the method, and the pathname with the query string stripped, lowercased, and trailing
slashes removed (root `/` preserved). Case, query-string, and trailing-slash variants of the same route
therefore share one bucket, while distinct canonical paths and methods stay separate. Canonicalization
applies only to the key: Express routing is unchanged, percent-encoding is never decoded, and forwarded
headers are never read directly. The limiter clock and store are injectable; the store contract is
`hit(key, now, windowMs) -> { count, resetAt }`, and malformed clock or store results fail closed rather
than allowing by default.

## Error codes

| Status | Code | Detail |
| --- | --- | --- |
| 400 | `invalid_request` | `Invalid request body` |
| 400 | `invalid_json` | `Request body must be valid JSON` |
| 400 | `invalid_email` | `Email must be a valid email address` |
| 400 | `weak_password` | `Password must be 12-128 characters long` |
| 400 | `invalid_code` | `Code is invalid, expired, or already used` |
| 401 | `invalid_credentials` | `Invalid email or password` |
| 401 | `unauthorized` | `Authentication required` |
| 403 | `origin` | `Origin is not allowed` |
| 403 | `bootstrap_closed` | `Bootstrap is closed` |
| 403 | `invalid_bootstrap_token` | `Invalid bootstrap token` |
| 403 | `email_not_verified` | `Email address is not verified` |
| 403 | `owner_required` | `Owner role required` |
| 404 | `not_found` | `Not found` |
| 409 | `email_already_exists` | `Email already exists` |
| 413 | `payload_too_large` | `Request body is too large` |
| 429 | `too_many_requests` | `Too many requests` |
| 500 | `internal_error` | `Internal server error` |

Server-composition codes (`invalid_config`, `invalid_adapter_contract`, `development_adapters_forbidden`,
`missing_production_config`, `invalid_allowed_origins`, and the entry-point refusal codes) are startup
failures documented in [cloud/api/README.md](../cloud/api/README.md), not per-request responses.

## Expiry summary

- Passwords: 12–128 characters, hashed with Argon2id.
- Invite codes: 7 days. Verification and recovery codes: 15 minutes. Sessions: 30 days.
- Codes are random one-time secrets submitted in JSON bodies (never links or URL query parameters); only
  SHA-256 code hashes are stored, and codes are single-use.
