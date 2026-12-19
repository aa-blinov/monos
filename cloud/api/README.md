# Monos Cloud API

## Authentication primitives

Passwords must contain 12–128 characters. `hashPassword` validates that boundary and uses `argon2.hash`; `verifyPassword` uses `argon2.verify`. The library's Argon2id default is retained (no `type` override), with these explicit parameters:

| Parameter | Value |
| --- | --- |
| `memoryCost` | 65,536 KiB (64 MiB) |
| `timeCost` | 3 iterations |
| `parallelism` | 4 lanes |

One-time codes contain 32 random bytes encoded as base64url. Only their lowercase SHA-256 hex hashes are stored. Invite codes expire after 7 days; verification and recovery codes expire after 15 minutes. `createCode` accepts `now` and returns `expiresAt` as integer milliseconds since the Unix epoch, with `now` defaulting to `Date.now()`.

Raw passwords and one-time codes must never be logged.
