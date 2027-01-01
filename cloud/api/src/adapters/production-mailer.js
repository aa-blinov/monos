import net from 'node:net';
import tls from 'node:tls';
import { CloudError } from '../errors.js';

const DEFAULT_TIMEOUT_MS = 15_000;

function mailFailure() {
  return new CloudError(502, 'mail_delivery_failed', 'Email delivery failed');
}

function buildActionLink(purpose, code, publicOrigin) {
  const origin = String(publicOrigin || '').trim().replace(/\/+$/, '');
  if (!origin) return '';
  const path = purpose === 'invite' ? '/invite' : purpose === 'verification' ? '/verify' : '/recovery';
  return `${origin}${path}?code=${encodeURIComponent(code)}`;
}

function messageFor(purpose, { code, publicOrigin = '' }) {
  const link = buildActionLink(purpose, code, publicOrigin);
  if (purpose === 'invite') {
    const linkLine = link ? `Open this link to set your password and enter your workspace:\n${link}\n\n` : '';
    return {
      subject: 'Your Monos Cloud invitation',
      text: `You have been invited to Monos Cloud.\n\n${linkLine}One-time invite code (valid for 7 days):\n${code}\n`,
    };
  }
  if (purpose === 'verification') {
    const linkLine = link ? `Open this link to verify your email:\n${link}\n\n` : '';
    return {
      subject: 'Verify your Monos Cloud email',
      text: `${linkLine}One-time verification code (valid for 15 minutes):\n${code}\n`,
    };
  }
  const linkLine = link ? `Open this link to reset your password:\n${link}\n\n` : '';
  return {
    subject: 'Reset your Monos Cloud password',
    text: `${linkLine}One-time recovery code (valid for 15 minutes):\n${code}\n`,
  };
}

