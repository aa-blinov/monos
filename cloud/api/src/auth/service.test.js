import test from 'node:test';
import assert from 'node:assert/strict';
import argon2 from 'argon2';
import { loadConfig, SESSION_TTL_MS } from '../config.js';
import { CloudError } from '../errors.js';
import { createMemoryAuthRepository } from '../../support/memory-auth-repository.js';
import { createOutboxMailer } from '../../support/outbox-mailer.js';
import { hashCode } from './codes.js';
import { hashPassword, verifyPassword } from './password.js';
import { createAuthService } from './service.js';
import { computeTotp } from './totp.js';
// Namespace access keeps the module link valid before DUMMY_PASSWORD_HASH
// exists, so the new tests fail on assertions rather than on import errors.
import * as serviceExports from './service.js';

const NOW = 1_800_000_000_000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const QUARTER_HOUR_MS = 15 * 60 * 1000;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const BOOTSTRAP_TOKEN = 'test-bootstrap-token';
const VALID_PASSWORD = 'correct-horse-battery-staple';
const NEW_PASSWORD = 'new-correct-horse-battery-staple';
const UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function createContext() {
  const repo = createMemoryAuthRepository();
  const mailer = createOutboxMailer();
  const config = loadConfig({
    NODE_ENV: 'test',
    CLOUD_ALLOWED_ORIGINS: 'http://localhost:5173',
    CLOUD_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
  });
  let now = NOW;
  const service = createAuthService({ repo, mailer, config, clock: () => now });
  return {
    repo,
    mailer,
    config,
    service,
    setNow(value) {
      now = value;
    },
  };
}

function isCloudError(status, code) {
  return (err) =>
    err instanceof CloudError && err.status === status && err.code === code && typeof err.detail === 'string';
}

async function bootstrapOwner(context, email = 'owner@example.com') {
  return context.service.bootstrap({
    bootstrapToken: BOOTSTRAP_TOKEN,
    email,
    password: VALID_PASSWORD,
  });
}

test('bootstrap creates the first verified owner with a normalized email and a real password hash', async () => {
  const context = createContext();

  const user = await context.service.bootstrap({
    bootstrapToken: BOOTSTRAP_TOKEN,
    email: '  Owner@Example.COM ',
    password: VALID_PASSWORD,
  });

  assert.match(user.id, UUID_PATTERN);
  assert.equal(user.email, 'owner@example.com');
  assert.equal(user.role, 'owner');
  assert.equal(user.verifiedAt, NOW);
  assert.match(user.passwordHash, /^\$argon2id\$/);
  assert.equal(await verifyPassword(user.passwordHash, VALID_PASSWORD), true);
  assert.equal(await context.repo.countOwners(), 1);
  assert.deepEqual(await context.repo.findUserByEmail('owner@example.com'), user);
  assert.equal(context.mailer.messages.length, 0);
  assert.ok(!JSON.stringify(user).includes(VALID_PASSWORD));
});

test('bootstrap closes permanently after the first owner, even with the original token', async () => {
  const context = createContext();
  await bootstrapOwner(context);

  for (const bootstrapToken of [BOOTSTRAP_TOKEN, 'wrong-token']) {
    await assert.rejects(
      () =>
        context.service.bootstrap({
          bootstrapToken,
          email: 'second@example.com',
          password: VALID_PASSWORD,
        }),
      isCloudError(403, 'bootstrap_closed'),
    );
  }
  assert.equal(await context.repo.countOwners(), 1);
  assert.equal(await context.repo.findUserByEmail('second@example.com'), null);
});

test('bootstrap refuses an invalid token with 403 invalid_bootstrap_token and creates nothing', async () => {
  const context = createContext();

  for (const bootstrapToken of ['wrong-token', 'x', '', undefined, null, 42]) {
    await assert.rejects(
      () =>
        context.service.bootstrap({
          bootstrapToken,
          email: 'owner@example.com',
          password: VALID_PASSWORD,
        }),
      isCloudError(403, 'invalid_bootstrap_token'),
      `expected token ${JSON.stringify(bootstrapToken)} to be refused cleanly`,
    );
  }
  assert.equal(await context.repo.countOwners(), 0);
  assert.equal(await context.repo.findUserByEmail('owner@example.com'), null);
});

test('bootstrap compares the token before validating the password', async () => {
  const context = createContext();

  await assert.rejects(
    () =>
      context.service.bootstrap({
        bootstrapToken: 'wrong-token',
        email: 'owner@example.com',
        password: 'short',
      }),
    isCloudError(403, 'invalid_bootstrap_token'),
  );
  assert.equal(await context.repo.countOwners(), 0);
});

test('bootstrap validates email and password before creating the owner and stays open after failures', async () => {
  const context = createContext();

  await assert.rejects(
    () =>
      context.service.bootstrap({
        bootstrapToken: BOOTSTRAP_TOKEN,
        email: 'owner@example.com',
        password: 'short',
      }),
    isCloudError(400, 'weak_password'),
  );
  for (const email of ['not-an-email', '', 'a@b', undefined, null, 42]) {
    await assert.rejects(
      () =>
        context.service.bootstrap({
          bootstrapToken: BOOTSTRAP_TOKEN,
          email,
          password: VALID_PASSWORD,
        }),
      isCloudError(400, 'invalid_email'),
      `expected email ${JSON.stringify(email)} to be rejected`,
    );
  }
  assert.equal(await context.repo.countOwners(), 0);

  const user = await bootstrapOwner(context);
  assert.equal(user.role, 'owner');
  assert.equal(await context.repo.countOwners(), 1);
});

test('bootstrap defaults the clock to Date.now()', async (t) => {
  t.mock.method(Date, 'now', () => NOW);
  const repo = createMemoryAuthRepository();
  const mailer = createOutboxMailer();
  const config = loadConfig({
    NODE_ENV: 'test',
    CLOUD_ALLOWED_ORIGINS: 'http://localhost:5173',
    CLOUD_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
  });
  const service = createAuthService({ repo, mailer, config });

  const user = await service.bootstrap({
    bootstrapToken: BOOTSTRAP_TOKEN,
    email: 'owner@example.com',
    password: VALID_PASSWORD,
  });

  assert.equal(user.verifiedAt, NOW);
});

test('bootstrap creates exactly one owner across concurrent valid calls', async () => {
  for (let trial = 0; trial < 5; trial += 1) {
    const context = createContext();
    const results = await Promise.allSettled([
      context.service.bootstrap({
        bootstrapToken: BOOTSTRAP_TOKEN,
        email: 'first@example.com',
        password: VALID_PASSWORD,
      }),
      context.service.bootstrap({
        bootstrapToken: BOOTSTRAP_TOKEN,
        email: 'second@example.com',
        password: VALID_PASSWORD,
      }),
    ]);

    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    assert.equal(fulfilled.length, 1, `trial ${trial}: expected exactly one fulfillment`);
    assert.equal(rejected.length, 1, `trial ${trial}: expected exactly one rejection`);
    assert.ok(
      isCloudError(403, 'bootstrap_closed')(rejected[0].reason),
      `trial ${trial}: the racing loser must receive 403 bootstrap_closed`,
    );
    assert.equal(await context.repo.countOwners(), 1, `trial ${trial}: expected exactly one owner`);
    const created = await Promise.all([
      context.repo.findUserByEmail('first@example.com'),
      context.repo.findUserByEmail('second@example.com'),
    ]);
    assert.equal(created.filter(Boolean).length, 1, `trial ${trial}: expected exactly one user created`);
  }
});

test('invite requires an owner actor and sends nothing for public or unknown actors', async () => {
  const context = createContext();
  const owner = await bootstrapOwner(context);
  const member = await context.repo.createUser({
    email: 'member@example.com',
    passwordHash: 'member-hash',
    role: 'member',
    verifiedAt: null,
  });

  for (const actor of [undefined, null, {}, member, { role: 'member' }, 'owner']) {
    await assert.rejects(
      () => context.service.invite({ actor, email: 'invitee@example.com' }),
      isCloudError(403, 'owner_required'),
      `expected actor ${JSON.stringify(actor)} to be refused`,
    );
  }
  assert.equal(context.mailer.messages.length, 0);

  await context.service.invite({ actor: owner, email: 'invitee@example.com' });
  assert.equal(context.mailer.messages.length, 1);
});

