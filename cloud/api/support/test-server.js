import { createApp } from '../src/app.js';

// Boots the real composition root on a loopback ephemeral port so tests speak
// HTTP against the same app production runs. stop() is idempotent and always
// releases the listener, even while fetch keep-alive sockets are still open.
export async function bootTestServer({ repo, mailer, rateLimitStore, config, clock = () => Date.now() }) {
  const app = createApp({ repo, mailer, rateLimitStore, config, clock });
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    listener.once('error', reject);
  });
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  let stopped = false;
  async function stop() {
    if (stopped) return;
    stopped = true;
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
      server.closeAllConnections();
    });
  }

  async function call(method, path, { body, headers } = {}) {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let parsed = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    return { status: response.status, headers: response.headers, body: parsed };
  }

  return { base, call, stop };
}
