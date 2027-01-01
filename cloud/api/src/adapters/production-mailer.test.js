import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import { createSmtpMailer, createWebhookMailer, createProductionMailer } from './production-mailer.js';

function startMockSmtp(t) {
  const received = [];
  const server = net.createServer((socket) => {
    socket.write('220 mock.smtp ESMTP\r\n');
    let inData = false;
    let dataBuf = '';
    const record = { commands: [], raw: '' };
    let lineBuf = '';

    socket.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      if (inData) {
        dataBuf += text;
        if (dataBuf.includes('\r\n.\r\n')) {
          record.raw = dataBuf.split('\r\n.\r\n')[0];
          received.push(record);
          inData = false;
          dataBuf = '';
          socket.write('250 2.0.0 OK\r\n');
        }
        return;
      }
      lineBuf += text;
      const lines = lineBuf.split('\r\n');
      lineBuf = lines.pop();
      for (const line of lines) {
        record.commands.push(line);
        if (/^EHLO/i.test(line)) socket.write('250-mock.smtp\r\n250 AUTH PLAIN\r\n');
        else if (/^AUTH PLAIN/i.test(line)) socket.write('235 2.7.0 OK\r\n');
        else if (/^MAIL FROM/i.test(line)) socket.write('250 OK\r\n');
        else if (/^RCPT TO/i.test(line)) socket.write('250 OK\r\n');
        else if (/^DATA/i.test(line)) { inData = true; socket.write('354 End data with <CR><LF>.<CR><LF>\r\n'); }
        else if (/^QUIT/i.test(line)) { socket.write('221 Bye\r\n'); socket.end(); }
        else socket.write('250 OK\r\n');
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      t.after(() => server.close());
      resolve({ port: server.address().port, received });
    });
  });
}

test('SMTP mailer sends AUTH PLAIN, invite, verification, and recovery messages over loopback TCP', async (t) => {
  const smtp = await startMockSmtp(t);
  const mailer = createSmtpMailer({
    host: '127.0.0.1',
    port: smtp.port,
    secure: false,
    user: 'bot',
    pass: 'secret',
    from: 'Monos Cloud <noreply@cloud.test>',
  });
  assert.equal(mailer.isMemoryAdapter, false);

  await mailer.sendInvite({ email: 'alice@example.com', code: 'INV-CODE-123' });
  await mailer.sendVerification({ email: 'alice@example.com', code: 'VER-CODE-456' });
  await mailer.sendRecovery({ email: 'alice@example.com', code: 'REC-CODE-789' });

  assert.equal(smtp.received.length, 3);
  assert.ok(smtp.received[0].commands.some((c) => c.startsWith('AUTH PLAIN ')));
  assert.ok(smtp.received[0].raw.includes('INV-CODE-123'));
  assert.ok(smtp.received[1].raw.includes('VER-CODE-456'));
  assert.ok(smtp.received[2].raw.includes('REC-CODE-789'));
});

test('webhook mailer POSTs JSON with bearer auth and fails cleanly on non-2xx', async (t) => {
  const calls = [];
  let status = 200;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ auth: req.headers.authorization, body: JSON.parse(body) });
      res.writeHead(status);
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());

  const url = `http://127.0.0.1:${server.address().port}/send`;
  const mailer = createProductionMailer({ transport: 'webhook', url, token: 'tok-1', from: 'noreply@cloud.test' });
  assert.equal(mailer.isMemoryAdapter, false);

  await mailer.sendInvite({ email: 'bob@example.com', code: 'CODE-1' });
  assert.equal(calls[0].auth, 'Bearer tok-1');
  assert.deepEqual(calls[0].body, { purpose: 'invite', email: 'bob@example.com', code: 'CODE-1', from: 'noreply@cloud.test' });

  status = 500;
  await assert.rejects(() => createWebhookMailer({ url }).sendRecovery({ email: 'bob@example.com', code: 'X' }), (err) => err.code === 'mail_delivery_failed');
});

test('SMTP and webhook mailers include clickable links when publicOrigin is set', async (t) => {
  const smtp = await startMockSmtp(t);
  const smtpMailer = createSmtpMailer({
    host: '127.0.0.1',
    port: smtp.port,
    secure: false,
    from: 'Monos Cloud <noreply@cloud.test>',
    publicOrigin: 'https://monos.blinov.monster/',
  });

  await smtpMailer.sendInvite({ email: 'alice@example.com', code: 'INV+123' });
  await smtpMailer.sendVerification({ email: 'alice@example.com', code: 'VER+456' });
  await smtpMailer.sendRecovery({ email: 'alice@example.com', code: 'REC+789' });

  assert.ok(smtp.received[0].raw.includes('https://monos.blinov.monster/invite?code=INV%2B123'));
  assert.ok(smtp.received[1].raw.includes('https://monos.blinov.monster/verify?code=VER%2B456'));
  assert.ok(smtp.received[2].raw.includes('https://monos.blinov.monster/recovery?code=REC%2B789'));

  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push(JSON.parse(body));
      res.writeHead(200);
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const webhookMailer = createProductionMailer({
    transport: 'webhook',
    url: `http://127.0.0.1:${server.address().port}/send`,
    from: 'noreply@cloud.test',
    publicOrigin: 'https://monos.blinov.monster',
  });
  await webhookMailer.sendInvite({ email: 'bob@example.com', code: 'CODE-9' });
  assert.equal(calls[0].link, 'https://monos.blinov.monster/invite?code=CODE-9');
});
