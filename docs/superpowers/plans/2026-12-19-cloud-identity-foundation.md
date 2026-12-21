# Cloud Identity Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the provider-neutral Cloud identity slice: invite-only email/password accounts, verification, secure sessions, recovery, and an HTTP API with production-safe boundaries.

**Architecture:** Create a new `cloud/api` Node ESM package with an Express composition root, an auth domain service, and explicit repository/mailer interfaces. In-memory implementations live only under `support/` for tests and local development; production composition must refuse them. PostgreSQL, S3, and real email delivery are separate infrastructure plans, not silent fallbacks in this slice.

**Tech Stack:** Node.js >=22, Express 5.3, zod 4.6, argon2 (Argon2id), secure HTTP cookies, `node:test`. No Electron/root runtime dependency is added.

**Spec:** `docs/superpowers/specs/2026-12-19-local-cloud-pwa-design.md`

## Global Constraints

- Local and Cloud remain independent; this package has no Local filesystem, Git, terminal, LAN, MCP, or Electron bridge access.
- Registration is invite-only. An invited but unverified account cannot read or write vault data.
- Email + password uses Argon2id, verified email, recovery, and server-side sessions.
- Production requires HTTPS. Session cookies are `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`; session tokens never appear in URLs or persistent browser storage.
- Invite, verification, and recovery secrets are random one-time codes submitted in JSON bodies, not links or URL query parameters. Only SHA-256 code hashes are stored.
- Every API error is `{ "detail": string, "code": string }`; unexpected errors never expose stacks, secrets, or local paths.
- Cookie-authenticated mutations require an allowed `Origin`. `CLOUD_ALLOWED_ORIGINS` is a comma-separated exact-origin allow-list; no wildcard origins.
- Passwords are 12–128 characters. Invite codes expire after 7 days; verification/recovery codes after 15 minutes; sessions after 30 days. Codes and sessions are single-use/revocable as described below.
- Login performs an Argon2id verification against a fixed, precomputed dummy hash (same encoded cost parameters as real hashes) when the email is unknown, so response timing does not reveal account existence; the dummy result is always discarded and the error stays the generic `401 invalid_credentials`. The raw dummy password is never stored. `requestRecovery` mail timing cannot be fully equalized; rate limiting is the mitigation.
- Password recovery confirmation is one atomic repository operation, `resetPasswordAndRevokeAccess({ codeHash, passwordHash, now }) -> UserRecord | null`: it consumes the presented recovery code, updates the password, revokes every session of the user, and revokes every other outstanding recovery code for that user in a single indivisible step (one cross-process transaction in production; synchronous end-to-end in memory). Missing, wrong-purpose, expired, replayed, and missing-user codes return null with no partial writes; other users' records are never touched. **Amended by final fix wave 1 (I-6):** a successful recovery also revokes every outstanding verification code for that same user in the same atomic operation, so an unverified user must request a fresh verification code after recovery; invalid/expired/wrong-purpose attempts still cause no writes. This supersedes the earlier Task 4/5 verification-code preservation deferral because Task 7 issues a session after verification, so a stale code could otherwise mint a fresh session.
- Bootstrap, invitation, code acceptance/verification, login, and recovery endpoints are rate-limited to 5 attempts per 15 minutes per IP + route. The limiter clock/store are injectable for tests.
- First-owner bootstrap is an atomic repository check-and-insert: `createFirstOwner({ email, passwordHash, verifiedAt }) -> UserRecord | null`, with null mapped to `403 bootstrap_closed`. Production adapters must enforce the single-owner invariant across processes (transaction plus an enforceable unique owner invariant); a process-local mutex is not sufficient.
- HTTP auth responses expose only the public user DTO `{ id, email, role, verifiedAt }`. Never serialize `passwordHash` or raw invite/verification/recovery/session codes; route contract tests must prove their absence.
- `createApp` accepts only configs produced by `loadConfig`; omitted, forged, or tampered configs fail `invalid_config`.
- Every repo, mailer, and rate-limit adapter declares boolean `isMemoryAdapter`; unmarked or non-boolean adapters fail `invalid_adapter_contract` in every environment. Production accepts only explicit `false`; memory support adapters declare `true`.
- In-memory repositories, rate-limit stores, and the outbox mailer are test/development adapters only. `NODE_ENV=production` refuses to compose with them.
- No production email provider is invented. `Mailer` is an interface; the support outbox records messages for tests.
- New Cloud dependencies belong to `cloud/api/package.json`, not the Electron root package. Use the current argon2 release compatible with Node >=22 and commit its lockfile.
- Tests use `node:test` beside the module. Run focused tests after each task and the whole Cloud suite before committing.
- Every commit uses the required Mistral Vibe heredoc, including `Generated by Mistral Vibe.` and `Co-Authored-By: Mistral Vibe <vibe@mistral.ai>`.
- This plan adds no frontend strings. Later client plans must add English and Russian strings together.
- Desktop Cloud integration is not smuggled into this slice. A later client plan must either load the Cloud-hosted entry same-origin in Electron or separately approve a native session design; cross-origin cookie behavior must not be guessed.

## Review Focus

1. **Code replay, expiry, and token disclosure:** invite/verification/recovery codes are hashed, expire, and are consumed atomically. Tests: replayed and expired codes fail; raw codes never appear in repository records or API responses.
2. **Unverified or cross-user access:** ownership and verification are checked on the server. Tests: unverified users fail `requireVerified`; user B cannot use user A's session or invite administrator routes.
3. **Session fixation, CSRF, and logout:** sessions use fresh random tokens, mutations check Origin, and logout/recovery revoke server state. Tests: foreign Origin fails, old cookies fail after logout/recovery, and a new login receives a different token.
4. **Account enumeration and bootstrap abuse:** login/recovery/verification responses are generic where appropriate, and bootstrap closes permanently after the first owner. Tests: unknown and known recovery emails both return 204; a second bootstrap fails even with the original token.
5. **Development adapters reaching production:** production composition refuses memory repositories, rate-limit stores, outbox mailer, and missing provider configuration. Tests: production composition throws before opening a listener; development composition works only with explicit adapters.

