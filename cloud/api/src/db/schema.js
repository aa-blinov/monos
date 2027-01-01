import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  pgTable,
  primaryKey,
  serial,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

const epochMs = (name) => bigint(name, { mode: 'number' });

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull().unique(),
    passwordHash: text('password_hash').notNull(),
    role: text('role').notNull(),
    verifiedAt: epochMs('verified_at'),
    createdAt: epochMs('created_at'),
    disabledAt: epochMs('disabled_at'),
    totpSecret: text('totp_secret'),
    totpEnabledAt: epochMs('totp_enabled_at'),
    totpRecoveryCodesJson: text('totp_recovery_codes_json'),
  },
  (table) => [
    uniqueIndex('idx_single_owner').on(table.role).where(sql`${table.role} = 'owner'`),
  ],
);

export const codes = pgTable(
  'codes',
  {
    id: text('id').primaryKey(),
    purpose: text('purpose').notNull(),
    email: text('email').notNull(),
    userId: text('user_id'),
    codeHash: text('code_hash').notNull(),
    expiresAt: epochMs('expires_at').notNull(),
    usedAt: epochMs('used_at'),
    createdAt: epochMs('created_at'),
  },
  (table) => [
    index('idx_codes_purpose_hash').on(table.purpose, table.codeHash),
    index('idx_codes_user_purpose').on(table.userId, table.purpose),
    index('idx_codes_expires').on(table.expiresAt),
    index('idx_codes_active_invites').on(table.expiresAt).where(sql`${table.purpose} = 'invite' AND ${table.usedAt} IS NULL`),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    id: text('id').notNull().unique(),
    userId: text('user_id').notNull(),
    expiresAt: epochMs('expires_at').notNull(),
    createdAt: epochMs('created_at'),
    lastSeenAt: epochMs('last_seen_at'),
    userAgent: text('user_agent'),
  },
  (table) => [
    index('idx_sessions_user').on(table.userId),
    index('idx_sessions_expires').on(table.expiresAt),
  ],
);

export const mcpTokens = pgTable(
  'mcp_tokens',
  {
    userId: text('user_id').primaryKey(),
    enabled: boolean('enabled').notNull().default(false),
    tokenHash: text('token_hash'),
    tokenPrefix: text('token_prefix'),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_mcp_tokens_hash').on(table.tokenHash).where(sql`${table.tokenHash} IS NOT NULL`),
  ],
);

export const mcpApiTokens = pgTable(
  'mcp_api_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    tokenPrefix: text('token_prefix').notNull(),
    scopes: text('scopes').notNull().default('mcp:read mcp:write mcp:admin'),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: epochMs('created_at').notNull(),
    lastUsedAt: epochMs('last_used_at'),
    revokedAt: epochMs('revoked_at'),
  },
  (table) => [index('idx_mcp_api_tokens_user').on(table.userId, table.createdAt)],
);

export const oauthClients = pgTable('oauth_clients', {
  clientId: text('client_id').primaryKey(),
  clientSecretHash: text('client_secret_hash'),
  clientName: text('client_name').notNull(),
  redirectUrisJson: text('redirect_uris_json').notNull(),
  grantTypesJson: text('grant_types_json').notNull(),
  responseTypesJson: text('response_types_json').notNull(),
  tokenEndpointAuthMethod: text('token_endpoint_auth_method').notNull(),
  scope: text('scope').notNull(),
  clientUri: text('client_uri'),
  logoUri: text('logo_uri'),
  createdAt: epochMs('created_at').notNull(),
});

