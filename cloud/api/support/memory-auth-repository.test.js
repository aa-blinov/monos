import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { hashCode } from '../src/auth/codes.js';
import { loadConfig } from '../src/config.js';
import { CloudError } from '../src/errors.js';
import { createMemoryAuthRepository } from './memory-auth-repository.js';
import { createMemoryVaultRepository } from './memory-vault-repository.js';
import { createMemoryNoteObjectStore } from './memory-note-object-store.js';
import { createOutboxMailer } from './outbox-mailer.js';
import { createMemoryRateLimitStore } from './memory-rate-limit-store.js';

const NOW = 1_800_000_000_000;
const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

async function createMember(repo, email = 'member@example.com') {
  return repo.createUser({
    email,
    passwordHash: 'argon2id-password-hash',
    role: 'member',
    verifiedAt: null,
  });
}

test('createUser returns the minimal user record with a UUID and normalized email', async () => {
  const repo = createMemoryAuthRepository();

  const user = await repo.createUser({
    email: '  Person@Example.COM  ',
    passwordHash: 'argon2id-password-hash',
    role: 'member',
    verifiedAt: null,
  });

  assert.match(user.id, UUID_PATTERN);
  assert.deepEqual(user, {
    id: user.id,
    email: 'person@example.com',
    passwordHash: 'argon2id-password-hash',
    role: 'member',
    verifiedAt: null,
  });
});

test('createUser rejects an email that duplicates a normalized existing email', async () => {
  const repo = createMemoryAuthRepository();
  await createMember(repo, 'person@example.com');

  await assert.rejects(
    async () => createMember(repo, '  PERSON@EXAMPLE.COM '),
    (err) =>
      err instanceof CloudError && err.status === 409 && err.code === 'email_already_exists',
  );
});

test('user finders normalize email lookups and return null for unknown users', async () => {
  const repo = createMemoryAuthRepository();
  const user = await createMember(repo);

  assert.deepEqual(await repo.findUserByEmail('  MEMBER@EXAMPLE.COM '), user);
  assert.deepEqual(await repo.findUserById(user.id), user);
  assert.equal(await repo.findUserByEmail('missing@example.com'), null);
  assert.equal(await repo.findUserById(UNKNOWN_ID), null);
});

test('countOwners counts only users with the owner role', async () => {
  const repo = createMemoryAuthRepository();
  assert.equal(await repo.countOwners(), 0);

  await repo.createUser({
    email: 'owner-one@example.com',
    passwordHash: 'owner-one-hash',
    role: 'owner',
    verifiedAt: NOW,
  });
  await createMember(repo);
  await repo.createUser({
    email: 'owner-two@example.com',
    passwordHash: 'owner-two-hash',
    role: 'owner',
    verifiedAt: NOW,
  });

  assert.equal(await repo.countOwners(), 2);
});

test('createFirstOwner inserts the first owner and returns null once any owner exists', async () => {
  const repo = createMemoryAuthRepository();

  const owner = await repo.createFirstOwner({
    email: '  Owner@Example.COM ',
    passwordHash: 'owner-hash',
    verifiedAt: NOW,
  });

  assert.match(owner.id, UUID_PATTERN);
  assert.deepEqual(owner, {
    id: owner.id,
    email: 'owner@example.com',
    passwordHash: 'owner-hash',
    role: 'owner',
    verifiedAt: NOW,
  });
  assert.equal(await repo.countOwners(), 1);

  assert.equal(
    await repo.createFirstOwner({ email: 'other@example.com', passwordHash: 'other-hash', verifiedAt: NOW }),
    null,
  );
  assert.equal(await repo.countOwners(), 1);
  assert.equal(await repo.findUserByEmail('other@example.com'), null);
});

test('createFirstOwner allows exactly one of two concurrent calls', async () => {
  const repo = createMemoryAuthRepository();

  const results = await Promise.all([
    Promise.resolve().then(() =>
      repo.createFirstOwner({ email: 'first@example.com', passwordHash: 'first-hash', verifiedAt: NOW }),
    ),
    Promise.resolve().then(() =>
      repo.createFirstOwner({ email: 'second@example.com', passwordHash: 'second-hash', verifiedAt: NOW }),
    ),
  ]);

  assert.equal(results.filter((record) => record !== null).length, 1);
  assert.equal(results.filter((record) => record === null).length, 1);
  assert.equal(await repo.countOwners(), 1);
});

test('createFirstOwner preserves 409 email_already_exists for a member email when no owner exists', async () => {
  const repo = createMemoryAuthRepository();
  await createMember(repo, 'member@example.com');

  await assert.rejects(
    async () =>
      repo.createFirstOwner({
        email: '  MEMBER@EXAMPLE.COM ',
        passwordHash: 'owner-hash',
        verifiedAt: NOW,
      }),
    (err) =>
      err instanceof CloudError && err.status === 409 && err.code === 'email_already_exists',
  );
  assert.equal(await repo.countOwners(), 0);
});

test('createFirstOwner checks owner-closed before duplicate email so a racing loser gets null', async () => {
  const repo = createMemoryAuthRepository();
  await repo.createFirstOwner({ email: 'owner@example.com', passwordHash: 'owner-hash', verifiedAt: NOW });

  // Even an email duplicating the existing owner yields null, not 409.
  assert.equal(
    await repo.createFirstOwner({ email: 'owner@example.com', passwordHash: 'other-hash', verifiedAt: NOW }),
    null,
  );
  assert.equal(await repo.countOwners(), 1);
});

