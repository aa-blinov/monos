import fs from 'node:fs';

const packageInfo = JSON.parse(fs.readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8'));

export function buildOpenApiDocument({
  origin = 'https://monos.blinov.monster',
  version = packageInfo.version || '1.0.0',
} = {}) {
  const cleanOrigin = String(origin || 'https://monos.blinov.monster').replace(/\/+$/, '');
  const errRef = { $ref: '#/components/schemas/CloudError' };
  const errResp = (description) => ({
    description,
    content: { 'application/json': { schema: errRef } },
  });

  return {
    openapi: '3.1.0',
    info: {
      title: 'Monos Cloud API',
      version,
      description: 'Stateless REST, SSE, WebSocket (Yjs), OAuth 2.1, and MCP HTTP API for Monos Cloud.',
    },
    servers: [{ url: cleanOrigin, description: 'Monos Cloud Server' }],
    tags: [
      { name: 'System', description: 'Health, readiness, metrics, and API discovery' },
      { name: 'Auth', description: 'Invite-only identity, email verification, sessions, and owner admin' },
      { name: 'Vault', description: 'Notes, folders, search, attachments, and backup/transfer' },
      { name: 'MCP', description: 'Model Context Protocol endpoint, scoped PATs, OAuth grants, and audit log' },
      { name: 'OAuth 2.1', description: 'RFC 9728 / RFC 8414 / RFC 7591 / PKCE S256 authorization server' },
    ],
    components: {
      securitySchemes: {
        sessionCookie: {
          type: 'apiKey',
          in: 'cookie',
          name: 'monos_cloud_session',
          description: 'HttpOnly SameSite=Lax host-only session cookie. Mutations require an allowed Origin header.',
        },
        bearerToken: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'PAT (mcp_*) or OAuth 2.1 access token (mco_at_*)',
          description: 'Scoped Personal Access Token or OAuth 2.1 access token.',
        },
        mcpOAuth2: {
          type: 'oauth2',
          flows: {
            authorizationCode: {
              authorizationUrl: `${cleanOrigin}/oauth/authorize`,
              tokenUrl: `${cleanOrigin}/oauth/token`,
              scopes: {
                'mcp:read': 'Read and search notes, folders, tasks, tags, graph, and attachments',
                'mcp:write': 'Create and modify notes, folders, tasks, tags, comments, shares, and attachments',
                'mcp:admin': 'Permanent deletion and vault-level administrative actions',
              },
            },
          },
        },
      },
      parameters: {
        IdempotencyKey: {
          name: 'Idempotency-Key',
          in: 'header',
          required: false,
          description: 'Optional 8-128 character URL-safe key preventing duplicate writes across retries.',
          schema: { type: 'string', pattern: '^[A-Za-z0-9._-]{8,128}$' },
        },
        XRequestId: {
          name: 'X-Request-Id',
          in: 'header',
          required: false,
          description: 'Optional 1-64 character correlation ID echoed on the response and logs.',
          schema: { type: 'string', pattern: '^[A-Za-z0-9._-]{1,64}$' },
        },
      },
      schemas: {
        CloudError: {
          type: 'object',
          required: ['detail', 'code'],
          properties: {
            detail: { type: 'string' },
            code: { type: 'string' },
          },
        },
        HealthStatus: {
          type: 'object',
          required: ['status'],
          properties: {
            status: { type: 'string', enum: ['ok'] },
          },
        },
        ReadyStatus: {
          type: 'object',
          required: ['status'],
          properties: {
            status: { type: 'string', enum: ['ready', 'not_ready'] },
            instanceId: { type: 'string' },
          },
        },
        MetricsSnapshot: {
          type: 'object',
          required: ['instanceId', 'timestamp', 'uptimeSeconds', 'memory', 'http', 'mcp'],
          properties: {
            instanceId: { type: 'string' },
            timestamp: { type: 'integer' },
            uptimeSeconds: { type: 'integer' },
            memory: {
              type: 'object',
              properties: {
                rssBytes: { type: 'integer' },
                heapUsedBytes: { type: 'integer' },
              },
            },
            http: { type: 'object' },
            mcp: { type: 'object' },
          },
        },
        NoteSummary: {
          type: 'object',
          required: ['id', 'path', 'name', 'version', 'updatedAt'],
          properties: {
            id: { type: 'string', format: 'uuid' },
            path: { type: 'string' },
            name: { type: 'string' },
            version: { type: 'string', format: 'uuid' },
            tags: { type: 'array', items: { type: 'string' } },
            category: { type: 'string' },
            pinned: { type: 'boolean' },
            favorite: { type: 'boolean' },
            locked: { type: 'boolean' },
            createdAt: { type: 'integer' },
            updatedAt: { type: 'integer' },
          },
        },
        NoteDetail: {
          allOf: [
            { $ref: '#/components/schemas/NoteSummary' },
            {
              type: 'object',
              properties: {
                content: { type: 'string' },
                properties: { type: 'array', items: { type: 'object' } },
              },
            },
          ],
        },
        CreateNoteRequest: {
          oneOf: [
            {
              type: 'object',
              required: ['path', 'content'],
              additionalProperties: false,
              properties: {
                path: { type: 'string' },
                content: { type: 'string' },
              },
            },
            {
              type: 'object',
              required: ['title'],
              additionalProperties: false,
              properties: {
                title: { type: 'string' },
                category: { type: 'string' },
                tags: { type: 'array', items: { type: 'string' } },
                content: { type: 'string' },
                openIfExists: { type: 'boolean' },
              },
            },
          ],
        },
        UpdateNoteRequest: {
          type: 'object',
          required: ['content', 'baseVersion'],
          additionalProperties: false,
          properties: {
            content: { type: 'string' },
            baseVersion: { type: 'string', format: 'uuid' },
          },
        },
        McpConfig: {
          type: 'object',
          required: ['enabled', 'hasToken', 'tokenPrefix', 'url', 'updatedAt'],
          properties: {
            enabled: { type: 'boolean' },
            hasToken: { type: 'boolean' },
            tokenPrefix: { type: ['string', 'null'] },
            url: { type: 'string', format: 'uri' },
            updatedAt: { type: ['integer', 'null'] },
          },
        },
        OAuthGrant: {
          type: 'object',
          required: ['grantId', 'clientId', 'clientName', 'scope', 'createdAt', 'expiresAt'],
          properties: {
            grantId: { type: 'string' },
            clientId: { type: 'string' },
            clientName: { type: 'string' },
            scope: { type: 'string' },
            createdAt: { type: 'integer' },
            lastUsedAt: { type: ['integer', 'null'] },
            expiresAt: { type: 'integer' },
          },
        },
        OAuthClientRegistration: {
          type: 'object',
          required: ['redirect_uris'],
          properties: {
            client_name: { type: 'string' },
            redirect_uris: { type: 'array', items: { type: 'string', format: 'uri' } },
            grant_types: { type: 'array', items: { type: 'string' } },
            response_types: { type: 'array', items: { type: 'string' } },
            token_endpoint_auth_method: { type: 'string', enum: ['none', 'client_secret_post', 'client_secret_basic'] },
            scope: { type: 'string' },
          },
        },
      },
    },
    paths: {
      '/api/cloud/health': {
        get: {
          tags: ['System'],
          summary: 'Liveness probe',
          parameters: [{ $ref: '#/components/parameters/XRequestId' }],
          responses: {
            200: { description: 'Service is alive', content: { 'application/json': { schema: { $ref: '#/components/schemas/HealthStatus' } } } },
          },
        },
      },
      '/api/cloud/ready': {
        get: {
          tags: ['System'],
          summary: 'Readiness probe checking PostgreSQL, Redis, and S3',
          responses: {
            200: { description: 'Ready', content: { 'application/json': { schema: { $ref: '#/components/schemas/ReadyStatus' } } } },
            503: { description: 'Not ready', content: { 'application/json': { schema: { $ref: '#/components/schemas/ReadyStatus' } } } },
          },
        },
      },
      '/api/cloud/metrics': {
        get: {
          tags: ['System'],
          summary: 'Owner-only runtime metrics (JSON or Prometheus text)',
          security: [{ sessionCookie: [] }],
          parameters: [
            { name: 'format', in: 'query', schema: { type: 'string', enum: ['json', 'prometheus'] } },
          ],
          responses: {
            200: {
              description: 'Metrics snapshot or Prometheus 0.0.4 exposition text',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/MetricsSnapshot' } },
                'text/plain': { schema: { type: 'string' } },
              },
            },
            401: errResp('Authentication required'),
            403: errResp('Owner role required'),
          },
        },
      },
      '/api/cloud/openapi.json': {
        get: {
          tags: ['System'],
          summary: 'OpenAPI 3.1 specification document',
          responses: {
            200: { description: 'OpenAPI 3.1 JSON document' },
          },
        },
      },
      '/api/cloud/auth/login': {
        post: {
          tags: ['Auth'],
          summary: 'Create an authenticated session cookie',
          responses: { 200: { description: 'Session established' }, 401: errResp('Invalid credentials'), 429: errResp('Rate limit exceeded') },
        },
      },
      '/api/cloud/auth/logout': {
        post: {
          tags: ['Auth'],
          summary: 'Revoke the current session',
          security: [{ sessionCookie: [] }],
          responses: { 204: { description: 'Logged out' } },
        },
      },
      '/api/cloud/auth/me': {
        get: {
          tags: ['Auth'],
          summary: 'Return current authenticated user',
          security: [{ sessionCookie: [] }],
          responses: { 200: { description: 'Current user' }, 401: errResp('Authentication required') },
        },
      },
      '/api/cloud/auth/bootstrap': {
        post: {
          tags: ['Auth'],
          summary: 'Bootstrap the single owner account',
          responses: { 201: { description: 'Owner created' }, 403: errResp('Invalid bootstrap token'), 409: errResp('Owner already exists') },
        },
      },
      '/api/cloud/auth/invitations': {
        post: {
          tags: ['Auth'],
          summary: 'Issue an invite (owner only)',
          security: [{ sessionCookie: [] }],
          responses: { 201: { description: 'Invitation issued' }, 403: errResp('Owner role required') },
        },
      },
      '/api/cloud/bootstrap': {
        get: {
          tags: ['Vault'],
          summary: 'Fetch consolidated shell bootstrap payload in a single roundtrip',
          security: [{ sessionCookie: [] }],
          responses: {
            200: { description: 'Vault capabilities, preferences, templates, saved searches, tags, tree, directories, unread count, and shares' },
            401: errResp('Authentication required'),
            403: errResp('Email not verified'),
          },
        },
      },
      '/api/cloud/vault': {
        get: {
          tags: ['Vault'],
          summary: 'Return vault ID and capability flags',
          security: [{ sessionCookie: [] }],
          responses: { 200: { description: 'Vault metadata' }, 401: errResp('Authentication required') },
        },
      },
      '/api/cloud/notes': {
        get: {
          tags: ['Vault'],
          summary: 'List notes with pagination and sorting',
          security: [{ sessionCookie: [] }],
          parameters: [
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 36 } },
            { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
            { name: 'sort', in: 'query', schema: { type: 'string', enum: ['recent', 'modified', 'opened', 'title', 'name', 'created'] } },
            { name: 'tag', in: 'query', schema: { type: 'string' } },
            { name: 'favorite', in: 'query', schema: { type: 'string', enum: ['0', '1', 'true', 'false'] } },
          ],
          responses: { 200: { description: 'Paginated notes list' }, 400: errResp('Invalid query'), 401: errResp('Authentication required') },
        },
        post: {
          tags: ['Vault'],
          summary: 'Create a note (supports Idempotency-Key)',
          security: [{ sessionCookie: [] }],
          parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/CreateNoteRequest' } } } },
          responses: {
            200: { description: 'Existing note returned (openIfExists)' },
            201: { description: 'Note created', content: { 'application/json': { schema: { type: 'object', properties: { note: { $ref: '#/components/schemas/NoteDetail' } } } } } },
            409: errResp('Note exists or idempotency conflict'),
          },
        },
      },
      '/api/cloud/notes/{id}': {
        get: {
          tags: ['Vault'],
          summary: 'Read a note by UUID',
          security: [{ sessionCookie: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: { 200: { description: 'Note detail' }, 404: errResp('Not found') },
        },
        put: {
          tags: ['Vault'],
          summary: 'Update a note using optimistic CAS (baseVersion)',
          security: [{ sessionCookie: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/UpdateNoteRequest' } } } },
          responses: { 200: { description: 'Updated note' }, 409: errResp('Version conflict (note_changed)') },
        },
      },
      '/api/cloud/search': {
        post: {
          tags: ['Vault'],
          summary: 'Search notes and OCR attachment text',
          security: [{ sessionCookie: [] }],
          responses: { 200: { description: 'Search results' } },
        },
      },
      '/api/cloud/tree': {
        get: {
          tags: ['Vault'],
          summary: 'Return hierarchical vault tree',
          security: [{ sessionCookie: [] }],
          responses: { 200: { description: 'Tree snapshot' } },
        },
      },
      '/api/cloud/attachments': {
        post: {
          tags: ['Vault'],
          summary: 'Upload attachment (streaming multipart/binary)',
          security: [{ sessionCookie: [] }],
          responses: { 201: { description: 'Attachment saved' }, 413: errResp('Payload too large') },
        },
      },
      '/api/cloud/backup/export': {
        get: {
          tags: ['Vault'],
          summary: 'Export vault or folder as ZIP archive',
          security: [{ sessionCookie: [] }],
          responses: { 200: { description: 'ZIP stream' } },
        },
      },
      '/api/cloud/clip': {
        post: {
          tags: ['Vault'],
          summary: 'Clip web page into a Markdown note (supports Idempotency-Key and mcp:write PAT)',
          security: [{ sessionCookie: [] }, { bearerToken: [] }],
          parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
          responses: { 201: { description: 'Clip saved' }, 403: errResp('Insufficient scope or invalid origin'), 429: errResp('Rate limit exceeded') },
        },
      },
      '/api/cloud/mcp': {
        get: {
          tags: ['MCP'],
          summary: 'Read legacy default MCP token status and endpoint URL',
          security: [{ sessionCookie: [] }],
          responses: { 200: { description: 'MCP config', content: { 'application/json': { schema: { $ref: '#/components/schemas/McpConfig' } } } } },
        },
        put: {
          tags: ['MCP'],
          summary: 'Enable or disable the legacy default MCP token',
          security: [{ sessionCookie: [] }],
          responses: { 200: { description: 'Updated MCP config' } },
        },
      },
      '/api/cloud/mcp/tokens': {
        get: {
          tags: ['MCP'],
          summary: 'List named scoped Personal Access Tokens',
          security: [{ sessionCookie: [] }],
          responses: { 200: { description: 'Token list' } },
        },
        post: {
          tags: ['MCP'],
          summary: 'Create a named scoped Personal Access Token (mcp_*)',
          security: [{ sessionCookie: [] }],
          responses: { 201: { description: 'Token created (raw secret shown once)' } },
        },
      },
      '/api/cloud/mcp/oauth/grants': {
        get: {
          tags: ['MCP'],
          summary: 'List active OAuth 2.1 client grants',
          security: [{ sessionCookie: [] }],
          responses: {
            200: {
              description: 'Active OAuth grants',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { grants: { type: 'array', items: { $ref: '#/components/schemas/OAuthGrant' } } } },
                },
              },
            },
          },
        },
      },
      '/api/cloud/mcp/oauth/grants/{grantId}': {
        delete: {
          tags: ['MCP'],
          summary: 'Revoke an OAuth 2.1 client grant family',
          security: [{ sessionCookie: [] }],
          parameters: [{ name: 'grantId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { 200: { description: 'Grant revoked' }, 404: errResp('Grant not found') },
        },
      },
      '/api/cloud/mcp/audit': {
        get: {
          tags: ['MCP'],
          summary: 'Read recent MCP audit entries',
          security: [{ sessionCookie: [] }],
          responses: { 200: { description: 'Audit entries' } },
        },
      },
      '/.well-known/oauth-protected-resource/mcp': {
        get: {
          tags: ['OAuth 2.1'],
          summary: 'RFC 9728 Protected Resource Metadata for /mcp',
          responses: { 200: { description: 'Protected resource metadata JSON' } },
        },
      },
      '/.well-known/oauth-authorization-server': {
        get: {
          tags: ['OAuth 2.1'],
          summary: 'RFC 8414 Authorization Server Metadata',
          responses: { 200: { description: 'Authorization server metadata JSON' } },
        },
      },
      '/oauth/register': {
        post: {
          tags: ['OAuth 2.1'],
          summary: 'RFC 7591 Dynamic Client Registration',
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/OAuthClientRegistration' } } } },
          responses: { 201: { description: 'Client registered' }, 400: errResp('Invalid client metadata'), 429: errResp('Rate limit exceeded') },
        },
      },
      '/oauth/authorize': {
        get: {
          tags: ['OAuth 2.1'],
          summary: 'Interactive login and consent screen (PKCE S256 required)',
          responses: { 200: { description: 'HTML authorization page' }, 400: errResp('Invalid request') },
        },
        post: {
          tags: ['OAuth 2.1'],
          summary: 'Submit login, approve, deny, or switch account action',
          responses: { 302: { description: 'Redirect to client redirect_uri with code or error' }, 401: errResp('Invalid credentials or CSRF mismatch') },
        },
      },
      '/oauth/token': {
        post: {
          tags: ['OAuth 2.1'],
          summary: 'Exchange authorization code or rotate refresh token (supports downscoping)',
          responses: { 200: { description: 'Access and refresh tokens' }, 400: errResp('invalid_grant or invalid_scope'), 401: errResp('invalid_client'), 429: errResp('Rate limit exceeded') },
        },
      },
      '/oauth/revoke': {
        post: {
          tags: ['OAuth 2.1'],
          summary: 'RFC 7009 token and grant-family revocation',
          responses: { 200: { description: 'Revoked (idempotent)' }, 429: errResp('Rate limit exceeded') },
        },
      },
      '/mcp': {
        post: {
          tags: ['MCP'],
          summary: 'Stateless Streamable HTTP MCP JSON-RPC 2.0 endpoint (48 tools, 7 resources, 4 prompts)',
          security: [{ bearerToken: [] }, { mcpOAuth2: ['mcp:read', 'mcp:write', 'mcp:admin'] }],
          responses: {
            200: { description: 'JSON-RPC or SSE MCP response' },
            401: errResp('Missing or invalid Bearer token (includes WWW-Authenticate resource_metadata)'),
            403: errResp('Browser Origin rejected'),
            429: errResp('Rate limit exceeded'),
          },
        },
      },
    },
  };
}