function formatMimeMessage({ from, to, subject, text }) {
  const safeFrom = String(from).replace(/[\r\n]/g, '');
  const safeTo = String(to).replace(/[\r\n]/g, '');
  const safeSubject = String(subject).replace(/[\r\n]/g, '');
  const body = String(text).replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
  return [
    `From: ${safeFrom}`,
    `To: ${safeTo}`,
    `Subject: ${safeSubject}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    body,
    '',
  ].join('\r\n');
}

function createSmtpSession(initialSocket, timeoutMs) {
  let socket = initialSocket;
  let buffer = '';
  let waiter = null;
  let closedError = null;

  function onData(chunk) {
    buffer += chunk.toString('utf8');
    if (waiter) tryResolve();
  }

  function onError(err) {
    closedError = err || new Error('smtp_error');
    if (waiter) {
      const { reject, timer } = waiter;
      waiter = null;
      clearTimeout(timer);
      reject(closedError);
    }
  }

  function onClose() {
    onError(new Error('smtp_closed'));
  }

  function attach(sock) {
    socket = sock;
    socket.on('data', onData);
    socket.on('error', onError);
    socket.on('close', onClose);
  }

  function detach(sock) {
    sock.off('data', onData);
    sock.off('error', onError);
    sock.off('close', onClose);
  }

  function tryResolve() {
    const lines = buffer.split(/\r?\n/);
    // Keep trailing incomplete fragment
    const trailing = lines.pop();
    const collected = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line) continue;
      collected.push(line);
      if (/^\d{3} /.test(line)) {
        const rest = lines.slice(i + 1).concat([trailing]).join('\r\n');
        buffer = rest;
        const { resolve, timer } = waiter;
        waiter = null;
        clearTimeout(timer);
        resolve({ code: Number(line.slice(0, 3)), lines: collected });
        return;
      }
    }
  }

  function readResponse() {
    if (closedError) return Promise.reject(closedError);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (waiter) {
          waiter = null;
          reject(new Error('smtp_timeout'));
        }
      }, timeoutMs);
      waiter = { resolve, reject, timer };
      tryResolve();
    });
  }

  async function command(line, expectedCodes) {
    if (line !== null) {
      socket.write(`${line}\r\n`);
    }
    const resp = await readResponse();
    if (!expectedCodes.includes(resp.code)) {
      throw new Error(`smtp_unexpected_${resp.code}`);
    }
    return resp;
  }

  function upgradeTls(host) {
    return new Promise((resolve, reject) => {
      const prev = socket;
      detach(prev);
      const secureSock = tls.connect({ socket: prev, servername: host });
      const onSecure = () => {
        secureSock.off('error', onErr);
        attach(secureSock);
        resolve();
      };
      const onErr = (err) => {
        secureSock.off('secureConnect', onSecure);
        reject(err);
      };
      secureSock.once('secureConnect', onSecure);
      secureSock.once('error', onErr);
    });
  }

  function close() {
    try {
      socket.end();
      socket.destroy();
    } catch {
      // ignore close errors
    }
  }

  attach(initialSocket);
  return { command, upgradeTls, close };
}

function connectSocket({ host, port, secure, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const sock = secure
      ? tls.connect({ host, port, servername: host })
      : net.connect({ host, port });
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error('smtp_connect_timeout'));
    }, timeoutMs);
    const eventName = secure ? 'secureConnect' : 'connect';
    const onOk = () => {
      clearTimeout(timer);
      sock.off('error', onErr);
      resolve(sock);
    };
    const onErr = (err) => {
      clearTimeout(timer);
      sock.off(eventName, onOk);
      reject(err);
    };
    sock.once(eventName, onOk);
    sock.once('error', onErr);
  });
}

export function createSmtpMailer({
  host,
  port = 587,
  secure = false,
  user = '',
  pass = '',
  from,
  publicOrigin = '',
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const cleanFrom = String(from || '').trim();
  const cleanHost = String(host || '').trim();

  async function send(purpose, { email, code }) {
    let session = null;
    try {
      const sock = await connectSocket({ host: cleanHost, port, secure, timeoutMs });
      session = createSmtpSession(sock, timeoutMs);
      await session.command(null, [220]);
      let ehlo = await session.command('EHLO monos-cloud', [250]);
      const supportsStartTls = !secure && ehlo.lines.some((line) => /STARTTLS/i.test(line));
      if (supportsStartTls) {
        await session.command('STARTTLS', [220]);
        await session.upgradeTls(cleanHost);
        ehlo = await session.command('EHLO monos-cloud', [250]);
      }
      if (user) {
        const token = Buffer.from(`\0${user}\0${pass}`, 'utf8').toString('base64');
        await session.command(`AUTH PLAIN ${token}`, [235]);
      }
      const envelopeFrom = cleanFrom.replace(/.*<([^>]+)>.*/, '$1').trim() || cleanFrom;
      await session.command(`MAIL FROM:<${envelopeFrom}>`, [250]);
      await session.command(`RCPT TO:<${email}>`, [250, 251]);
      await session.command('DATA', [354]);
      const content = messageFor(purpose, { code, publicOrigin });
      const raw = formatMimeMessage({ from: cleanFrom, to: email, ...content });
      await session.command(`${raw}.`, [250]);
      try {
        await session.command('QUIT', [221]);
      } catch {
        // already accepted
      }
    } catch {
      throw mailFailure();
    } finally {
      session?.close();
    }
  }

  return {
    isMemoryAdapter: false,
    sendInvite: (input) => send('invite', input),
    sendVerification: (input) => send('verification', input),
    sendRecovery: (input) => send('recovery', input),
  };
}

export function createWebhookMailer({ url, token = '', from = '', publicOrigin = '', timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  async function send(purpose, { email, code }) {
    try {
      const headers = { 'content-type': 'application/json' };
      if (token) headers.authorization = `Bearer ${token}`;
      const link = buildActionLink(purpose, code, publicOrigin);
      const payload = link ? { purpose, email, code, from, link } : { purpose, email, code, from };
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw mailFailure();
    } catch (err) {
      if (err instanceof CloudError) throw err;
      throw mailFailure();
    }
  }

  return {
    isMemoryAdapter: false,
    sendInvite: (input) => send('invite', input),
    sendVerification: (input) => send('verification', input),
    sendRecovery: (input) => send('recovery', input),
  };
}

export function createProductionMailer(mailConfig) {
  if (!mailConfig || typeof mailConfig !== 'object') {
    throw new CloudError(500, 'invalid_mail_config', 'Production mail configuration is missing');
  }
  if (mailConfig.transport === 'webhook') {
    return createWebhookMailer(mailConfig);
  }
  if (mailConfig.transport === 'smtp') {
    return createSmtpMailer(mailConfig);
  }
  throw new CloudError(500, 'invalid_mail_config', 'Unsupported production mail transport');
}