test('markVerified updates only the addressed user', async () => {
  const repo = createMemoryAuthRepository();
  const user = await createMember(repo);
  const other = await createMember(repo, 'other@example.com');

  const verified = await repo.markVerified(user.id, NOW + 1000);

  assert.deepEqual(verified, { ...user, verifiedAt: NOW + 1000 });
  assert.deepEqual(await repo.findUserById(user.id), verified);
  assert.deepEqual(await repo.findUserById(other.id), other);
  assert.equal(await repo.markVerified(UNKNOWN_ID, NOW), null);
});

test('updatePassword changes only the addressed user password hash', async () => {
  const repo = createMemoryAuthRepository();
  const user = await createMember(repo);
  const other = await createMember(repo, 'other@example.com');

  const updated = await repo.updatePassword(user.id, 'new-argon2id-password-hash');

  assert.deepEqual(updated, { ...user, passwordHash: 'new-argon2id-password-hash' });
  assert.deepEqual(await repo.findUserById(user.id), updated);
  assert.deepEqual(await repo.findUserById(other.id), other);
  assert.equal(await repo.updatePassword(UNKNOWN_ID, 'unused-hash'), null);
});

test('createCode returns the minimal hashed code record with usedAt null', async () => {
  const repo = createMemoryAuthRepository();
  const rawCode = 'raw-invite-code';
  const codeHash = hashCode(rawCode);

  const record = await repo.createCode({
    purpose: 'invite',
    email: '  Invite@Example.COM ',
    userId: null,
    codeHash,
    expiresAt: NOW + 1000,
  });

  assert.match(record.id, UUID_PATTERN);
  assert.deepEqual(record, {
    id: record.id,
    purpose: 'invite',
    email: 'invite@example.com',
    userId: null,
    codeHash,
    expiresAt: NOW + 1000,
    usedAt: null,
  });
  assert.ok(!JSON.stringify(record).includes(rawCode));
});

test('consumeCode returns a code once with integer usedAt and null on replay', async () => {
  const repo = createMemoryAuthRepository();
  const codeHash = hashCode('one-time-verification-code');
  const created = await repo.createCode({
    purpose: 'verification',
    email: 'member@example.com',
    userId: USER_ID,
    codeHash,
    expiresAt: NOW + 1000,
  });

  const consumed = await repo.consumeCode({ purpose: 'verification', codeHash, now: NOW + 500 });

  assert.deepEqual(consumed, { ...created, usedAt: NOW + 500 });
  assert.ok(Number.isInteger(consumed.usedAt));
  assert.equal(
    await repo.consumeCode({ purpose: 'verification', codeHash, now: NOW + 501 }),
    null,
  );
});

test('consumeCode returns null for missing and wrong-purpose codes without consuming a match', async () => {
  const repo = createMemoryAuthRepository();
  const codeHash = hashCode('recovery-code');
  await repo.createCode({
    purpose: 'recovery',
    email: 'member@example.com',
    userId: USER_ID,
    codeHash,
    expiresAt: NOW + 1000,
  });

  assert.equal(
    await repo.consumeCode({ purpose: 'verification', codeHash, now: NOW }),
    null,
  );
  assert.equal(
    await repo.consumeCode({ purpose: 'recovery', codeHash: hashCode('missing'), now: NOW }),
    null,
  );

  const consumed = await repo.consumeCode({ purpose: 'recovery', codeHash, now: NOW });
  assert.equal(consumed.usedAt, NOW);
});

test('consumeCode returns null when now reaches expiresAt', async () => {
  const repo = createMemoryAuthRepository();
  const codeHash = hashCode('expired-code');
  await repo.createCode({
    purpose: 'verification',
    email: 'member@example.com',
    userId: USER_ID,
    codeHash,
    expiresAt: NOW + 1000,
  });

  assert.equal(
    await repo.consumeCode({ purpose: 'verification', codeHash, now: NOW + 1000 }),
    null,
  );
});

test('consumeCode atomically allows exactly one of two concurrent memory calls', async () => {
  const repo = createMemoryAuthRepository();
  const codeHash = hashCode('atomic-code');
  await repo.createCode({
    purpose: 'recovery',
    email: 'member@example.com',
    userId: USER_ID,
    codeHash,
    expiresAt: NOW + 1000,
  });

  const results = await Promise.all([
    Promise.resolve().then(() => repo.consumeCode({ purpose: 'recovery', codeHash, now: NOW })),
    Promise.resolve().then(() => repo.consumeCode({ purpose: 'recovery', codeHash, now: NOW })),
  ]);

  assert.equal(results.filter((record) => record !== null).length, 1);
  assert.equal(results.filter((record) => record === null).length, 1);
  assert.equal(results.find((record) => record !== null).usedAt, NOW);
});

test('session records contain only hashes and findSession returns null for unknown tokens', async () => {
  const repo = createMemoryAuthRepository();
  const rawToken = 'raw-session-token';
  const tokenHash = hashCode(rawToken);

  const session = await repo.createSession({
    userId: USER_ID,
    tokenHash,
    expiresAt: NOW + 1000,
  });

  assert.deepEqual(session, { userId: USER_ID, tokenHash, expiresAt: NOW + 1000 });
  assert.ok(!JSON.stringify(session).includes(rawToken));
  assert.deepEqual(await repo.findSession({ tokenHash, now: NOW }), session);
  assert.equal(await repo.findSession({ tokenHash: hashCode('unknown'), now: NOW }), null);
});

