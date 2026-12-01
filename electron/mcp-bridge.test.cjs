const test = require('node:test');
const assert = require('node:assert/strict');
const { validMcpEndpoint, parseSseMessages, forwardMcpMessage, rpcError } = require('./mcp-bridge.cjs');

test('MCP discovery accepts only an uncredentialed loopback /mcp URL', () => {
  assert.equal(validMcpEndpoint('http://127.0.0.1:1234/mcp'), true);
  assert.equal(validMcpEndpoint('http://localhost:1234/mcp'), true);
  assert.equal(validMcpEndpoint('http://[::1]:1234/mcp'), true);
  for (const url of [
    'http://192.168.1.2:1234/mcp',
    'https://127.0.0.1:1234/mcp',
    'http://127.0.0.1:1234/other',
    'http://127.0.0.1:1234/mcp?token=secret',
    'http://user:pass@127.0.0.1:1234/mcp',
    'not a url',
  ]) assert.equal(validMcpEndpoint(url), false, url);
});

test('the stdio bridge reads JSON and SSE answers without leaking framing to the client', () => {
  assert.deepEqual(parseSseMessages(': keepalive\n\nevent: message\ndata: {"jsonrpc":"2.0","id":1,"result":{}}\n\n'), [
    { jsonrpc: '2.0', id: 1, result: {} },
  ]);
  assert.deepEqual(parseSseMessages('data: [DONE]\n\n'), []);
});

test('the bridge sends the MCP bearer token and accepts the parsed body', async () => {
  const message = { jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} };
  let seen;
  const answers = await forwardMcpMessage({ url: 'http://127.0.0.1:1234/mcp', token: 'mcp_test' }, message, {
    fetchImpl: async (url, init) => {
      seen = { url, init };
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 7, result: { tools: [] } }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    },
  });
  assert.equal(seen.url, 'http://127.0.0.1:1234/mcp');
  assert.equal(seen.init.headers.authorization, 'Bearer mcp_test');
  assert.deepEqual(JSON.parse(seen.init.body), message);
  assert.deepEqual(answers, [{ jsonrpc: '2.0', id: 7, result: { tools: [] } }]);
});

test('a refused HTTP answer keeps its id and becomes a stdio JSON-RPC error', async () => {
  const message = { jsonrpc: '2.0', id: 'abc', method: 'tools/call' };
  await assert.rejects(forwardMcpMessage({ url: 'http://127.0.0.1:1/mcp', token: 'mcp_test' }, message, {
    fetchImpl: async () => new Response(JSON.stringify({ detail: 'MCP is disabled', code: 'mcp_disabled' }), {
      status: 404, headers: { 'content-type': 'application/json' },
    }),
  }), /MCP is disabled/);
  assert.deepEqual(rpcError(message, -32603, 'MCP is disabled'), {
    jsonrpc: '2.0', id: 'abc', error: { code: -32603, message: 'MCP is disabled' },
  });
});
