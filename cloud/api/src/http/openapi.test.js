import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOpenApiDocument } from './openapi.js';

test('buildOpenApiDocument returns a valid OpenAPI 3.1.0 spec covering core Cloud, MCP, and OAuth routes', () => {
  const doc = buildOpenApiDocument({ origin: 'https://monos.example.test/', version: '1.30.0' });
  assert.equal(doc.openapi, '3.1.0');
  assert.equal(doc.info.version, '1.30.0');
  assert.equal(doc.servers[0].url, 'https://monos.example.test');
  assert.ok(doc.components.securitySchemes.sessionCookie);
  assert.ok(doc.components.securitySchemes.bearerToken);
  assert.ok(doc.components.securitySchemes.mcpOAuth2);
  assert.ok(doc.components.parameters.IdempotencyKey);
  assert.ok(doc.components.schemas.CloudError);

  for (const requiredPath of [
    '/api/cloud/health',
    '/api/cloud/ready',
    '/api/cloud/metrics',
    '/api/cloud/openapi.json',
    '/api/cloud/notes',
    '/api/cloud/mcp',
    '/api/cloud/mcp/oauth/grants',
    '/.well-known/oauth-protected-resource/mcp',
    '/.well-known/oauth-authorization-server',
    '/oauth/register',
    '/oauth/authorize',
    '/oauth/token',
    '/oauth/revoke',
    '/mcp',
  ]) {
    assert.ok(doc.paths[requiredPath], `expected OpenAPI path ${requiredPath}`);
  }
});