test('invite stores a seven-day hashed invite, sends the raw code only by mail, creates no user, and returns nothing', async () => {
  const context = createContext();
  const owner = await bootstrapOwner(context);

  const result = await context.service.invite({ actor: owner, email: '  Invitee@Example.COM ' });

  assert.equal(result, undefined);
  assert.equal(context.mailer.messages.length, 1);
  const message = context.mailer.messages[0];
  assert.equal(message.purpose, 'invite');
  assert.equal(message.email, 'invitee@example.com');
  assert.match(message.code, CODE_PATTERN);
  assert.equal(await context.repo.findUserByEmail('invitee@example.com'), null);

  const record = await context.repo.consumeCode({
    purpose: 'invite',
    codeHash: hashCode(message.code),
    now: NOW,
  });
  assert.equal(record.email, 'invitee@example.com');
  assert.equal(record.userId, null);
  assert.equal(record.expiresAt, NOW + WEEK_MS);
  assert.equal(record.usedAt, NOW);
  assert.equal(record.codeHash, hashCode(message.code));
  assert.ok(!JSON.stringify(record).includes(message.code));
});

test('invite validates the email before creating a code or sending mail', async () => {
  const context = createContext();
  const owner = await bootstrapOwner(context);

  for (const email of ['not-an-email', '', undefined, null]) {
    await assert.rejects(
      () => context.service.invite({ actor: owner, email }),
      isCloudError(400, 'invalid_email'),
      `expected email ${JSON.stringify(email)} to be rejected`,
    );
  }
  assert.equal(context.mailer.messages.length, 0);
});

async function createUnverifiedMember(context, email = 'member@example.com') {
  const passwordHash = await hashPassword(VALID_PASSWORD);
  const member = await context.repo.createUser({
    email,
    passwordHash,
    role: 'member',
    verifiedAt: null,
  });
  await context.service.requestVerification({ email });
  const verificationCode = context.mailer.messages.at(-1).code;
  return { member, verificationCode };
}

async function acceptMemberInvite(context, email = 'member@example.com') {
  const owner = await bootstrapOwner(context);
  await context.service.invite({ actor: owner, email });
  const inviteCode = context.mailer.messages.at(-1).code;
  const member = await context.service.acceptInvite({ code: inviteCode, password: VALID_PASSWORD });
  return { owner, member, inviteCode };
}

test('acceptInvite consumes a valid invite and creates a verified member without sending a verification code', async () => {
  const context = createContext();
  const owner = await bootstrapOwner(context);
  await context.service.invite({ actor: owner, email: 'member@example.com' });
  const inviteCode = context.mailer.messages.at(-1).code;

  const user = await context.service.acceptInvite({ code: inviteCode, password: VALID_PASSWORD });

  assert.match(user.id, UUID_PATTERN);
  assert.equal(user.email, 'member@example.com');
  assert.equal(user.role, 'member');
  assert.equal(user.verifiedAt, NOW);
  assert.equal(await verifyPassword(user.passwordHash, VALID_PASSWORD), true);
  const stored = await context.repo.findUserByEmail('member@example.com');
  assert.equal(await verifyPassword(stored.passwordHash, VALID_PASSWORD), true);
  assert.equal(stored.verifiedAt, NOW);
  assert.equal(context.mailer.messages.length, 1);
  assert.ok(!JSON.stringify(user).includes(inviteCode));
});

test('acceptInvite rejects unknown, replayed, malformed, and wrong-purpose codes with 400 invalid_code', async () => {
  const context = createContext();
  const { inviteCode } = await acceptMemberInvite(context);
  const { verificationCode } = await createUnverifiedMember(context, 'unverified@example.com');

  await assert.rejects(
    () => context.service.acceptInvite({ code: inviteCode, password: VALID_PASSWORD }),
    isCloudError(400, 'invalid_code'),
    'expected a replayed invite to fail',
  );
  await assert.rejects(
    () => context.service.acceptInvite({ code: 'unknown-code', password: VALID_PASSWORD }),
    isCloudError(400, 'invalid_code'),
  );
  for (const code of [undefined, null, '', 42]) {
    await assert.rejects(
      () => context.service.acceptInvite({ code, password: VALID_PASSWORD }),
      isCloudError(400, 'invalid_code'),
      `expected code ${JSON.stringify(code)} to be refused cleanly`,
    );
  }

  // A verification code is the wrong purpose for acceptance, and the failed
  // attempt must not consume it.
  await assert.rejects(
    () => context.service.acceptInvite({ code: verificationCode, password: VALID_PASSWORD }),
    isCloudError(400, 'invalid_code'),
  );
  const verified = await context.service.verifyEmail({ code: verificationCode });
  assert.equal(verified.verifiedAt, NOW);
});

test('acceptInvite validates the password before consuming so a weak password does not burn the invite', async () => {
  const context = createContext();
  const owner = await bootstrapOwner(context);
  await context.service.invite({ actor: owner, email: 'member@example.com' });
  const inviteCode = context.mailer.messages.at(-1).code;

  await assert.rejects(
    () => context.service.acceptInvite({ code: inviteCode, password: 'short' }),
    isCloudError(400, 'weak_password'),
  );
  assert.equal(await context.repo.findUserByEmail('member@example.com'), null);
  assert.equal(context.mailer.messages.length, 1);

  const user = await context.service.acceptInvite({ code: inviteCode, password: VALID_PASSWORD });
  assert.equal(user.role, 'member');
});

test('acceptInvite keeps the invite consumed when user creation fails on a duplicate email', async () => {
  const context = createContext();
  const owner = await bootstrapOwner(context, 'taken@example.com');
  await context.service.invite({ actor: owner, email: 'taken@example.com' });
  const inviteCode = context.mailer.messages.at(-1).code;

  await assert.rejects(
    () => context.service.acceptInvite({ code: inviteCode, password: VALID_PASSWORD }),
    isCloudError(409, 'email_already_exists'),
  );
  await assert.rejects(
    () => context.service.acceptInvite({ code: inviteCode, password: VALID_PASSWORD }),
    isCloudError(400, 'invalid_code'),
    'expected the consumed invite to stay consumed so a new invite is required',
  );
  assert.equal((await context.repo.findUserByEmail('taken@example.com')).role, 'owner');
});

test('acceptInvite rejects an invite at the exact seven-day expiry boundary', async () => {
  const validContext = createContext();
  const validOwner = await bootstrapOwner(validContext);
  await validContext.service.invite({ actor: validOwner, email: 'member@example.com' });
  const validCode = validContext.mailer.messages.at(-1).code;
  validContext.setNow(NOW + WEEK_MS - 1);
  const user = await validContext.service.acceptInvite({ code: validCode, password: VALID_PASSWORD });
  assert.equal(user.role, 'member');

  const expiredContext = createContext();
  const expiredOwner = await bootstrapOwner(expiredContext);
  await expiredContext.service.invite({ actor: expiredOwner, email: 'member@example.com' });
  const expiredCode = expiredContext.mailer.messages.at(-1).code;
  expiredContext.setNow(NOW + WEEK_MS);
  await assert.rejects(
    () => expiredContext.service.acceptInvite({ code: expiredCode, password: VALID_PASSWORD }),
    isCloudError(400, 'invalid_code'),
  );
  assert.equal(await expiredContext.repo.findUserByEmail('member@example.com'), null);
});

test('verifyEmail consumes the code, marks the user verified, and returns the updated user', async () => {
  const context = createContext();
  const { member, verificationCode } = await createUnverifiedMember(context);

  const user = await context.service.verifyEmail({ code: verificationCode });

  assert.equal(user.id, member.id);
  assert.equal(user.verifiedAt, NOW);
  assert.equal((await context.repo.findUserById(member.id)).verifiedAt, NOW);
  assert.ok(!JSON.stringify(user).includes(verificationCode));
});

