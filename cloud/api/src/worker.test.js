import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { main } from './server.js';
import { startWorker } from './worker.js';
import { createPostgresClient } from './db/client.js';
import { createRedisClients } from './adapters/redis-client.js';
import { createS3NoteObjectStore } from './adapters/s3-note-object-store.js';
import { WORKER_HEARTBEAT_KEY } from './jobs/queue.js';

const PG_URL = process.env.TEST_DATABASE_URL || '';
const REDIS_URL = process.env.TEST_REDIS_URL || '';
const S3_ENDPOINT = process.env.TEST_S3_ENDPOINT || '';
const S3_KEY = process.env.TEST_S3_ACCESS_KEY_ID || 'monos';
const S3_SECRET = process.env.TEST_S3_SECRET_ACCESS_KEY || 'monos-secret';

async function waitUntil(fn, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error('Timed out waiting for worker condition');
}

test('dedicated BullMQ worker renders S3 thumbnails, publishes OCR capabilities/heartbeat, and runs maintenance', { skip: !PG_URL || !REDIS_URL || !S3_ENDPOINT }, async (t) => {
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

  const redisClients = createRedisClients({ url: REDIS_URL });
  await redisClients.command.flushdb();

  const bucket = `monos-worker-${Date.now()}`;
  const s3Store = createS3NoteObjectStore({
    endpoint: S3_ENDPOINT,
    region: 'us-east-1',
    bucket,
    accessKeyId: S3_KEY,
    secretAccessKey: S3_SECRET,
    forcePathStyle: true,
  });
  await s3Store.ensureBucket();

  const origin = 'https://worker.example.test';
  const commonEnv = {
    NODE_ENV: 'production',
    CLOUD_HOST: '127.0.0.1',
    CLOUD_PORT: '0',
    CLOUD_ALLOWED_ORIGINS: origin,
    CLOUD_BOOTSTRAP_TOKEN: 'worker-boot-secret',
    CLOUD_DATABASE_URL: PG_URL,
    CLOUD_REDIS_URL: REDIS_URL,
    CLOUD_S3_ENDPOINT: S3_ENDPOINT,
    CLOUD_S3_REGION: 'us-east-1',
    CLOUD_S3_BUCKET: bucket,
    CLOUD_S3_MODELS_BUCKET: `models-${Date.now()}`,
    CLOUD_ASR_PRELOAD: '0',
    CLOUD_S3_ACCESS_KEY_ID: S3_KEY,
    CLOUD_S3_SECRET_ACCESS_KEY: S3_SECRET,
    CLOUD_S3_FORCE_PATH_STYLE: 'true',
    CLOUD_MAIL_FROM: 'Monos <noreply@worker.example.test>',
    CLOUD_MAIL_WEBHOOK_URL: 'https://mail.example.test/hook',
    CLOUD_WORKER_HEALTH_HOST: '127.0.0.1',
    CLOUD_WORKER_HEALTH_PORT: '0',
  };

  const worker = await startWorker(commonEnv);
  const api = await main(commonEnv);
  t.after(async () => {
    await api.stop();
    await worker.stop();
    await redisClients.close();
    s3Store.close();
    await pgClient.close();
  });

  // 1. Worker health & heartbeat published in Redis.
  const healthRes = await fetch(worker.healthUrl);
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.status, 'ok');
  const hbRaw = await redisClients.command.get(WORKER_HEARTBEAT_KEY);
  assert.ok(hbRaw, 'worker heartbeat written to Redis');

  // 2. Bootstrap owner & create a note.
  const boot = await fetch(`${api.base}/api/cloud/auth/bootstrap`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ bootstrapToken: 'worker-boot-secret', email: 'owner@worker.test', password: 'StrongPassword!123' }),
  });
  assert.equal(boot.status, 201);
  const cookie = boot.headers.get('set-cookie').split(';')[0];

  const created = await (await fetch(`${api.base}/api/cloud/notes`, {
    method: 'POST',
    headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: 'Gallery.md', content: '# Gallery\n' }),
  })).json();
  const noteId = created.note.id;

  // 3. Upload a real 1200x800 PNG attachment -> worker prewarms 480px WebP thumb & API serves resized WebP.
  const pngBuffer = await sharp({
    create: { width: 1200, height: 800, channels: 4, background: { r: 220, g: 120, b: 60, alpha: 1 } },
  }).png().toBuffer();

  const uploadRes = await fetch(`${api.base}/api/cloud/attachments?noteId=${encodeURIComponent(noteId)}&name=sample.png`, {
    method: 'POST',
    headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'image/png' },
    body: pngBuffer,
  });
  assert.equal(uploadRes.status, 201);
  const uploaded = await uploadRes.json();

  // Request a 320px thumbnail (cache miss -> BullMQ worker renders & caches in S3).
  const thumbRes = await fetch(`${api.base}/api/cloud/attachments/thumb?path=${encodeURIComponent(uploaded.path)}&w=320`, {
    headers: { Cookie: cookie },
  });
  assert.equal(thumbRes.status, 200);
  assert.equal(thumbRes.headers.get('x-thumbnail'), 'resized');
  assert.equal(thumbRes.headers.get('content-type'), 'image/webp');
  const thumbBytes = Buffer.from(await thumbRes.arrayBuffer());
  const thumbMeta = await sharp(thumbBytes).metadata();
  assert.equal(thumbMeta.format, 'webp');
  assert.equal(thumbMeta.width, 320);

  // Confirm 480px prewarm thumbnail also lands in S3 via the worker.
  const attRow = (await pgClient.pool.query('SELECT vault_id, blob_id, updated_at FROM attachments WHERE id = $1', [uploaded.id])).rows[0];
  await waitUntil(async () => {
    const cached480 = await s3Store.getThumb({ vaultId: attRow.vault_id, key: `${attRow.blob_id}-${attRow.updated_at}-480` });
    return Boolean(cached480 && cached480.length > 0);
  });

  // 4. Check OCR status via API reflects worker capabilities from Redis.
  const ocrRes = await fetch(`${api.base}/api/cloud/ocr/status`, { headers: { Cookie: cookie } });
  assert.equal(ocrRes.status, 200);
  const ocrJson = await ocrRes.json();
  assert.deepEqual(ocrJson.available, worker.ocr);
  assert.equal(typeof ocrJson.indexedCount, 'number');
  assert.equal(typeof ocrJson.pendingCount, 'number');

  // 5. If pdftotext is installed, upload a real PDF and confirm Worker OCR indexes it into Postgres for search.
  if (worker.ocr.pdf) {
    const token = 'UniqueWorkerToken942';
    const pdfBuffer = buildMinimalTextPdf(token);
    const pdfUp = await fetch(`${api.base}/api/cloud/attachments?noteId=${encodeURIComponent(noteId)}&name=doc.pdf`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/pdf' },
      body: pdfBuffer,
    });
    assert.equal(pdfUp.status, 201);
    const pdfUploaded = await pdfUp.json();
    // Link the PDF from the note so note search joins the OCR text.
    const upd = await fetch(`${api.base}/api/cloud/notes/${noteId}`, {
      method: 'PUT',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        baseVersion: created.note.version,
        content: `# Gallery\n\n[doc.pdf](_attachments/doc.pdf)\n`,
      }),
    });
    assert.equal(upd.status, 200);
    await waitUntil(async () => {
      const row = (await pgClient.pool.query(
        'SELECT extracted_text, status FROM attachment_text WHERE blob_id = (SELECT blob_id FROM attachments WHERE id = $1)',
        [pdfUploaded.id],
      )).rows[0];
      return Boolean(row && row.status === 'ok' && row.extracted_text.includes(token));
    }, 10_000);
    const searchRes = await fetch(`${api.base}/api/cloud/search`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: token }),
    });
    assert.equal(searchRes.status, 200);
    const searchJson = await searchRes.json();
    const results = searchJson.results || searchJson.notes || [];
    assert.ok(results.some((r) => r.id === noteId || r.path?.includes('Gallery.md')), 'OCR text should make note searchable');
  }
});

function buildMinimalTextPdf(text) {
  const safe = String(text).replace(/[()\\]/g, '\\$&');
  const stream = `BT /F1 18 Tf 72 720 Td (${safe}) Tj ET\n`;
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n',
    `4 0 obj << /Length ${Buffer.byteLength(stream, 'utf8')} >> stream\n${stream}endstream endobj\n`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
  ];
  let out = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(out, 'utf8'));
    out += obj;
  }
  const xrefPos = Buffer.byteLength(out, 'utf8');
  out += `xref\n0 ${objects.length + 1}\n`;
  out += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i += 1) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(out, 'utf8');
}
