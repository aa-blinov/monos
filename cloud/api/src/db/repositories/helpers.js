import { assertValidEpochMs, isValidEpochMs } from '../../auth/time.js';

export function assertEpoch(value, name) {
  return assertValidEpochMs(value, 'invalid_epoch', `${name} must be a nonnegative safe-integer epoch milliseconds`);
}

export function assertNow(now) {
  return assertEpoch(now, 'now');
}

export function validStoredExpiry(record) {
  return record && isValidEpochMs(record.expiresAt) ? record.expiresAt : null;
}

export function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export function safeJsonParse(raw, fallback) {
  try {
    const parsed = JSON.parse(raw || '');
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

export function pgErrorCode(err) {
  return err?.code || err?.cause?.code || '';
}

export function pgConstraintName(err) {
  return err?.constraint || err?.cause?.constraint || '';
}

export function isUniqueViolation(err) {
  return pgErrorCode(err) === '23505';
}

export function escapeLike(term) {
  return String(term ?? '').replace(/[\\%_]/g, '\\$&');
}

export function mapNote(row) {
  if (!row) return null;
  return {
    id: row.id,
    vaultId: row.vaultId,
    path: row.path,
    currentVersion: row.currentVersion,
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
  };
}

export function mapTrashedNote(row) {
  if (!row) return null;
  return {
    id: row.id,
    vaultId: row.vaultId,
    path: row.originalPath,
    originalPath: row.originalPath,
    currentVersion: row.currentVersion,
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
    deletedAt: Number(row.deletedAt),
    color: row.color ?? null,
    lastOpened: row.lastOpened === null || row.lastOpened === undefined ? null : Number(row.lastOpened),
  };
}

export function mapAttachment(row) {
  if (!row) return null;
  const meta = safeJsonParse(row.metaJson, {});
  return {
    ...meta,
    id: row.id,
    path: row.path,
    name: row.name,
    blobId: row.blobId,
    size: Number(row.size),
    mime: row.mime,
    modified: meta.modified ?? Number(row.updatedAt),
  };
}

export function mapNoteShare(r) {
  if (!r) return null;
  return {
    token: r.token,
    vaultId: r.vaultId,
    noteId: r.noteId,
    createdAt: Number(r.createdAt),
    expiresAt: r.expiresAt === null || r.expiresAt === undefined ? null : Number(r.expiresAt),
    passwordHash: r.passwordHash ?? null,
    hasPassword: Boolean(r.passwordHash),
    lang: r.lang === 'en' ? 'en' : 'ru',
  };
}

export function mapFolderPublicShare(r) {
  if (!r) return null;
  return {
    token: r.token,
    vaultId: r.vaultId,
    folderPath: r.folderPath,
    title: r.title || '',
    allowCopy: Boolean(r.allowCopy),
    createdAt: Number(r.createdAt),
    expiresAt: r.expiresAt === null || r.expiresAt === undefined ? null : Number(r.expiresAt),
    passwordHash: r.passwordHash ?? null,
    hasPassword: Boolean(r.passwordHash),
    lang: r.lang === 'en' ? 'en' : 'ru',
    customDomain: r.customDomain || null,
  };
}

export function mapNotification(r) {
  if (!r) return null;
  return {
    id: r.id,
    userId: r.userId,
    kind: r.kind,
    actorEmail: r.actorEmail || '',
    noteId: r.noteId ?? null,
    noteTitle: r.noteTitle || '',
    shareId: r.shareId ?? null,
    noteShareId: r.noteShareId ?? null,
    folderPath: r.folderPath || '',
    excerpt: r.excerpt || '',
    readAt: r.readAt === null || r.readAt === undefined ? null : Number(r.readAt),
    createdAt: Number(r.createdAt),
  };
}

export function mapComment(r) {
  if (!r) return null;
  return {
    id: r.id,
    vaultId: r.vaultId,
    noteId: r.noteId,
    parentId: r.parentId ?? null,
    authorUserId: r.authorUserId,
    authorEmail: r.authorEmail,
    quote: r.quote || '',
    body: r.body,
    resolvedAt: r.resolvedAt === null || r.resolvedAt === undefined ? null : Number(r.resolvedAt),
    resolvedBy: r.resolvedBy ?? null,
    createdAt: Number(r.createdAt),
    updatedAt: Number(r.updatedAt),
  };
}

export function mapInboundEmail(r) {
  if (!r) return null;
  return {
    userId: r.userId,
    tokenHash: r.tokenHash,
    tokenPrefix: r.tokenPrefix,
    folder: r.folder,
    enabled: Boolean(r.enabled),
    createdAt: Number(r.createdAt),
    updatedAt: Number(r.updatedAt),
  };
}