export const oauthCodes = pgTable(
  'oauth_codes',
  {
    codeHash: text('code_hash').primaryKey(),
    grantId: text('grant_id').notNull(),
    clientId: text('client_id').notNull(),
    userId: text('user_id').notNull(),
    redirectUri: text('redirect_uri').notNull(),
    codeChallenge: text('code_challenge').notNull(),
    codeChallengeMethod: text('code_challenge_method').notNull(),
    scope: text('scope').notNull(),
    resource: text('resource').notNull(),
    expiresAt: epochMs('expires_at').notNull(),
    usedAt: epochMs('used_at'),
    createdAt: epochMs('created_at').notNull(),
  },
  (table) => [
    index('idx_oauth_codes_user').on(table.userId),
    index('idx_oauth_codes_expires').on(table.expiresAt),
  ],
);

export const oauthTokens = pgTable(
  'oauth_tokens',
  {
    id: text('id').primaryKey(),
    grantId: text('grant_id').notNull(),
    userId: text('user_id').notNull(),
    clientId: text('client_id').notNull(),
    clientName: text('client_name').notNull(),
    accessTokenHash: text('access_token_hash').notNull().unique(),
    refreshTokenHash: text('refresh_token_hash').unique(),
    scope: text('scope').notNull(),
    resource: text('resource').notNull(),
    accessExpiresAt: epochMs('access_expires_at').notNull(),
    refreshExpiresAt: epochMs('refresh_expires_at'),
    createdAt: epochMs('created_at').notNull(),
    lastUsedAt: epochMs('last_used_at'),
    rotatedAt: epochMs('rotated_at'),
    revokedAt: epochMs('revoked_at'),
  },
  (table) => [
    index('idx_oauth_tokens_user').on(table.userId, table.createdAt),
    index('idx_oauth_tokens_grant').on(table.grantId),
    index('idx_oauth_tokens_refresh_expires').on(table.refreshExpiresAt).where(sql`${table.revokedAt} IS NULL AND ${table.rotatedAt} IS NULL`),
  ],
);

export const mcpAuditLog = pgTable(
  'mcp_audit_log',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    tokenId: text('token_id'),
    tokenName: text('token_name'),
    method: text('method').notNull(),
    toolName: text('tool_name'),
    status: text('status').notNull(),
    createdAt: epochMs('created_at').notNull(),
  },
  (table) => [index('idx_mcp_audit_user_created').on(table.userId, table.createdAt)],
);

export const vaults = pgTable('vaults', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().unique(),
});

export const notes = pgTable(
  'notes',
  {
    id: text('id').primaryKey(),
    vaultId: text('vault_id').notNull().references(() => vaults.id, { onDelete: 'cascade' }),
    path: text('path').notNull(),
    currentVersion: text('current_version').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
    color: text('color'),
    lastOpened: epochMs('last_opened'),
  },
  (table) => [
    uniqueIndex('idx_notes_vault_path').on(table.vaultId, table.path),
    index('idx_notes_vault_updated').on(table.vaultId, table.updatedAt, table.id),
    index('idx_notes_vault_last_opened').on(table.vaultId, table.lastOpened, table.updatedAt),
    index('idx_notes_vault_created').on(table.vaultId, table.createdAt, table.id),
  ],
);

export const noteVersions = pgTable(
  'note_versions',
  {
    seq: serial('seq').primaryKey(),
    vaultId: text('vault_id').notNull(),
    noteId: text('note_id').notNull(),
    version: text('version').notNull(),
    createdAt: epochMs('created_at').notNull(),
    summary: text('summary').notNull(),
  },
  (table) => [index('idx_note_versions_lookup').on(table.vaultId, table.noteId, table.seq)],
);

export const trashedNotes = pgTable(
  'trashed_notes',
  {
    id: text('id').primaryKey(),
    vaultId: text('vault_id').notNull(),
    originalPath: text('original_path').notNull(),
    currentVersion: text('current_version').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
    deletedAt: epochMs('deleted_at').notNull(),
    color: text('color'),
    lastOpened: epochMs('last_opened'),
  },
  (table) => [index('idx_trashed_notes_vault').on(table.vaultId, table.deletedAt, table.id)],
);

export const folders = pgTable(
  'folders',
  {
    vaultId: text('vault_id').notNull(),
    path: text('path').notNull(),
  },
  (table) => [primaryKey({ columns: [table.vaultId, table.path] })],
);