test('verifyEmail rejects unknown, replayed, malformed, wrong-purpose, and expired codes with 400 invalid_code', async () => {
  const context = createContext();
  const { verificationCode } = await createUnverifiedMember(context);

  await context.service.verifyEmail({ code: verificationCode });
  await assert.rejects(
    () => context.service.verifyEmail({ code: verificationCode }),
    isCloudError(400, 'invalid_code'),
    'expected a replayed verification code to fail',
  );
  await assert.rejects(
    () => context.service.verifyEmail({ code: 'unknown-code' }),
    isCloudError(400, 'invalid_code'),
  );
  for (const code of [undefined, null, '', 42]) {
    await assert.rejects(
      () => context.service.verifyEmail({ code }),
      isCloudError(400, 'invalid_code'),
      `expected code ${JSON.stringify(code)} to be refused cleanly`,
    );
  }

  // Wrong purpose: a fresh invite code is not a verification code, and the
  // failed attempt must not consume it.
  const inviteContext = createContext();
  const inviteOwner = await bootstrapOwner(inviteContext);
  await inviteContext.service.invite({ actor: inviteOwner, email: 'other@example.com' });
  const inviteCode = inviteContext.mailer.messages.at(-1).code;
  await assert.rejects(
    () => inviteContext.service.verifyEmail({ code: inviteCode }),
    isCloudError(400, 'invalid_code'),
  );
  const accepted = await inviteContext.service.acceptInvite({
    code: inviteCode,
    password: VALID_PASSWORD,
  });
  assert.equal(accepted.role, 'member');

  // Expiry: a verification code is invalid at the exact fifteen-minute boundary.
  const expiredContext = createContext();
  const { verificationCode: expiredCode } = await createUnverifiedMember(expiredContext);
  expiredContext.setNow(NOW + QUARTER_HOUR_MS);
  await assert.rejects(
    () => expiredContext.service.verifyEmail({ code: expiredCode }),
    isCloudError(400, 'invalid_code'),
  );
  assert.equal((await expiredContext.repo.findUserByEmail('member@example.com')).verifiedAt, null);
});

test('requestVerification sends a fresh usable code only for an existing unverified user', async () => {
  const context = createContext();
  const { verificationCode: firstCode } = await createUnverifiedMember(context);

  const result = await context.service.requestVerification({ email: '  MEMBER@example.com ' });

  assert.equal(result, undefined);
  assert.equal(context.mailer.messages.length, 2);
  const resent = context.mailer.messages[1];
  assert.equal(resent.purpose, 'verification');
  assert.equal(resent.email, 'member@example.com');
  assert.match(resent.code, CODE_PATTERN);
  assert.notEqual(resent.code, firstCode);

  const user = await context.service.verifyEmail({ code: resent.code });
  assert.equal(user.verifiedAt, NOW);
  assert.equal(user.role, 'member');
});

test('requestVerification resolves identically without mail for unknown, verified, and malformed emails', async () => {
  const context = createContext();
  const { verificationCode } = await createUnverifiedMember(context);
  await context.service.verifyEmail({ code: verificationCode });
  const baselineMessages = context.mailer.messages.length;

  for (const email of [
    'unknown@example.com',
    'member@example.com',
    'owner@example.com',
    'not-an-email',
    '',
    undefined,
    null,
    42,
  ]) {
    const result = await context.service.requestVerification({ email });
    assert.equal(result, undefined, `expected ${JSON.stringify(email)} to resolve undefined`);
  }
  assert.equal(await context.service.requestVerification(), undefined);
  assert.equal(context.mailer.messages.length, baselineMessages);
});

function asyncAdapter(adapter) {
  const wrapped = { isMemoryAdapter: adapter.isMemoryAdapter };
  for (const [key, value] of Object.entries(adapter)) {
    if (typeof value === 'function') {
      wrapped[key] = async (...args) => {
        await new Promise((resolve) => setImmediate(resolve));
        return value.apply(adapter, args);
      };
    }
  }
  return wrapped;
}

test('the service awaits asynchronous repository and mailer adapters', async () => {
  const repo = createMemoryAuthRepository();
  const outbox = createOutboxMailer();
  const config = loadConfig({
    NODE_ENV: 'test',
    CLOUD_ALLOWED_ORIGINS: 'http://localhost:5173',
    CLOUD_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
  });
  const service = createAuthService({
    repo: asyncAdapter(repo),
    mailer: asyncAdapter(outbox),
    config,
    clock: () => NOW,
  });

  const owner = await service.bootstrap({
    bootstrapToken: BOOTSTRAP_TOKEN,
    email: 'owner@example.com',
    password: VALID_PASSWORD,
  });
  assert.equal(owner.role, 'owner');
  assert.equal(owner.verifiedAt, NOW);

  await service.invite({ actor: owner, email: 'member@example.com' });
  const inviteCode = outbox.messages.at(-1).code;
  const member = await service.acceptInvite({ code: inviteCode, password: VALID_PASSWORD });
  assert.equal(member.role, 'member');
  assert.equal(member.verifiedAt, NOW);

  assert.equal(await service.requestVerification({ email: 'unknown@example.com' }), undefined);
});

async function acceptAndVerifyMember(context, email = 'member@example.com') {
  const { owner, member } = await acceptMemberInvite(context, email);
  return { owner, member };
}

// Replaces a repository method with a counting spy that still delegates to the
// real implementation, so tests can prove the service did or did not call it.
function spyOnRepoMethod(repo, method) {
  const original = repo[method];
  const calls = [];
  repo[method] = (...args) => {
    calls.push(args);
    return original.apply(repo, args);
  };
  return calls;
}

async function captureRejection(fn) {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  assert.fail('expected the call to reject');
}

test('createSession returns a fresh random token with a 30-day expiry and stores only its SHA-256 hash', async () => {
  const context = createContext();
  const owner = await bootstrapOwner(context);

  const first = await context.service.createSession(owner.id);
  const second = await context.service.createSession(owner.id);

  assert.equal(SESSION_TTL_MS, THIRTY_DAYS_MS);
  assert.match(first.sessionToken, TOKEN_PATTERN);
  assert.match(second.sessionToken, TOKEN_PATTERN);
  assert.notEqual(first.sessionToken, second.sessionToken, 'expected a fresh random token per call');
  assert.equal(first.expiresAt, NOW + SESSION_TTL_MS);
  assert.equal(second.expiresAt, NOW + SESSION_TTL_MS);

  const stored = await context.repo.findSession({ tokenHash: hashCode(first.sessionToken), now: NOW });
  assert.equal(stored.userId, owner.id);
  assert.equal(stored.tokenHash, hashCode(first.sessionToken));
  assert.equal(stored.expiresAt, NOW + SESSION_TTL_MS);
  assert.ok(!JSON.stringify(stored).includes(first.sessionToken), 'raw token must never enter repository state');
  // The raw token is not itself a lookup key: only its hash is stored.
  assert.equal(await context.repo.findSession({ tokenHash: first.sessionToken, now: NOW }), null);
});

test('login normalizes the email and returns the user plus a fresh session; two logins receive different tokens', async () => {
  const context = createContext();
  const { member } = await acceptAndVerifyMember(context);

  const first = await context.service.login({ email: '  MEMBER@example.com ', password: VALID_PASSWORD });
  const second = await context.service.login({ email: 'member@example.com', password: VALID_PASSWORD });

  assert.deepEqual(Object.keys(first).sort(), ['expiresAt', 'sessionToken', 'user']);
  assert.deepEqual(first.user, member);
  assert.match(first.sessionToken, TOKEN_PATTERN);
  assert.equal(first.expiresAt, NOW + SESSION_TTL_MS);
  assert.notEqual(first.sessionToken, second.sessionToken, 'expected a fresh random token per login');
  assert.ok(!JSON.stringify(first.user).includes(first.sessionToken));
  assert.ok(!JSON.stringify(first).includes(hashCode(first.sessionToken)), 'the stored hash must not leak into the result');

  for (const { sessionToken } of [first, second]) {
    const stored = await context.repo.findSession({ tokenHash: hashCode(sessionToken), now: NOW });
    assert.equal(stored.userId, member.id);
    assert.ok(!JSON.stringify(stored).includes(sessionToken));
    assert.deepEqual(await context.service.me(sessionToken), member);
  }
});

test('login gives one generic 401 invalid_credentials for unknown email, wrong password, malformed input, and malformed stored hash', async () => {
  const context = createContext();
  const { member } = await acceptAndVerifyMember(context);
  const createSessionCalls = spyOnRepoMethod(context.repo, 'createSession');

  const unknownEmail = await captureRejection(() =>
    context.service.login({ email: 'unknown@example.com', password: VALID_PASSWORD }),
  );
  const wrongPassword = await captureRejection(() =>
    context.service.login({ email: member.email, password: 'wrong-password-123' }),
  );
  for (const err of [unknownEmail, wrongPassword]) {
    assert.ok(isCloudError(401, 'invalid_credentials')(err), `expected invalid_credentials, got ${err}`);
  }
  // Identical status, code, and detail: the failure must not reveal whether the email exists.
  assert.equal(unknownEmail.status, wrongPassword.status);
  assert.equal(unknownEmail.code, wrongPassword.code);
  assert.equal(unknownEmail.detail, wrongPassword.detail);

  for (const input of [
    undefined,
    {},
    { email: undefined, password: VALID_PASSWORD },
    { email: null, password: VALID_PASSWORD },
    { email: 42, password: VALID_PASSWORD },
    { email: 'not-an-email', password: VALID_PASSWORD },
    { email: '', password: VALID_PASSWORD },
    { email: member.email, password: undefined },
    { email: member.email, password: null },
    { email: member.email, password: 42 },
    { email: member.email, password: 'short' },
    { email: member.email },
  ]) {
    await assert.rejects(
      () => context.service.login(input),
      isCloudError(401, 'invalid_credentials'),
      `expected login ${JSON.stringify(input)} to fail with invalid_credentials`,
    );
  }

  // A malformed stored hash is a credential failure, not a server error.
  await context.repo.createUser({
    email: 'broken@example.com',
    passwordHash: 'not-an-argon2-hash',
    role: 'member',
    verifiedAt: NOW,
  });
  await assert.rejects(
    () => context.service.login({ email: 'broken@example.com', password: VALID_PASSWORD }),
    isCloudError(401, 'invalid_credentials'),
  );

  assert.equal(createSessionCalls.length, 0, 'failed logins must never create a session');
});