test('findSession returns null when now reaches expiresAt', async () => {
  const repo = createMemoryAuthRepository();
  const tokenHash = hashCode('expiring-session');
  await repo.createSession({ userId: USER_ID, tokenHash, expiresAt: NOW + 1000 });

  assert.equal(await repo.findSession({ tokenHash, now: NOW + 1000 }), null);
});

test('revokeSession revokes only the exact token hash', async () => {
  const repo = createMemoryAuthRepository();
  const revokedHash = hashCode('revoked-session');
  const retainedHash = hashCode('retained-session');
  await repo.createSession({ userId: USER_ID, tokenHash: revokedHash, expiresAt: NOW + 1000 });
  const retained = await repo.createSession({
    userId: USER_ID,
    tokenHash: retainedHash,
    expiresAt: NOW + 1000,
  });

  await repo.revokeSession(revokedHash);

  assert.equal(await repo.findSession({ tokenHash: revokedHash, now: NOW }), null);
  assert.deepEqual(await repo.findSession({ tokenHash: retainedHash, now: NOW }), retained);
});

test("revokeUserSessions revokes all of that user's sessions and no others", async () => {
  const repo = createMemoryAuthRepository();
  const firstHash = hashCode('first-user-session');
  const secondHash = hashCode('second-user-session');
  const otherHash = hashCode('other-user-session');
  await repo.createSession({ userId: USER_ID, tokenHash: firstHash, expiresAt: NOW + 1000 });
  await repo.createSession({ userId: USER_ID, tokenHash: secondHash, expiresAt: NOW + 1000 });
  const other = await repo.createSession({
    userId: OTHER_USER_ID,
    tokenHash: otherHash,
    expiresAt: NOW + 1000,
  });

  await repo.revokeUserSessions(USER_ID);

  assert.equal(await repo.findSession({ tokenHash: firstHash, now: NOW }), null);
  assert.equal(await repo.findSession({ tokenHash: secondHash, now: NOW }), null);
  assert.deepEqual(await repo.findSession({ tokenHash: otherHash, now: NOW }), other);
});

test('each memory repository instance owns isolated user, code, and session state', async () => {
  const first = createMemoryAuthRepository();
  const second = createMemoryAuthRepository();
  const user = await first.createUser({
    email: 'owner@example.com',
    passwordHash: 'owner-hash',
    role: 'owner',
    verifiedAt: NOW,
  });
  const codeHash = hashCode('isolated-code');
  const tokenHash = hashCode('isolated-session');
  await first.createCode({
    purpose: 'verification',
    email: user.email,
    userId: user.id,
    codeHash,
    expiresAt: NOW + 1000,
  });
  await first.createSession({ userId: user.id, tokenHash, expiresAt: NOW + 1000 });

  assert.equal(await second.countOwners(), 0);
  assert.equal(await second.findUserById(user.id), null);
  assert.equal(await second.consumeCode({ purpose: 'verification', codeHash, now: NOW }), null);
  assert.equal(await second.findSession({ tokenHash, now: NOW }), null);
});

test('the outbox mailer records only recipient, purpose, and raw code for each mail method', async () => {
  const mailer = createOutboxMailer();

  await mailer.sendInvite({ email: 'invite@example.com', code: 'raw-invite' });
  await mailer.sendVerification({ email: 'verify@example.com', code: 'raw-verification' });
  await mailer.sendRecovery({ email: 'recover@example.com', code: 'raw-recovery' });

  assert.deepEqual(mailer.messages, [
    { purpose: 'invite', email: 'invite@example.com', code: 'raw-invite' },
    { purpose: 'verification', email: 'verify@example.com', code: 'raw-verification' },
    { purpose: 'recovery', email: 'recover@example.com', code: 'raw-recovery' },
  ]);
});

test('development composition accepts the real memory repo and outbox mailer', () => {
  const config = loadConfig({
    NODE_ENV: 'development',
    CLOUD_ALLOWED_ORIGINS: 'http://localhost:5173',
    CLOUD_BOOTSTRAP_TOKEN: 'dev-bootstrap',
  });
  const repo = createMemoryAuthRepository();
  const mailer = createOutboxMailer();
  // Eager Task 7 router construction requires the real hit contract in
  // addition to the production-guard marker.
  const rateLimitStore = createMemoryRateLimitStore();

  const app = createApp({
    repo,
    mailer,
    rateLimitStore,
    vaultRepo: createMemoryVaultRepository(),
    noteObjects: createMemoryNoteObjectStore(),
    config,
  });

  assert.equal(typeof app, 'function');
  assert.equal(repo.isMemoryAdapter, true);
  assert.equal(mailer.isMemoryAdapter, true);
  assert.equal(rateLimitStore.isMemoryAdapter, true);
});

test('production composition refuses the real memory repo with development_adapters_forbidden', () => {
  const config = loadConfig({
    NODE_ENV: 'production',
    CLOUD_ALLOWED_ORIGINS: 'https://cloud.example.com',
    CLOUD_BOOTSTRAP_TOKEN: 'prod-bootstrap',
  });

  assert.throws(
    () =>
      createApp({
        repo: createMemoryAuthRepository(),
        mailer: createOutboxMailer(),
        rateLimitStore: { ...createMemoryRateLimitStore(), isMemoryAdapter: false },
        vaultRepo: { isMemoryAdapter: false },
        noteObjects: { isMemoryAdapter: false },
        config,
      }),
    (err) =>
      err instanceof CloudError &&
      err.status === 500 &&
      err.code === 'development_adapters_forbidden',
  );
});

