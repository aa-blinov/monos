const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** A discovery file may name only this computer's HTTP endpoint, never a LAN address or a remote host. */
function validMcpEndpoint(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname) && url.pathname === '/mcp'
      && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

/** MCP clients speak newline-delimited JSON-RPC; Streamable HTTP may answer that exchange as SSE. */
function parseSseMessages(text) {
  const messages = [];
  for (const frame of String(text || '').replace(/\r\n/g, '\n').split('\n\n')) {
    const data = frame.split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data || data === '[DONE]') continue;
    try { messages.push(JSON.parse(data)); } catch { /* a comment or keepalive is not a protocol message */ }
  }
  return messages;
}

function rpcError(message, code = -32603, detail = 'Monos MCP request failed') {
  const error = { code, message: detail };
  return { jsonrpc: '2.0', ...(message && message.id !== undefined ? { id: message.id } : {}), error };
}

/**
 * Forward one stdio JSON-RPC message to the running app. Stateless MCP means no session header is needed,
 * which also makes token rotation safe between calls: each message is authorized on its own.
 */
async function forwardMcpMessage(endpoint, message, { fetchImpl = fetch } = {}) {
  if (!validMcpEndpoint(endpoint.url)) throw new Error('Invalid loopback MCP endpoint');
  const response = await fetchImpl(endpoint.url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${endpoint.token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(120_000),
  });
  const text = await response.text();
  if (!response.ok) {
    let detail = `Monos MCP answered ${response.status}`;
    try {
      const body = JSON.parse(text);
      if (typeof body.detail === 'string') detail = body.detail;
      else if (typeof body.error?.message === 'string') detail = body.error.message;
    } catch { /* an HTTP proxy's plain-text error is already safe to show as a status */ }
    const error = new Error(detail);
    error.status = response.status;
    throw error;
  }
  if (!text.trim()) return [];
  if ((response.headers.get('content-type') || '').includes('text/event-stream')) return parseSseMessages(text);
  try { return [JSON.parse(text)]; } catch { throw new Error('Monos MCP answered invalid JSON'); }
}

module.exports = { validMcpEndpoint, parseSseMessages, forwardMcpMessage, rpcError };