test('login verifies credentials before verifiedAt and creates no session for an unverified user', async () => {
  const context = createContext();
  const { member, verificationCode } = await createUnverifiedMember(context);
  assert.equal(member.verifiedAt, null);
  const createSessionCalls = spyOnRepoMethod(context.repo, 'createSession');

  await assert.rejects(
    () => context.service.login({ email: member.email, password: 'wrong-password-123' }),
    isCloudError(401, 'invalid_credentials'),
    'a wrong password must fail as invalid_credentials even for an unverified user',
  );
  await assert.rejects(
    () => context.service.login({ email: member.email, password: VALID_PASSWORD }),
    isCloudError(403, 'email_not_verified'),
  );
  await assert.rejects(
    () => context.service.login({ email: 'unknown@example.com', password: VALID_PASSWORD }),
    isCloudError(401, 'invalid_credentials'),
    'an unknown email must not reveal the unverified account',
  );
  assert.equal(createSessionCalls.length, 0, 'unverified login must not create a session');

  await context.service.verifyEmail({ code: verificationCode });
  const result = await context.service.login({ email: member.email, password: VALID_PASSWORD });
  assert.equal(result.user.verifiedAt, NOW);
  assert.equal(createSessionCalls.length, 1, 'only the successful verified login creates a session');
});

test('me returns the session user and rejects missing, malformed, unknown, expired, and revoked tokens with 401 unauthorized', async () => {
  const context = createContext();
  const { member } = await acceptAndVerifyMember(context);
  const { sessionToken } = await context.service.login({ email: member.email, password: VALID_PASSWORD });

  assert.deepEqual(await context.service.me(sessionToken), member);

  for (const token of [undefined, null, '', 42, {}, 'unknown-token']) {
    await assert.rejects(
      () => context.service.me(token),
      isCloudError(401, 'unauthorized'),
      `expected token ${JSON.stringify(token)} to be rejected`,
    );
  }

  // Expiry boundary: valid one millisecond before, invalid at the exact expiry.
  context.setNow(NOW + SESSION_TTL_MS - 1);
  assert.deepEqual(await context.service.me(sessionToken), member);
  context.setNow(NOW + SESSION_TTL_MS);
  await assert.rejects(() => context.service.me(sessionToken), isCloudError(401, 'unauthorized'));

  // Revoked tokens are rejected.
  context.setNow(NOW);
  await context.service.logout(sessionToken);
  await assert.rejects(() => context.service.me(sessionToken), isCloudError(401, 'unauthorized'));

  // A session whose user no longer exists is rejected as unauthorized.
  const orphanToken = 'orphan-session-token';
  await context.repo.createSession({
    userId: '00000000-0000-0000-0000-000000000000',
    tokenHash: hashCode(orphanToken),
    expiresAt: NOW + SESSION_TTL_MS,
  });
  await assert.rejects(() => context.service.me(orphanToken), isCloudError(401, 'unauthorized'));
});

test('logout revokes only the exact presented session and rejects invalid tokens with 401 unauthorized', async () => {
  const context = createContext();
  const { owner, member } = await acceptAndVerifyMember(context);
  const first = await context.service.login({ email: member.email, password: VALID_PASSWORD });
  const second = await context.service.login({ email: member.email, password: VALID_PASSWORD });
  const ownerSession = await context.service.login({ email: owner.email, password: VALID_PASSWORD });

  const result = await context.service.logout(first.sessionToken);
  assert.equal(result, undefined);

  await assert.rejects(() => context.service.me(first.sessionToken), isCloudError(401, 'unauthorized'));
  // Revocation is isolated to the exact token hash: the same user's other
  // session and another user's session survive.
  assert.deepEqual(await context.service.me(second.sessionToken), member);
  assert.deepEqual(await context.service.me(ownerSession.sessionToken), owner);

  // No idempotent success: replayed, unknown, and malformed tokens all fail.
  await assert.rejects(() => context.service.logout(first.sessionToken), isCloudError(401, 'unauthorized'));
  for (const token of [undefined, null, '', 42, {}, 'unknown-token']) {
    await assert.rejects(
      () => context.service.logout(token),
      isCloudError(401, 'unauthorized'),
      `expected token ${JSON.stringify(token)} to be rejected`,
    );
  }

  // An expired token is rejected rather than silently revoked.
  context.setNow(NOW + SESSION_TTL_MS);
  await assert.rejects(() => context.service.logout(second.sessionToken), isCloudError(401, 'unauthorized'));
});

test('requestRecovery resolves identically for known, unknown, and malformed emails and mails a code only for existing users', async () => {
  const context = createContext();
  const { member } = await acceptAndVerifyMember(context);
  const baseline = context.mailer.messages.length;

  const result = await context.service.requestRecovery({ email: '  MEMBER@example.com ' });
  assert.equal(result, undefined);
  assert.equal(context.mailer.messages.length, baseline + 1);
  const message = context.mailer.messages.at(-1);
  assert.equal(message.purpose, 'recovery');
  assert.equal(message.email, 'member@example.com');
  assert.match(message.code, CODE_PATTERN);

  for (const email of ['unknown@example.com', 'not-an-email', '', undefined, null, 42]) {
    assert.equal(
      await context.service.requestRecovery({ email }),
      undefined,
      `expected ${JSON.stringify(email)} to resolve undefined`,
    );
  }
  assert.equal(await context.service.requestRecovery(), undefined);
  assert.equal(context.mailer.messages.length, baseline + 1, 'no mail for unknown or malformed emails');
});

test('requestRecovery stores only the code hash with userId and email and a 15-minute expiry, including for unverified users', async () => {
  const context = createContext();
  const { member } = await createUnverifiedMember(context);
  assert.equal(member.verifiedAt, null, 'this test intentionally uses an unverified user');

  const result = await context.service.requestRecovery({ email: member.email });
  assert.equal(result, undefined);
  const message = context.mailer.messages.at(-1);
  assert.equal(message.purpose, 'recovery');
  assert.match(message.code, CODE_PATTERN);

  const record = await context.repo.consumeCode({
    purpose: 'recovery',
    codeHash: hashCode(message.code),
    now: NOW,
  });
  assert.equal(record.purpose, 'recovery');
  assert.equal(record.userId, member.id);
  assert.equal(record.email, 'member@example.com');
  assert.equal(record.expiresAt, NOW + QUARTER_HOUR_MS);
  assert.equal(record.codeHash, hashCode(message.code));
  assert.equal(record.usedAt, NOW);
  assert.ok(!JSON.stringify(record).includes(message.code), 'raw code must never enter repository state');
});

test('confirmRecovery consumes the code, updates the Argon2id hash, revokes every user session, and returns undefined', async () => {
  const context = createContext();
  const { owner, member } = await acceptAndVerifyMember(context);
  const first = await context.service.login({ email: member.email, password: VALID_PASSWORD });
  const second = await context.service.login({ email: member.email, password: VALID_PASSWORD });
  const ownerSession = await context.service.login({ email: owner.email, password: VALID_PASSWORD });

  await context.service.requestRecovery({ email: member.email });
  const code = context.mailer.messages.at(-1).code;

  const result = await context.service.confirmRecovery({ code, password: NEW_PASSWORD });
  assert.equal(result, undefined);

  const updated = await context.repo.findUserById(member.id);
  assert.match(updated.passwordHash, /^\$argon2id\$/);
  assert.equal(await verifyPassword(updated.passwordHash, NEW_PASSWORD), true);
  assert.equal(await verifyPassword(updated.passwordHash, VALID_PASSWORD), false);
  assert.ok(!JSON.stringify(updated).includes(NEW_PASSWORD));

  await assert.rejects(
    () => context.service.login({ email: member.email, password: VALID_PASSWORD }),
    isCloudError(401, 'invalid_credentials'),
    'the old password must stop working',
  );
  const relogged = await context.service.login({ email: member.email, password: NEW_PASSWORD });
  assert.equal(relogged.user.id, member.id);

  // Every session belonging to the user was revoked; another user's session survives.
  await assert.rejects(() => context.service.me(first.sessionToken), isCloudError(401, 'unauthorized'));
  await assert.rejects(() => context.service.me(second.sessionToken), isCloudError(401, 'unauthorized'));
  assert.deepEqual(await context.service.me(ownerSession.sessionToken), owner);

  await assert.rejects(
    () => context.service.confirmRecovery({ code, password: NEW_PASSWORD }),
    isCloudError(400, 'invalid_code'),
    'expected a replayed recovery code to fail',
  );
});