test('production composition refuses the real outbox mailer with development_adapters_forbidden', () => {
  const config = loadConfig({
    NODE_ENV: 'production',
    CLOUD_ALLOWED_ORIGINS: 'https://cloud.example.com',
    CLOUD_BOOTSTRAP_TOKEN: 'prod-bootstrap',
  });

  assert.throws(
    () =>
      createApp({
        repo: { isMemoryAdapter: false },
        mailer: createOutboxMailer(),
        rateLimitStore: { ...createMemoryRateLimitStore(), isMemoryAdapter: false },
        vaultRepo: { isMemoryAdapter: false },
        noteObjects: { isMemoryAdapter: false },
        config,
      }),
    (err) =>
      err instanceof CloudError &&
      err.status === 500 &&
      err.code === 'development_adapters_forbidden',
  );
});

test('resetPasswordAndRevokeAccess atomically consumes the code, updates the password, and revokes sessions, other recovery codes, and same-user verification codes', async () => {
  const repo = createMemoryAuthRepository();
  const user = await createMember(repo);
  const other = await createMember(repo, 'other@example.com');

  const presentedHash = hashCode('presented-recovery-code');
  const otherRecoveryHash = hashCode('other-recovery-code');
  const verificationHash = hashCode('verification-code');
  const otherUserVerificationHash = hashCode('other-user-verification-code');
  const otherUserRecoveryHash = hashCode('other-user-recovery-code');
  await repo.createCode({ purpose: 'recovery', email: user.email, userId: user.id, codeHash: presentedHash, expiresAt: NOW + 1000 });
  await repo.createCode({ purpose: 'recovery', email: user.email, userId: user.id, codeHash: otherRecoveryHash, expiresAt: NOW + 1000 });
  await repo.createCode({ purpose: 'verification', email: user.email, userId: user.id, codeHash: verificationHash, expiresAt: NOW + 1000 });
  await repo.createCode({ purpose: 'verification', email: other.email, userId: other.id, codeHash: otherUserVerificationHash, expiresAt: NOW + 1000 });
  await repo.createCode({ purpose: 'recovery', email: other.email, userId: other.id, codeHash: otherUserRecoveryHash, expiresAt: NOW + 1000 });

  const userSessionHash = hashCode('user-session');
  const otherSessionHash = hashCode('other-session');
  await repo.createSession({ userId: user.id, tokenHash: userSessionHash, expiresAt: NOW + 1000 });
  const otherSession = await repo.createSession({ userId: other.id, tokenHash: otherSessionHash, expiresAt: NOW + 1000 });

  const updated = await repo.resetPasswordAndRevokeAccess({
    codeHash: presentedHash,
    passwordHash: 'new-argon2id-hash',
    now: NOW + 500,
  });

  assert.deepEqual(updated, { ...user, passwordHash: 'new-argon2id-hash' });
  assert.deepEqual(await repo.findUserById(user.id), updated);
  assert.deepEqual(await repo.findUserById(other.id), other, 'another user is untouched');

  // The presented code is consumed and cannot be replayed.
  assert.equal(await repo.consumeCode({ purpose: 'recovery', codeHash: presentedHash, now: NOW + 501 }), null);
  // Every other outstanding recovery code for the same user is revoked.
  assert.equal(await repo.consumeCode({ purpose: 'recovery', codeHash: otherRecoveryHash, now: NOW + 501 }), null);
  // I-6 amendment: a successful recovery also revokes every outstanding
  // verification code for that same user, so an unverified user must request a
  // fresh verification code after recovery.
  assert.equal(
    await repo.consumeCode({ purpose: 'verification', codeHash: verificationHash, now: NOW + 501 }),
    null,
    'the same-user verification code is revoked by a successful recovery',
  );
  // Another user's verification code and recovery code are not revoked.
  const otherVerification = await repo.consumeCode({ purpose: 'verification', codeHash: otherUserVerificationHash, now: NOW + 501 });
  assert.equal(otherVerification.userId, other.id);
  const otherRecovery = await repo.consumeCode({ purpose: 'recovery', codeHash: otherUserRecoveryHash, now: NOW + 501 });
  assert.equal(otherRecovery.userId, other.id);

  // Every session of the user is revoked; another user's session survives.
  assert.equal(await repo.findSession({ tokenHash: userSessionHash, now: NOW + 501 }), null);
  assert.deepEqual(await repo.findSession({ tokenHash: otherSessionHash, now: NOW + 501 }), otherSession);
});

test('resetPasswordAndRevokeAccess returns null with no writes for missing, wrong-purpose, and expired codes', async () => {
  const repo = createMemoryAuthRepository();
  const user = await createMember(repo);
  const validHash = hashCode('valid-recovery-code');
  const verificationHash = hashCode('verification-code');
  await repo.createCode({ purpose: 'recovery', email: user.email, userId: user.id, codeHash: validHash, expiresAt: NOW + 1000 });
  await repo.createCode({ purpose: 'verification', email: user.email, userId: user.id, codeHash: verificationHash, expiresAt: NOW + 1000 });
  const sessionHash = hashCode('user-session');
  const session = await repo.createSession({ userId: user.id, tokenHash: sessionHash, expiresAt: NOW + 1000 });

  assert.equal(
    await repo.resetPasswordAndRevokeAccess({ codeHash: hashCode('missing'), passwordHash: 'new-hash', now: NOW }),
    null,
    'missing code',
  );
  assert.equal(
    await repo.resetPasswordAndRevokeAccess({ codeHash: verificationHash, passwordHash: 'new-hash', now: NOW }),
    null,
    'wrong-purpose code',
  );
  assert.equal(
    await repo.resetPasswordAndRevokeAccess({ codeHash: validHash, passwordHash: 'new-hash', now: NOW + 1000 }),
    null,
    'code at the exact expiry boundary',
  );

  // No writes occurred: password, session, and both codes are untouched.
  assert.deepEqual(await repo.findUserById(user.id), user);
  assert.deepEqual(await repo.findSession({ tokenHash: sessionHash, now: NOW }), session);
  assert.equal((await repo.consumeCode({ purpose: 'verification', codeHash: verificationHash, now: NOW })).usedAt, NOW);
  assert.equal((await repo.consumeCode({ purpose: 'recovery', codeHash: validHash, now: NOW })).usedAt, NOW);
});