---

### Task 1: Scaffold the Cloud package and composition boundary

**Files:**
- Create: `cloud/api/package.json`
- Create: `cloud/api/package-lock.json`
- Create: `cloud/api/src/config.js`
- Create: `cloud/api/src/errors.js`
- Create: `cloud/api/src/app.js`
- Create: `cloud/api/support/test-server.js`
- Test: `cloud/api/src/app.test.js`
- Test: `cloud/api/src/config.test.js`

**Interfaces:**
- Consumes: none.
- Produces: `createApp({ repo, mailer, rateLimitStore, config }) -> Express app`; `CloudError(status, code, detail)`; `loadConfig(env) -> config`; `bootTestServer({ repo, mailer, rateLimitStore, config }) -> { base, call, stop }`.

- [ ] **Step 1: Write failing composition tests**

In `app.test.js`, assert `GET /api/cloud/health` returns `200 { "status": "ok" }`, an unknown API route returns JSON `{ detail, code }`, and production composition with memory adapters throws `development_adapters_forbidden`. In `config.test.js`, assert exact-origin parsing rejects wildcards and empty production secrets.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `node --test cloud/api/src/app.test.js cloud/api/src/config.test.js`
Expected: FAIL because the Cloud package and exports do not exist.

- [ ] **Step 3: Implement the package and composition boundary**

Create the ESM package with scripts `test`, `check`, and `start`. `loadConfig` reads `NODE_ENV`, `CLOUD_ALLOWED_ORIGINS`, and `CLOUD_BOOTSTRAP_TOKEN`; session TTL is the fixed 30-day constant from Global Constraints. `createApp` installs JSON body limits, error handling, health, and the auth router from Task 7; until then it may register only health and the 404 handler. `bootTestServer` listens on `127.0.0.1` port `0`, supplies a fetch-based `call(method, path, { body, headers })`, and always closes the server.

- [ ] **Step 4: Run the tests and verify they pass**

Run: `node --test cloud/api/src/app.test.js cloud/api/src/config.test.js`
Expected: PASS.

- [ ] **Step 5: Commit the scaffold**

Stage only the Task 1 files and commit with `feat(cloud): scaffold identity service` using the required heredoc.

### Task 2: Add password and one-time-code primitives

**Files:**
- Modify: `cloud/api/package.json`
- Modify: `cloud/api/package-lock.json`
- Create: `cloud/api/README.md`
- Create: `cloud/api/src/auth/password.js`
- Create: `cloud/api/src/auth/codes.js`
- Test: `cloud/api/src/auth/password.test.js`
- Test: `cloud/api/src/auth/codes.test.js`

**Interfaces:**
- Consumes: `CloudError` from Task 1.
- Produces: `hashPassword(password) -> Promise<string>`; `verifyPassword(hash, password) -> Promise<boolean>`; `createCode({ purpose, now = Date.now() }) -> { code, codeHash, expiresAt }`, where `now` and `expiresAt` are integer milliseconds since epoch; `hashCode(code) -> string`; `validatePassword(password) -> void`.

- [ ] **Step 1: Write failing primitive tests**

Assert an Argon2id hash verifies only the original password; passwords outside 12–128 characters throw `400 weak_password`; two codes differ; `codeHash` is SHA-256 hex and does not contain the raw code; invite expiry is exactly `now + 7 days`, while verification/recovery expiry is `now + 15 minutes`.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `node --test cloud/api/src/auth/password.test.js cloud/api/src/auth/codes.test.js`
Expected: FAIL because the modules do not exist.

- [ ] **Step 3: Implement the primitives**

Add argon2 only to `cloud/api/package.json` and refresh its lockfile. Use `argon2.hash`/`argon2.verify` with the library's Argon2id default and explicit memory/time parameters recorded in the new `cloud/api/README.md`. Generate 32 random bytes with `crypto.randomBytes`, encode base64url, and hash with `crypto.createHash('sha256')`. `createCode` accepts exactly `purpose: 'invite' | 'verification' | 'recovery'` and applies the corresponding expiry; `now` defaults to `Date.now()` and both time values are integer milliseconds since epoch. Never log raw passwords or codes.

- [ ] **Step 4: Run the tests and verify they pass**

Run: `node --test cloud/api/src/auth/password.test.js cloud/api/src/auth/codes.test.js`
Expected: PASS.

- [ ] **Step 5: Commit the primitives**

Stage only Task 2 files and commit with `feat(cloud): add password and code primitives` using the required heredoc.

### Task 3: Define repository and mailer contracts with memory test adapters

**Files:**
- Create: `cloud/api/src/auth/contracts.js`
- Create: `cloud/api/support/memory-auth-repository.js`
- Create: `cloud/api/support/outbox-mailer.js`
- Test: `cloud/api/support/memory-auth-repository.test.js`

**Interfaces:**
- Consumes: code hashes and user IDs from Tasks 1–2.
- Produces the exact `AuthRepository` methods below and `Mailer` methods below; memory implementations are importable only from `support/`.

```js
// AuthRepository
countOwners()
createUser({ email, passwordHash, role, verifiedAt })
createFirstOwner({ email, passwordHash, verifiedAt }) // atomic; null when already closed
findUserByEmail(email)
findUserById(id)
markVerified(id, verifiedAt)
updatePassword(id, passwordHash)
createCode({ purpose, email, userId, codeHash, expiresAt })
consumeCode({ purpose, codeHash, now }) // atomic; returns record or null
createSession({ userId, tokenHash, expiresAt })
findSession({ tokenHash, now })
revokeSession(tokenHash)
revokeUserSessions(userId)
resetPasswordAndRevokeAccess({ codeHash, passwordHash, now }) // atomic recovery reset (added by the Task 5 security fix); returns the updated user or null

// Mailer
sendInvite({ email, code })
sendVerification({ email, code })
sendRecovery({ email, code })
```