test('confirmRecovery rejects missing, malformed, wrong-purpose, and expired codes with generic 400 invalid_code', async () => {
  const context = createContext();
  await acceptAndVerifyMember(context);

  for (const code of [undefined, null, '', 42, 'unknown-code']) {
    await assert.rejects(
      () => context.service.confirmRecovery({ code, password: NEW_PASSWORD }),
      isCloudError(400, 'invalid_code'),
      `expected code ${JSON.stringify(code)} to be refused cleanly`,
    );
  }

  // Wrong purpose: a verification code is not a recovery code, and the failed
  // attempt must not consume it.
  const wrongPurposeContext = createContext();
  const { verificationCode } = await createUnverifiedMember(wrongPurposeContext);
  await assert.rejects(
    () => wrongPurposeContext.service.confirmRecovery({ code: verificationCode, password: NEW_PASSWORD }),
    isCloudError(400, 'invalid_code'),
  );
  const verified = await wrongPurposeContext.service.verifyEmail({ code: verificationCode });
  assert.equal(verified.verifiedAt, NOW);

  // Expiry boundary: valid one millisecond before, invalid at the exact expiry.
  const validContext = createContext();
  const { member: validMember } = await acceptAndVerifyMember(validContext);
  await validContext.service.requestRecovery({ email: validMember.email });
  const validCode = validContext.mailer.messages.at(-1).code;
  validContext.setNow(NOW + QUARTER_HOUR_MS - 1);
  assert.equal(await validContext.service.confirmRecovery({ code: validCode, password: NEW_PASSWORD }), undefined);

  const expiredContext = createContext();
  const { member: expiredMember } = await acceptAndVerifyMember(expiredContext);
  await expiredContext.service.requestRecovery({ email: expiredMember.email });
  const expiredCode = expiredContext.mailer.messages.at(-1).code;
  expiredContext.setNow(NOW + QUARTER_HOUR_MS);
  await assert.rejects(
    () => expiredContext.service.confirmRecovery({ code: expiredCode, password: NEW_PASSWORD }),
    isCloudError(400, 'invalid_code'),
  );
  const unchanged = await expiredContext.repo.findUserById(expiredMember.id);
  assert.equal(await verifyPassword(unchanged.passwordHash, VALID_PASSWORD), true, 'an expired code changes nothing');
});

test('confirmRecovery validates the new password before consuming so a weak password does not burn the code', async () => {
  const context = createContext();
  const { member } = await acceptAndVerifyMember(context);
  await context.service.requestRecovery({ email: member.email });
  const code = context.mailer.messages.at(-1).code;

  for (const password of ['short', '', undefined, null, 42, 'x'.repeat(129)]) {
    await assert.rejects(
      () => context.service.confirmRecovery({ code, password }),
      isCloudError(400, 'weak_password'),
      `expected password ${JSON.stringify(password)} to be rejected`,
    );
  }

  // The code is still usable after the failed attempts.
  assert.equal(await context.service.confirmRecovery({ code, password: NEW_PASSWORD }), undefined);
  const updated = await context.repo.findUserById(member.id);
  assert.equal(await verifyPassword(updated.passwordHash, NEW_PASSWORD), true);
});

test('confirmRecovery handles a consumed code whose user is missing with the generic invalid_code error', async () => {
  const context = createContext();
  const code = 'recovery-code-for-a-missing-user';
  await context.repo.createCode({
    purpose: 'recovery',
    email: 'ghost@example.com',
    userId: '00000000-0000-0000-0000-000000000000',
    codeHash: hashCode(code),
    expiresAt: NOW + QUARTER_HOUR_MS,
  });

  await assert.rejects(
    () => context.service.confirmRecovery({ code, password: NEW_PASSWORD }),
    isCloudError(400, 'invalid_code'),
    'a missing user must not leak through a distinct error',
  );
  assert.equal(
    await context.repo.consumeCode({ purpose: 'recovery', codeHash: hashCode(code), now: NOW }),
    null,
    'the presented code stays consumed on the generic missing-user path',
  );
});

test('confirmRecovery revokes every other recovery code and session of the user, but not verification codes or other users', async () => {
  const context = createContext();
  const { owner, member } = await acceptAndVerifyMember(context);

  // An unverified third user with a pending verification code.
  const { verificationCode: thirdVerificationCode } = await createUnverifiedMember(context, 'third@example.com');

  // Two outstanding recovery codes for the member and one for the owner.
  await context.service.requestRecovery({ email: member.email });
  const firstCode = context.mailer.messages.at(-1).code;
  await context.service.requestRecovery({ email: member.email });
  const secondCode = context.mailer.messages.at(-1).code;
  await context.service.requestRecovery({ email: owner.email });
  const ownerCode = context.mailer.messages.at(-1).code;
  assert.notEqual(firstCode, secondCode);

  const memberSession = await context.service.login({ email: member.email, password: VALID_PASSWORD });
  const ownerSession = await context.service.login({ email: owner.email, password: VALID_PASSWORD });

  assert.equal(await context.service.confirmRecovery({ code: firstCode, password: NEW_PASSWORD }), undefined);

  // F3: the member's other outstanding recovery code is revoked by the reset.
  await assert.rejects(
    () => context.service.confirmRecovery({ code: secondCode, password: 'another-new-password-123' }),
    isCloudError(400, 'invalid_code'),
    'a successful reset must revoke every other recovery code for that user',
  );
  // The member's sessions are revoked; the owner's session survives.
  await assert.rejects(() => context.service.me(memberSession.sessionToken), isCloudError(401, 'unauthorized'));
  assert.deepEqual(await context.service.me(ownerSession.sessionToken), owner);
  // Verification codes are not revoked.
  const third = await context.service.verifyEmail({ code: thirdVerificationCode });
  assert.equal(third.email, 'third@example.com');
  assert.equal(third.verifiedAt, NOW);
  // Another user's recovery code still works.
  assert.equal(await context.service.confirmRecovery({ code: ownerCode, password: 'owner-new-password-123' }), undefined);
  const ownerRelogged = await context.service.login({ email: owner.email, password: 'owner-new-password-123' });
  assert.equal(ownerRelogged.user.id, owner.id);
});

test('confirmRecovery allows exactly one of two different valid codes used concurrently', async () => {
  const context = createContext();
  const { member } = await acceptAndVerifyMember(context);
  await context.service.requestRecovery({ email: member.email });
  const firstCode = context.mailer.messages.at(-1).code;
  await context.service.requestRecovery({ email: member.email });
  const secondCode = context.mailer.messages.at(-1).code;

  const results = await Promise.allSettled([
    context.service.confirmRecovery({ code: firstCode, password: NEW_PASSWORD }),
    context.service.confirmRecovery({ code: secondCode, password: 'another-new-password-123' }),
  ]);

  const fulfilled = results.filter((result) => result.status === 'fulfilled');
  const rejected = results.filter((result) => result.status === 'rejected');
  assert.equal(fulfilled.length, 1, 'exactly one concurrent reset succeeds');
  assert.equal(rejected.length, 1, 'the loser gets a generic invalid_code');
  assert.ok(isCloudError(400, 'invalid_code')(rejected[0].reason));

  // Exactly one of the two passwords was applied, and the loser cannot change
  // the password afterward.
  const updated = await context.repo.findUserById(member.id);
  const firstWorks = await verifyPassword(updated.passwordHash, NEW_PASSWORD);
  const secondWorks = await verifyPassword(updated.passwordHash, 'another-new-password-123');
  assert.notEqual(firstWorks, secondWorks, 'exactly one of the two passwords was applied');

  await assert.rejects(
    () => context.service.confirmRecovery({ code: firstCode, password: 'third-password-123' }),
    isCloudError(400, 'invalid_code'),
  );
  await assert.rejects(
    () => context.service.confirmRecovery({ code: secondCode, password: 'third-password-123' }),
    isCloudError(400, 'invalid_code'),
  );
  assert.equal((await context.repo.findUserById(member.id)).passwordHash, updated.passwordHash);
});