export const folderConfigs = pgTable(
  'folder_configs',
  {
    vaultId: text('vault_id').notNull(),
    path: text('path').notNull(),
    icon: text('icon'),
    color: text('color'),
  },
  (table) => [primaryKey({ columns: [table.vaultId, table.path] })],
);

export const attachments = pgTable(
  'attachments',
  {
    id: text('id').primaryKey(),
    vaultId: text('vault_id').notNull(),
    path: text('path').notNull(),
    name: text('name').notNull(),
    blobId: text('blob_id').notNull(),
    size: epochMs('size').notNull(),
    mime: text('mime').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
    metaJson: text('meta_json').notNull().default('{}'),
  },
  (table) => [
    uniqueIndex('idx_attachments_vault_path').on(table.vaultId, table.path),
    index('idx_attachments_vault_blob').on(table.vaultId, table.blobId),
    index('idx_attachments_vault_updated').on(table.vaultId, table.updatedAt),
  ],
);

export const attachmentTrash = pgTable(
  'attachment_trash',
  {
    vaultId: text('vault_id').notNull(),
    batchId: text('batch_id').notNull(),
    deletedAt: epochMs('deleted_at').notNull(),
    itemsJson: text('items_json').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.vaultId, table.batchId] }),
    index('idx_attachment_trash_vault').on(table.vaultId, table.deletedAt),
  ],
);

export const noteIndex = pgTable(
  'note_index',
  {
    noteId: text('note_id').primaryKey(),
    vaultId: text('vault_id').notNull(),
    path: text('path').notNull(),
    title: text('title').notNull(),
    category: text('category').notNull(),
    tagsJson: text('tags_json').notNull(),
    propsJson: text('props_json').notNull(),
    pinned: boolean('pinned').notNull().default(false),
    favorite: boolean('favorite').notNull().default(false),
    locked: boolean('locked').notNull().default(false),
    date: text('date'),
    due: text('due'),
    todo: boolean('todo').notNull().default(false),
    todoCompleted: boolean('todo_completed').notNull().default(false),
    tasksOpen: integer('tasks_open').notNull().default(0),
    tasksDone: integer('tasks_done').notNull().default(0),
    sourceUrl: text('source_url'),
    excerpt: text('excerpt').notNull(),
    linksJson: text('links_json').notNull(),
    attachmentRefsJson: text('attachment_refs_json').notNull(),
    indexedVersion: text('indexed_version').notNull(),
    ftsTitle: text('fts_title').notNull().default(''),
    ftsTags: text('fts_tags').notNull().default(''),
    bodyText: text('body_text').notNull().default(''),
  },
  (table) => [
    index('idx_note_index_vault').on(table.vaultId),
    index('idx_note_index_vault_category').on(table.vaultId, table.category),
    index('idx_note_index_vault_favorite').on(table.vaultId, table.noteId).where(sql`${table.favorite} = true`),
    index('idx_note_index_vault_pinned').on(table.vaultId, table.noteId).where(sql`${table.pinned} = true`),
    index('idx_note_index_vault_due').on(table.vaultId, table.due).where(sql`${table.due} IS NOT NULL AND ${table.locked} = false AND ${table.todoCompleted} = false`),
    index('idx_note_index_vault_tasks').on(table.vaultId, table.noteId).where(sql`${table.due} IS NOT NULL OR ${table.todo} = true OR ${table.tasksOpen} > 0 OR ${table.tasksDone} > 0`),
  ],
);

export const vaultKv = pgTable(
  'vault_kv',
  {
    vaultId: text('vault_id').notNull(),
    key: text('key').notNull(),
    valueJson: text('value_json').notNull(),
  },
  (table) => [primaryKey({ columns: [table.vaultId, table.key] })],
);

export const appKv = pgTable('app_kv', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
});

