import { CloudError } from '../../errors.js';
import { parseFrontmatter, replaceFrontmatterBody, splitFrontmatter, upsertFrontmatter } from '../../../../../webui/frontend/src/lib/frontmatter.js';
import { cardExcerpt } from '../../../../../webui/frontend/src/lib/card-excerpt.js';
import { displayPathOf, stripNotesPrefix, validatePortableFolderPath, validatePortableNotePath } from '../path.js';
import { presentNoteDetail, presentNoteSummary, presentNoteSummaryFromIndex } from '../presenter.js';
import { setFrontmatterKey, updateMetadataInContent } from '../frontmatter-ops.js';
import { isClientE2eeNote, isLockedNote, lockContent, readWithSession, sealWithSession, unlockContent } from '../lock.js';
import {
  NoteChangedError,
  assertPagination,
  filterAndSortSummaries,
  lockedError,
  noteExists,
  noteFolderOf,
  noteNotFound,
  noteStemOf,
  sanitizeSegment,
  uniquePortablePath,
} from './vault-context.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createNotesService(ctx) {
  const {
    repo,
    objects,
    generateId,
    diagnostic,
    hasIndex,
    onTitleChanged,
    readNow,
    ensureVaultId,
    publishChange,
    listMergedSharedUsers,
    syncNoteIndex,
    readRawContent,
    readReadableContent,
    loadIndexedNotesForSession,
    loadAllReadableNotes,
    cleanupNewObject,
    writeVersionedNote,
    relinkVault,
    publishToNoteParticipants,
  } = ctx;

  async function mutateUnlockedNote({ userId, noteId, sessionKey = '', summary, baseVersion = null, transform }) {
    const now = readNow();
    const vaultId = await ensureVaultId(userId);
    const existing = await repo.findNote({ vaultId, noteId });
    if (!existing) throw noteNotFound();
    const r = await readReadableContent(vaultId, existing, sessionKey);
    if (r.locked && !r.unlocked) throw lockedError();
    const nextPlain = transform(r.content, existing);
    const storedContent = r.locked ? sealWithSession(nextPlain, r.lockSession) : nextPlain;
    const updated = await writeVersionedNote({
      vaultId,
      noteId,
      baseVersion: baseVersion || existing.currentVersion,
      storedContent,
      now,
      summary,
    });
    return { vaultId, existing, r, nextPlain, updated };
  }

  async function createNoteWithStatus({ userId, path: notePath, content, title, category = '', tags = [], openIfExists = false }) {
    let validPath;
    let storedContent;
    if (notePath !== undefined) {
      validPath = validatePortableNotePath(notePath);
      storedContent = typeof content === 'string' ? content : '';
    } else {
      const cleanTitle = sanitizeSegment(title);
      if (!cleanTitle) throw new CloudError(400, 'invalid_path', 'Invalid note title');
      const cleanCategory = stripNotesPrefix(category);
      if (cleanCategory) validatePortableFolderPath(cleanCategory);
      validPath = validatePortableNotePath(cleanCategory ? `${cleanCategory}/${cleanTitle}.md` : `${cleanTitle}.md`);
      storedContent = upsertFrontmatter(typeof content === 'string' ? content : '', {
        title: cleanTitle,
        category: cleanCategory,
        tags: Array.isArray(tags) ? tags : [],
        pinned: false,
      });
    }

    const now = readNow();
    const vaultId = await ensureVaultId(userId);
    if (openIfExists) {
      const existing = await repo.findNoteByPath({ vaultId, path: validPath });
      if (existing) return { note: presentNoteDetail(existing, await readRawContent(vaultId, existing)), existed: true };
    }

    const noteId = generateId();
    const version = generateId();
    await objects.putVersion({ vaultId, noteId, version, content: storedContent });
    let result;
    try {
      result = await repo.insertNote({ vaultId, noteId, path: validPath, currentVersion: version, now, summary: 'created' });
    } catch (err) {
      await cleanupNewObject({ vaultId, noteId, version });
      throw err;
    }
    if (result.status === 'exists') {
      await cleanupNewObject({ vaultId, noteId, version });
      if (openIfExists) return { note: presentNoteDetail(result.note, await readRawContent(vaultId, result.note)), existed: true };
      throw noteExists();
    }
    await syncNoteIndex(vaultId, result.note, storedContent);
    publishChange(userId, { kind: 'note_created', noteId: result.note.id, path: displayPathOf(result.note.path), version: result.note.currentVersion });
    return { note: presentNoteDetail(result.note, await readRawContent(vaultId, result.note)), existed: false };
  }

  async function createNote(args) {
    return (await createNoteWithStatus(args)).note;
  }

  async function createUniqueNote({ userId, desiredPath, content, style = 'parens', maxAttempts = 50 }) {
    const dir = noteFolderOf(desiredPath);
    const stem = noteStemOf(desiredPath);
    for (let i = 1; i <= maxAttempts; i += 1) {
      const nextBase = i === 1 ? `${stem}.md` : (style === 'space' ? `${stem} ${i}.md` : `${stem} (${i}).md`);
      const candidate = dir ? `${dir}/${nextBase}` : nextBase;
      try {
        return await createNote({ userId, path: candidate, content });
      } catch (err) {
        if (err instanceof CloudError && err.code === 'note_exists') continue;
        throw err;
      }
    }
    throw new CloudError(409, 'note_exists', 'Could not choose a unique path for the note');
  }

  async function saveCollabField({ vaultId, noteId, userId, summary, transform }) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const now = readNow();
      const record = await repo.findNote({ vaultId, noteId });
      if (!record) throw noteNotFound();
      const raw = await readRawContent(vaultId, record);
      if (isLockedNote(raw)) throw lockedError();
      const built = transform(raw, record);
      if (built.unchanged) return built.result;
      try {
        const updated = await writeVersionedNote({ vaultId, noteId, baseVersion: record.currentVersion, storedContent: built.nextFull, now, summary });
        await publishToNoteParticipants({
          vaultId,
          ownerUserId: userId,
          noteId: updated.id,
          notePath: updated.path,
          event: { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion },
        });
        return { ...built.result, version: updated.currentVersion, updatedAt: updated.updatedAt };
      } catch (err) {
        if (err instanceof NoteChangedError && attempt === 0) continue;
        throw err;
      }
    }
    return null;
  }

  return {
    createNote,
    createNoteWithStatus,
    createUniqueNote,

    async getVault({ userId }) {
      return { id: await ensureVaultId(userId) };
    },

    async listNotes({ userId, limit, offset, sort = 'recent', tag = '', favorite = false, folder = '', direct = false, sessionKey = '' }) {
      assertPagination(limit, offset);
      const vaultId = await ensureVaultId(userId);
      if (hasIndex) {
        if (typeof repo.queryIndexedNotes === 'function') {
          const activeLocks = sessionKey && typeof repo.listActiveLockSessionsForVault === 'function'
            ? (await repo.listActiveLockSessionsForVault({ sessionKey, vaultId })) || []
            : [];
          if (activeLocks.length === 0) {
            await ctx.ensureVaultIndexed(vaultId);
            const page = await repo.queryIndexedNotes({ vaultId, folder, direct, tag, favorite, sort, limit, offset });
            return { notes: page.notes.map(presentNoteSummaryFromIndex), total: page.total };
          }
        }
        const all = await loadIndexedNotesForSession(vaultId, sessionKey);
        const items = filterAndSortSummaries(all.map(presentNoteSummaryFromIndex), { tag, favorite, sort, folder, direct });
        return { notes: items.slice(offset, offset + limit), total: items.length };
      }
      if (!tag && !favorite && !folder && !direct && sort === 'recent') {
        const page = await repo.listNotes({ vaultId, limit, offset });
        const notes = await Promise.all(page.notes.map(async (record) => {
          const r = await readReadableContent(vaultId, record, sessionKey);
          const meta = await repo.getNoteExtras?.({ vaultId, noteId: record.id });
          return presentNoteSummary({ ...record, ...(meta || {}) }, r.content, { locked: r.locked, unlocked: r.unlocked });
        }));
        return { notes, total: page.total };
      }
      const all = await loadAllReadableNotes(vaultId, sessionKey);
      const rawItems = await Promise.all(all.map(async (n) => {
        const meta = await repo.getNoteExtras?.({ vaultId, noteId: n.id });
        return presentNoteSummary({ ...n, ...(meta || {}) }, n.content, { locked: n.locked, unlocked: n.unlocked });
      }));
      const items = filterAndSortSummaries(rawItems, { tag, favorite, sort, folder, direct });
      return { notes: items.slice(offset, offset + limit), total: items.length };
    },

    async countNotes({ userId, tag = '', favorite = false, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      if (!tag && !favorite) {
        if (typeof repo.countNotes === 'function') return repo.countNotes({ vaultId });
        return (await repo.listAllNotes({ vaultId })).length;
      }
      const items = hasIndex
        ? (await loadIndexedNotesForSession(vaultId, sessionKey)).map(presentNoteSummaryFromIndex)
        : (await loadAllReadableNotes(vaultId, sessionKey)).map((n) => presentNoteSummary(n, n.content, { locked: n.locked, unlocked: n.unlocked }));
      return filterAndSortSummaries(items, { tag, favorite }).length;
    },

    async readNote({ userId, noteId, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const record = await repo.findNote({ vaultId, noteId });
      if (!record) {
        if (await repo.findTrashedNote?.({ vaultId, noteId })) throw new CloudError(410, 'trashed', 'Note is in trash');
        throw noteNotFound();
      }
      const r = await readReadableContent(vaultId, record, sessionKey);
      const hasExtras = Object.prototype.hasOwnProperty.call(record, 'color')
        && Object.prototype.hasOwnProperty.call(record, 'lastOpened');
      const meta = hasExtras ? null : await repo.getNoteExtras?.({ vaultId, noteId: record.id });
      const detail = presentNoteDetail({ ...record, ...(meta || {}) }, r.content, {
        locked: r.locked,
        unlocked: r.unlocked,
        e2ee: r.e2ee,
        ciphertext: r.e2ee ? r.raw : undefined,
      });
      if (!r.locked && !r.e2ee) {
        const [mergedShared, openCommentsCount] = await Promise.all([
          listMergedSharedUsers({ ownerVaultId: vaultId, noteId: record.id, notePath: record.path }),
          Promise.resolve(repo.countOpenNoteComments?.({ vaultId, noteId: record.id })).then((c) => c || 0),
        ]);
        if (mergedShared.length > 0) {
          detail.sharedWith = mergedShared.map((s) => ({ shareId: s.shareId, userId: s.userId, email: s.email, permission: s.permission }));
        }
        if (openCommentsCount > 0) detail.openCommentsCount = openCommentsCount;
      }
      return detail;
    },

    async resolveNoteId({ userId, target }) {
      const vaultId = await ensureVaultId(userId);
      const raw = String(target ?? '').trim();
      if (!raw) throw noteNotFound();
      let record;
      if (UUID_RE.test(raw)) {
        record = await repo.findNote({ vaultId, noteId: raw });
        if (!record) {
          if (await repo.findTrashedNote?.({ vaultId, noteId: raw })) throw new CloudError(410, 'trashed', 'Note is in trash');
          throw noteNotFound();
        }
      } else {
        let clean = stripNotesPrefix(raw);
        if (!clean.toLowerCase().endsWith('.md')) clean = `${clean}.md`;
        record = await repo.findNoteByPath({ vaultId, path: validatePortableNotePath(clean) });
        if (!record) throw noteNotFound();
      }
      return { id: record.id, path: displayPathOf(record.path), portablePath: record.path, currentVersion: record.currentVersion };
    },

    async resolveTrashedNoteId({ userId, target }) {
      const vaultId = await ensureVaultId(userId);
      const raw = String(target ?? '').trim();
      if (!raw) throw noteNotFound();
      if (UUID_RE.test(raw)) {
        if (!await repo.findTrashedNote?.({ vaultId, noteId: raw })) throw noteNotFound();
        return raw;
      }
      let clean = stripNotesPrefix(raw);
      if (!clean.toLowerCase().endsWith('.md')) clean = `${clean}.md`;
      const items = await repo.listTrashedNotes({ vaultId, limit: 1000 });
      const hit = items.find((item) => item.originalPath === clean) || items.find((item) => item.originalPath.toLowerCase() === clean.toLowerCase());
      if (!hit) throw noteNotFound();
      return hit.id;
    },

    async updateNote({ userId, noteId, content, baseVersion, sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const r = await readReadableContent(vaultId, existing, sessionKey);
      if (r.e2ee && isClientE2eeNote(content)) {
        const updated = await writeVersionedNote({ vaultId, noteId, baseVersion, storedContent: content, now, summary: 'e2ee_edited' });
        await repo.deleteNoteShareByNoteId?.({ vaultId, noteId });
        publishChange(userId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
        return presentNoteDetail(updated, '', { locked: true, unlocked: false, e2ee: true, ciphertext: content });
      }
      if (r.locked && !r.unlocked) throw lockedError();
      const storedContent = r.locked ? sealWithSession(content, r.lockSession) : content;
      const updated = await writeVersionedNote({ vaultId, noteId, baseVersion, storedContent, now, summary: 'edited' });
      const becomingE2ee = isClientE2eeNote(storedContent);
      if (becomingE2ee) await repo.deleteNoteShareByNoteId?.({ vaultId, noteId });
      publishChange(userId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
      return becomingE2ee
        ? presentNoteDetail(updated, '', { locked: true, unlocked: false, e2ee: true, ciphertext: storedContent })
        : presentNoteDetail(updated, content, { locked: r.locked, unlocked: r.unlocked });
    },

    async replaceE2eeNote({ userId, noteId, content, baseVersion }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      if (!isClientE2eeNote(await readRawContent(vaultId, existing))) {
        throw new CloudError(400, 'not_e2ee', 'Note is not client-side E2EE encrypted');
      }
      const updated = await writeVersionedNote({ vaultId, noteId, baseVersion, storedContent: content, now, summary: 'e2ee_decrypted' });
      const e2ee = isClientE2eeNote(content);
      publishChange(userId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
      return presentNoteDetail(updated, e2ee ? '' : content, { locked: e2ee, unlocked: false, e2ee, ciphertext: e2ee ? content : undefined });
    },

    async updateMetadata({ userId, noteId, patch, sessionKey = '' }) {
      const { vaultId, r, nextPlain, updated } = await mutateUnlockedNote({
        userId,
        noteId,
        sessionKey,
        summary: 'metadata',
        baseVersion: patch.baseVersion || null,
        transform: (plain) => updateMetadataInContent(patch.content !== undefined ? patch.content : plain, patch),
      });
      const prevTitle = parseFrontmatter(r.content).title || '';
      const nextTitle = parseFrontmatter(nextPlain).title || '';
      if (nextTitle && nextTitle !== prevTitle) {
        try { onTitleChanged?.(vaultId, updated.id, nextTitle); } catch { /* ignore */ }
      }
      publishChange(userId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
      return presentNoteDetail(updated, nextPlain, { locked: r.locked, unlocked: r.unlocked });
    },

    async setProperty({ userId, noteId, key, type, value, remove = false, sessionKey = '' }) {
      const { r, nextPlain, updated } = await mutateUnlockedNote({
        userId,
        noteId,
        sessionKey,
        summary: 'property',
        transform: (plain) => setFrontmatterKey(plain, key, value, { remove, type }),
      });
      publishChange(userId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
      return presentNoteDetail(updated, nextPlain, { locked: r.locked, unlocked: r.unlocked });
    },

    async setNoteColor({ userId, noteId, color }) {
      const vaultId = await ensureVaultId(userId);
      const updated = await repo.setNoteColor({ vaultId, noteId, color });
      if (!updated) throw noteNotFound();
      publishChange(userId, { kind: 'note_color', noteId: updated.id, path: displayPathOf(updated.path) });
      return { id: updated.id, path: displayPathOf(updated.path), color: updated.color };
    },

    async touchNote({ userId, noteId }) {
      const vaultId = await ensureVaultId(userId);
      const updated = await repo.touchNote({ vaultId, noteId, now: readNow() });
      if (!updated) throw noteNotFound();
      return { id: updated.id, path: displayPathOf(updated.path), lastOpened: updated.lastOpened };
    },

    async renameNote({ userId, noteId, newName, sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const cleanName = sanitizeSegment(newName).replace(/\.md$/i, '');
      if (!cleanName) throw new CloudError(400, 'invalid_path', 'Invalid note name');
      const dir = noteFolderOf(existing.path);
      const newPath = validatePortableNotePath(dir ? `${dir}/${cleanName}.md` : `${cleanName}.md`);
      if (newPath === existing.path) {
        const r = await readReadableContent(vaultId, existing, sessionKey);
        return { note: presentNoteDetail(existing, r.content, { locked: r.locked, unlocked: r.unlocked }), updatedLinks: 0, failedPaths: [] };
      }
      const moved = await repo.updateNotePath({ vaultId, noteId, newPath, now });
      if (moved.status === 'exists') throw noteExists();
      if (moved.status === 'missing') throw noteNotFound();
      const r = await readReadableContent(vaultId, moved.note, sessionKey);
      let note = moved.note;
      let plain = r.content;
      if (!r.locked || r.unlocked) {
        const fm = parseFrontmatter(r.content);
        if (fm.title) {
          plain = upsertFrontmatter(r.content, { ...fm, title: cleanName });
          const stored = r.locked ? sealWithSession(plain, r.lockSession) : plain;
          note = await writeVersionedNote({ vaultId, noteId, baseVersion: note.currentVersion, storedContent: stored, now, summary: 'renamed' });
          try { onTitleChanged?.(vaultId, note.id, cleanName); } catch { /* ignore */ }
        }
      }
      const linkInfo = await relinkVault(vaultId, [{ oldPath: moved.oldPath, newPath }], now, sessionKey);
      publishChange(userId, { kind: 'note_renamed', noteId: note.id, path: displayPathOf(note.path), version: note.currentVersion });
      return { note: presentNoteDetail(note, plain, { locked: r.locked, unlocked: r.unlocked }), ...linkInfo };
    },

    async moveNote({ userId, noteId, targetFolder, sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const cleanFolder = stripNotesPrefix(targetFolder);
      if (cleanFolder) validatePortableFolderPath(cleanFolder);
      const fileName = existing.path.split('/').pop();
      const newPath = validatePortableNotePath(cleanFolder ? `${cleanFolder}/${fileName}` : fileName);
      if (newPath === existing.path) {
        const r = await readReadableContent(vaultId, existing, sessionKey);
        return { note: presentNoteDetail(existing, r.content, { locked: r.locked, unlocked: r.unlocked }), updatedLinks: 0, failedPaths: [] };
      }
      const moved = await repo.updateNotePath({ vaultId, noteId, newPath, now });
      if (moved.status === 'exists') throw noteExists();
      const r = await readReadableContent(vaultId, moved.note, sessionKey);
      let note = moved.note;
      let plain = r.content;
      if (!r.locked || r.unlocked) {
        const fm = parseFrontmatter(r.content);
        plain = upsertFrontmatter(r.content, { ...fm, category: cleanFolder });
        const stored = r.locked ? sealWithSession(plain, r.lockSession) : plain;
        note = await writeVersionedNote({ vaultId, noteId, baseVersion: note.currentVersion, storedContent: stored, now, summary: 'moved' });
      }
      const linkInfo = await relinkVault(vaultId, [{ oldPath: moved.oldPath, newPath }], now, sessionKey);
      publishChange(userId, { kind: 'note_moved', noteId: note.id, path: displayPathOf(note.path), version: note.currentVersion });
      return { note: presentNoteDetail(note, plain, { locked: r.locked, unlocked: r.unlocked }), ...linkInfo };
    },

    async duplicateNote({ userId, noteId, suffix = 'copy', sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const r = await readReadableContent(vaultId, existing, sessionKey);
      if (r.locked && !r.unlocked) throw lockedError();
      const dir = noteFolderOf(existing.path);
      const cleanSuffix = sanitizeSegment(suffix) || 'copy';
      const targetPath = await uniquePortablePath(repo, vaultId, `${dir ? `${dir}/` : ''}${noteStemOf(existing.path)} (${cleanSuffix}).md`);
      const nextStem = noteStemOf(targetPath);
      const fm = parseFrontmatter(r.content);
      const nextPlain = fm.title ? upsertFrontmatter(r.content, { ...fm, title: nextStem }) : r.content;
      const newId = generateId();
      const version = generateId();
      await objects.putVersion({ vaultId, noteId: newId, version, content: nextPlain });
      const created = await repo.insertNote({ vaultId, noteId: newId, path: targetPath, currentVersion: version, now, summary: 'duplicated' });
      await syncNoteIndex(vaultId, created.note, nextPlain);
      publishChange(userId, { kind: 'note_created', noteId: created.note.id, path: displayPathOf(created.note.path), version: created.note.currentVersion });
      return presentNoteDetail(created.note, nextPlain);
    },

    async deleteNote({ userId, noteId, permanent = false, sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      if (permanent) {
        const removed = await repo.deleteNotePermanently({ vaultId, noteId })
          || await repo.deleteTrashedNotePermanently({ vaultId, noteId });
        if (!removed) throw noteNotFound();
        if (typeof objects.deleteAllNoteVersions === 'function') {
          try { await objects.deleteAllNoteVersions({ vaultId, noteId }); } catch { diagnostic('note_orphan_cleanup_failed'); }
        } else {
          for (const v of removed.versions) await cleanupNewObject({ vaultId, noteId, version: v });
        }
        if (sessionKey) await repo.deleteLockSession?.({ sessionKey, vaultId, noteId });
        await repo.deleteNoteEmbedding?.({ vaultId, noteId });
        publishChange(userId, { kind: 'note_deleted', noteId, permanent: true });
        return { deleted: true, permanent: true, id: noteId };
      }
      const trashed = await repo.trashNote({ vaultId, noteId, now });
      if (!trashed) throw noteNotFound();
      await repo.deleteNoteEmbedding?.({ vaultId, noteId });
      publishChange(userId, { kind: 'note_trashed', noteId: trashed.id, path: displayPathOf(trashed.originalPath) });
      return { deleted: true, permanent: false, id: trashed.id, path: displayPathOf(trashed.originalPath) };
    },

    async bulkAction({ userId, ids = [], action, targetFolder = '', color = null, permanent = false, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const changed = [];
      const failed = [];
      const uniqueIds = [...new Set(ids.filter((id) => typeof id === 'string' && id.trim()))];
      for (const noteId of uniqueIds) {
        try {
          if (action === 'color') {
            const updated = await repo.setNoteColor({ vaultId, noteId, color });
            if (!updated) throw noteNotFound();
            changed.push(noteId);
          } else if (action === 'delete') {
            if (permanent) {
              const removed = await repo.deleteNotePermanently({ vaultId, noteId })
                || await repo.deleteTrashedNotePermanently({ vaultId, noteId });
              if (!removed) throw noteNotFound();
              await repo.deleteNoteEmbedding?.({ vaultId, noteId });
            } else {
              const trashed = await repo.trashNote({ vaultId, noteId, now: readNow() });
              if (!trashed) throw noteNotFound();
              await repo.deleteNoteEmbedding?.({ vaultId, noteId });
            }
            changed.push(noteId);
          } else if (action === 'move') {
            const existing = await repo.findNote({ vaultId, noteId });
            if (!existing) throw noteNotFound();
            const cleanFolder = stripNotesPrefix(targetFolder);
            if (cleanFolder) validatePortableFolderPath(cleanFolder);
            const fileName = existing.path.split('/').pop();
            const newPath = validatePortableNotePath(cleanFolder ? `${cleanFolder}/${fileName}` : fileName);
            if (newPath !== existing.path) {
              const moved = await repo.updateNotePath({ vaultId, noteId, newPath, now: readNow() });
              if (moved.status === 'exists') throw noteExists();
              if (moved.status === 'missing') throw noteNotFound();
              const r = await readReadableContent(vaultId, moved.note, sessionKey);
              if (!r.locked || r.unlocked) {
                const fm = parseFrontmatter(r.content);
                const plain = upsertFrontmatter(r.content, { ...fm, category: cleanFolder });
                const stored = r.locked ? sealWithSession(plain, r.lockSession) : plain;
                await writeVersionedNote({ vaultId, noteId, baseVersion: moved.note.currentVersion, storedContent: stored, now: readNow(), summary: 'moved' });
              }
              await relinkVault(vaultId, [{ oldPath: moved.oldPath, newPath }], readNow(), sessionKey);
            }
            changed.push(noteId);
          } else {
            throw new CloudError(400, 'invalid_action', 'Unsupported bulk action');
          }
        } catch (err) {
          failed.push({ id: noteId, code: err?.code || 'failed' });
        }
      }
      if (changed.length > 0) {
        publishChange(userId, { kind: action === 'delete' ? 'note_trashed' : action === 'color' ? 'note_color' : 'note_moved' });
      }
      return { changed, failed };
    },

    async getE2eeKeyring({ userId }) {
      if (typeof repo.getE2eeKeyring !== 'function') return null;
      return repo.getE2eeKeyring({ userId });
    },

    async setE2eeKeyring({ userId, version = 1, wrappedByPassphrase, wrappedByRecovery, recoveryHint = '' }) {
      if (typeof repo.setE2eeKeyring !== 'function') {
        throw new CloudError(501, 'not_supported', 'E2EE keyring storage is unavailable');
      }
      return repo.setE2eeKeyring({
        userId,
        version,
        wrappedByPassphraseJson: JSON.stringify(wrappedByPassphrase),
        wrappedByRecoveryJson: JSON.stringify(wrappedByRecovery),
        recoveryHint,
        now: readNow(),
      });
    },

    async listTrash({ userId, limit = 200 }) {
      const vaultId = await ensureVaultId(userId);
      const trashed = await repo.listTrashedNotes({ vaultId, limit });
      return Promise.all(trashed.map(async (record) => {
        const raw = await objects.getVersion({ vaultId, noteId: record.id, version: record.currentVersion });
        const content = raw?.content ?? '';
        const locked = isLockedNote(content);
        const fm = locked ? { title: '' } : parseFrontmatter(content);
        const stem = noteStemOf(record.originalPath);
        const iso = new Date(record.deletedAt).toISOString();
        return {
          id: record.id,
          path: displayPathOf(record.originalPath),
          originalPath: displayPathOf(record.originalPath),
          name: fm.title || stem,
          excerpt: locked ? '' : cardExcerpt(content, 240, fm.title || stem),
          deletedAt: iso,
          trashedAt: iso,
          locked,
        };
      }));
    },

    async restoreTrash({ userId, noteId }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const trashed = await repo.findTrashedNote({ vaultId, noteId });
      if (!trashed) throw noteNotFound();
      let targetPath = trashed.originalPath;
      if (await repo.findNoteByPath({ vaultId, path: targetPath })) {
        const dir = noteFolderOf(targetPath);
        targetPath = await uniquePortablePath(repo, vaultId, `${dir ? `${dir}/` : ''}${noteStemOf(targetPath)} (restored).md`);
      }
      const res = await repo.restoreTrashedNote({ vaultId, noteId, targetPath, now });
      if (res.status === 'missing') throw noteNotFound();
      if (res.status === 'exists') throw noteExists();
      if (hasIndex) {
        try {
          const obj = await objects.getVersion({ vaultId, noteId: res.note.id, version: res.note.currentVersion });
          if (obj?.content !== undefined) await syncNoteIndex(vaultId, res.note, obj.content);
        } catch { diagnostic('note_index_update_failed'); }
      }
      publishChange(userId, { kind: 'note_restored', noteId: res.note.id, path: displayPathOf(res.note.path) });
      return { id: res.note.id, path: displayPathOf(res.note.path), name: noteStemOf(res.note.path) };
    },

    // --- Locks ---
    async lockNote({ userId, noteId, passphrase, sessionKey }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const raw = await readRawContent(vaultId, existing);
      if (isLockedNote(raw)) return { locked: true, unlocked: false, version: existing.currentVersion };
      const { text: sealedText, session } = lockContent(raw, passphrase);
      const updated = await writeVersionedNote({ vaultId, noteId, baseVersion: existing.currentVersion, storedContent: sealedText, now, summary: 'locked' });
      await repo.deleteNoteShareByNoteId?.({ vaultId, noteId });
      await repo.setLockSession({ userId, sessionKey, vaultId, noteId, lockSession: session });
      publishChange(userId, { kind: 'note_locked', noteId, path: displayPathOf(updated.path) });
      return { locked: true, unlocked: true, version: updated.currentVersion };
    },

    async unlockNote({ userId, noteId, passphrase, sessionKey }) {
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const raw = await readRawContent(vaultId, existing);
      if (!isLockedNote(raw)) return { locked: false, unlocked: false, content: raw, version: existing.currentVersion };
      const { plaintext, session } = unlockContent(raw, passphrase);
      await repo.setLockSession({ userId, sessionKey, vaultId, noteId, lockSession: session });
      return { locked: true, unlocked: true, content: plaintext, version: existing.currentVersion };
    },

    async relockNote({ userId, noteId, sessionKey }) {
      const vaultId = await ensureVaultId(userId);
      await repo.deleteLockSession({ sessionKey, vaultId, noteId });
      return { locked: true, unlocked: false };
    },

    async unprotectNote({ userId, noteId, passphrase, sessionKey }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const raw = await readRawContent(vaultId, existing);
      if (!isLockedNote(raw)) return { locked: false, content: raw, version: existing.currentVersion };
      const { plaintext } = unlockContent(raw, passphrase);
      const updated = await writeVersionedNote({ vaultId, noteId, baseVersion: existing.currentVersion, storedContent: plaintext, now, summary: 'unlocked' });
      await repo.deleteLockSession({ sessionKey, vaultId, noteId });
      publishChange(userId, { kind: 'note_unlocked', noteId, path: displayPathOf(updated.path) });
      return { locked: false, content: plaintext, version: updated.currentVersion };
    },

    // --- History ---
    async listHistory({ userId, noteId }) {
      const vaultId = await ensureVaultId(userId);
      if (!await repo.findNote({ vaultId, noteId })) throw noteNotFound();
      const versions = await repo.listNoteVersions({ vaultId, noteId });
      return {
        tracked: true,
        revisions: versions.map((v) => ({
          sha: v.version,
          short: String(v.version || '').slice(0, 8),
          version: v.version,
          date: new Date(v.createdAt).toISOString(),
          message: v.summary || 'edited',
          author: 'Cloud',
        })),
      };
    },

    async getHistoryRevision({ userId, noteId, version, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const versions = await repo.listNoteVersions({ vaultId, noteId });
      if (!versions.some((v) => v.version === version)) throw new CloudError(404, 'not_found', 'Revision not found');
      const obj = await objects.getVersion({ vaultId, noteId, version });
      if (!obj) throw new CloudError(404, 'not_found', 'Revision content not found');
      const lockSession = sessionKey ? await repo.getLockSession?.({ sessionKey, vaultId, noteId }) : null;
      let content = obj.content;
      if (isLockedNote(content)) {
        if (!lockSession) throw lockedError();
        content = readWithSession(content, lockSession);
      }
      const curObj = await objects.getVersion({ vaultId, noteId, version: existing.currentVersion });
      let currentContent = curObj?.content ?? '';
      if (isLockedNote(currentContent) && lockSession) currentContent = readWithSession(currentContent, lockSession);
      const changed = content !== currentContent;
      let diff = '';
      if (changed) {
        const oldLines = content.split(/\r?\n/);
        const newLines = currentContent.split(/\r?\n/);
        let prefix = 0;
        while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix += 1;
        let oldEnd = oldLines.length - 1;
        let newEnd = newLines.length - 1;
        while (oldEnd >= prefix && newEnd >= prefix && oldLines[oldEnd] === newLines[newEnd]) { oldEnd -= 1; newEnd -= 1; }
        const ctxStart = Math.max(0, prefix - 2);
        const oldCtxEnd = Math.min(oldLines.length - 1, oldEnd + 2);
        const newCtxEnd = Math.min(newLines.length - 1, newEnd + 2);
        const diffLines = [
          `--- revision ${String(version).slice(0, 8)}`,
          '+++ current',
          `@@ -${ctxStart + 1},${Math.max(0, oldCtxEnd - ctxStart + 1)} +${ctxStart + 1},${Math.max(0, newCtxEnd - ctxStart + 1)} @@`,
        ];
        for (let i = ctxStart; i < prefix; i += 1) diffLines.push(` ${oldLines[i]}`);
        for (let i = prefix; i <= oldEnd; i += 1) diffLines.push(`-${oldLines[i]}`);
        for (let i = prefix; i <= newEnd; i += 1) diffLines.push(`+${newLines[i]}`);
        for (let i = oldEnd + 1; i <= oldCtxEnd; i += 1) diffLines.push(` ${oldLines[i]}`);
        diff = diffLines.join('\n');
      }
      return { version, content, changed, diff };
    },

    async restoreHistoryRevision({ userId, noteId, version, sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const versions = await repo.listNoteVersions({ vaultId, noteId });
      if (!versions.some((v) => v.version === version)) throw new CloudError(404, 'not_found', 'Revision not found');
      const obj = await objects.getVersion({ vaultId, noteId, version });
      if (!obj) throw new CloudError(404, 'not_found', 'Revision content not found');
      const updated = await writeVersionedNote({ vaultId, noteId, baseVersion: existing.currentVersion, storedContent: obj.content, now, summary: 'restored' });
      const r = await readReadableContent(vaultId, updated, sessionKey);
      publishChange(userId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
      return presentNoteDetail(updated, r.content, { locked: r.locked, unlocked: r.unlocked });
    },

    // --- Real-Time Collaboration Helpers ---
    async readCollabBootstrap({ vaultId, noteId }) {
      const record = await repo.findNote({ vaultId, noteId });
      if (!record) throw noteNotFound();
      const raw = await readRawContent(vaultId, record);
      if (isLockedNote(raw)) throw lockedError();
      const fm = parseFrontmatter(raw);
      return {
        version: record.currentVersion,
        path: displayPathOf(record.path),
        title: fm.title || noteStemOf(record.path),
        body: splitFrontmatter(raw).body,
        raw,
      };
    },

    async saveCollabNoteTitle({ vaultId, noteId, userId, title }) {
      const cleanTitle = String(title || '').replace(/[\r\n]/g, ' ').trim().slice(0, 200);
      if (!cleanTitle) return null;
      return saveCollabField({
        vaultId,
        noteId,
        userId,
        summary: 'collab_title',
        transform(raw, record) {
          const fm = parseFrontmatter(raw);
          if (fm.title === cleanTitle) {
            return { unchanged: true, result: { title: cleanTitle, version: record.currentVersion, updatedAt: record.updatedAt, unchanged: true } };
          }
          return { unchanged: false, nextFull: upsertFrontmatter(raw, { ...fm, title: cleanTitle }), result: { title: cleanTitle } };
        },
      });
    },

    async saveCollabNoteBody({ vaultId, noteId, userId, body }) {
      const nextBody = String(body ?? '');
      if (isLockedNote(nextBody)) {
        throw new CloudError(400, 'invalid_request', 'Collaborators cannot lock or encrypt a shared note');
      }
      return saveCollabField({
        vaultId,
        noteId,
        userId,
        summary: 'collab_edited',
        transform(raw) {
          const nextFull = replaceFrontmatterBody(raw, nextBody);
          if (nextFull === raw) return { unchanged: true, result: null };
          return { unchanged: false, nextFull, result: {} };
        },
      });
    },
  };
}