test('the service awaits asynchronous repository and mailer adapters for session and recovery flows', async () => {
  const repo = createMemoryAuthRepository();
  const outbox = createOutboxMailer();
  const config = loadConfig({
    NODE_ENV: 'test',
    CLOUD_ALLOWED_ORIGINS: 'http://localhost:5173',
    CLOUD_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
  });
  const service = createAuthService({
    repo: asyncAdapter(repo),
    mailer: asyncAdapter(outbox),
    config,
    clock: () => NOW,
  });

  const owner = await service.bootstrap({
    bootstrapToken: BOOTSTRAP_TOKEN,
    email: 'owner@example.com',
    password: VALID_PASSWORD,
  });

  const created = await service.createSession(owner.id);
  assert.match(created.sessionToken, TOKEN_PATTERN);
  assert.equal(created.expiresAt, NOW + SESSION_TTL_MS);
  assert.deepEqual(await service.me(created.sessionToken), owner);

  const login = await service.login({ email: 'owner@example.com', password: VALID_PASSWORD });
  assert.equal(login.user.id, owner.id);
  assert.equal(await service.logout(login.sessionToken), undefined);
  await assert.rejects(() => service.me(login.sessionToken), isCloudError(401, 'unauthorized'));

  assert.equal(await service.requestRecovery({ email: 'owner@example.com' }), undefined);
  const message = outbox.messages.at(-1);
  assert.equal(message.purpose, 'recovery');
  assert.equal(await service.confirmRecovery({ code: message.code, password: NEW_PASSWORD }), undefined);
  const relogged = await service.login({ email: 'owner@example.com', password: NEW_PASSWORD });
  assert.equal(relogged.user.id, owner.id);

  assert.equal(await service.requestRecovery({ email: 'unknown@example.com' }), undefined);

  // The unknown-email path performs the awaited dummy verify and fails generically.
  await assert.rejects(
    () => service.login({ email: 'unknown@example.com', password: VALID_PASSWORD }),
    isCloudError(401, 'invalid_credentials'),
  );
});