export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    endpoint: text('endpoint').notNull().unique(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    userAgent: text('user_agent'),
    createdAt: epochMs('created_at').notNull(),
  },
  (table) => [index('idx_push_subs_user').on(table.userId)],
);

export const sentReminders = pgTable(
  'sent_reminders',
  {
    vaultId: text('vault_id').notNull(),
    noteId: text('note_id').notNull(),
    dueValue: text('due_value').notNull(),
    sentAt: epochMs('sent_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.vaultId, table.noteId, table.dueValue] })],
);

export const noteShares = pgTable(
  'note_shares',
  {
    token: text('token').primaryKey(),
    vaultId: text('vault_id').notNull(),
    noteId: text('note_id').notNull().unique(),
    createdAt: epochMs('created_at').notNull(),
    expiresAt: epochMs('expires_at'),
    passwordHash: text('password_hash'),
    lang: text('lang').notNull().default('ru'),
  },
  (table) => [index('idx_note_shares_vault').on(table.vaultId)],
);

export const folderShares = pgTable(
  'folder_shares',
  {
    id: text('id').primaryKey(),
    ownerVaultId: text('owner_vault_id').notNull(),
    ownerUserId: text('owner_user_id').notNull(),
    ownerEmail: text('owner_email').notNull(),
    folderPath: text('folder_path').notNull(),
    targetUserId: text('target_user_id').notNull(),
    targetEmail: text('target_email').notNull(),
    permission: text('permission').notNull(),
    createdAt: epochMs('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_folder_shares_unique').on(table.ownerVaultId, table.folderPath, table.targetUserId),
    index('idx_folder_shares_owner').on(table.ownerUserId),
    index('idx_folder_shares_target').on(table.targetUserId),
  ],
);

export const inboundEmailTokens = pgTable('inbound_email_tokens', {
  userId: text('user_id').primaryKey(),
  tokenHash: text('token_hash').notNull().unique(),
  tokenPrefix: text('token_prefix').notNull(),
  folder: text('folder').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  createdAt: epochMs('created_at').notNull(),
  updatedAt: epochMs('updated_at').notNull(),
});

export const attachmentText = pgTable(
  'attachment_text',
  {
    vaultId: text('vault_id').notNull(),
    blobId: text('blob_id').notNull(),
    extractedText: text('extracted_text').notNull(),
    status: text('status').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.vaultId, table.blobId] }),
    index('idx_attachment_text_vault_ok').on(table.vaultId).where(sql`${table.status} = 'ok'`),
  ],
);

export const noteComments = pgTable(
  'note_comments',
  {
    id: text('id').primaryKey(),
    vaultId: text('vault_id').notNull(),
    noteId: text('note_id').notNull(),
    parentId: text('parent_id'),
    authorUserId: text('author_user_id').notNull(),
    authorEmail: text('author_email').notNull(),
    quote: text('quote').notNull().default(''),
    body: text('body').notNull(),
    resolvedAt: epochMs('resolved_at'),
    resolvedBy: text('resolved_by'),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (table) => [
    index('idx_note_comments_note').on(table.vaultId, table.noteId, table.createdAt),
    index('idx_note_comments_open').on(table.vaultId, table.noteId).where(sql`${table.parentId} IS NULL AND ${table.resolvedAt} IS NULL`),
    index('idx_note_comments_parent').on(table.vaultId, table.parentId).where(sql`${table.parentId} IS NOT NULL`),
  ],
);

export const folderPublicShares = pgTable(
  'folder_public_shares',
  {
    token: text('token').primaryKey(),
    vaultId: text('vault_id').notNull(),
    folderPath: text('folder_path').notNull(),
    title: text('title').notNull().default(''),
    allowCopy: boolean('allow_copy').notNull().default(true),
    createdAt: epochMs('created_at').notNull(),
    expiresAt: epochMs('expires_at'),
    passwordHash: text('password_hash'),
    lang: text('lang').notNull().default('ru'),
    customDomain: text('custom_domain'),
  },
  (table) => [
    uniqueIndex('idx_folder_public_shares_path').on(table.vaultId, table.folderPath),
    index('idx_folder_public_shares_vault_created').on(table.vaultId, table.createdAt),
    uniqueIndex('idx_folder_public_shares_domain').on(table.customDomain).where(sql`${table.customDomain} IS NOT NULL`),
  ],
);

export const notifications = pgTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    kind: text('kind').notNull(),
    actorEmail: text('actor_email').notNull().default(''),
    noteId: text('note_id'),
    noteTitle: text('note_title').notNull().default(''),
    shareId: text('share_id'),
    noteShareId: text('note_share_id'),
    folderPath: text('folder_path').notNull().default(''),
    excerpt: text('excerpt').notNull().default(''),
    readAt: epochMs('read_at'),
    createdAt: epochMs('created_at').notNull(),
  },
  (table) => [
    index('idx_notifications_user_created').on(table.userId, table.createdAt, table.id),
    index('idx_notifications_user_unread').on(table.userId, table.createdAt).where(sql`${table.readAt} IS NULL`),
  ],
);

