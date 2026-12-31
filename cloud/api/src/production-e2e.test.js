import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { main } from './server.js';

function startMockSmtp(t) {
  const messages = [];
  const server = net.createServer((socket) => {
    socket.write('220 mock.smtp ESMTP\r\n');
    let inData = false;
    let dataBuf = '';
    let lineBuf = '';
    let recipient = '';

    socket.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      if (inData) {
        dataBuf += text;
        if (dataBuf.includes('\r\n.\r\n')) {
          const raw = dataBuf.split('\r\n.\r\n')[0];
          const codeMatch = raw.match(/\r\n\r\n([A-Za-z0-9_-]{20,})\r\n/);
          messages.push({ recipient, raw, code: codeMatch ? codeMatch[1] : null });
          inData = false;
          dataBuf = '';
          socket.write('250 OK\r\n');
        }
        return;
      }
      lineBuf += text;
      const lines = lineBuf.split('\r\n');
      lineBuf = lines.pop();
      for (const line of lines) {
        if (/^EHLO/i.test(line)) socket.write('250 mock.smtp\r\n');
        else if (/^RCPT TO:<([^>]+)>/i.test(line)) {
          recipient = RegExp.$1;
          socket.write('250 OK\r\n');
        } else if (/^DATA/i.test(line)) {
          inData = true;
          socket.write('354 End data\r\n');
        } else if (/^QUIT/i.test(line)) {
          socket.write('221 Bye\r\n');
          socket.end();
        } else {
          socket.write('250 OK\r\n');
        }
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      t.after(() => server.close());
      resolve({ port: server.address().port, messages });
    });
  });
}

import { createPostgresClient } from './db/client.js';
import { createRedisClients } from './adapters/redis-client.js';
import { createS3NoteObjectStore } from './adapters/s3-note-object-store.js';

const PG_URL = process.env.TEST_DATABASE_URL || '';
const REDIS_URL = process.env.TEST_REDIS_URL || '';
const S3_ENDPOINT = process.env.TEST_S3_ENDPOINT || '';
const S3_KEY = process.env.TEST_S3_ACCESS_KEY_ID || 'monos';
const S3_SECRET = process.env.TEST_S3_SECRET_ACCESS_KEY || 'monos-secret';