test('login performs a fixed dummy Argon2id verify for unknown emails and returns byte-identical 401 invalid_credentials', async () => {
  const context = createContext();
  const { member } = await acceptAndVerifyMember(context);

  // Deterministic spy at the Argon2 boundary: password.js calls argon2.verify
  // through the shared CJS exports object, so wrapping it here observes every
  // verification the service performs without relying on timing assertions.
  const verifyCalls = [];
  const originalVerify = argon2.verify;
  argon2.verify = async (...args) => {
    verifyCalls.push(args);
    return originalVerify(...args);
  };
  try {
    const unknownEmail = await captureRejection(() =>
      context.service.login({ email: 'unknown@example.com', password: VALID_PASSWORD }),
    );
    assert.ok(isCloudError(401, 'invalid_credentials')(unknownEmail));
    assert.equal(verifyCalls.length, 1, 'unknown-email login must perform exactly one dummy verify');
    assert.equal(
      verifyCalls[0][0],
      serviceExports.DUMMY_PASSWORD_HASH,
      'the dummy verify must use the fixed module-level dummy hash, not a per-request hash',
    );
    assert.equal(verifyCalls[0][1], VALID_PASSWORD);

    verifyCalls.length = 0;
    const wrongPassword = await captureRejection(() =>
      context.service.login({ email: member.email, password: 'wrong-password-123' }),
    );
    assert.ok(isCloudError(401, 'invalid_credentials')(wrongPassword));
    assert.equal(verifyCalls.length, 1, 'known-email wrong-password login performs one real verify');
    assert.equal(verifyCalls[0][0], member.passwordHash, 'the real verify uses the stored hash');

    // Byte-identical failures: timing is now equalized and bodies already were.
    assert.equal(unknownEmail.status, wrongPassword.status);
    assert.equal(unknownEmail.code, wrongPassword.code);
    assert.equal(unknownEmail.detail, wrongPassword.detail);
  } finally {
    argon2.verify = originalVerify;
  }

  // The dummy constant is a valid Argon2id hash with the same cost parameters
  // as real hashes, and it never accepts a credential.
  assert.match(serviceExports.DUMMY_PASSWORD_HASH, /^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
  assert.equal(await verifyPassword(serviceExports.DUMMY_PASSWORD_HASH, VALID_PASSWORD), false);
});

// --- I-6: verification codes are single-use across siblings and recovery ---

test('verifyEmail revokes sibling verification codes so a second old code cannot mint a session', async () => {
  const context = createContext();
  const { member } = await createUnverifiedMember(context);
  // Request a second verification code so two are outstanding.
  await context.service.requestVerification({ email: member.email });
  const firstCode = context.mailer.messages.at(-2).code;
  const secondCode = context.mailer.messages.at(-1).code;
  assert.notEqual(firstCode, secondCode);

  const verified = await context.service.verifyEmail({ code: firstCode });
  assert.equal(verified.verifiedAt, NOW);

  // The sibling code is revoked by the atomic transition: it cannot verify or
  // mint a session after the first succeeds (e.g. after a logout).
  await context.service.logout((await context.service.login({ email: member.email, password: VALID_PASSWORD })).sessionToken);
  await assert.rejects(
    () => context.service.verifyEmail({ code: secondCode }),
    isCloudError(400, 'invalid_code'),
    'a sibling verification code must be revoked after a successful verification',
  );
});

test('verifyEmail allows exactly one of two concurrent verifications', async () => {
  const context = createContext();
  const { member } = await createUnverifiedMember(context);
  await context.service.requestVerification({ email: member.email });
  const firstCode = context.mailer.messages.at(-2).code;
  const secondCode = context.mailer.messages.at(-1).code;

  const results = await Promise.allSettled([
    context.service.verifyEmail({ code: firstCode }),
    context.service.verifyEmail({ code: secondCode }),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, 'exactly one verification succeeds');
  assert.equal(results.filter((r) => r.status === 'rejected').length, 1, 'the loser gets invalid_code');
  assert.ok(isCloudError(400, 'invalid_code')(results.find((r) => r.status === 'rejected').reason));
});

test('a successful recovery revokes same-user verification codes; a fresh code is required', async () => {
  const context = createContext();
  // An unverified member with an outstanding verification code.
  const { member, verificationCode } = await createUnverifiedMember(context);
  assert.equal(member.verifiedAt, null);
  await context.service.requestRecovery({ email: member.email });
  const recoveryCode = context.mailer.messages.at(-1).code;

  await context.service.confirmRecovery({ code: recoveryCode, password: NEW_PASSWORD });

  // I-6 amendment: the outstanding verification code is revoked by the
  // successful recovery, so it can no longer verify the account.
  await assert.rejects(
    () => context.service.verifyEmail({ code: verificationCode }),
    isCloudError(400, 'invalid_code'),
    'a successful recovery revokes same-user verification codes',
  );
  // The user can request a fresh verification code and verify with it.
  await context.service.requestVerification({ email: member.email });
  const freshCode = context.mailer.messages.at(-1).code;
  const verified = await context.service.verifyEmail({ code: freshCode });
  assert.equal(verified.verifiedAt, NOW);
});

// --- I-4: non-integer verifiedAt fails closed ---

test('login rejects a non-integer verifiedAt with 403 email_not_verified and creates no session', async () => {
  for (const verifiedAt of [undefined, 'yes', 1.5, NaN]) {
    const context = createContext();
    // Build a user whose stored verifiedAt is malformed via an explicit fake
    // repository record (the real memory repository only stores valid shapes).
    const repo = createMemoryAuthRepository();
    const user = await repo.createUser({
      email: 'member@example.com',
      passwordHash: await hashPassword(VALID_PASSWORD),
      role: 'member',
      verifiedAt: null,
    });
    // Corrupt the record through a wrapping fake that overrides verifiedAt.
    const malformedRepo = {
      ...repo,
      findUserByEmail: async (email) => {
        const found = await repo.findUserByEmail(email);
        return found ? { ...found, verifiedAt } : null;
      },
    };
    const service = createAuthService({
      repo: malformedRepo,
      mailer: createOutboxMailer(),
      config: context.config,
      clock: () => NOW,
    });
    const createSessionCalls = spyOnRepoMethod(repo, 'createSession');
    await assert.rejects(
      () => service.login({ email: 'member@example.com', password: VALID_PASSWORD }),
      isCloudError(403, 'email_not_verified'),
      `expected verifiedAt ${String(verifiedAt)} to fail closed`,
    );
    assert.equal(createSessionCalls.length, 0, `verifiedAt ${String(verifiedAt)} must create no session`);
    assert.ok(user);
  }
});

test('login still accepts integer 0, negative, and future verifiedAt per the prior ruling', async () => {
  for (const verifiedAt of [0, -5, NOW + 100000]) {
    const context = createContext();
    const repo = createMemoryAuthRepository();
    await repo.createUser({
      email: 'member@example.com',
      passwordHash: await hashPassword(VALID_PASSWORD),
      role: 'member',
      verifiedAt,
    });
    const service = createAuthService({ repo, mailer: createOutboxMailer(), config: context.config, clock: () => NOW });
    const result = await service.login({ email: 'member@example.com', password: VALID_PASSWORD });
    assert.equal(result.user.verifiedAt, verifiedAt, `integer verifiedAt ${verifiedAt} is accepted`);
    assert.match(result.sessionToken, TOKEN_PATTERN);
  }
});

test('me fails closed with a fixed server error for a malformed user record', async () => {
  const context = createContext();
  const repo = createMemoryAuthRepository();
  const user = await repo.createUser({
    email: 'member@example.com',
    passwordHash: await hashPassword(VALID_PASSWORD),
    role: 'member',
    verifiedAt: NOW,
  });
  const { sessionToken } = await (async () => {
    const service = createAuthService({ repo, mailer: createOutboxMailer(), config: context.config, clock: () => NOW });
    return service.login({ email: 'member@example.com', password: VALID_PASSWORD });
  })();
  // A malformed adapter record (non-string id) must not be returned as a partial user.
  const malformedRepo = {
    ...repo,
    findUserById: async (id) => {
      const found = await repo.findUserById(id);
      return found ? { ...found, id: 42 } : null;
    },
  };
  const service = createAuthService({ repo: malformedRepo, mailer: createOutboxMailer(), config: context.config, clock: () => NOW });
  await assert.rejects(() => service.me(sessionToken), isCloudError(500, 'invalid_user_record'));
  assert.ok(user);
});

test('requestVerification and requestRecovery treat a malformed adapter record as ineligible (no mail)', async () => {
  for (const method of ['requestVerification', 'requestRecovery']) {
    const context = createContext();
    const repo = createMemoryAuthRepository();
    await repo.createUser({
      email: 'member@example.com',
      passwordHash: await hashPassword(VALID_PASSWORD),
      role: 'member',
      verifiedAt: null,
    });
    // A malformed record: verifiedAt is null but the id is not a string.
    const malformedRepo = {
      ...repo,
      isMemoryAdapter: true,
      findUserByEmail: async (email) => {
        const found = await repo.findUserByEmail(email);
        return found ? { ...found, id: 42 } : null;
      },
    };
    const mailer = createOutboxMailer();
    const service = createAuthService({ repo: malformedRepo, mailer, config: context.config, clock: () => NOW });
    const result = await service[method]({ email: 'member@example.com' });
    assert.equal(result, undefined, `${method} resolves generically for a malformed record`);
    assert.equal(mailer.messages.length, 0, `${method} sends no mail for a malformed record`);
  }
});

// --- I-5: service clock and expiry validation fail closed ---

test('service methods fail closed on an invalid clock with a fixed invalid_clock error', async () => {
  for (const badClock of [() => NaN, () => 1.5, () => -1, () => Infinity, () => 'now', () => undefined]) {
    const repo = createMemoryAuthRepository();
    const mailer = createOutboxMailer();
    const config = loadConfig({
      NODE_ENV: 'test',
      CLOUD_ALLOWED_ORIGINS: 'http://localhost:5173',
      CLOUD_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
    });
    const service = createAuthService({ repo, mailer, config, clock: badClock });
    const isInvalidClock = (err) => err instanceof CloudError && err.status === 500 && err.code === 'invalid_clock';
    await assert.rejects(
      () => service.bootstrap({ bootstrapToken: BOOTSTRAP_TOKEN, email: 'owner@example.com', password: VALID_PASSWORD }),
      isInvalidClock,
      'bootstrap',
    );
    await assert.rejects(() => service.createSession('some-user'), isInvalidClock, 'createSession');
    await assert.rejects(() => service.me('some-token'), isInvalidClock, 'me');
    await assert.rejects(() => service.requestVerification({ email: 'a@b.co' }), isInvalidClock, 'requestVerification');
    await assert.rejects(() => service.requestRecovery({ email: 'a@b.co' }), isInvalidClock, 'requestRecovery');
    await assert.rejects(() => service.verifyEmail({ code: 'x' }), isInvalidClock, 'verifyEmail');
  }
});

test('createSession refuses an overflowing computed expiry with a fixed invalid_epoch error', async () => {
  const repo = createMemoryAuthRepository();
  const mailer = createOutboxMailer();
  const config = loadConfig({
    NODE_ENV: 'test',
    CLOUD_ALLOWED_ORIGINS: 'http://localhost:5173',
    CLOUD_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
  });
  const ceiling = Number.MAX_SAFE_INTEGER;
  const service = createAuthService({ repo, mailer, config, clock: () => ceiling });
  await assert.rejects(
    () => service.createSession('some-user'),
    (err) => err instanceof CloudError && err.status === 500 && err.code === 'invalid_epoch',
  );
});

// --- I-2: uniform generic verification/recovery failure semantics ---

function failingMailer(failingMethod) {
  const outbox = createOutboxMailer();
  return {
    isMemoryAdapter: true,
    messages: outbox.messages,
    sendInvite: (input) => outbox.sendInvite(input),
    sendVerification: (input) => {
      if (failingMethod === 'sendVerification') throw new Error('mailer down /Users/secret/path');
      return outbox.sendVerification(input);
    },
    sendRecovery: (input) => {
      if (failingMethod === 'sendRecovery') throw new Error('mailer down /Users/secret/path');
      return outbox.sendRecovery(input);
    },
  };
}

test('requestVerification and requestRecovery answer identically for lookup, createCode, and mail failures with no leakage', async () => {
  for (const method of ['requestVerification', 'requestRecovery']) {
    for (const failurePoint of ['lookup', 'createCode', 'sendVerification', 'sendRecovery']) {
      const context = createContext();
      const { member } = await createUnverifiedMember(context);
      const diagnostics = [];
      const baseRepo = context.repo;
      const failingRepo = {
        ...baseRepo,
        isMemoryAdapter: true,
        findUserByEmail: async (email) => {
          if (failurePoint === 'lookup') throw new Error('db down /Users/secret/path');
          return baseRepo.findUserByEmail(email);
        },
        createCode: async (input) => {
          if (failurePoint === 'createCode') throw new Error('db down /Users/secret/path');
          return baseRepo.createCode(input);
        },
      };
      const mailer = failingMailer(failurePoint);
      const service = createAuthService({
        repo: failingRepo,
        mailer,
        config: context.config,
        clock: () => NOW,
        onDiagnostic: (code) => diagnostics.push(code),
      });

      // A known address that needs mail, and an unknown address, must produce
      // the same outcome (resolve undefined) with no secret leakage.
      const knownResult = await service[method]({ email: member.email });
      const unknownResult = await service[method]({ email: 'unknown@example.com' });
      assert.equal(knownResult, undefined, `${method}/${failurePoint} known resolves undefined`);
      assert.equal(unknownResult, undefined, `${method}/${failurePoint} unknown resolves undefined`);

      // The diagnostic is a fixed code string, never the error/message/path/email/code.
      for (const code of diagnostics) {
        assert.equal(typeof code, 'string');
        assert.ok(!code.includes('/Users'));
        assert.ok(!code.includes(member.email));
        assert.ok(!code.includes('mailer down'));
        assert.ok(!code.includes('db down'));
      }
    }
  }
});

test('requestVerification compensates by consuming the code when delivery fails after create', async () => {
  const context = createContext();
  const { member } = await createUnverifiedMember(context);
  const diagnostics = [];
  const baseRepo = context.repo;
  let persistedCodeHash = null;
  const spyingRepo = {
    ...baseRepo,
    isMemoryAdapter: true,
    createCode: async (input) => {
      const record = await baseRepo.createCode(input);
      persistedCodeHash = input.codeHash;
      return record;
    },
  };
  const mailer = failingMailer('sendVerification');
  const service = createAuthService({
    repo: spyingRepo,
    mailer,
    config: context.config,
    clock: () => NOW,
    onDiagnostic: (code) => diagnostics.push(code),
  });

  const result = await service.requestVerification({ email: member.email });
  assert.equal(result, undefined, 'delivery failure still resolves generically');
  assert.deepEqual(diagnostics, ['verification_request_failed']);
  assert.ok(persistedCodeHash, 'a code was persisted before the send failed');
  // Compensation: the persisted-but-undelivered code is consumed/invalid afterward.
  assert.equal(
    await baseRepo.consumeCode({ purpose: 'verification', codeHash: persistedCodeHash, now: NOW }),
    null,
    'the undelivered code is consumed by best-effort compensation',
  );
});

test('requestRecovery compensates by consuming the code when delivery fails after create', async () => {
  const context = createContext();
  const { member } = await acceptAndVerifyMember(context);
  const diagnostics = [];
  const baseRepo = context.repo;
  let persistedCodeHash = null;
  const spyingRepo = {
    ...baseRepo,
    isMemoryAdapter: true,
    createCode: async (input) => {
      const record = await baseRepo.createCode(input);
      persistedCodeHash = input.codeHash;
      return record;
    },
  };
  const mailer = failingMailer('sendRecovery');
  const service = createAuthService({
    repo: spyingRepo,
    mailer,
    config: context.config,
    clock: () => NOW,
    onDiagnostic: (code) => diagnostics.push(code),
  });

  const result = await service.requestRecovery({ email: member.email });
  assert.equal(result, undefined);
  assert.deepEqual(diagnostics, ['recovery_request_failed']);
  assert.equal(
    await baseRepo.consumeCode({ purpose: 'recovery', codeHash: persistedCodeHash, now: NOW }),
    null,
    'the undelivered recovery code is consumed by best-effort compensation',
  );
});

test('a malformed clock is not swallowed into a silent generic success (I-2/I-5)', async () => {
  const context = createContext();
  const service = createAuthService({
    repo: context.repo,
    mailer: context.mailer,
    config: context.config,
    clock: () => NaN,
    onDiagnostic: () => {},
  });
  // A bad clock fails closed with invalid_clock rather than resolving 204.
  await assert.rejects(
    () => service.requestVerification({ email: 'member@example.com' }),
    isCloudError(500, 'invalid_clock'),
  );
  await assert.rejects(
    () => service.requestRecovery({ email: 'member@example.com' }),
    isCloudError(500, 'invalid_clock'),
  );
});

// --- M-2: empty bootstrap tokens are refused at the use boundary ---

test('bootstrap refuses an empty or whitespace configured or supplied token in every environment', async () => {
  // loadConfig({}) still yields an empty token for non-production composition;
  // the use boundary is what refuses to bootstrap with it.
  const emptyConfig = loadConfig({});
  assert.equal(emptyConfig.bootstrapToken, '', 'loadConfig({}) keeps the non-production empty default');

  for (const [configuredEnv, supplied] of [
    [{}, ''],
    [{}, '   '],
    [{ CLOUD_BOOTSTRAP_TOKEN: '' }, ''],
    [{ CLOUD_BOOTSTRAP_TOKEN: '   ' }, 'x'],
    [{ CLOUD_BOOTSTRAP_TOKEN: 'real-token' }, ''],
    [{ CLOUD_BOOTSTRAP_TOKEN: 'real-token' }, '   '],
  ]) {
    const repo = createMemoryAuthRepository();
    const config = loadConfig({ NODE_ENV: 'test', CLOUD_ALLOWED_ORIGINS: 'http://localhost:5173', ...configuredEnv });
    const service = createAuthService({ repo, mailer: createOutboxMailer(), config, clock: () => NOW });
    await assert.rejects(
      () => service.bootstrap({ bootstrapToken: supplied, email: 'owner@example.com', password: VALID_PASSWORD }),
      isCloudError(403, 'invalid_bootstrap_token'),
      `expected configured=${JSON.stringify(configuredEnv)} supplied=${JSON.stringify(supplied)} to be refused`,
    );
    assert.equal(await repo.countOwners(), 0, 'no owner is created');
  }
  assert.ok(emptyConfig);
});

// --- I-3: delayed-mailer timing residual (documented, not a queue) ---

test('known and unknown verification/recovery requests have identical status and body under a delayed mailer', async () => {
  // I-3 controller ruling: a verification/recovery mail-timing residual is
  // accepted for this foundation. This test proves the delayed-mailer paths
  // produce identical status/body and no error oracle; it deliberately does
  // NOT assert equal latency (the residual is documented, not eliminated).
  const context = createContext();
  const { member } = await createUnverifiedMember(context); // unverified member
  const slowMailer = {
    isMemoryAdapter: true,
    messages: [],
    async sendVerification(input) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      this.messages.push({ purpose: 'verification', ...input });
    },
    async sendRecovery(input) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      this.messages.push({ purpose: 'recovery', ...input });
    },
    async sendInvite(input) {
      this.messages.push({ purpose: 'invite', ...input });
    },
  };
  const service = createAuthService({ repo: context.repo, mailer: slowMailer, config: context.config, clock: () => NOW });

  for (const method of ['requestVerification', 'requestRecovery']) {
    const known = await service[method]({ email: member.email });
    const unknown = await service[method]({ email: 'unknown@example.com' });
    const malformed = await service[method]({ email: 'not-an-email' });
    // Identical outcome (all resolve undefined -> HTTP 204 empty); no error oracle.
    assert.equal(known, undefined);
    assert.equal(unknown, undefined);
    assert.equal(malformed, undefined);
    assert.equal(known, unknown, `${method}: known and unknown resolve identically`);
  }
});