test('resetPasswordAndRevokeAccess rejects a replayed code after a successful reset', async () => {
  const repo = createMemoryAuthRepository();
  const user = await createMember(repo);
  const codeHash = hashCode('recovery-code');
  await repo.createCode({ purpose: 'recovery', email: user.email, userId: user.id, codeHash, expiresAt: NOW + 1000 });

  const first = await repo.resetPasswordAndRevokeAccess({ codeHash, passwordHash: 'first-new-hash', now: NOW });
  assert.equal(first.passwordHash, 'first-new-hash');

  assert.equal(
    await repo.resetPasswordAndRevokeAccess({ codeHash, passwordHash: 'second-new-hash', now: NOW + 1 }),
    null,
    'replayed code returns null',
  );
  assert.equal(
    (await repo.findUserById(user.id)).passwordHash,
    'first-new-hash',
    'a replay must not change the password',
  );
});

test('resetPasswordAndRevokeAccess consumes only the presented code and returns null when its user is missing or null', async () => {
  const repo = createMemoryAuthRepository();
  const orphanHash = hashCode('orphan-recovery-code');
  const siblingHash = hashCode('sibling-recovery-code');
  const nullUserHash = hashCode('null-user-recovery-code');
  await repo.createCode({ purpose: 'recovery', email: 'ghost@example.com', userId: UNKNOWN_ID, codeHash: orphanHash, expiresAt: NOW + 1000 });
  await repo.createCode({ purpose: 'recovery', email: 'ghost@example.com', userId: UNKNOWN_ID, codeHash: siblingHash, expiresAt: NOW + 1000 });
  await repo.createCode({ purpose: 'recovery', email: 'ghost@example.com', userId: null, codeHash: nullUserHash, expiresAt: NOW + 1000 });

  // Documented choice: a valid code whose user is missing marks only the
  // presented code consumed and returns null; a null userId follows the same
  // generic path. No password, session, or other code changes.
  assert.equal(
    await repo.resetPasswordAndRevokeAccess({ codeHash: orphanHash, passwordHash: 'new-hash', now: NOW }),
    null,
  );
  assert.equal(
    await repo.consumeCode({ purpose: 'recovery', codeHash: orphanHash, now: NOW + 1 }),
    null,
    'the presented code stays consumed',
  );
  assert.equal(
    (await repo.consumeCode({ purpose: 'recovery', codeHash: siblingHash, now: NOW + 1 })).usedAt,
    NOW + 1,
    'other codes are not revoked on the missing-user path',
  );

  assert.equal(
    await repo.resetPasswordAndRevokeAccess({ codeHash: nullUserHash, passwordHash: 'new-hash', now: NOW }),
    null,
    'null userId follows the same generic null path',
  );
  assert.equal(
    await repo.consumeCode({ purpose: 'recovery', codeHash: nullUserHash, now: NOW + 1 }),
    null,
    'the null-userId code is consumed on the same path',
  );
});

test('resetPasswordAndRevokeAccess allows exactly one of two different valid codes', async () => {
  const repo = createMemoryAuthRepository();
  const user = await createMember(repo);
  const firstHash = hashCode('first-recovery-code');
  const secondHash = hashCode('second-recovery-code');
  await repo.createCode({ purpose: 'recovery', email: user.email, userId: user.id, codeHash: firstHash, expiresAt: NOW + 1000 });
  await repo.createCode({ purpose: 'recovery', email: user.email, userId: user.id, codeHash: secondHash, expiresAt: NOW + 1000 });

  const results = await Promise.all([
    Promise.resolve().then(() =>
      repo.resetPasswordAndRevokeAccess({ codeHash: firstHash, passwordHash: 'first-new-hash', now: NOW }),
    ),
    Promise.resolve().then(() =>
      repo.resetPasswordAndRevokeAccess({ codeHash: secondHash, passwordHash: 'second-new-hash', now: NOW }),
    ),
  ]);

  assert.equal(results.filter((record) => record !== null).length, 1, 'exactly one reset succeeds');
  assert.equal(results.filter((record) => record === null).length, 1, 'the loser gets null');
  const winner = results.find((record) => record !== null);
  assert.equal((await repo.findUserById(user.id)).passwordHash, winner.passwordHash);

  // The winning reset consumed its code and revoked the other, so neither can
  // reset the password afterward.
  assert.equal(await repo.resetPasswordAndRevokeAccess({ codeHash: firstHash, passwordHash: 'third-hash', now: NOW + 1 }), null);
  assert.equal(await repo.resetPasswordAndRevokeAccess({ codeHash: secondHash, passwordHash: 'third-hash', now: NOW + 1 }), null);
  assert.equal((await repo.findUserById(user.id)).passwordHash, winner.passwordHash);
});

// --- I-6: atomic verifyUserAndRevokeCodes transition ---