- [ ] **Step 1: Write failing adapter tests**

Assert users have UUIDs and normalized unique emails; `consumeCode` returns a record once and `null` on replay; expired codes return `null`; `findSession` rejects expired sessions; revoking a user revokes all of that user's sessions; outbox messages contain the recipient, purpose, and raw code only in the test outbox.

- [ ] **Step 2: Run the test and verify it fails**

Run: `node --test cloud/api/support/memory-auth-repository.test.js`
Expected: FAIL because the contracts/adapters do not exist.

- [ ] **Step 3: Implement the contracts and adapters**

Document the methods as JSDoc contracts in `contracts.js`. Keep memory state inside each repository instance, normalize email with trim + lowercase, and make `consumeCode` check purpose, expiry, and used state before atomically marking it used. Add an `isMemoryAdapter = true` marker to both support adapters for the production guard.

- [ ] **Step 4: Run the test and verify it passes**

Run: `node --test cloud/api/support/memory-auth-repository.test.js`
Expected: PASS.

- [ ] **Step 5: Commit the contracts**

Stage only Task 3 files and commit with `feat(cloud): define identity repository contracts` using the required heredoc.

### Task 4: Implement invitation, bootstrap, and verification use cases

**Files:**
- Create: `cloud/api/src/auth/service.js`
- Test: `cloud/api/src/auth/service.test.js`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces: `createAuthService({ repo, mailer, config, clock })` with `bootstrap({ bootstrapToken, email, password }) -> user`, `invite({ actor, email }) -> void`, `acceptInvite({ code, password }) -> user`, `verifyEmail({ code }) -> user`, and `requestVerification({ email }) -> void`. Session methods are added in Task 5.

- [ ] **Step 1: Write failing invitation/bootstrap tests**

Assert the first valid `bootstrap({ bootstrapToken, email, password })` creates a verified `owner` and later calls fail `403 bootstrap_closed`; an invalid token fails `403 invalid_bootstrap_token`. `invite({ actor, email })` requires `actor.role === 'owner'`, creates a 7-day invite code, and sends it through `Mailer.sendInvite`. Public/unknown actors cannot invite.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `node --test cloud/api/src/auth/service.test.js`
Expected: FAIL because `createAuthService` does not exist.

- [ ] **Step 3: Implement bootstrap and invitations**

`bootstrap` checks `countOwners() === 0` before comparing the configured bootstrap token with a timing-safe equal, validates email/password, hashes the password, and creates the owner through atomic `createFirstOwner`; a concurrent loser receives null and fails `403 bootstrap_closed`. `invite` creates only a code record and sends email; it does not create a user or return the raw code in its result.

- [ ] **Step 4: Write failing acceptance/verification tests**

Assert `acceptInvite({ code, password })` consumes a valid invite, creates an unverified `member`, and sends a verification code; replay fails `400 invalid_code`. `verifyEmail({ code })` consumes the code, marks the user verified, and returns the user. `requestVerification({ email })` always resolves without revealing whether the account exists and sends a new code only for an existing unverified user.

- [ ] **Step 5: Run the new tests and verify they fail**

Run: `node --test cloud/api/src/auth/service.test.js`
Expected: FAIL because acceptance/verification methods are missing.

- [ ] **Step 6: Implement acceptance and verification**

Consume codes through `repo.consumeCode`, create the unverified member only after a valid invite, send verification through `Mailer.sendVerification`, and mark the user verified only after a valid verification code. Do not return raw codes from any method.

- [ ] **Step 7: Run the tests and verify they pass**

Run: `node --test cloud/api/src/auth/service.test.js`
Expected: PASS.

- [ ] **Step 8: Commit the use cases**

Stage only Task 4 files and commit with `feat(cloud): add invite and verification flow` using the required heredoc.

### Task 5: Implement login, sessions, logout, and recovery

**Files:**
- Modify: `cloud/api/src/auth/service.js`
- Modify: `cloud/api/src/auth/service.test.js`
- Modify: `cloud/api/src/auth/contracts.js` (atomic `resetPasswordAndRevokeAccess` contract, added by the Task 5 security fix)
- Modify: `cloud/api/support/memory-auth-repository.js` (synchronous atomic implementation)
- Test: `cloud/api/support/memory-auth-repository.test.js`

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces: `createSession(userId) -> { sessionToken, expiresAt }`; `login({ email, password }) -> { user, sessionToken, expiresAt }`; `logout(sessionToken) -> void`; `me(sessionToken) -> user`; `requestRecovery({ email }) -> void`; `confirmRecovery({ code, password }) -> void`; plus the repository method `resetPasswordAndRevokeAccess({ codeHash, passwordHash, now }) -> UserRecord | null` used by `confirmRecovery`.

- [ ] **Step 1: Write failing session/recovery tests**