test('a sign-in code works once, survives a typo, and five wrong ones close the challenge', async () => {
  const context = createContext();
  const { service } = context;
  const owner = await bootstrapOwner(context);
  const setup = await service.setupTotp({ userId: owner.id, password: VALID_PASSWORD });
  const { recoveryCodes } = await service.enableTotp({ userId: owner.id, setupToken: setup.setupToken, code: computeTotp(setup.secret, NOW) });
  const signIn = () => service.login({ email: owner.email, password: VALID_PASSWORD });
  const code = computeTotp(setup.secret, NOW);

  const first = await signIn();
  await assert.rejects(service.verifyMfaLogin({ ...first, code: 'nope' }), isCloudError(401, 'invalid_mfa_code'));
  assert.ok((await service.verifyMfaLogin({ ...first, code })).sessionToken);
  await assert.rejects(service.verifyMfaLogin({ ...first, code: recoveryCodes[0] }), isCloudError(401, 'invalid_mfa_challenge'));

  const second = await signIn();
  await assert.rejects(service.verifyMfaLogin({ ...second, code }), isCloudError(401, 'mfa_code_used'));
  for (let i = 0; i < 4; i += 1) {
    await assert.rejects(service.verifyMfaLogin({ ...second, code: 'nope' }), isCloudError(401, 'invalid_mfa_code'));
  }
  await assert.rejects(service.verifyMfaLogin({ ...second, code: recoveryCodes[0] }), isCloudError(401, 'invalid_mfa_challenge'));

  // Two sign-ins with one recovery code at the same moment: one of them gets in
  const [a, b] = [await signIn(), await signIn()];
  const raced = await Promise.allSettled([a, b].map((c) => service.verifyMfaLogin({ ...c, code: recoveryCodes[1] })));
  assert.equal(raced.filter((r) => r.status === 'fulfilled').length, 1);
});

test('adding and removing a passkey asks for the password and, with two factors on, the code', async () => {
  const context = createContext();
  const { service } = context;
  const owner = await bootstrapOwner(context);
  await assert.rejects(service.beginPasskeyRegistration({ userId: owner.id, password: 'wrong' }), isCloudError(401, 'invalid_credentials'));
  const { options } = await service.beginPasskeyRegistration({ userId: owner.id, password: VALID_PASSWORD });
  assert.equal(options.authenticatorSelection.userVerification, 'required');
  assert.equal(options.authenticatorSelection.residentKey, 'required');

  const setup = await service.setupTotp({ userId: owner.id, password: VALID_PASSWORD });
  await service.enableTotp({ userId: owner.id, setupToken: setup.setupToken, code: computeTotp(setup.secret, NOW) });
  await assert.rejects(service.deletePasskey({ userId: owner.id, id: 'x', password: VALID_PASSWORD }), isCloudError(401, 'mfa_code_required'));
});
