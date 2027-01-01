import path from 'node:path';
import { CloudError } from '../../errors.js';
import { readValidClock } from '../../auth/time.js';
import { parseFrontmatter } from '../../../../../webui/frontend/src/lib/frontmatter.js';
import { displayPathOf, stripNotesPrefix, validateAttachmentName } from '../path.js';
import { presentNoteSummary, presentNoteSummaryFromIndex } from '../presenter.js';
import { extractAttachmentRefs, relinkContentForRenames } from '../links.js';
import { isClientE2eeNote, isLockedNote, readWithSession, sealWithSession } from '../lock.js';
import { extractNoteIndexEntry } from '../indexer.js';
import { LOCAL_EMBEDDING_MODEL, computeLocalEmbedding } from '../semantic.js';
import { generateVapidKeys, sendWebPush } from '../web-push.js';
import { extractAttachmentText, isOcrCandidate } from '../ocr.js';

export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const MAX_LIST_LIMIT = 100;
export const PERMISSION_RANK = { read: 1, comment: 2, write: 3 };

export class NoteChangedError extends CloudError {
  constructor(currentVersion) {
    super(409, 'note_changed', 'The note changed on the server');
    this.name = 'NoteChangedError';
    this.statusCode = 409;
    this.currentVersion = currentVersion;
  }
}

export const invalidPagination = () => new CloudError(400, 'invalid_pagination', 'Invalid pagination parameters');
export const invalidTreeCursor = () => new CloudError(400, 'invalid_cursor', 'Invalid tree cursor');
export const noteNotFound = () => new CloudError(404, 'not_found', 'Note not found');
export const noteExists = () => new CloudError(409, 'note_exists', 'A note with this path already exists');
export const noteObjectMissing = () => new CloudError(500, 'note_object_missing', 'Note content object is missing');
export const lockedError = () => new CloudError(423, 'locked', 'This note is locked');

export const contentBlobId = (hashHex) => `sha256-${hashHex}`;

export function attachmentFolderOf(displayPath) {
  const parts = stripNotesPrefix(displayPath).split('/').filter(Boolean);
  const idx = parts.lastIndexOf('_attachments');
  return idx > 0 ? parts.slice(0, idx).join('/') : '';
}

export function noteFolderOf(portablePath) {
  const idx = String(portablePath ?? '').lastIndexOf('/');
  return idx === -1 ? '' : portablePath.slice(0, idx);
}

export function noteStemOf(portablePath) {
  return String(portablePath ?? '').split('/').pop().replace(/\.md$/i, '');
}

export function sanitizeSegment(name) {
  return String(name ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
}

export function normalizeSharePermission(raw) {
  if (raw === 'write') return 'write';
  if (raw === 'comment') return 'comment';
  return 'read';
}

export function canCommentPermission(permission) {
  return permission === 'write' || permission === 'comment';
}

export function assertPagination(limit, offset) {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT) throw invalidPagination();
  if (!Number.isInteger(offset) || offset < 0) throw invalidPagination();
}

export async function uniquePortablePath(repo, vaultId, desiredPath) {
  if (!await repo.findNoteByPath({ vaultId, path: desiredPath })) return desiredPath;
  const dir = desiredPath.includes('/') ? `${desiredPath.slice(0, desiredPath.lastIndexOf('/'))}/` : '';
  const base = desiredPath.slice(dir.length).replace(/\.md$/i, '');
  for (let idx = 2; idx < 1000; idx += 1) {
    const candidate = `${dir}${base} ${idx}.md`;
    if (!await repo.findNoteByPath({ vaultId, path: candidate })) return candidate;
  }
  throw noteExists();
}

export async function uniqueAttachmentPath(repo, vaultId, dir, rawName) {
  const cleanName = validateAttachmentName(rawName);
  const folderPrefix = dir ? `${dir}/_attachments/` : '_attachments/';
  const first = `${folderPrefix}${cleanName}`;
  if (!await repo.findAttachmentByPath({ vaultId, path: first })) return { path: first, name: cleanName };
  const ext = path.extname(cleanName);
  const stem = cleanName.slice(0, cleanName.length - ext.length);
  for (let idx = 2; idx < 1000; idx += 1) {
    const candidateName = `${stem}-${idx}${ext}`;
    const candidatePath = `${folderPrefix}${candidateName}`;
    if (!await repo.findAttachmentByPath({ vaultId, path: candidatePath })) return { path: candidatePath, name: candidateName };
  }
  throw new CloudError(409, 'attachment_exists', 'Attachment already exists');
}