async function createUnverifiedWithCodes(repo, email = 'member@example.com') {
  const user = await repo.createUser({ email, passwordHash: 'hash', role: 'member', verifiedAt: null });
  const firstHash = hashCode(`first-verification-${email}`);
  const secondHash = hashCode(`second-verification-${email}`);
  await repo.createCode({ purpose: 'verification', email, userId: user.id, codeHash: firstHash, expiresAt: NOW + 1000 });
  await repo.createCode({ purpose: 'verification', email, userId: user.id, codeHash: secondHash, expiresAt: NOW + 1000 });
  return { user, firstHash, secondHash };
}

test('verifyUserAndRevokeCodes verifies the user, consumes the presented code, and revokes sibling codes atomically', async () => {
  const repo = createMemoryAuthRepository();
  const { user, firstHash, secondHash } = await createUnverifiedWithCodes(repo);

  const verified = await repo.verifyUserAndRevokeCodes({ codeHash: firstHash, now: NOW + 500 });

  assert.deepEqual(verified, { ...user, verifiedAt: NOW + 500 });
  assert.ok(Number.isInteger(verified.verifiedAt));
  assert.deepEqual(await repo.findUserById(user.id), verified);
  // The presented code is consumed.
  assert.equal(await repo.consumeCode({ purpose: 'verification', codeHash: firstHash, now: NOW + 501 }), null);
  // The sibling verification code for the same user is revoked.
  assert.equal(
    await repo.consumeCode({ purpose: 'verification', codeHash: secondHash, now: NOW + 501 }),
    null,
    'the sibling verification code is revoked by the atomic transition',
  );
});

test('verifyUserAndRevokeCodes allows exactly one of two concurrent verifications', async () => {
  for (let trial = 0; trial < 5; trial += 1) {
    const repo = createMemoryAuthRepository();
    const { user, firstHash, secondHash } = await createUnverifiedWithCodes(repo);
    const results = await Promise.all([
      Promise.resolve().then(() => repo.verifyUserAndRevokeCodes({ codeHash: firstHash, now: NOW })),
      Promise.resolve().then(() => repo.verifyUserAndRevokeCodes({ codeHash: secondHash, now: NOW })),
    ]);
    assert.equal(results.filter((r) => r !== null).length, 1, `trial ${trial}: exactly one success`);
    assert.equal(results.filter((r) => r === null).length, 1, `trial ${trial}: the loser gets null`);
    assert.equal((await repo.findUserById(user.id)).verifiedAt, NOW);
    // Neither code can be used again.
    assert.equal(await repo.verifyUserAndRevokeCodes({ codeHash: firstHash, now: NOW + 1 }), null);
    assert.equal(await repo.verifyUserAndRevokeCodes({ codeHash: secondHash, now: NOW + 1 }), null);
  }
});

test('verifyUserAndRevokeCodes returns null with no writes for missing, wrong-purpose, expired, and replayed codes', async () => {
  const repo = createMemoryAuthRepository();
  const { user, firstHash } = await createUnverifiedWithCodes(repo);
  const recoveryHash = hashCode('recovery-code');
  await repo.createCode({ purpose: 'recovery', email: user.email, userId: user.id, codeHash: recoveryHash, expiresAt: NOW + 1000 });

  assert.equal(await repo.verifyUserAndRevokeCodes({ codeHash: hashCode('missing'), now: NOW }), null, 'missing code');
  assert.equal(await repo.verifyUserAndRevokeCodes({ codeHash: recoveryHash, now: NOW }), null, 'wrong-purpose code');
  assert.equal(await repo.verifyUserAndRevokeCodes({ codeHash: firstHash, now: NOW + 1000 }), null, 'exact expiry boundary');
  // No writes: the user is still unverified and the code is still usable.
  assert.equal((await repo.findUserById(user.id)).verifiedAt, null);
  const stillValid = await repo.verifyUserAndRevokeCodes({ codeHash: firstHash, now: NOW });
  assert.equal(stillValid.verifiedAt, NOW, 'the code remained usable after the failed attempts');
  // Replay after success returns null.
  assert.equal(await repo.verifyUserAndRevokeCodes({ codeHash: firstHash, now: NOW + 1 }), null, 'replayed code');
});

test('verifyUserAndRevokeCodes returns null and never verifies for a missing or null user', async () => {
  const repo = createMemoryAuthRepository();
  const orphanHash = hashCode('orphan-verification');
  const nullUserHash = hashCode('null-user-verification');
  await repo.createCode({ purpose: 'verification', email: 'ghost@example.com', userId: UNKNOWN_ID, codeHash: orphanHash, expiresAt: NOW + 1000 });
  await repo.createCode({ purpose: 'verification', email: 'ghost@example.com', userId: null, codeHash: nullUserHash, expiresAt: NOW + 1000 });

  assert.equal(await repo.verifyUserAndRevokeCodes({ codeHash: orphanHash, now: NOW }), null, 'missing user');
  assert.equal(await repo.verifyUserAndRevokeCodes({ codeHash: nullUserHash, now: NOW }), null, 'null userId');
  // Documented choice: the presented code is consumed on the missing/null-user
  // path so it cannot be replayed, but no user is verified.
  assert.equal(await repo.consumeCode({ purpose: 'verification', codeHash: orphanHash, now: NOW + 1 }), null);
  assert.equal(await repo.countOwners(), 0);
});

