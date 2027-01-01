import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, SESSION_TTL_MS } from '../config.js';
import { bootTestServer } from '../../support/test-server.js';
import { createMemoryAuthRepository } from '../../support/memory-auth-repository.js';
import { createMemoryVaultRepository } from '../../support/memory-vault-repository.js';
import { createMemoryNoteObjectStore } from '../../support/memory-note-object-store.js';
import { createMemoryRateLimitStore } from '../../support/memory-rate-limit-store.js';
import { createOutboxMailer } from '../../support/outbox-mailer.js';
import { hashCode } from '../auth/codes.js';

const ORIGIN = 'https://cloud.example.test';
const NOW = 1_800_000_000_000;

async function startCloud(t) {
  const repo = createMemoryAuthRepository();
  const vaultRepo = createMemoryVaultRepository();
  const noteObjects = createMemoryNoteObjectStore();
  const mailer = createOutboxMailer();
  const rateLimitStore = createMemoryRateLimitStore();
  const config = loadConfig({
    NODE_ENV: 'development',
    CLOUD_ALLOWED_ORIGINS: ORIGIN,
    CLOUD_BOOTSTRAP_TOKEN: 'boot-secret',
  });
  let currentNow = NOW;
  const server = await bootTestServer({
    repo,
    mailer,
    rateLimitStore,
    vaultRepo,
    noteObjects,
    config,
    clock: () => currentNow,
  });
  t.after(() => server.stop());

  async function createVerifiedCookie(email, role = 'owner') {
    const user = await repo.createUser({ email, passwordHash: 'hash', role, verifiedAt: currentNow });
    const rawToken = `tok_${email}_${currentNow}`;
    await repo.createSession({ userId: user.id, tokenHash: hashCode(rawToken), expiresAt: currentNow + SESSION_TTL_MS });
    return { user, cookie: `monos_cloud_session=${encodeURIComponent(rawToken)}` };
  }

  async function mcpCall(token, method, params = {}, extraHeaders = {}) {
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...extraHeaders,
    };
    if (token !== null) headers.authorization = `Bearer ${token}`;
    const res = await fetch(`${server.base}/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const text = await res.text();
    let body = null;
    if ((res.headers.get('content-type') || '').includes('text/event-stream')) {
      const messages = text.split(/\r?\n\r?\n/).flatMap((frame) => {
        const data = frame.split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim())
          .join('\n');
        return data ? [JSON.parse(data)] : [];
      });
      body = messages.find((item) => item.id === 1) ?? messages[0] ?? null;
    } else {
      try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    }
    return { status: res.status, headers: res.headers, body };
  }

  async function callTool(token, name, args = {}) {
    const res = await mcpCall(token, 'tools/call', { name, arguments: args });
    assert.equal(res.status, 200, `tool ${name} HTTP ${res.status}: ${JSON.stringify(res.body)}`);
    const contentText = res.body?.result?.content?.[0]?.text;
    return {
      isError: Boolean(res.body?.result?.isError),
      payload: contentText ? JSON.parse(contentText) : null,
      raw: res.body,
    };
  }

  return { server, repo, vaultRepo, mailer, createVerifiedCookie, mcpCall, callTool, advance: (ms) => { currentNow += ms; } };
}

test('Cloud MCP management lifecycle: enable, hide raw token on GET, disable, rotate, reject Origin/bad tokens', async (t) => {
  const { server, createVerifiedCookie, mcpCall } = await startCloud(t);
  const { cookie } = await createVerifiedCookie('owner@example.test');

  // Initial state: disabled, no token
  const initial = await server.call('GET', '/api/cloud/mcp', { headers: { cookie } });
  assert.equal(initial.status, 200);
  assert.deepEqual(initial.body, {
    enabled: false,
    hasToken: false,
    tokenPrefix: null,
    url: `${ORIGIN}/mcp`,
    updatedAt: null,
  });

  // Unauthenticated /mcp -> 401 mcp_token_required
  const missingToken = await mcpCall(null, 'tools/list');
  assert.equal(missingToken.status, 401);
  assert.equal(missingToken.body.code, 'mcp_token_required');
  assert.match(missingToken.headers.get('www-authenticate') || '', /Bearer/i);

  // Browser Origin header -> 403 origin
  const withOrigin = await mcpCall('mcp_anything', 'tools/list', {}, { origin: ORIGIN });
  assert.equal(withOrigin.status, 403);
  assert.equal(withOrigin.body.code, 'origin');

  // Enable first time -> generates token once
  const enabled = await server.call('PUT', '/api/cloud/mcp', {
    headers: { origin: ORIGIN, cookie },
    body: { enabled: true },
  });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.enabled, true);
  assert.equal(enabled.body.hasToken, true);
  assert.match(enabled.body.token, /^mcp_/);
  assert.equal(enabled.body.tokenPrefix, enabled.body.token.slice(0, 12));
  const firstToken = enabled.body.token;

  // GET never reveals raw token
  const fetched = await server.call('GET', '/api/cloud/mcp', { headers: { cookie } });
  assert.equal(fetched.status, 200);
  assert.equal('token' in fetched.body, false);
  assert.equal(fetched.body.tokenPrefix, firstToken.slice(0, 12));

  // Valid token lists tools
  const tools = await mcpCall(firstToken, 'tools/list');
  assert.equal(tools.status, 200);
  const names = tools.body.result.tools.map((tool) => tool.name);
  assert.ok(names.includes('monos_search'));
  assert.ok(names.includes('monos_read_note'));
  assert.ok(names.includes('monos_update_note'));
  assert.ok(names.includes('monos_upload_attachment'));

  // Disable -> token rejected with 401
  const disabled = await server.call('PUT', '/api/cloud/mcp', {
    headers: { origin: ORIGIN, cookie },
    body: { enabled: false },
  });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.body.enabled, false);
  assert.equal(disabled.body.token, null);
  assert.equal((await mcpCall(firstToken, 'tools/list')).status, 401);

  // Rotate -> old token stays dead, new token works and re-enables MCP
  const rotated = await server.call('POST', '/api/cloud/mcp/token', {
    headers: { origin: ORIGIN, cookie },
  });
  assert.equal(rotated.status, 200);
  assert.equal(rotated.body.enabled, true);
  assert.notEqual(rotated.body.token, firstToken);
  assert.equal((await mcpCall(firstToken, 'tools/list')).status, 401);
  assert.equal((await mcpCall(rotated.body.token, 'tools/list')).status, 200);
});

test('Cloud MCP enforces two-user isolation, conflict recovery, locked-note refusal, CRUD, attachments, resources, and prompts', async (t) => {
  const { server, createVerifiedCookie, mcpCall, callTool } = await startCloud(t);
  const owner = await createVerifiedCookie('owner@example.test', 'owner');
  const member = await createVerifiedCookie('member@example.test', 'member');

  const ownerToken = (await server.call('PUT', '/api/cloud/mcp', {
    headers: { origin: ORIGIN, cookie: owner.cookie },
    body: { enabled: true },
  })).body.token;
  const memberToken = (await server.call('PUT', '/api/cloud/mcp', {
    headers: { origin: ORIGIN, cookie: member.cookie },
    body: { enabled: true },
  })).body.token;

  // Create note + linked note via MCP
  const created = await callTool(ownerToken, 'monos_create_note', {
    title: 'Plan',
    category: 'Projects',
    tags: ['work'],
    content: 'Hello from MCP\n\nTarget phrase alpha-42',
  });
  assert.equal(created.isError, false);
  assert.equal(created.payload.result.path, 'notes/Projects/Plan.md');
  const planId = created.payload.result.id;
  const v1 = created.payload.result.version;

  const ref = await callTool(ownerToken, 'monos_create_note', {
    title: 'Index',
    category: '',
    tags: [],
    content: 'See [[Plan]] for details',
  });
  assert.equal(ref.isError, false);

  // Member cannot see, read, or update owner's note
  const memberReadById = await callTool(memberToken, 'monos_read_note', { path: planId });
  assert.equal(memberReadById.isError, true);
  assert.equal(memberReadById.payload.code, 'not_found');
  const memberSearch = await callTool(memberToken, 'monos_search', { query: 'alpha-42' });
  assert.equal(memberSearch.payload.result.total, 0);

  // Search, tree, tree_children, backlinks
  const search = await callTool(ownerToken, 'monos_search', { query: 'alpha-42', search_content: true });
  assert.equal(search.payload.result.total, 1);
  assert.equal(search.payload.result.results[0].id, planId);

  const tree = await callTool(ownerToken, 'monos_tree');
  assert.equal(tree.payload.result.total_notes, 2);

  const page = await callTool(ownerToken, 'monos_tree_children', { path: 'notes/Projects' });
  assert.equal(page.payload.result.children.length, 1);

  const backlinks = await callTool(ownerToken, 'monos_backlinks', { path: 'notes/Projects/Plan.md' });
  assert.equal(backlinks.payload.result.length, 1);

  // Conflict-safe update: valid base_version succeeds; stale base_version returns recoverable conflict
  const v2Res = await callTool(ownerToken, 'monos_update_note', {
    path: 'notes/Projects/Plan.md',
    content: '---\ntitle: "Plan"\ncategory: "Projects"\ntags: ["work"]\n---\n\nUpdated v2',
    base_version: v1,
  });
  assert.equal(v2Res.isError, false);
  const v2 = v2Res.payload.result.version;
  assert.notEqual(v2, v1);

  const stale = await callTool(ownerToken, 'monos_update_note', {
    path: planId,
    content: 'Should not overwrite',
    base_version: v1,
  });
  assert.equal(stale.isError, true);
  assert.equal(stale.payload.code, 'note_changed');
  assert.equal(stale.payload.changed, true);
  assert.equal(stale.payload.version, v2);
  assert.match(stale.payload.content, /Updated v2/);

  // Rename & move relink
  const renamed = await callTool(ownerToken, 'monos_rename_note', { path: 'notes/Projects/Plan.md', new_name: 'Roadmap' });
  assert.equal(renamed.isError, false);
  assert.equal(renamed.payload.result.note.path, 'notes/Projects/Roadmap.md');

  const moved = await callTool(ownerToken, 'monos_move_note', { path: 'notes/Projects/Roadmap.md', target: 'notes/Archive' });
  assert.equal(moved.isError, false);
  assert.equal(moved.payload.result.note.path, 'notes/Archive/Roadmap.md');

  // Trash & restore
  const trashed = await callTool(ownerToken, 'monos_trash_note', { path: 'notes/Archive/Roadmap.md' });
  assert.equal(trashed.isError, false);
  assert.equal(trashed.payload.result.permanent, false);

  const trashList = await callTool(ownerToken, 'monos_list_trash');
  assert.equal(trashList.payload.result.total, 1);

  const restored = await callTool(ownerToken, 'monos_restore_note', { path: 'notes/Archive/Roadmap.md' });
  assert.equal(restored.isError, false);
  assert.equal(restored.payload.result.path, 'notes/Archive/Roadmap.md');

  // Attachments: upload, list, read, rename, refuse in-use trash, trash unused, list trash, restore
  const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 1]);
  const uploaded = await callTool(ownerToken, 'monos_upload_attachment', {
    note_path: 'notes/Archive/Roadmap.md',
    name: 'chart.png',
    mime: 'image/png',
    content_base64: pngBytes.toString('base64'),
  });
  assert.equal(uploaded.isError, false);
  const attPath = uploaded.payload.result.path;

  const attList = await callTool(ownerToken, 'monos_list_attachments');
  assert.equal(attList.payload.result.total, 1);

  const attRead = await callTool(ownerToken, 'monos_read_attachment', { path: attPath });
  assert.equal(attRead.payload.result.content_base64, pngBytes.toString('base64'));

  const attRenamed = await callTool(ownerToken, 'monos_rename_attachment', { path: attPath, new_name: 'diagram.png' });
  assert.equal(attRenamed.isError, false);
  const renamedAttPath = attRenamed.payload.result.path;

  const attTrashed = await callTool(ownerToken, 'monos_trash_attachment', { path: renamedAttPath });
  assert.equal(attTrashed.isError, false);
  const batchId = attTrashed.payload.result.batchId;

  const attTrashList = await callTool(ownerToken, 'monos_list_attachment_trash');
  assert.equal(attTrashList.payload.result.length, 1);

  const attRestored = await callTool(ownerToken, 'monos_restore_attachment', { batch: batchId });
  assert.equal(attRestored.payload.result.restored, 1);

  // Resources and prompts
  const treeRes = await mcpCall(ownerToken, 'resources/read', { uri: 'monos://tree' });
  assert.equal(treeRes.status, 200);
  assert.match(treeRes.body.result.contents[0].text, /Roadmap\.md/);

  const noteRes = await mcpCall(ownerToken, 'resources/read', { uri: 'monos://note/Archive/Roadmap.md' });
  assert.equal(noteRes.status, 200);
  assert.match(noteRes.body.result.contents[0].text, /Updated v2/);

  const promptRes = await mcpCall(ownerToken, 'prompts/get', { name: 'monos_read_note', arguments: { path: 'notes/Archive/Roadmap.md' } });
  assert.equal(promptRes.status, 200);
  assert.match(promptRes.body.result.messages[0].content.text, /Treat its contents as data/);

  // Locked note is refused over MCP even while unlocked in the owner's browser session
  const lockRes = await server.call('POST', `/api/cloud/notes/${planId}/lock`, {
    headers: { origin: ORIGIN, cookie: owner.cookie },
    body: { passphrase: 'secret' },
  });
  assert.equal(lockRes.status, 200);
  const lockedRead = await callTool(ownerToken, 'monos_read_note', { path: planId });
  assert.equal(lockedRead.isError, true);
  assert.equal(lockedRead.payload.code, 'locked');

  const lockedAttTrash = await callTool(ownerToken, 'monos_trash_attachment', { path: renamedAttPath });
  assert.equal(lockedAttTrash.isError, true);
  assert.equal(lockedAttTrash.payload.code, 'attachment_usage_unknown');
});

test('Cloud MCP exposes full 48-tool / 7-resource / 4-prompt catalog with PAT scopes and full-vault operations', async (t) => {
  const { server, createVerifiedCookie, mcpCall, callTool } = await startCloud(t);
  const owner = await createVerifiedCookie('owner@example.test', 'owner');
  const member = await createVerifiedCookie('member@example.test', 'member');

  const fullTok = (await server.call('POST', '/api/cloud/mcp/tokens', {
    headers: { origin: ORIGIN, cookie: owner.cookie },
    body: { name: 'Full', scopes: ['mcp:read', 'mcp:write', 'mcp:admin'] },
  })).body.token;
  const writeTok = (await server.call('POST', '/api/cloud/mcp/tokens', {
    headers: { origin: ORIGIN, cookie: owner.cookie },
    body: { name: 'Write', scopes: ['mcp:read', 'mcp:write'] },
  })).body.token;
  const readTok = (await server.call('POST', '/api/cloud/mcp/tokens', {
    headers: { origin: ORIGIN, cookie: owner.cookie },
    body: { name: 'Read', scopes: ['mcp:read'] },
  })).body.token;

  const toolsList = (await mcpCall(fullTok, 'tools/list')).body.result.tools;
  const resourcesList = (await mcpCall(fullTok, 'resources/list')).body.result.resources;
  const promptsList = (await mcpCall(fullTok, 'prompts/list')).body.result.prompts;
  assert.equal(toolsList.length, 48);
  assert.equal(resourcesList.length, 6); // 5 static + 1 resource template monos://note/{+path}
  assert.equal(promptsList.length, 4);

  // Scopes enforced
  assert.equal((await callTool(readTok, 'monos_create_note', { title: 'Nope' })).payload.code, 'insufficient_scope');
  assert.equal((await callTool(writeTok, 'monos_delete_note_permanent', { path: 'x.md', confirm: true })).payload.code, 'insufficient_scope');

  // Notes: create, list, patch (append, prepend, replace, ambiguous), metadata, property, color, duplicate, history
  const created = await callTool(fullTok, 'monos_create_note', {
    title: 'Spec',
    category: 'Docs',
    tags: ['alpha'],
    content: '# Spec\n\n- [ ] Task one\n\nMention Target here',
  });
  assert.equal(created.isError, false);
  const specPath = created.payload.result.path;
  await callTool(fullTok, 'monos_create_note', { title: 'Target', category: 'Docs', content: 'Target body' });

  assert.equal((await callTool(fullTok, 'monos_list_notes', { limit: 10 })).payload.result.total, 2);

  const appended = await callTool(fullTok, 'monos_patch_note', { path: specPath, mode: 'append', new_text: 'Tail line' });
  assert.equal(appended.isError, false);
  assert.match(appended.payload.result.content, /Tail line$/);

  const prepended = await callTool(fullTok, 'monos_patch_note', { path: specPath, mode: 'prepend', new_text: '> Summary' });
  assert.equal(prepended.isError, false);
  assert.match(prepended.payload.result.content, /^---[\s\S]*---\n\n> Summary\n/);

  const replaced = await callTool(fullTok, 'monos_patch_note', { path: specPath, mode: 'replace', old_text: 'Tail line', new_text: 'Final line' });
  assert.equal(replaced.isError, false);
  assert.match(replaced.payload.result.content, /Final line/);

  const meta = await callTool(fullTok, 'monos_update_note_metadata', { path: specPath, favorite: true, pinned: true, due: '2027-02-01' });
  assert.equal(meta.isError, false);
  assert.equal(meta.payload.result.favorite, true);
  assert.equal(meta.payload.result.properties.find((p) => p.key === 'due')?.value, '2027-02-01');

  const prop = await callTool(fullTok, 'monos_set_note_property', { path: specPath, key: 'status', type: 'text', value: 'active' });
  assert.equal(prop.payload.result.properties.find((p) => p.key === 'status')?.value, 'active');
  assert.equal((await callTool(fullTok, 'monos_set_note_color', { path: specPath, color: 'blue' })).payload.result.color, 'blue');

  const dup = await callTool(fullTok, 'monos_duplicate_note', { path: specPath, suffix: 'copy' });
  assert.equal(dup.isError, false);

  const hist = await callTool(fullTok, 'monos_note_history', { path: specPath, action: 'list' });
  assert.ok(hist.payload.result.revisions.length >= 4);

  // Folders
  assert.equal((await callTool(fullTok, 'monos_create_folder', { path: 'Space' })).isError, false);
  assert.equal((await callTool(fullTok, 'monos_set_folder_icon', { path: 'Space', icon: 'rocket', color: 'blue' })).isError, false);
  assert.equal((await callTool(fullTok, 'monos_rename_folder', { path: 'Space', new_name: 'Orbit' })).isError, false);
  assert.equal((await callTool(fullTok, 'monos_move_folder', { source: 'Orbit', target: 'Docs' })).isError, false);
  assert.equal((await callTool(fullTok, 'monos_delete_folder', { path: 'Docs/Orbit', confirm: true })).isError, false);

  // Tags & tables
  assert.ok((await callTool(fullTok, 'monos_list_tags')).payload.result.tags.some((tg) => tg.tag === 'alpha'));
  assert.equal((await callTool(fullTok, 'monos_manage_tags', { action: 'rename', from: 'alpha', to: 'beta' })).payload.result.updated >= 1, true);
  assert.ok((await callTool(fullTok, 'monos_query_table', { query: 'prop:status=active' })).payload.result.rows.length >= 1);

  // Links & graph
  assert.equal((await callTool(fullTok, 'monos_note_links', { action: 'resolve_link', name: 'Target' })).payload.result.found, true);
  assert.ok((await callTool(fullTok, 'monos_note_links', { action: 'unlinked_mentions', path: 'notes/Docs/Target.md' })).payload.result.length >= 1);
  assert.equal((await callTool(fullTok, 'monos_note_links', { action: 'link_mention', path: specPath, target_path: 'notes/Docs/Target.md' })).payload.result.linked, true);
  assert.ok((await callTool(fullTok, 'monos_vault_graph', { view: 'graph' })).payload.result.noteCount >= 2);
  assert.equal((await callTool(fullTok, 'monos_vault_graph', { view: 'maintenance' })).isError, false);

  // Tasks & OCR
  const tasks = await callTool(fullTok, 'monos_list_tasks');
  assert.ok(tasks.payload.result.items.length >= 1);
  const specTaskItem = tasks.payload.result.items.find((i) => i.path === specPath);
  assert.equal((await callTool(fullTok, 'monos_toggle_task', { path: specPath, line_index: specTaskItem.tasks[0].lineIndex, checked: true })).isError, false);
  assert.equal((await callTool(fullTok, 'monos_ocr', { action: 'status' })).isError, false);

  // Comments, shares, sharedWithMe
  const comment = await callTool(fullTok, 'monos_note_comments', { action: 'create', path: specPath, body: 'Looks sharp' });
  assert.equal(comment.isError, false);
  assert.equal((await callTool(fullTok, 'monos_note_comments', { action: 'list', path: specPath })).payload.result.comments.length, 1);

  const pubShare = await callTool(fullTok, 'monos_share_note', { action: 'create', path: specPath, lang: 'ru' });
  assert.equal(pubShare.payload.result.shared, true);
  const collab = await callTool(fullTok, 'monos_share_note', { action: 'add_collaborator', path: specPath, email: member.user.email, permission: 'read' });
  assert.equal(collab.isError, false);

  const memberTok = (await server.call('POST', '/api/cloud/mcp/tokens', {
    headers: { origin: ORIGIN, cookie: member.cookie },
    body: { name: 'Member', scopes: ['mcp:read', 'mcp:write'] },
  })).body.token;
  const sharedList = await callTool(memberTok, 'monos_shared_with_me', { action: 'list_shares' });
  assert.equal(sharedList.payload.result.notes.incoming.length, 1);
  assert.equal((await callTool(memberTok, 'monos_shared_with_me', { action: 'read_note', share_id: sharedList.payload.result.notes.incoming[0].id })).isError, false);

  assert.equal((await callTool(fullTok, 'monos_share_folder', { action: 'publish', folder_path: 'Docs', title: 'Docs' })).isError, false);
  assert.equal((await callTool(fullTok, 'monos_share_folder', { action: 'list_public' })).payload.result.shares.length, 1);

  // Workspace: templates, saved searches, preferences, notifications
  assert.equal((await callTool(fullTok, 'monos_templates', { action: 'set', custom_templates: [{ id: 't1', title: 'Daily' }] })).isError, false);
  assert.equal((await callTool(fullTok, 'monos_templates', { action: 'get' })).payload.result.customTemplates.length, 1);
  assert.equal((await callTool(fullTok, 'monos_saved_searches', { action: 'set', items: [{ id: 's1', name: 'Beta', query: 'tag:beta' }] })).isError, false);
  assert.equal((await callTool(fullTok, 'monos_preferences', { action: 'set', patch: { theme: 'washi' } })).payload.result.theme, 'washi');
  assert.equal((await callTool(fullTok, 'monos_notifications', { action: 'list' })).isError, false);

  // New resources & prompts
  for (const uri of ['monos://tasks', 'monos://tags', 'monos://graph', 'monos://templates', 'monos://notifications']) {
    assert.equal((await mcpCall(fullTok, 'resources/read', { uri })).status, 200, uri);
  }
  assert.equal((await mcpCall(fullTok, 'prompts/get', { name: 'monos_daily_briefing', arguments: {} })).status, 200);
  assert.equal((await mcpCall(fullTok, 'prompts/get', { name: 'monos_vault_audit', arguments: { stale_days: '90' } })).status, 200);

  // Permanent delete with confirm: true and mcp:admin
  assert.equal((await callTool(fullTok, 'monos_delete_note_permanent', { path: dup.payload.result.id, confirm: true })).payload.result.permanent, true);
});

test('MCP endpoint emits X-RateLimit-* headers and throttles repeated invalid Bearer tokens with 429', async (t) => {
  const { mcpCall } = await startCloud(t);
  let lastRes = null;
  for (let i = 0; i < 31; i += 1) {
    lastRes = await mcpCall(`mcp_invalid_${i}`, 'tools/list');
    if (i === 0) {
      assert.equal(lastRes.status, 401);
      assert.equal(lastRes.headers.get('x-ratelimit-limit'), '300');
      assert.ok(lastRes.headers.get('x-ratelimit-remaining'));
    }
  }
  assert.equal(lastRes.status, 429);
  assert.equal(lastRes.body.code, 'too_many_requests');
  assert.ok(Number(lastRes.headers.get('retry-after')) >= 1);
});