test('production main() serves SPA with security headers, sends codes via SMTP, isolates users, and persists across restart', { skip: !PG_URL || !REDIS_URL || !S3_ENDPOINT }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monos-cloud-prod-'));
  const staticDir = path.join(dir, 'static');
  fs.mkdirSync(staticDir, { recursive: true });
  fs.writeFileSync(path.join(staticDir, 'cloud.html'), '<!doctype html><title>Monos Cloud Prod</title>');
  fs.writeFileSync(path.join(staticDir, 'cloud.webmanifest'), JSON.stringify({ name: 'Monos Cloud', display: 'standalone' }));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const pgClient = createPostgresClient({ connectionString: PG_URL, max: 4 });
  await pgClient.migrate();
  await pgClient.pool.query(`
    TRUNCATE TABLE
      users, codes, sessions, mcp_tokens, mcp_api_tokens, mcp_audit_log,
      vaults, notes, note_versions, trashed_notes, folders, folder_configs,
      attachments, attachment_trash, note_index, vault_kv, app_kv,
      push_subscriptions, sent_reminders, note_shares, folder_shares,
      inbound_email_tokens, attachment_text, note_comments,
      folder_public_shares, notifications, note_user_shares
    RESTART IDENTITY CASCADE
  `);
  await pgClient.close();

  const redisClients = createRedisClients({ url: REDIS_URL });
  await redisClients.command.flushdb();
  await redisClients.close();

  const bucket = `monos-prod-e2e-${Date.now()}`;
  const s3Init = createS3NoteObjectStore({
    endpoint: S3_ENDPOINT,
    region: 'us-east-1',
    bucket,
    accessKeyId: S3_KEY,
    secretAccessKey: S3_SECRET,
    forcePathStyle: true,
  });
  await s3Init.ensureBucket();
  s3Init.close();

  const smtp = await startMockSmtp(t);
  const ORIGIN = 'https://cloud.example.test';
  const env = {
    NODE_ENV: 'production',
    CLOUD_HOST: '127.0.0.1',
    CLOUD_PORT: '0',
    CLOUD_ALLOWED_ORIGINS: ORIGIN,
    CLOUD_BOOTSTRAP_TOKEN: 'prod-secret-token-value',
    CLOUD_STATIC_DIR: staticDir,
    CLOUD_DATABASE_URL: PG_URL,
    CLOUD_REDIS_URL: REDIS_URL,
    CLOUD_S3_ENDPOINT: S3_ENDPOINT,
    CLOUD_S3_REGION: 'us-east-1',
    CLOUD_S3_BUCKET: bucket,
    CLOUD_S3_ACCESS_KEY_ID: S3_KEY,
    CLOUD_S3_SECRET_ACCESS_KEY: S3_SECRET,
    CLOUD_S3_FORCE_PATH_STYLE: 'true',
    CLOUD_MAIL_FROM: 'Monos Cloud <noreply@cloud.example.test>',
    CLOUD_SMTP_HOST: '127.0.0.1',
    CLOUD_SMTP_PORT: String(smtp.port),
    CLOUD_SMTP_SECURE: 'false',
  };

  const s1 = await main(env);
  try {
    // Static SPA + security headers
    const spaRes = await fetch(`${s1.base}/notes/123e4567-e89b-42d3-a456-426614174000`);
    assert.equal(spaRes.status, 200);
    assert.match(await spaRes.text(), /Monos Cloud Prod/);
    assert.equal(spaRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(spaRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(spaRes.headers.get('referrer-policy'), 'no-referrer');
    assert.match(spaRes.headers.get('strict-transport-security'), /max-age=31536000/);
    assert.match(spaRes.headers.get('content-security-policy'), /default-src 'self'/);
    assert.match(spaRes.headers.get('content-security-policy'), /font-src 'self' data:/);
    const manifestRes = await fetch(`${s1.base}/cloud.webmanifest`);
    assert.equal(manifestRes.status, 200);
    assert.match(manifestRes.headers.get('content-type') || '', /application\/manifest\+json/);
    assert.equal((await manifestRes.json()).display, 'standalone');

    // Bootstrap owner -> Secure cookie
    const boot = await fetch(`${s1.base}/api/cloud/auth/bootstrap`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ bootstrapToken: 'prod-secret-token-value', email: 'owner@example.test', password: 'owner-password-123' }),
    });
    assert.equal(boot.status, 201);
    const ownerSetCookie = boot.headers.get('set-cookie');
    assert.match(ownerSetCookie, /; Secure/);
    const ownerCookie = ownerSetCookie.split(';')[0];
    env._ownerCookie = ownerCookie;

    // Invite member over real SMTP
    const inv = await fetch(`${s1.base}/api/cloud/auth/invitations`, {
      method: 'POST',
      headers: { origin: ORIGIN, cookie: ownerCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'member@example.test' }),
    });
    assert.equal(inv.status, 204);
    const inviteCode = smtp.messages.find((m) => m.recipient === 'member@example.test').code;
    assert.ok(inviteCode);

    // Accept invite -> verify code over real SMTP
    assert.equal((await fetch(`${s1.base}/api/cloud/auth/accept-invite`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ code: inviteCode, password: 'member-password-123' }),
    })).status, 204);
    const verifyCode = smtp.messages.filter((m) => m.recipient === 'member@example.test').at(-1).code;
    const verify = await fetch(`${s1.base}/api/cloud/auth/verify-email`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ code: verifyCode }),
    });
    assert.equal(verify.status, 200);
    const memberCookie = verify.headers.get('set-cookie').split(';')[0];

    // Owner creates note, locks it, saves preference & template
    const created = await (await fetch(`${s1.base}/api/cloud/notes`, {
      method: 'POST',
      headers: { origin: ORIGIN, cookie: ownerCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'Secret.md', content: '---\ntitle: Secret\n---\n\npersistent-body\n' }),
    })).json();
    const noteId = created.note.id;
    assert.equal((await fetch(`${s1.base}/api/cloud/notes/${noteId}/lock`, {
      method: 'POST',
      headers: { origin: ORIGIN, cookie: ownerCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ passphrase: 'pw!' }),
    })).status, 200);
    assert.equal((await fetch(`${s1.base}/api/cloud/preferences`, {
      method: 'PUT',
      headers: { origin: ORIGIN, cookie: ownerCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ theme: 'nord' }),
    })).status, 200);

    // Enable MCP for owner over SQLite
    const mcpEnable = await (await fetch(`${s1.base}/api/cloud/mcp`, {
      method: 'PUT',
      headers: { origin: ORIGIN, cookie: ownerCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    })).json();
    assert.equal(mcpEnable.enabled, true);
    assert.match(mcpEnable.token, /^mcp_/);
    env._ownerMcpToken = mcpEnable.token;

    // Isolation: member gets 404 on owner note
    assert.equal((await fetch(`${s1.base}/api/cloud/notes/${noteId}`, { headers: { cookie: memberCookie } })).status, 404);
  } finally {
    await s1.stop();
  }

  // Restart on the same CLOUD_DATA_DIR and confirm persistence + re-sealed locked note!
  const s2 = await main(env);
  try {
    // MCP token persists across restart and refuses locked notes
    const mcpRes = await fetch(`${s2.base}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env._ownerMcpToken}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'monos_tree', arguments: {} } }),
    });
    assert.equal(mcpRes.status, 200);
    const mcpRaw = await mcpRes.text();
    const mcpTree = (mcpRes.headers.get('content-type') || '').includes('text/event-stream')
      ? JSON.parse(mcpRaw.split(/\r?\n/).find((l) => l.startsWith('data:')).slice(5).trim())
      : JSON.parse(mcpRaw);
    assert.match(mcpTree.result.content[0].text, /Secret\.md/);

    // SPA fallback excludes /mcp
    const mcpNoToken = await fetch(`${s2.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(mcpNoToken.status, 401);
    const login = await fetch(`${s2.base}/api/cloud/auth/login`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.test', password: 'owner-password-123' }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];

    const list = await (await fetch(`${s2.base}/api/cloud/notes`, { headers: { cookie } })).json();
    assert.equal(list.total, 1);
    const noteId = list.notes[0].id;
    // The original session from s1 stays unlocked across API restart via Redis.
    const readPrevSession = await (await fetch(`${s2.base}/api/cloud/notes/${noteId}`, { headers: { cookie: env._ownerCookie } })).json();
    assert.equal(readPrevSession.note.locked, true);
    assert.equal(readPrevSession.note.unlocked, true, 'Redis lock session survives API replica restart for the same session');
    assert.ok(readPrevSession.note.content.includes('persistent-body'));

    // A brand-new login session starts sealed and can unlock with the passphrase.
    const read = await (await fetch(`${s2.base}/api/cloud/notes/${noteId}`, { headers: { cookie } })).json();
    assert.equal(read.note.locked, true);
    assert.equal(read.note.unlocked, false, 'a new session starts sealed');
    assert.equal(read.note.content, '');

    const unlocked = await (await fetch(`${s2.base}/api/cloud/notes/${noteId}/unlock`, {
      method: 'POST',
      headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ passphrase: 'pw!' }),
    })).json();
    assert.ok(unlocked.content.includes('persistent-body'));

    const prefs = await (await fetch(`${s2.base}/api/cloud/preferences`, { headers: { cookie } })).json();
    assert.equal(prefs.theme, 'nord');
  } finally {
    await s2.stop();
  }
});
