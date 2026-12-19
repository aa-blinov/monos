import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../config.js';
import { CloudError } from '../errors.js';
import { createMemoryAuthRepository } from '../../support/memory-auth-repository.js';
import { createOutboxMailer } from '../../support/outbox-mailer.js';
import { hashCode } from './codes.js';
import { verifyPassword } from './password.js';
import { createAuthService } from './service.js';

const NOW = 1_800_000_000_000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const QUARTER_HOUR_MS = 15 * 60 * 1000;
const BOOTSTRAP_TOKEN = 'test-bootstrap-token';
const VALID_PASSWORD = 'correct-horse-battery-staple';
const UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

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

async function acceptMemberInvite(context, email = 'member@example.com') {
  const owner = await bootstrapOwner(context);
  await context.service.invite({ actor: owner, email });
  const inviteCode = context.mailer.messages.at(-1).code;
  const member = await context.service.acceptInvite({ code: inviteCode, password: VALID_PASSWORD });
  const verificationCode = context.mailer.messages.at(-1).code;
  return { owner, member, inviteCode, verificationCode };
}

test('acceptInvite consumes a valid invite, creates an unverified member, and sends a verification code', async () => {
  const context = createContext();
  const owner = await bootstrapOwner(context);
  await context.service.invite({ actor: owner, email: 'member@example.com' });
  const inviteCode = context.mailer.messages.at(-1).code;

  const user = await context.service.acceptInvite({ code: inviteCode, password: VALID_PASSWORD });

  assert.match(user.id, UUID_PATTERN);
  assert.equal(user.email, 'member@example.com');
  assert.equal(user.role, 'member');
  assert.equal(user.verifiedAt, null);
  assert.equal(await verifyPassword(user.passwordHash, VALID_PASSWORD), true);
  assert.deepEqual(await context.repo.findUserByEmail('member@example.com'), user);
  assert.equal(context.mailer.messages.length, 2);
  const verification = context.mailer.messages[1];
  assert.equal(verification.purpose, 'verification');
  assert.equal(verification.email, 'member@example.com');
  assert.match(verification.code, CODE_PATTERN);
  assert.notEqual(verification.code, inviteCode);
  assert.ok(!JSON.stringify(user).includes(inviteCode));
  assert.ok(!JSON.stringify(user).includes(verification.code));
});

test('acceptInvite rejects unknown, replayed, malformed, and wrong-purpose codes with 400 invalid_code', async () => {
  const context = createContext();
  const { inviteCode, verificationCode } = await acceptMemberInvite(context);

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
  const { member, verificationCode } = await acceptMemberInvite(context);

  const user = await context.service.verifyEmail({ code: verificationCode });

  assert.deepEqual(user, { ...member, verifiedAt: NOW });
  assert.deepEqual(await context.repo.findUserById(member.id), user);
  assert.ok(!JSON.stringify(user).includes(verificationCode));
});

test('verifyEmail rejects unknown, replayed, malformed, wrong-purpose, and expired codes with 400 invalid_code', async () => {
  const context = createContext();
  const { verificationCode } = await acceptMemberInvite(context);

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
  const { verificationCode: expiredCode } = await acceptMemberInvite(expiredContext);
  expiredContext.setNow(NOW + QUARTER_HOUR_MS);
  await assert.rejects(
    () => expiredContext.service.verifyEmail({ code: expiredCode }),
    isCloudError(400, 'invalid_code'),
  );
  assert.equal((await expiredContext.repo.findUserByEmail('member@example.com')).verifiedAt, null);
});

test('requestVerification sends a fresh usable code only for an existing unverified user', async () => {
  const context = createContext();
  const { verificationCode: firstCode } = await acceptMemberInvite(context);

  const result = await context.service.requestVerification({ email: '  MEMBER@example.com ' });

  assert.equal(result, undefined);
  assert.equal(context.mailer.messages.length, 3);
  const resent = context.mailer.messages[2];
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
  const { verificationCode } = await acceptMemberInvite(context);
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
  assert.equal(member.verifiedAt, null);

  await service.requestVerification({ email: 'member@example.com' });
  const verificationCode = outbox.messages.at(-1).code;
  const verified = await service.verifyEmail({ code: verificationCode });
  assert.equal(verified.verifiedAt, NOW);

  assert.equal(await service.requestVerification({ email: 'unknown@example.com' }), undefined);
});