export const noteUserShares = pgTable(
  'note_user_shares',
  {
    id: text('id').primaryKey(),
    ownerVaultId: text('owner_vault_id').notNull(),
    ownerUserId: text('owner_user_id').notNull(),
    ownerEmail: text('owner_email').notNull(),
    noteId: text('note_id').notNull(),
    targetUserId: text('target_user_id').notNull(),
    targetEmail: text('target_email').notNull(),
    permission: text('permission').notNull(),
    createdAt: epochMs('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_note_user_shares_unique').on(table.ownerVaultId, table.noteId, table.targetUserId),
    index('idx_note_user_shares_owner').on(table.ownerUserId),
    index('idx_note_user_shares_target').on(table.targetUserId),
    index('idx_note_user_shares_note').on(table.ownerVaultId, table.noteId),
  ],
);

export const userPasskeys = pgTable(
  'user_passkeys',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    credentialId: text('credential_id').notNull().unique(),
    publicKeySpki: text('public_key_spki').notNull(),
    algorithm: integer('algorithm').notNull(),
    signCount: epochMs('sign_count').notNull().default(0),
    name: text('name').notNull().default(''),
    transportsJson: text('transports_json').notNull().default('[]'),
    createdAt: epochMs('created_at').notNull(),
    lastUsedAt: epochMs('last_used_at'),
  },
  (table) => [
    index('idx_user_passkeys_user').on(table.userId, table.createdAt),
  ],
);

export const authChallenges = pgTable(
  'auth_challenges',
  {
    tokenHash: text('token_hash').primaryKey(),
    kind: text('kind').notNull(),
    userId: text('user_id'),
    payloadJson: text('payload_json').notNull().default('{}'),
    expiresAt: epochMs('expires_at').notNull(),
    createdAt: epochMs('created_at').notNull(),
  },
  (table) => [
    index('idx_auth_challenges_expires').on(table.expiresAt),
  ],
);

export const e2eeKeyrings = pgTable('e2ee_keyrings', {
  userId: text('user_id').primaryKey(),
  version: integer('version').notNull().default(1),
  wrappedByPassphraseJson: text('wrapped_by_passphrase_json').notNull(),
  wrappedByRecoveryJson: text('wrapped_by_recovery_json').notNull(),
  recoveryHint: text('recovery_hint').notNull().default(''),
  updatedAt: epochMs('updated_at').notNull(),
});

export const noteEmbeddings = pgTable(
  'note_embeddings',
  {
    noteId: text('note_id').primaryKey(),
    vaultId: text('vault_id').notNull(),
    indexedVersion: text('indexed_version').notNull(),
    model: text('model').notNull().default('local-v1'),
    dims: integer('dims').notNull().default(128),
    vectorJson: text('vector_json').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (table) => [
    index('idx_note_embeddings_vault').on(table.vaultId),
  ],
);