test('verifyUserAndRevokeCodes returns null and issues nothing for an already-verified or malformed user', async () => {
  // verifiedAt values that are not exactly null: already-verified integers
  // (including 0/negative, per the prior ruling) and malformed non-integers.
  for (const verifiedAt of [NOW, 0, -5, 'yes', NaN, 1.5]) {
    const repo = createMemoryAuthRepository();
    const user = await repo.createUser({ email: 'member@example.com', passwordHash: 'hash', role: 'member', verifiedAt: null });
    const codeHash = hashCode(`code-${String(verifiedAt)}`);
    const siblingHash = hashCode(`sibling-${String(verifiedAt)}`);
    await repo.createCode({ purpose: 'verification', email: user.email, userId: user.id, codeHash, expiresAt: NOW + 1000 });
    await repo.createCode({ purpose: 'verification', email: user.email, userId: user.id, codeHash: siblingHash, expiresAt: NOW + 1000 });
    // Force the stored record into the already-verified/malformed state.
    await repo.markVerified(user.id, verifiedAt);

    const result = await repo.verifyUserAndRevokeCodes({ codeHash, now: NOW + 500 });

    assert.equal(result, null, `verifiedAt ${String(verifiedAt)} must never verify again or issue a session`);
    // The stored verifiedAt is unchanged by the failed transition.
    assert.equal((await repo.findUserById(user.id)).verifiedAt, verifiedAt);
    // Safe hygiene: the stale presented and sibling codes are revoked so they
    // can never mint a session later.
    assert.equal(await repo.consumeCode({ purpose: 'verification', codeHash, now: NOW + 501 }), null);
    assert.equal(await repo.consumeCode({ purpose: 'verification', codeHash: siblingHash, now: NOW + 501 }), null);
  }
});

test('verifyUserAndRevokeCodes treats an undefined verifiedAt record as not exactly null and issues nothing', async () => {
  const repo = createMemoryAuthRepository();
  const user = await repo.createUser({ email: 'member@example.com', passwordHash: 'hash', role: 'member', verifiedAt: null });
  const codeHash = hashCode('undefined-verifiedAt-code');
  await repo.createCode({ purpose: 'verification', email: user.email, userId: user.id, codeHash, expiresAt: NOW + 1000 });
  await repo.markVerified(user.id, undefined);
  assert.equal((await repo.findUserById(user.id)).verifiedAt, undefined);

  const result = await repo.verifyUserAndRevokeCodes({ codeHash, now: NOW });

  assert.equal(result, null, 'a malformed (undefined) verifiedAt must not verify or issue a session');
  assert.equal((await repo.findUserById(user.id)).verifiedAt, undefined, 'the malformed record is unchanged');
});

test('verifyUserAndRevokeCodes isolates other users codes and sessions', async () => {
  const repo = createMemoryAuthRepository();
  const { user, firstHash } = await createUnverifiedWithCodes(repo, 'first@example.com');
  const other = await createUnverifiedWithCodes(repo, 'second@example.com');
  const otherSessionHash = hashCode('other-session');
  await repo.createSession({ userId: other.user.id, tokenHash: otherSessionHash, expiresAt: NOW + 1000 });

  const verified = await repo.verifyUserAndRevokeCodes({ codeHash: firstHash, now: NOW });
  assert.equal(verified.id, user.id);
  // The other user is untouched: still unverified, codes and session intact.
  assert.equal((await repo.findUserById(other.user.id)).verifiedAt, null);
  assert.ok(await repo.consumeCode({ purpose: 'verification', codeHash: other.firstHash, now: NOW + 1 }));
  assert.ok(await repo.findSession({ tokenHash: otherSessionHash, now: NOW + 1 }));
});

// --- I-5: repository epoch validation fails closed ---

test('repository methods reject invalid epoch inputs with a fixed invalid_epoch error', async () => {
  const repo = createMemoryAuthRepository();
  const user = await createMember(repo);
  const codeHash = hashCode('epoch-code');
  await repo.createCode({ purpose: 'verification', email: user.email, userId: user.id, codeHash, expiresAt: NOW + 1000 });
  const tokenHash = hashCode('epoch-session');
  await repo.createSession({ userId: user.id, tokenHash, expiresAt: NOW + 1000 });
  const badEpochs = [NaN, Infinity, -Infinity, -1, 1.5, 'now', undefined, null, Number.MAX_SAFE_INTEGER + 1];
  const isInvalidEpoch = (err) => err instanceof CloudError && err.status === 500 && err.code === 'invalid_epoch';

  for (const now of badEpochs) {
    assert.throws(() => repo.consumeCode({ purpose: 'verification', codeHash, now }), isInvalidEpoch, `consumeCode now=${String(now)}`);
    assert.throws(() => repo.findSession({ tokenHash, now }), isInvalidEpoch, `findSession now=${String(now)}`);
    assert.throws(() => repo.resetPasswordAndRevokeAccess({ codeHash, passwordHash: 'x', now }), isInvalidEpoch, `reset now=${String(now)}`);
    assert.throws(() => repo.verifyUserAndRevokeCodes({ codeHash, now }), isInvalidEpoch, `verify now=${String(now)}`);
  }
  for (const expiresAt of badEpochs) {
    assert.throws(
      () => repo.createCode({ purpose: 'verification', email: user.email, userId: user.id, codeHash: hashCode(`c${String(expiresAt)}`), expiresAt }),
      isInvalidEpoch,
      `createCode expiresAt=${String(expiresAt)}`,
    );
    assert.throws(
      () => repo.createSession({ userId: user.id, tokenHash: hashCode(`s${String(expiresAt)}`), expiresAt }),
      isInvalidEpoch,
      `createSession expiresAt=${String(expiresAt)}`,
    );
  }
});

