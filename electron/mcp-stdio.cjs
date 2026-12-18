const fs = require('node:fs');
const path = require('node:path');
const { forwardMcpMessage, rpcError, validMcpEndpoint } = require('./mcp-bridge.cjs');

const MAX_MESSAGE_BYTES = 20 * 1024 * 1024;

function endpointPath() {
  // Electron resolves userData before ready; this is the same profile the desktop backend uses.
  const { app } = require('electron');
  return path.join(app.getPath('userData'), 'MonosData', '.data', 'mcp-endpoint.json');
}

function readEndpoint() {
  const endpoint = JSON.parse(fs.readFileSync(endpointPath(), 'utf-8'));
  if (endpoint.schema !== 1 || !validMcpEndpoint(endpoint.url)
    || typeof endpoint.token !== 'string' || !endpoint.token.startsWith('mcp_')) {
    throw new Error('Invalid MCP discovery file');
  }
  return endpoint;
}

/** The stdio process is a client of the running desktop app. It never opens a window or a second backend. */
async function runMcpStdio() {
  let endpoint;
  try {
    endpoint = readEndpoint();
  } catch {
    process.stderr.write('Monos MCP is not ready. Open Monos, enable MCP in Settings, and keep Monos running while the client is connected.\n');
    process.exit(1);
  }

  try {
    const healthUrl = new URL('/health', endpoint.url);
    const health = await fetch(healthUrl, { signal: AbortSignal.timeout(3000) });
    if (!health.ok) throw new Error(`HTTP ${health.status} from ${healthUrl.origin}`);
  } catch (error) {
    const reason = error?.cause?.code || error?.message || 'no answer';
    process.stderr.write(`The Monos instance that served MCP is no longer running (${reason}). Open Monos and try again.\n`);
    process.exit(1);
  }

  let buffer = '';
  let closing = false;
  const pending = new Set();

  const write = (message) => {
    // A false return means backpressure, not a closed pipe. Node buffers the remainder; the stdout error
    // handler below deals with a client that really disconnected.
    process.stdout.write(`${JSON.stringify(message)}\n`);
  };

  const finishIfClosed = () => {
    if (closing && pending.size === 0) process.exit(0);
  };

  // The endpoint is re-read for every message: rotating the token rewrites the discovery file, and a
  // bridge that cached the first read would keep sending the revoked token until the client restarts it.
  // A changed instance id means the app restarted — the client must reconnect to the new instance.
  let readFailures = 0;
  const freshEndpoint = () => {
    try {
      const next = readEndpoint();
      if (next.instanceId !== endpoint.instanceId) {
        const error = new Error('Monos restarted; reconnect the MCP client');
        error.instanceChanged = true;
        throw error;
      }
      endpoint = next;
      readFailures = 0;
    } catch (error) {
      if (error.instanceChanged) throw error;
      readFailures += 1;
      // A momentarily unreadable discovery file keeps the last known endpoint — but only briefly.
      // The file is deleted when MCP is turned off or the app stops: forwarding into the dead endpoint
      // with a revoked token until process exit is a half-alive bridge, so a missing file ends it at
      // once and any other unreadable stretch ends it after a few messages.
      if (error.code === 'ENOENT' || readFailures >= 3) {
        const gone = new Error('Monos MCP is no longer available; reconnect the MCP client');
        gone.instanceChanged = true;
        throw gone;
      }
    }
    return endpoint;
  };

  const receive = async (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    const task = (async () => {
      try {
        for (const answer of await forwardMcpMessage(freshEndpoint(), message)) write(answer);
      } catch (error) {
        process.stderr.write(`${error.message}\n`);
        if (error.instanceChanged) process.exit(1);
        if (message && message.id !== undefined) write(rpcError(message, error.status === 401 ? -32001 : -32603, error.message));
      }
    })();
    pending.add(task);
    try { await task; } finally {
      pending.delete(task);
      finishIfClosed();
    }
  };

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    if (Buffer.byteLength(buffer, 'utf8') > MAX_MESSAGE_BYTES) {
      process.stderr.write('MCP stdio message is too large\n');
      process.exit(1);
    }
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).replace(/\r$/, '');
      buffer = buffer.slice(newline + 1);
      void receive(line);
    }
  });
  process.stdin.on('end', () => {
    closing = true;
    finishIfClosed();
  });
  process.stdin.on('error', (error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
  process.stdout.on('error', () => process.exit(0));
}

module.exports = { runMcpStdio };