export function normalizeCustomDomain(raw, reservedHosts = new Set()) {
  if (raw === null || raw === undefined) return null;
  let value = String(raw).trim().toLowerCase();
  if (!value) return null;
  value = value.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  if (!value || value.length > 253 || /[\s/:?#]/.test(value)) {
    throw new CloudError(400, 'invalid_domain', 'Custom domain must be a bare hostname like docs.example.com');
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value) || value.includes('[') || value.includes(']')) {
    throw new CloudError(400, 'invalid_domain', 'IP addresses cannot be used as a custom domain');
  }
  if (value === 'localhost' || value.endsWith('.localhost') || value.endsWith('.local')) {
    throw new CloudError(400, 'invalid_domain', 'Local hostnames cannot be used as a custom domain');
  }
  if (reservedHosts.has(value)) {
    throw new CloudError(400, 'invalid_domain', 'This domain is reserved for the main Monos app');
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(value)) {
    throw new CloudError(400, 'invalid_domain', 'Custom domain must be a valid domain name');
  }
  return value;
}

export function filterAndSortSummaries(items, { tag = '', favorite = false, sort = 'recent', folder = '', direct = false } = {}) {
  let out = items;
  if (tag) {
    const needle = String(tag).toLowerCase();
    out = out.filter((item) => item.tags.some((t) => t.toLowerCase() === needle));
  }
  if (favorite) out = out.filter((item) => item.favorite);
  if (direct) {
    const target = stripNotesPrefix(folder).replace(/\/+$/, '');
    out = out.filter((item) => noteFolderOf(item.path) === target);
  } else if (folder) {
    const target = stripNotesPrefix(folder).replace(/\/+$/, '');
    out = out.filter((item) => {
      const dir = noteFolderOf(item.path);
      return dir === target || dir.startsWith(`${target}/`);
    });
  }
  if (sort === 'title' || sort === 'name') out.sort((a, b) => a.name.localeCompare(b.name));
  else if (sort === 'opened') out.sort((a, b) => (b.lastOpened || 0) - (a.lastOpened || 0) || b.updatedAt - a.updatedAt);
  else if (sort === 'created') out.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
  else out.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  return out;
}

export function toTreeNoteNode(note) {
  const summary = note.indexed
    ? presentNoteSummaryFromIndex(note)
    : presentNoteSummary(note, note.content, { locked: note.locked, unlocked: note.unlocked });
  return {
    id: summary.id,
    path: displayPathOf(note.path),
    name: note.path.split('/').pop(),
    is_dir: false,
    color: summary.color,
    metadata: {
      title: summary.name,
      tags: summary.tags,
      category: summary.category,
      pinned: summary.pinned,
      favorite: summary.favorite,
      locked: summary.locked,
    },
  };
}

export function formatPublicNoteShare(share) {
  return {
    shared: true,
    token: share.token,
    url: `/s/${share.token}`,
    hasPassword: Boolean(share.hasPassword),
    lang: share.lang === 'en' ? 'en' : 'ru',
    expiresAt: share.expiresAt ? new Date(share.expiresAt).toISOString() : null,
  };
}

export function formatPublicFolderShare(share) {
  return {
    shared: true,
    token: share.token,
    url: `/s/f/${share.token}`,
    folderPath: share.folderPath,
    title: share.title || share.folderPath.split('/').pop() || share.folderPath,
    allowCopy: Boolean(share.allowCopy),
    hasPassword: Boolean(share.hasPassword),
    lang: share.lang === 'en' ? 'en' : 'ru',
    customDomain: share.customDomain || null,
    expiresAt: share.expiresAt ? new Date(share.expiresAt).toISOString() : null,
  };
}