test('findSession and consumeCode enforce the exact expiry boundary with a valid clock', async () => {
  const repo = createMemoryAuthRepository();
  const user = await createMember(repo);
  const tokenHash = hashCode('boundary-session');
  const codeHash = hashCode('boundary-code');
  await repo.createSession({ userId: user.id, tokenHash, expiresAt: NOW + 1000 });
  await repo.createCode({ purpose: 'verification', email: user.email, userId: user.id, codeHash, expiresAt: NOW + 1000 });

  // Valid one millisecond before the boundary; invalid exactly at it.
  assert.ok(await repo.findSession({ tokenHash, now: NOW + 999 }));
  assert.equal(await repo.findSession({ tokenHash, now: NOW + 1000 }), null);
  assert.ok(await repo.consumeCode({ purpose: 'verification', codeHash, now: NOW + 999 }));
  assert.equal(await repo.consumeCode({ purpose: 'verification', codeHash, now: NOW + 1000 }), null, 'replayed/expired');
});

test('repository read methods return records whose stored expiry is a valid epoch', async () => {
  // The memory write path refuses invalid expiries (see the invalid_epoch
  // tests), so every stored record carries a valid epoch. Malformed stored
  // records from a non-memory adapter are rejected at the service/middleware
  // boundary with explicit malformed adapter fakes (see service.test.js and
  // middleware.test.js); here we confirm the memory repository only ever
  // returns records with a finite safe-integer nonnegative expiry.
  const repo = createMemoryAuthRepository();
  const user = await createMember(repo);
  const tokenHash = hashCode('guard-session');
  const codeHash = hashCode('guard-code');
  await repo.createSession({ userId: user.id, tokenHash, expiresAt: NOW + 1000 });
  await repo.createCode({ purpose: 'verification', email: user.email, userId: user.id, codeHash, expiresAt: NOW + 1000 });
  const session = await repo.findSession({ tokenHash, now: NOW });
  assert.ok(Number.isSafeInteger(session.expiresAt) && session.expiresAt >= 0);
  const code = await repo.consumeCode({ purpose: 'verification', codeHash, now: NOW });
  assert.ok(Number.isSafeInteger(code.expiresAt) && code.expiresAt >= 0);
  assert.ok(Number.isSafeInteger(code.usedAt) && code.usedAt >= 0);
});

test('MCP token config stores hash/prefix, rotates cleanly, isolates users, and is disabled by password recovery', async () => {
  const repo = createMemoryAuthRepository();
  const user = await createMember(repo, 'mcp-owner@example.com');
  const other = await createMember(repo, 'mcp-other@example.com');
  const firstHash = hashCode('mcp_first_token');
  const secondHash = hashCode('mcp_second_token');

  assert.equal(await repo.getMcpTokenConfig(user.id), null);
  assert.equal(await repo.findUserByMcpTokenHash(firstHash), null);

  const created = await repo.upsertMcpTokenConfig({
    userId: user.id,
    enabled: true,
    tokenHash: firstHash,
    tokenPrefix: 'mcp_first_to',
    now: NOW,
  });
  assert.equal(created.enabled, true);
  assert.equal(created.createdAt, NOW);
  assert.equal(created.updatedAt, NOW);

  const lookup = await repo.findUserByMcpTokenHash(firstHash);
  assert.equal(lookup.user.id, user.id);
  assert.equal(lookup.mcp.enabled, true);
  assert.equal(lookup.mcp.tokenPrefix, 'mcp_first_to');

  await assert.rejects(
    async () => repo.upsertMcpTokenConfig({
      userId: other.id,
      enabled: true,
      tokenHash: firstHash,
      tokenPrefix: 'mcp_first_to',
      now: NOW + 1,
    }),
    (err) => err instanceof CloudError && err.status === 409 && err.code === 'mcp_token_conflict',
  );

  const rotated = await repo.upsertMcpTokenConfig({
    userId: user.id,
    enabled: true,
    tokenHash: secondHash,
    tokenPrefix: 'mcp_second_t',
    now: NOW + 50,
  });
  assert.equal(rotated.createdAt, NOW);
  assert.equal(rotated.updatedAt, NOW + 50);
  assert.equal(await repo.findUserByMcpTokenHash(firstHash), null);
  assert.equal((await repo.findUserByMcpTokenHash(secondHash)).user.id, user.id);

  // Disable without removing the token hash
  await repo.upsertMcpTokenConfig({
    userId: user.id,
    enabled: false,
    tokenHash: secondHash,
    tokenPrefix: 'mcp_second_t',
    now: NOW + 100,
  });
  assert.equal((await repo.findUserByMcpTokenHash(secondHash)).mcp.enabled, false);

  // Re-enable then trigger password recovery -> disables MCP token atomically
  await repo.upsertMcpTokenConfig({
    userId: user.id,
    enabled: true,
    tokenHash: secondHash,
    tokenPrefix: 'mcp_second_t',
    now: NOW + 150,
  });
  const recoveryHash = hashCode('mcp-recovery-code');
  await repo.createCode({ purpose: 'recovery', email: user.email, userId: user.id, codeHash: recoveryHash, expiresAt: NOW + 5000 });
  const reset = await repo.resetPasswordAndRevokeAccess({ codeHash: recoveryHash, passwordHash: 'new-hash', now: NOW + 200 });
  assert.equal(reset.id, user.id);
  const afterReset = await repo.getMcpTokenConfig(user.id);
  assert.equal(afterReset.enabled, false);
  assert.equal(afterReset.updatedAt, NOW + 200);
});
