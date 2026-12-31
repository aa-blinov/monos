import { createApp } from '../src/app.js';

// Boots the real composition root on a loopback ephemeral port so tests speak
// HTTP against the same app production runs. It applies the same lifecycle
// discipline as src/server.js (M-3/M-4): the startup-only error listener is
// removed once listening, a persistent post-listen error handler observes every
// later error through an injectable observer or a fixed leak-free diagnostic,
// and stop() is idempotent, retryable after a failed close, and safe on an
// already-closed server while always releasing the listener and keep-alive
// sockets.
export async function bootTestServer({
  repo,
  mailer,
  rateLimitStore,
  vaultRepo,
  noteObjects,
  config,
  clock = () => Date.now(),
  staticDir,
  onServerError,
} = {}) {
  const app = createApp({ repo, mailer, rateLimitStore, vaultRepo, noteObjects, config, clock, staticDir });

  const handleServerError = (err) => {
    if (typeof onServerError === 'function') {
      onServerError(err);
      return;
    }
    console.error('monos-cloud-api test server error [post_listen_error]');
  };

  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1');
    const onStartupError = (err) => reject(err);
    listener.once('error', onStartupError);
    listener.once('listening', () => {
      // Swap the startup-only listener for the persistent handler atomically at
      // listen time so no post-listen error falls into a listener-less gap.
      listener.removeListener('error', onStartupError);
      listener.on('error', handleServerError);
      resolve(listener);
    });
  });
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  let stopPromise = null;
  function stop() {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      try {
        await new Promise((resolve, reject) => {
          server.close((err) => {
            if (err && err.code !== 'ERR_SERVER_NOT_RUNNING') reject(err);
            else resolve();
          });
          server.closeAllConnections();
        });
        server.removeListener('error', handleServerError);
      } catch (err) {
        stopPromise = null;
        throw err;
      }
    })();
    return stopPromise;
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

  return { base, call, stop, server, app };
}