Assert `createSession(userId)` returns a fresh random token and 30-day expiry, and correct login returns the user plus that session; two logins receive different tokens. Wrong password and unknown email return the same `401 invalid_credentials`, and the unknown-email path performs a dummy Argon2id verify against a fixed precomputed hash (deterministic spy at the Argon2 boundary, not a timing-only assertion); unverified login returns `403 email_not_verified`; `me` rejects unknown/expired/revoked tokens with `401 unauthorized`; logout revokes the exact session. Recovery request returns the same result for known/unknown email; confirm consumes a valid code, updates the Argon2id hash, revokes every user session **and every other outstanding recovery code for that user** (verification codes and other users' records survive), rejects replay, and allows exactly one of two different valid codes used concurrently.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `node --test cloud/api/src/auth/service.test.js`
Expected: FAIL because the new methods are missing.

- [ ] **Step 3: Implement the session and recovery methods**

Implement `createSession` with 32 random bytes and store only its SHA-256 hash; `login` calls it only after password and verification checks, and performs an awaited `verifyPassword` against the fixed module-level `DUMMY_PASSWORD_HASH` (valid Argon2id, same cost parameters as `password.js`, raw dummy password never recorded) on the unknown-email path before throwing the unchanged `401 invalid_credentials`. `me` joins the session to the user and rejects expired sessions. Recovery responses do not reveal account existence. `confirmRecovery` validates inputs, hashes the new password, then calls `repo.resetPasswordAndRevokeAccess({ codeHash, passwordHash, now: clock() })` once — the repository atomically consumes the presented recovery code, updates the password, revokes all of the user's sessions, and revokes all other outstanding recovery codes for that user; null maps to the generic `400 invalid_code`. Hashing before code validation means invalid attempts incur Argon2 cost; Task 6 rate limiting is the mandatory mitigation.

- [ ] **Step 4: Run the tests and verify they pass**

Run: `node --test cloud/api/src/auth/service.test.js`
Expected: PASS.

- [ ] **Step 5: Commit the session flow**

Stage only Task 5 files and commit with `feat(cloud): add sessions and account recovery` using the required heredoc.

### Task 6: Add HTTP security middleware

**Files:**
- Create: `cloud/api/src/auth/middleware.js`
- Create: `cloud/api/support/memory-rate-limit-store.js`
- Modify: `cloud/api/src/app.js`
- Modify: `cloud/api/support/test-server.js`
- Test: `cloud/api/src/auth/middleware.test.js`
- Test: `cloud/api/support/memory-rate-limit-store.test.js`

**Interfaces:**
- Consumes: `AuthRepository`, config, `CloudError`, `hashCode` from Task 2, and the `rateLimitStore` accepted by `createApp` in Task 1.
- Produces from `cloud/api/src/auth/middleware.js`:
  - `requireOrigin(config)` — Express middleware; a missing, non-string, or foreign `Origin` fails `403 origin`; only exact `config.allowedOrigins.includes(origin)` passes. No wildcard, normalization, or forwarded-header trust.
  - `requireSession(repo, { clock = () => Date.now() } = {})` — async Express middleware; parses only the `monos_cloud_session` cookie from `req.headers.cookie` (no cookie-parser); missing, malformed, duplicate, empty, unknown, expired, or revoked tokens fail `401 unauthorized`. It hashes the token with `hashCode`, validates `clock()` as a finite number before lookup (else `500 invalid_session_clock`), awaits `repo.findSession({ tokenHash, now })` then `repo.findUserById(session.userId)`, and attaches exactly `req.auth = { session, user }` only after both records exist. Repository errors go to `next(err)` and `next` is never called twice; the raw token is never logged or stored.
  - `requireVerified()` and `requireOwner()` — read `req.auth`; a missing auth/session/user fails closed with `401 unauthorized` before the specific check. `requireVerified` rejects null/invalid `verifiedAt` with `403 email_not_verified`; `requireOwner` rejects any role other than exact `owner` with `403 owner_required`.
  - `rateLimit({ windowMs, max, clock = () => Date.now(), store })` — async Express middleware. Validates positive-integer `windowMs`/`max`, a function `clock`, and a store with a function `hit` plus boolean `isMemoryAdapter`; invalid composition throws a server `CloudError` (`invalid_rate_limit_config` / `invalid_adapter_contract`), never a memory fallback. The bucket key is `JSON.stringify([ip, method, pathname])` with `ip` from `req.ip` (fallback `req.socket?.remoteAddress`, then `'unknown'`), `req.method`, and the `req.originalUrl`/`req.url` pathname with the query string removed, lowercased, and trailing slashes removed (root `/` preserved), so query strings and case/trailing-slash variants cannot bypass a bucket while distinct canonical routes/methods stay separate. Canonicalization applies only to the key: Express routing remains unchanged and percent-encoding is not decoded; forwarded headers are never read directly. It awaits `store.hit(key, now, windowMs)` — the store contract remains two-arg compatible, `hit(key, now, optionalWindowMs) -> { count, resetAt }`, and `rateLimit` always supplies the third argument. The first `max` hits pass; hit `max + 1` fails `429 too_many_requests` with a `Retry-After` header derived from `resetAt` (ceil seconds, minimum 1). Store results must carry integer `count >= 1` and finite `resetAt`; malformed clock/store results and store errors fail closed via `next(err)` (`invalid_rate_limit_clock` / `invalid_rate_limit_result`), never allow by default.
  - `sessionCookie({ token, expiresAt, secure, isProduction })` — host-only `monos_cloud_session` Set-Cookie string with encoded token, `Path=/`, `HttpOnly`, `SameSite=Lax`, `Expires=<UTC date>`, and `Secure` iff `secure === true`; no `Domain` attribute. Requires a non-empty string token, a valid integer `expiresAt`, boolean `secure`, and an explicit boolean `isProduction` (no default). `isProduction === true` with `secure !== true` throws server `CloudError` code `insecure_production_cookie`; other invalid inputs throw `invalid_session_cookie`.
  - `clearSessionCookie({ secure, isProduction })` — same explicit flag validation and production refusal; returns an empty cookie value with `Path=/`, `HttpOnly`, `SameSite=Lax`, `Expires=Thu, 01 Jan 1970 00:00:00 GMT`, `Max-Age=0`, and `Secure` iff requested.
- Produces from `cloud/api/support/memory-rate-limit-store.js`: `createMemoryRateLimitStore(defaultWindowMs = 15*60*1000) -> { isMemoryAdapter: true, hit(key, now, windowMs = defaultWindowMs) }`. Closure-owned Map with input validation and fixed windows: no entry or `now >= resetAt` starts `count = 1, resetAt = now + windowMs`; otherwise the count increments and `resetAt` is retained. Returns copies and isolates keys. Two-argument `hit(key, now)` uses the 15-minute default; `rateLimit`'s explicit `windowMs` overrides it. The Map stays in `support/`, never in production `src`.
- `createApp` exposes the already validated explicit store as `app.locals.rateLimitStore` for Task 7 and never instantiates a default store. `bootTestServer` continues to require and pass explicit `repo`/`mailer`/`rateLimitStore`/`config` (no change was needed in Task 6: it already threads the store through).

- [ ] **Step 1: Write failing middleware tests**

Assert a missing/foreign/non-string Origin receives `403 origin` and an allowed exact Origin passes (exact string membership, no forwarded-header trust); missing, malformed, duplicate, empty, unknown, expired, and revoked sessions receive `401 unauthorized`, and a valid session attaches exactly `req.auth = { session, user }` after the hashed lookup; missing auth fails closed with `401` before the specific check, unverified users receive `403 email_not_verified` from `requireVerified`, and non-owners receive `403 owner_required`; the sixth auth attempt inside 15 minutes receives `429 too_many_requests` with a `Retry-After` header, query strings and case/trailing-slash variants share one bucket, root `/` is preserved, percent-encoding is not decoded, methods/distinct canonical paths stay separate, and store/clock failures fail closed; cookie attributes match Global Constraints, both cookie helpers require an explicit boolean `isProduction`, and production refuses a non-Secure cookie. Assert the memory store resets a window exactly at `resetAt`, keeps two-argument `hit(key, now)` on the 15-minute default, returns copies, isolates keys, and carries the production-guard marker. Assert `createApp` exposes the explicit store as `app.locals.rateLimitStore`.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `node --test cloud/api/src/auth/middleware.test.js cloud/api/support/memory-rate-limit-store.test.js`
Expected: FAIL because middleware and the store do not exist.

- [ ] **Step 3: Implement and wire the middleware**

Parse only the `monos_cloud_session` cookie from `req.headers.cookie`, decode it safely, hash its token with `hashCode` before repository lookup, and attach exactly `{ session, user }` to `req.auth` only after both awaited lookups succeed. Compare Origin by exact string membership in `config.allowedOrigins`. Implement fixed-window limiting against the injected store with the `JSON.stringify([ip, method, pathname])` key (query stripped, pathname lowercased and trailing slashes removed with root `/` preserved only for the key, no percent-decoding or Express routing change, no forwarded-header trust), always passing `windowMs` as the store's optional third argument; keep the Map implementation only in `support/memory-rate-limit-store.js`. Emit host-only session/clear cookie strings whose `isProduction` flag is explicit and which refuse non-Secure cookies in production. Expose the validated store as `app.locals.rateLimitStore` in `createApp` and wire the store through `bootTestServer` without adding a production default.

- [ ] **Step 4: Run the tests and verify they pass**

Run: `node --test cloud/api/src/auth/middleware.test.js cloud/api/support/memory-rate-limit-store.test.js`
Expected: PASS.

- [ ] **Step 5: Commit the middleware**

Stage only Task 6 files and commit with `feat(cloud): guard identity HTTP routes` using the required heredoc.

### Task 7: Expose the identity HTTP API

**Files:**
- Modify: `cloud/api/package.json`
- Modify: `cloud/api/package-lock.json`
- Create: `cloud/api/src/auth/routes.js`
- Create: `cloud/api/src/auth/routes.test.js`
- Modify: `cloud/api/src/app.js`
- Modify: `cloud/api/support/test-server.js`
- Modify: `cloud/api/src/app.test.js` (only the eager-limiter fixture compatibility update)
- Modify: `cloud/api/src/auth/middleware.test.js` (only the eager-limiter fixture compatibility update)
- Modify: `cloud/api/support/memory-auth-repository.test.js` (only the eager-limiter fixture compatibility update)

**Interfaces:**
- Consumes: `createAuthService` and middleware from Tasks 4–6.
- Produces `createAuthRouter({ service, repo, config, rateLimitStore, clock }) -> Express router`, mounted once at `/api/cloud/auth`.
- `createApp({ repo, mailer, rateLimitStore, config, clock })` and `bootTestServer({ repo, mailer, rateLimitStore, config, clock })` accept an optional clock defaulting to `Date.now()`; existing callers remain valid. The composition root creates exactly one `createAuthService({ repo, mailer, config, clock })` and one `createAuthRouter({ service, repo, config, rateLimitStore: app.locals.rateLimitStore, clock })`, sharing that clock with the service, `requireSession`, and every limiter. No hidden adapter or store fallback is allowed.
- Produces the following exact routes; successful login/bootstrap/verification set the session cookie, and no route returns a raw invite/verification/recovery/session code in JSON.
- **Binding note from Task 6:** pass `secure: config.isProduction` and `isProduction: config.isProduction` to both `sessionCookie` and `clearSessionCookie` — the flag is explicit with no default, and production refuses non-Secure cookies (`insecure_production_cookie`). Each limited route constructs exactly one `rateLimit({ windowMs: 15 * 60 * 1000, max: 5, clock, store: app.locals.rateLimitStore })`; logout and `GET /me` have no limiter. Following the Task 7 fix-1 ruling, the key pathname alone is query-stripped, lowercased, and stripped of trailing slashes (root `/` preserved), without percent-decoding or any Express case-sensitive/strict routing change. Real composition-root regressions exhaust canonical login and recovery/confirm, then prove uppercase and trailing-slash variants receive `429` from the same bucket. Logout clears the session cookie with `clearSessionCookie` on success **and** on `401`/`403` responses while preserving the JSON error body unchanged.

| Method | Path | Body / auth | Success |
| --- | --- | --- | --- |
| POST | `/api/cloud/auth/bootstrap` | `{ bootstrapToken, email, password }` + Origin + rate limit | `201 { user }` + cookie |
| POST | `/api/cloud/auth/invitations` | `{ email }` + owner session + Origin + rate limit | `204` |
| POST | `/api/cloud/auth/accept-invite` | `{ code, password }` + Origin + rate limit | `204` |
| POST | `/api/cloud/auth/verify-email` | `{ code }` + Origin + rate limit | `200 { user }` + cookie |
| POST | `/api/cloud/auth/verification/request` | `{ email }` + Origin + rate limit | `204` generic |
| POST | `/api/cloud/auth/login` | `{ email, password }` + Origin + rate limit | `200 { user }` + cookie |
| POST | `/api/cloud/auth/logout` | session + Origin | `204` |
| GET | `/api/cloud/auth/me` | session | `200 { user }` |
| POST | `/api/cloud/auth/recovery/request` | `{ email }` + Origin + rate limit | `204` generic |
| POST | `/api/cloud/auth/recovery/confirm` | `{ code, password }` + Origin + rate limit | `204` |

**Actual Task 7 route and error semantics:**

- Every body-bearing route uses a strict structural zod 4.6 object schema: wrong types, missing fields, and unknown keys fail closed, but schemas add no email-format, password-length, or code-format refinements. `service.js` remains the authority for those domain rules. On bootstrap, invitations, accept-invite, verify-email, and recovery/confirm, structural failures return exactly `400 { "detail": "Invalid request body", "code": "invalid_request" }` without zod issue details; login and the two generic request routes use their specific mappings below.
- Login schema failures return the same generic `401 { "detail": "Invalid email or password", "code": "invalid_credentials" }` as service credential failures. Verification/request and recovery/request collapse malformed, unknown, wrong-type, missing-field, and unknown-key email input to an empty generic `204`, including schema-level failures; this prevents structural account enumeration. Malformed JSON, strict primitive-body rejection, and oversized bodies remain separate express.json/errorHandler behavior (`400 invalid_json` / `413 payload_too_large`), not zod mappings.
- Bootstrap, verify-email, login, and `GET /me` serialize only `{ user: { id, email, role, verifiedAt } }`. Bootstrap and verify-email call `createSession(user.id)`; login uses the fresh session returned by `service.login`; accept-invite and recovery/confirm return `204` without creating a session. Internal UserRecords, password hashes, raw codes, session tokens, and token hashes never enter JSON.
- Every listed POST requires exact Origin. Invitations chain `requireSession` → `requireVerified` → `requireOwner` → Origin → limiter and pass `req.auth.user` as actor. `GET /me` requires only `requireSession` and returns the DTO from `req.auth.user`.
- **Logout composition ruling:** after `requireSession`, the HTTP handler awaits `repo.revokeSession(req.auth.session.tokenHash)` directly. It does not re-parse the raw cookie or call `service.logout` for a second validation; the domain method remains for other callers. Route-specific error middleware clears the cookie for Origin/session/handler `401`/`403` errors and forwards the original error so the normal JSON `{ detail, code }` body is preserved.
- Eager router/limiter construction requires `store.hit`. Existing marker-only composition fixtures therefore use the real memory `hit` implementation (with their original explicit boolean marker and assertions retained); no guard assertion is removed or weakened, and no production fallback is introduced. The test-only verified-route coverage remains outside `createApp`.

- [ ] **Step 1: Write failing HTTP contract tests**

Cover every route's success status, JSON error shape, cookie attributes, required Origin, owner-only invitations, generic recovery/verification responses, recovery confirmation, rate limiting (including real HTTP canonical login and recovery/confirm exhaustion across case/trailing-slash variants), shared-clock behavior, and logout success/error cookie clearing. Exercise wrong types, missing fields, unknown keys, and each schema-error mapping. Serialize only the public user DTO `{ id, email, role, verifiedAt }`; assert that no response body contains `passwordHash` or any raw invite/verification/recovery/session code. Retain test-only verified-route coverage outside `createApp` and prove unverified users cannot reach owner/vault-like handlers; do not ship that test route in the app.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `node --test cloud/api/src/auth/routes.test.js`
Expected: FAIL because the router is not registered.

- [ ] **Step 3: Implement and register the router**

Use the strict structural zod schemas and fixed route-specific error mappings above, and register one router in `createApp` with one explicitly composed service and shared optional clock. After successful bootstrap or `verifyEmail`, call `createSession(user.id)` from Task 5 and set its cookie; verification returns a session only after the account is marked verified. Login uses its own returned session. Recovery confirmation returns no session; the user must log in again. Set cookies with `sessionCookie({ token, expiresAt, secure: config.isProduction, isProduction: config.isProduction })`, and answer logout with `clearSessionCookie({ secure: config.isProduction, isProduction: config.isProduction })` on success and on 401/403 alike, leaving the JSON error body untouched. Logout revokes `req.auth.session.tokenHash` directly through `repo.revokeSession` after `requireSession`, with route-local error middleware for cookie clearing.

- [ ] **Step 4: Run the tests and verify they pass**

Run: `node --test cloud/api/src/auth/routes.test.js cloud/api/src/app.test.js cloud/api/src/auth/middleware.test.js cloud/api/support/memory-auth-repository.test.js`
Expected: PASS, including the minimally updated eager-limiter fixtures. Then run the whole Task 7 gate from `cloud/api`: `npm test`, `npm run check`, and `/opt/homebrew/opt/node@22/bin/node --test 'src/**/*.test.js' 'support/**/*.test.js'` when that Node 22 binary is available.
Expected: all PASS on the current Node runtime and Node 22.

- [ ] **Step 5: Commit the HTTP API**

Stage only Task 7 files and commit with `feat(cloud): expose identity API` using the required heredoc.

### Task 8: Add local entry point, documentation, and whole-slice verification

**Files (actual):**
- Create: `cloud/api/src/server.js`
- Create: `cloud/api/src/server.test.js` (added by the Task 8 ruling; the brief's file list omitted it)
- Modify: `cloud/api/README.md`
- Create: `docs/CLOUD-API.md`
- Modify: `docs/architecture.md`
- Modify: `PRODUCT.md`
- Modify: `package.json` (root, scripts only)
- Modify: this plan
- Unchanged: `cloud/api/src/app.js` and `cloud/api/src/app.test.js` — the brief's Steps 1–3 were stale (ruling below), so no app.js/app.test.js churn occurred.

**Interfaces:**
- Consumes: all previous tasks.
- Produces: `npm run test:cloud`, `npm run check:cloud`, and `npm --prefix cloud/api start` for explicit development adapters only; `startServer({ repo, mailer, rateLimitStore, config, clock, port }) -> { app, server, port, base, stop }` and the CLI `main(env)` in `cloud/api/src/server.js`.

**Binding ruling (from the ledger):** the brief's production-guard Steps 1–3 were stale relative to Tasks 1/6 — `loadConfig` already refuses missing production origins/bootstrap secret and `createApp` already refuses unmarked/memory adapters before listen, with passing tests. Task 8 did not duplicate, move, weaken, or manufacture RED for those guards; it verifies them end-to-end through the new entry point and preserves their existing assertions. New RED targeted only the missing server/entry behavior.

**Actual Task 8 entry-point semantics:**

- `startServer` requires explicit repo/mailer/rateLimitStore adapters, validates an optional integer `port` (0–65535, default 0 = ephemeral), calls `createApp` before `listen`, binds only `127.0.0.1` (no host option), and returns an idempotent `stop()` that releases the listener and keep-alive sockets.
- CLI `main(env)`: (1) `loadConfig(env)` runs first, so the existing production config guards fire through the entry point; (2) production refuses with `production_entry_point_unavailable` even when the opt-in is present, because no real adapters or HTTPS deployment exist; (3) non-production requires exactly `CLOUD_ALLOW_DEV_ADAPTERS=1`, otherwise `dev_adapters_not_opted_in`; (4) `CLOUD_PORT` is an optional validated override (unset/empty = ephemeral; invalid = `invalid_cloud_port`); (5) the support memory/outbox adapters are dynamically imported only inside the opted-in branch and composed through `createApp` before listen. All refusal codes are stable, leak-free `CloudError`s documented in `cloud/api/README.md`.
- Importing `server.js` never opens a listener: `main()` runs only when the file is the direct entry script (`npm start`). The CLI prints the bound loopback URL, shuts down on SIGINT/SIGTERM, and prints refusal codes without echoing unexpected error messages.
- Tests in `server.test.js` prove: import opens no listener (child process exits cleanly); no-opt-in and wrong-opt-in refusal before listen; production-with-opt-in refusal before listen; missing production origins/bootstrap refusal through `loadConfig` before listen; the existing `createApp` guards (`development_adapters_forbidden`, `invalid_adapter_contract`, `invalid_config`) firing through `startServer` before listen; explicit non-memory adapter composition through `createApp` serving health under development and production configs; development loopback/ephemeral startup answering health and the Origin guard; `CLOUD_PORT` validation and override; cleanup with the port refusing connections afterwards; and the real CLI child process starting, answering health, and stopping on SIGTERM without leaving a process or listener behind.

- [ ] **Step 1: Write failing server/entry tests**

In the new `cloud/api/src/server.test.js`, cover the entry-point behaviors listed above. Do not add production-guard tests to `app.test.js`: those guards already exist and pass.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `node --test src/server.test.js` from `cloud/api`.
Expected: FAIL because `src/server.js` does not exist (actual RED: exit 1, `ERR_MODULE_NOT_FOUND`).

- [ ] **Step 3: Implement the explicit entry point**

Create `server.js` with the actual semantics above: explicit-adapter `startServer` (createApp before listen, loopback only, ephemeral default, validated port, idempotent stop), CLI `main` with the exact opt-in and production refusal, support adapters loaded only in the opted-in branch, stable leak-free refusal codes, and a direct-run guard so importing opens no listener. No hidden default adapters, no memory selection without opt-in, no production memory fallback, no invented provider, and no Local filesystem/Git/terminal/LAN/MCP/Electron access.

- [ ] **Step 4: Run the tests and verify they pass**

Run: `node --test src/server.test.js` from `cloud/api`.
Expected: PASS (actual GREEN: 10/10 on Node 26 and Node 22), with the existing app/config/routes suites still green.

- [ ] **Step 5: Write the documentation**

`cloud/api/README.md` documents the exact development startup command with `CLOUD_ALLOW_DEV_ADAPTERS=1`, loopback/ephemeral behavior and the `CLOUD_PORT` override, adapter boundaries, startup refusal codes, bootstrap and code expiry (invite 7 days; verification/recovery 15 minutes; sessions 30 days), password rules (12–128), and the infrastructure still required; it states that memory/outbox adapters are development/test-only and no production provider is selected. `docs/CLOUD-API.md` reproduces the exact Task 7 contract (all ten routes, strict structural zod/error mappings, generic 204 behavior, the public DTO, cookie attributes, guards, the eight 15-minute/max-5 limiters with canonical key sharing, unlimited logout/me, logout revocation/cookie clearing, and body-parser errors) and documents no note/vault/PWA/export/import APIs as existing. `docs/architecture.md` adds the independent Cloud identity boundary, explicit adapters/composition, production guards, and the explicit no-Local-bridge statement. `PRODUCT.md` records the Cloud identity foundation as in development, qualifies older local-only/no-account/no-server statements, and states that Cloud vault notes, PWA clients, the offline replica, parity operations, and export/import are not shipped by this foundation.

- [ ] **Step 6: Add the root scripts**

Add only `test:cloud` = `npm --prefix cloud/api test` and `check:cloud` = `npm --prefix cloud/api run check` to the root `package.json`. Actual: no root lockfile, Electron/frontend manifest, or Cloud dependency change.

- [ ] **Step 7: Run all affected checks**

Run from `cloud/api`: focused server/app/config/routes tests, `npm test`, `npm run check`, and `/opt/homebrew/opt/node@22/bin/node --test 'src/**/*.test.js' 'support/**/*.test.js'`. Run from the root: `npm run check:cloud`, `npm run test:cloud`, `npm run test:docs`, `node --check cloud/api/src/server.js`, and `git diff --check`. Repeat the Cloud suite and checks on Node 22 where available.
Expected: all PASS; any failure is fixed before commit.

- [ ] **Step 8: Commit the verified foundation**

Stage only Task 8 files (including `server.test.js` and this plan correction) and commit with `docs(cloud): document identity foundation` using the required heredoc.

## Final fix wave 1 amendments (consolidated, supersedes contradictory text above)

After the final whole-branch review at BASE `15a691c`, one consolidated fix wave closed six Important groups
and several minors. Where this plan's earlier task text contradicts the items below, the items below govern.

- **I-1 request-target limiter canonicalization.** `rateLimitKey` reduces the raw request-target
  (`req.originalUrl`/`req.url`) to its literal pathname before the existing lowercase/trailing-slash
  canonicalization. Origin-form and absolute-form targets for the same Express resource produce the same
  key; scheme/authority/query/fragment never add cardinality; percent-encoding is preserved and dot-segments
  are not normalized (matching Express/parseurl routing); the Host header is never read and the authority is
  never resolved. Malformed/unsupported targets (empty, authority-form, asterisk-form, non-http(s) scheme,
  empty authority) fail closed with `400 invalid_request_target`. Verified by direct key tests and real
  raw-socket (Node `net`) regressions on login and recovery/request.
- **I-2 uniform generic request failure semantics.** `requestVerification` and `requestRecovery` answer the
  same empty `204` for known, unknown, malformed, already-verified, and operational adapter/mailer-failure
  paths. Operational failures emit only a fixed server-side diagnostic code (never the error, email, code,
  or path). A persisted-but-undelivered code is consumed as best-effort compensation; a durable outbox
  remains later infrastructure. The service clock is validated before the operational catch boundary, so
  misconfiguration fails closed (`500 invalid_clock`) rather than becoming a silent `204`. Non-generic
  invite/accept/recovery-confirm error behavior is unchanged.
- **I-3 verification/recovery mail-timing residual (accepted controller ruling).** Argon2id work-factor
  equalization and generic `204` bodies do not eliminate timing side channels; a delayed mailer/repository
  can still distinguish known from unknown accounts. This residual is formally accepted for this foundation
  (equivalent to the recovery-mail timing residual), conditional on I-1 and I-2, and mitigated by rate
  limiting and monitoring. No fake in-memory queue or arbitrary sleep is added; docs state the residual
  plainly.
- **I-4 non-integer `verifiedAt` fails closed.** Login requires an integer `verifiedAt` after credential
  verification (null/undefined/string/fraction/NaN → `403 email_not_verified`, no session; integer
  0/negative/future remain accepted). The public user shape (`id`/`email`/`role` strings, `verifiedAt` null
  or integer) is validated before any session is issued, in service `me`, in `requireSession`, and at the
  HTTP DTO boundary; malformed records fail closed with `500 invalid_user_record`, never a partial DTO.
- **I-5 epoch contract.** A shared helper (`src/auth/time.js`) requires finite, nonnegative safe-integer
  epoch milliseconds before every expiry comparison or time-based write across the service, memory
  repository, `createCode`, the rate-limit store, and cookie expiry. Invalid inputs throw fixed
  `invalid_epoch`/`invalid_clock`/`invalid_session_clock`/`invalid_rate_limit_clock` errors; malformed
  stored records return no match. The middleware codes `invalid_session_clock` and
  `invalid_rate_limit_clock` are preserved and tightened to this contract.
- **I-6 atomic verification transition (contract amendment).** New repository operation
  `verifyUserAndRevokeCodes({ codeHash, now }) -> UserRecord | null` performs verification in one atomic
  step: validate the presented code and expiry, require the user to exist with exactly `verifiedAt === null`,
  set integer `verifiedAt = now`, consume the presented code, and revoke every other outstanding
  verification code for that user. Service `verifyEmail` uses it with no non-atomic fallback. Successful
  recovery also revokes same-user verification codes (amending `resetPasswordAndRevokeAccess`). Generic
  `consumeCode`/`markVerified` remain for other callers.
- **M-1 startup secret redaction.** All `config.js` error details are fixed strings that never echo raw
  environment values (origins, `NODE_ENV`, tokens); env value types are validated with fixed errors; the CLI
  prints only the machine-readable code, never the detail.
- **M-2 empty bootstrap token.** `loadConfig({})` still yields an empty token for non-production
  health/test composition, but the bootstrap use boundary refuses an empty/whitespace configured or supplied
  token in every environment, so two empty strings cannot create an owner.
- **M-3 retryable stop.** `src/server.js` and `support/test-server.js` hold the stop latch only around the
  actual close promise: a failed close can be retried, and an already-closed server is idempotent success.
- **M-4 post-listen errors.** The settled startup `once('error')` listener is removed after listening and a
  persistent lifecycle handler (injectable observer or fixed leak-free diagnostic) observes every
  post-listen error; `stop()` removes it as cleanup. The test server applies the same discipline.
- **M-5 unrecognized body-parser errors.** Accepted fail-closed/leak-free residual; the API error table is
  labeled non-exhaustive.
- **M-6 documentation/prose.** PRODUCT/README narrow the refusal to the production CLI startup and label
  programmatic loopback `startServer` as a non-deployment composition mechanic; login timing claims are
  qualified to Argon2 work-factor equalization with residuals; password length is documented as JavaScript
  UTF-16 code units (12–128) with the emoji implication; the argon2 Node 22/26-verified native-prebuild note
  is added; the runtime error table is completed/labeled non-exhaustive with the new clock/record/
  request-target codes; and the Origin wording reflects that global `express.json` runs before route
  Origin/zod middleware (malformed JSON can return `400` before Origin).

## Self-Review Checklist

- [x] Spec sections 2, 9.1–9.3, 12, and Slice 1 identity requirements map to Tasks 1–8; note objects, parity operations, clients, transfer, and offline replica are explicitly left to later plans rather than falsely claimed here.
- [x] Every step has one action and a checkable result; no step says only “handle edge cases” or “add appropriate tests.”
- [x] Repository, mailer, service, middleware, and route names match across tasks; later tasks consume earlier interfaces without redefining them.
- [x] Review Focus items 1–5 have explicit tests in Tasks 2–8.
- [x] The plan does not select an email/hosting provider, add a production memory fallback, or claim desktop cross-origin session support.