export function createVaultContext({
  repo,
  authRepo = null,
  objects,
  clock = () => Date.now(),
  generateId,
  onDiagnostic,
  eventBus = null,
  jobClient = null,
  thumbCacheDir = '',
  uploadTempDir = '',
  vapidSubject = 'mailto:admin@monos.local',
  reservedHosts = [],
  onCommentsChanged = null,
  onTitleChanged = null,
}) {
  if (typeof generateId !== 'function') {
    throw new CloudError(500, 'invalid_service_config', 'createVaultService requires an explicit generateId function');
  }
  const reservedHostSet = new Set(
    (Array.isArray(reservedHosts) ? reservedHosts : [])
      .map((h) => String(h || '').trim().toLowerCase())
      .filter(Boolean),
  );
  const diagnostic = typeof onDiagnostic === 'function' ? onDiagnostic : () => {};
  const hasIndex = Boolean(
    repo?.supportsIndex
    && typeof repo.upsertNoteIndex === 'function'
    && typeof repo.listStaleNotes === 'function'
    && typeof repo.pruneOrphanIndexEntries === 'function'
    && typeof repo.listIndexedNotes === 'function',
  );
  const indexedVaults = new Set();
  const indexedVaultCheckedAt = new Map();
  const INDEX_CHECK_TTL_MS = 60_000;
  const MAX_VAULT_ID_CACHE = 10_000;
  const vaultIdCache = new Map();
  const resolvedUploadTempDir = uploadTempDir || (thumbCacheDir ? path.join(path.dirname(thumbCacheDir), 'uploads') : '');
  const ocrQueue = [];
  const ocrSeen = new Set();
  let ocrRunning = false;
  let stopped = false;

  const readNow = () => readValidClock(clock, 'invalid_epoch', 'now must be a nonnegative safe-integer epoch milliseconds');
  const ensureVaultId = async (userId) => {
    if (userId && vaultIdCache.has(userId)) {
      const cached = vaultIdCache.get(userId);
      vaultIdCache.delete(userId);
      vaultIdCache.set(userId, cached);
      return cached;
    }
    const id = (await repo.ensureVault({ userId, vaultId: generateId() })).id;
    if (userId && id) {
      if (vaultIdCache.size >= MAX_VAULT_ID_CACHE) {
        const oldestKey = vaultIdCache.keys().next().value;
        vaultIdCache.delete(oldestKey);
      }
      vaultIdCache.set(userId, id);
    }
    return id;
  };

  async function enqueueOcr(vaultId, attachment) {
    if (stopped || !attachment?.blobId || !isOcrCandidate(attachment.name, attachment.mime)) return false;
    if (typeof repo?.upsertAttachmentText !== 'function') return false;
    if (jobClient && typeof jobClient.enqueueOcr === 'function') {
      if (await repo.getAttachmentText?.({ vaultId, blobId: attachment.blobId })) return false;
      try {
        return await jobClient.enqueueOcr({
          vaultId,
          blobId: attachment.blobId,
          name: attachment.name,
          mime: attachment.mime,
        });
      } catch {
        diagnostic('ocr_enqueue_failed');
        return false;
      }
    }
    const key = `${vaultId}:${attachment.blobId}`;
    if (ocrSeen.has(key) || await repo.getAttachmentText?.({ vaultId, blobId: attachment.blobId })) return false;
    ocrSeen.add(key);
    ocrQueue.push({ vaultId, blobId: attachment.blobId, name: attachment.name, mime: attachment.mime });
    void drainOcrQueue();
    return true;
  }

  async function drainOcrQueue() {
    if (ocrRunning || stopped) return;
    ocrRunning = true;
    try {
      while (!stopped && ocrQueue.length > 0) {
        const job = ocrQueue.shift();
        const key = `${job.vaultId}:${job.blobId}`;
        try {
          if (await repo.getAttachmentText?.({ vaultId: job.vaultId, blobId: job.blobId })) continue;
          const meta = typeof objects.getBlobMeta === 'function'
            ? await objects.getBlobMeta({ vaultId: job.vaultId, blobId: job.blobId })
            : null;
          const buffer = meta?.path ? null : await objects.getBlob({ vaultId: job.vaultId, blobId: job.blobId });
          if (!meta?.path && !buffer) {
            ocrSeen.delete(key);
            continue;
          }
          const result = await extractAttachmentText({
            filePath: meta?.path || '',
            buffer,
            name: job.name,
            mime: job.mime,
          });
          if (stopped) {
            ocrSeen.delete(key);
            break;
          }
          if (result.status !== 'skipped' && result.status !== 'unavailable') {
            await repo.upsertAttachmentText({ vaultId: job.vaultId, blobId: job.blobId, text: result.text, status: result.status, now: readNow() });
          } else {
            ocrSeen.delete(key);
          }
        } catch {
          ocrSeen.delete(key);
        }
      }
    } finally {
      ocrRunning = false;
    }
  }

  async function getOrCreateVapidKeys() {
    const existing = await repo.getAppKv?.('vapid_keys');
    if (existing?.publicKey && existing?.privateKeyJwk) {
      return { ...existing, subject: vapidSubject };
    }
    const generated = generateVapidKeys();
    await repo.setAppKv?.('vapid_keys', generated);
    return { ...generated, subject: vapidSubject };
  }

  function publishChange(userId, event) {
    if (!eventBus || !userId) return;
    try {
      eventBus.publish(userId, { type: 'vault_changed', ...event });
    } catch {
      // event fan-out must never break vault mutations
    }
  }

  async function emitNotification({
    userId,
    kind,
    actorEmail = '',
    noteId = null,
    noteTitle = '',
    shareId = null,
    noteShareId = null,
    folderPath = '',
    excerpt = '',
    now = readNow(),
  }) {
    if (!userId || typeof repo?.createNotification !== 'function') return null;
    try {
      const created = await repo.createNotification({
        id: generateId(),
        userId,
        kind,
        actorEmail,
        noteId,
        noteTitle,
        shareId,
        noteShareId,
        folderPath,
        excerpt: String(excerpt || '').slice(0, 240),
        now,
      });
      publishChange(userId, { kind: 'notifications_changed', notificationId: created.id });
      return created;
    } catch {
      return null;
    }
  }

  async function listMergedSharedUsers({ ownerVaultId, noteId, notePath }) {
    const [folderShares, directShares] = await Promise.all([
      repo.listFolderSharesCoveringPath?.({ ownerVaultId, notePath }),
      repo.listNoteUserSharesForNote?.({ ownerVaultId, noteId }),
    ]);
    const byUser = new Map();
    const upsert = (s, scope) => {
      const existing = byUser.get(s.targetUserId);
      if (!existing || (PERMISSION_RANK[s.permission] || 0) > (PERMISSION_RANK[existing.permission] || 0)) {
        byUser.set(s.targetUserId, { shareId: s.id, userId: s.targetUserId, email: s.targetEmail, permission: s.permission, scope });
      }
    };
    for (const s of (folderShares || [])) upsert(s, 'folder');
    for (const s of (directShares || [])) upsert(s, 'note');
    return [...byUser.values()];
  }

  async function resolveParticipantRecipients({ ownerVaultId, ownerUserId, ownerEmail = '', noteId, notePath }) {
    const [folderShares, directShares] = await Promise.all([
      repo.listFolderSharesCoveringPath?.({ ownerVaultId, notePath }),
      repo.listNoteUserSharesForNote?.({ ownerVaultId, noteId }),
    ]);
    const participants = new Map();
    if (ownerUserId) participants.set(ownerUserId, { userId: ownerUserId, email: ownerEmail, shareId: null, noteShareId: null });
    for (const s of (folderShares || [])) {
      const cur = participants.get(s.targetUserId);
      participants.set(s.targetUserId, { userId: s.targetUserId, email: s.targetEmail, shareId: s.id, noteShareId: cur?.noteShareId || null });
    }
    for (const s of (directShares || [])) {
      const cur = participants.get(s.targetUserId);
      participants.set(s.targetUserId, { userId: s.targetUserId, email: s.targetEmail, shareId: cur?.shareId || null, noteShareId: s.id });
    }
    return participants;
  }

  async function publishToNoteParticipants({ vaultId, ownerUserId, noteId, notePath, event, extraUserIds = [] }) {
    const participants = await resolveParticipantRecipients({ ownerVaultId: vaultId, ownerUserId, noteId, notePath });
    const recipients = new Set([...participants.keys(), ...extraUserIds.filter(Boolean)]);
    for (const recipientId of recipients) publishChange(recipientId, event);
    return participants;
  }

  async function deliverWebPushBatch({ subs, payload, vapid = null, nowMs = readNow(), fetchImpl = globalThis.fetch }) {
    if (!Array.isArray(subs) || subs.length === 0) return { sent: 0, failed: 0 };
    const resolvedVapid = vapid || await getOrCreateVapidKeys();
    let sent = 0;
    let failed = 0;
    for (const sub of subs) {
      try {
        const res = await sendWebPush({ subscription: sub, payload, vapid: resolvedVapid, nowMs, fetchImpl });
        if (res.ok) sent += 1;
        else {
          failed += 1;
          if (res.gone) await repo.deletePushSubscription?.({ endpoint: sub.endpoint });
        }
      } catch {
        failed += 1;
      }
    }
    return { sent, failed };
  }

  async function resolveVerifiedShareRecipient(email, ownerUserId, kindLabel = 'item') {
    if (!authRepo || typeof authRepo.findUserByEmail !== 'function') {
      throw new CloudError(500, 'sharing_unavailable', `${kindLabel === 'folder' ? 'Folder' : 'Note'} sharing is unavailable`);
    }
    const targetEmail = String(email || '').trim().toLowerCase();
    const targetUser = await authRepo.findUserByEmail(targetEmail);
    if (!targetUser) {
      throw new CloudError(404, 'user_not_found', 'No verified user found with that email');
    }
    const targetDisabled = typeof authRepo.isUserDisabled === 'function'
      ? await authRepo.isUserDisabled(targetUser.id)
      : Boolean(targetUser.disabledAt);
    if (targetDisabled || !Number.isInteger(targetUser.verifiedAt)) {
      throw new CloudError(404, 'user_not_found', 'No verified user found with that email');
    }
    if (targetUser.id === ownerUserId) {
      throw new CloudError(400, 'invalid_request', `Cannot share a ${kindLabel} with yourself`);
    }
    return targetUser;
  }

  async function syncNoteIndex(vaultId, record, rawContent) {
    if (!hasIndex || !record) return;
    try {
      const entry = extractNoteIndexEntry(record, rawContent);
      await repo.upsertNoteIndex({ vaultId, entry });
      if (typeof repo.upsertNoteEmbedding === 'function') {
        if (entry.locked || isClientE2eeNote(rawContent)) {
          await repo.deleteNoteEmbedding?.({ vaultId, noteId: record.id });
        } else {
          const textForEmbed = `${entry.title || ''}\n${(entry.tags || []).join(' ')}\n${entry.ftsBody || rawContent || ''}`;
          const vector = computeLocalEmbedding(textForEmbed);
          await repo.upsertNoteEmbedding({
            vaultId,
            noteId: record.id,
            indexedVersion: entry.indexedVersion,
            model: LOCAL_EMBEDDING_MODEL,
            dims: vector.length,
            vectorJson: JSON.stringify(vector),
            now: readNow(),
          });
        }
      }
    } catch {
      indexedVaultCheckedAt.delete(vaultId);
      diagnostic('note_index_update_failed');
    }
  }

  async function ensureVaultIndexed(vaultId, { force = false } = {}) {
    if (!hasIndex) return;
    const isProductionRepo = repo?.isMemoryAdapter === false;
    const nowMs = Date.now();
    if (!force && isProductionRepo) {
      const checkedAt = indexedVaultCheckedAt.get(vaultId);
      if (checkedAt && nowMs - checkedAt < INDEX_CHECK_TTL_MS) return;
    }
    const isInitial = !indexedVaults.has(vaultId);
    if (isInitial) await repo.pruneOrphanIndexEntries({ vaultId });
    const stale = await repo.listStaleNotes({ vaultId });
    for (const rec of stale) {
      try {
        const obj = await objects.getVersion({ vaultId, noteId: rec.id, version: rec.currentVersion });
        if (obj && typeof obj.content === 'string') await syncNoteIndex(vaultId, rec, obj.content);
      } catch {
        diagnostic('note_index_hydrate_failed');
      }
    }
    if (isInitial) indexedVaults.add(vaultId);
    if (isProductionRepo && stale.length === 0) indexedVaultCheckedAt.set(vaultId, nowMs);
  }

  async function readRawContent(vaultId, record) {
    const object = await objects.getVersion({ vaultId, noteId: record.id, version: record.currentVersion });
    if (!object || typeof object.content !== 'string') throw noteObjectMissing();
    return object.content;
  }

  async function readReadableContent(vaultId, record, sessionKey = '') {
    const raw = await readRawContent(vaultId, record);
    if (!isLockedNote(raw)) return { raw, content: raw, locked: false, unlocked: false, e2ee: false, lockSession: null };
    if (isClientE2eeNote(raw)) return { raw, content: '', locked: true, unlocked: false, e2ee: true, lockSession: null };
    const lockSession = sessionKey ? await repo.getLockSession?.({ sessionKey, vaultId, noteId: record.id }) : null;
    if (!lockSession) return { raw, content: '', locked: true, unlocked: false, e2ee: false, lockSession: null };
    try {
      const plaintext = readWithSession(raw, lockSession);
      return { raw, content: plaintext, locked: true, unlocked: true, lockSession };
    } catch {
      return { raw, content: '', locked: true, unlocked: false, lockSession: null };
    }
  }

  async function loadIndexedNotesForSession(vaultId, sessionKey = '') {
    await ensureVaultIndexed(vaultId);
    const items = await repo.listIndexedNotes({ vaultId });
    if (!sessionKey || typeof repo.listActiveLockSessionsForVault !== 'function') return items;
    const activeLocks = await repo.listActiveLockSessionsForVault({ sessionKey, vaultId });
    if (!activeLocks || activeLocks.length === 0) return items;
    const lockByNote = new Map(activeLocks.map((entry) => [entry.noteId, entry.lockSession]));
    const out = [];
    for (const item of items) {
      const lockSession = item.locked ? lockByNote.get(item.id) : null;
      if (!lockSession) { out.push(item); continue; }
      try {
        const plain = readWithSession(await readRawContent(vaultId, item), lockSession);
        out.push({ ...item, ...extractNoteIndexEntry(item, plain), locked: true, unlocked: true, indexed: true, content: plain });
      } catch {
        out.push(item);
      }
    }
    return out;
  }

  async function loadAllReadableNotes(vaultId, sessionKey = '') {
    const records = await repo.listAllNotes({ vaultId });
    return Promise.all(records.map(async (record) => {
      const r = await readReadableContent(vaultId, record, sessionKey);
      return { ...record, raw: r.raw, content: r.content, locked: r.locked, unlocked: r.unlocked, lockSession: r.lockSession };
    }));
  }

  async function loadNotesForQuery(vaultId, sessionKey = '') {
    return hasIndex ? loadIndexedNotesForSession(vaultId, sessionKey) : loadAllReadableNotes(vaultId, sessionKey);
  }

  async function cleanupNewObject({ vaultId, noteId, version }) {
    try {
      await objects.deleteVersion({ vaultId, noteId, version });
    } catch {
      diagnostic('note_orphan_cleanup_failed');
    }
  }

  async function writeVersionedNote({ vaultId, noteId, baseVersion, storedContent, now, summary = 'edited' }) {
    const nextVersion = generateId();
    await objects.putVersion({ vaultId, noteId, version: nextVersion, content: storedContent });
    let result;
    try {
      result = await repo.compareAndSwapNote({ vaultId, noteId, baseVersion, nextVersion, now, summary });
    } catch (err) {
      await cleanupNewObject({ vaultId, noteId, version: nextVersion });
      throw err;
    }
    if (result.status === 'missing') {
      await cleanupNewObject({ vaultId, noteId, version: nextVersion });
      throw noteNotFound();
    }
    if (result.status === 'conflict') {
      await cleanupNewObject({ vaultId, noteId, version: nextVersion });
      throw new NoteChangedError(result.note.currentVersion);
    }
    if (Array.isArray(result.prunedVersions)) {
      for (const oldVer of result.prunedVersions) {
        await cleanupNewObject({ vaultId, noteId, version: oldVer });
      }
    }
    await syncNoteIndex(vaultId, result.note, storedContent);
    return result.note;
  }

  async function relinkVault(vaultId, renames, now, sessionKey = '') {
    if (!renames.length) return { updatedLinks: 0, failedPaths: [] };
    let all;
    if (hasIndex && typeof repo.listLinkingCandidateNotes === 'function') {
      await ensureVaultIndexed(vaultId);
      const targets = new Set();
      for (const { oldPath } of renames) {
        const clean = String(oldPath || '').toLowerCase();
        const noExt = clean.replace(/\.md$/i, '');
        const stem = noteStemOf(oldPath).toLowerCase();
        if (clean) targets.add(clean);
        if (noExt) targets.add(noExt);
        if (stem) targets.add(stem);
      }
      const candidates = await repo.listLinkingCandidateNotes({ vaultId });
      const matched = candidates.filter((cand) => Array.isArray(cand.links) && cand.links.some((l) => {
        const raw = String(l?.target || '').replace(/^notes\/?/, '').trim().toLowerCase();
        if (!raw) return false;
        return targets.has(raw) || targets.has(raw.replace(/\.md$/i, ''));
      }));
      const activeLocks = sessionKey && typeof repo.listActiveLockSessionsForVault === 'function'
        ? (await repo.listActiveLockSessionsForVault({ sessionKey, vaultId })) || []
        : [];
      const seenIds = new Set(matched.map((c) => c.id));
      const extras = [];
      for (const entry of activeLocks) {
        if (seenIds.has(entry.noteId)) continue;
        const rec = await repo.findNote({ vaultId, noteId: entry.noteId });
        if (rec) {
          seenIds.add(rec.id);
          extras.push(rec);
        }
      }
      all = await Promise.all([...matched, ...extras].map(async (record) => {
        const r = await readReadableContent(vaultId, record, sessionKey);
        return { ...record, raw: r.raw, content: r.content, locked: r.locked, unlocked: r.unlocked, lockSession: r.lockSession };
      }));
    } else {
      all = await loadAllReadableNotes(vaultId, sessionKey);
    }
    let updatedLinks = 0;
    const failedPaths = [];
    for (const note of all) {
      if (note.locked && !note.unlocked) continue;
      const nextPlain = relinkContentForRenames(note.content, renames);
      if (nextPlain === null) continue;
      const stored = note.locked ? sealWithSession(nextPlain, note.lockSession) : nextPlain;
      try {
        await writeVersionedNote({ vaultId, noteId: note.id, baseVersion: note.currentVersion, storedContent: stored, now, summary: 'relinked' });
        updatedLinks += 1;
      } catch {
        failedPaths.push(displayPathOf(note.path));
      }
    }
    return { updatedLinks, failedPaths };
  }

  async function resolveNoteAccess({
    userId,
    noteId,
    shareId = '',
    noteShareId = '',
    minPermission = 'read',
    allowLocked = false,
  }) {
    const checkMin = (isOwner, permission, deniedMsg) => {
      if (isOwner) return;
      if (minPermission === 'write' && permission !== 'write') {
        throw new CloudError(403, 'forbidden', deniedMsg);
      }
      if (minPermission === 'comment' && !canCommentPermission(permission)) {
        throw new CloudError(403, 'forbidden', deniedMsg);
      }
    };

    let share = null;
    let vaultId;
    let ownerUserId;
    let ownerEmail = '';
    let record;
    let permission = 'write';
    let canWrite = true;

    if (noteShareId) {
      share = await repo.findNoteUserShareById?.(noteShareId);
      if (!share || (share.targetUserId !== userId && share.ownerUserId !== userId)) {
        throw new CloudError(404, 'not_found', 'Shared note not found');
      }
      const isOwner = share.ownerUserId === userId;
      permission = isOwner ? 'write' : share.permission;
      canWrite = isOwner || canCommentPermission(share.permission);
      checkMin(isOwner, share.permission, minPermission === 'write' ? 'This shared note does not allow editing' : 'This shared note is read-only');
      vaultId = share.ownerVaultId;
      ownerUserId = share.ownerUserId;
      ownerEmail = share.ownerEmail || '';
      record = await repo.findNote({ vaultId, noteId: share.noteId });
      if (!record) throw noteNotFound();
    } else if (shareId) {
      share = await repo.findFolderShareById?.(shareId);
      if (!share || (share.targetUserId !== userId && share.ownerUserId !== userId)) {
        throw new CloudError(404, 'not_found', 'Shared folder not found');
      }
      const isOwner = share.ownerUserId === userId;
      permission = isOwner ? 'write' : share.permission;
      canWrite = isOwner || canCommentPermission(share.permission);
      checkMin(isOwner, share.permission, 'This shared folder is read-only');
      vaultId = share.ownerVaultId;
      ownerUserId = share.ownerUserId;
      ownerEmail = share.ownerEmail || '';
      if (noteId) {
        record = await repo.findNote({ vaultId, noteId });
        if (!record || !record.path.startsWith(`${share.folderPath}/`)) throw noteNotFound();
      }
    } else {
      vaultId = await ensureVaultId(userId);
      ownerUserId = userId;
      record = await repo.findNote({ vaultId, noteId });
      if (!record) throw noteNotFound();
    }

    let raw = null;
    if (record) {
      raw = await readRawContent(vaultId, record);
      if (!allowLocked && isLockedNote(raw)) throw lockedError();
    }

    return { share, vaultId, ownerUserId, ownerEmail, record, raw, permission, canWrite };
  }

  async function createInlineImageResolver(vaultId, notes) {
    const allAtts = await repo.listAttachments({ vaultId });
    const dataUriByName = new Map();
    for (const n of notes) {
      const noteDir = noteFolderOf(n.path);
      for (const ref of extractAttachmentRefs(n.content)) {
        if (dataUriByName.has(ref)) continue;
        const candidate = noteDir ? `${noteDir}/_attachments/${ref}` : `_attachments/${ref}`;
        const item = allAtts.find((a) => a.path === candidate) || allAtts.find((a) => a.name === ref);
        if (!item || !item.mime?.startsWith('image/') || item.size > 4 * 1024 * 1024) continue;
        const blob = await objects.getBlob({ vaultId, blobId: item.blobId });
        if (blob) dataUriByName.set(ref, `data:${item.mime};base64,${blob.toString('base64')}`);
      }
    }
    return (rawUrl) => {
      const stripped = String(rawUrl || '').split('?')[0].split('#')[0];
      let decoded = stripped;
      try { decoded = decodeURIComponent(stripped); } catch { decoded = stripped; }
      const m = /(?:^|\/)_attachments\/([^/]+)$/i.exec(decoded);
      return m && dataUriByName.has(m[1]) ? dataUriByName.get(m[1]) : null;
    };
  }

  function assertNotStopped() {
    return !stopped;
  }

  return {
    repo,
    authRepo,
    objects,
    generateId,
    diagnostic,
    eventBus,
    jobClient,
    thumbCacheDir,
    uploadTempDir: resolvedUploadTempDir,
    reservedHostSet,
    hasIndex,
    onCommentsChanged,
    onTitleChanged,
    readNow,
    ensureVaultId,
    enqueueOcr,
    ocrQueue,
    ocrSeen,
    getOrCreateVapidKeys,
    publishChange,
    emitNotification,
    listMergedSharedUsers,
    resolveParticipantRecipients,
    publishToNoteParticipants,
    deliverWebPushBatch,
    resolveVerifiedShareRecipient,
    syncNoteIndex,
    ensureVaultIndexed,
    readRawContent,
    readReadableContent,
    loadIndexedNotesForSession,
    loadAllReadableNotes,
    loadNotesForQuery,
    cleanupNewObject,
    writeVersionedNote,
    relinkVault,
    resolveNoteAccess,
    createInlineImageResolver,
    isRunning: assertNotStopped,
    stopBackgroundJobs() {
      stopped = true;
      ocrQueue.length = 0;
    },
    getNoteTitle(raw, notePath) {
      return parseFrontmatter(raw).title || noteStemOf(notePath);
    },
  };
}
