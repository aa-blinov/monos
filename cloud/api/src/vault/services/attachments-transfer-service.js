import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { CloudError } from '../../errors.js';
import { parseFrontmatter } from '../../../../../webui/frontend/src/lib/frontmatter.js';
import { displayPathOf, stripNotesPrefix, validateAttachmentName, validateAttachmentPath, validatePortableFolderPath, validatePortableNotePath } from '../path.js';
import { extractAttachmentRefs, relinkContentForRenames } from '../links.js';
import { isLockedNote } from '../lock.js';
import { printAppearanceOptions, renderPrintableNote, renderPrintableTree } from '../print.js';
import { buildZipBuffer, TRANSFER_MANIFEST_FILE } from '../archive.js';
import { detectAndParseImportArchive } from '../importers.js';
import { buildThumbCacheKey, clampThumbWidth, getAttachmentThumbnail, purgeOldThumbnails } from '../thumbnails.js';
import { detectOcrAvailability, isOcrCandidate } from '../ocr.js';
import { attachmentKind, attachmentMimeForPath } from '../../../../../shared/attachment-types.js';
import {
  MAX_ATTACHMENT_BYTES,
  attachmentFolderOf,
  contentBlobId,
  lockedError,
  noteFolderOf,
  noteNotFound,
  noteStemOf,
  uniqueAttachmentPath,
  uniquePortablePath,
} from './vault-context.js';

export function createAttachmentsTransferService(ctx) {
  const {
    repo,
    authRepo = null,
    objects,
    generateId,
    jobClient = null,
    thumbCacheDir,
    readNow,
    ensureVaultId,
    enqueueOcr,
    ocrQueue,
    ocrSeen,
    publishChange,
    syncNoteIndex,
    readRawContent,
    readReadableContent,
    loadAllReadableNotes,
    loadNotesForQuery,
    writeVersionedNote,
    createInlineImageResolver,
  } = ctx;

  async function findReadableNoteForExport({ userId, noteId, notePath, sessionKey }) {
    const vaultId = await ensureVaultId(userId);
    const record = noteId
      ? await repo.findNote({ vaultId, noteId })
      : await repo.findNoteByPath({ vaultId, path: stripNotesPrefix(notePath) });
    if (!record) throw noteNotFound();
    const r = await readReadableContent(vaultId, record, sessionKey);
    if (r.locked && !r.unlocked) throw lockedError();
    return { vaultId, record, r };
  }

  async function uploadAttachment({ userId, noteId, notePath, folder, name, data, tempPath, size, sha256 }) {
    const hasTempFile = typeof tempPath === 'string' && tempPath.length > 0;
    const finalSize = hasTempFile ? Number(size ?? 0) : (Buffer.isBuffer(data) ? data.length : 0);
    if ((!hasTempFile && !Buffer.isBuffer(data)) || finalSize <= 0) {
      throw new CloudError(400, 'invalid_request', 'Attachment file is required');
    }
    if (finalSize > MAX_ATTACHMENT_BYTES) {
      throw new CloudError(413, 'payload_too_large', 'Attachment exceeds maximum allowed size');
    }
    const now = readNow();
    const vaultId = await ensureVaultId(userId);
    let dir;
    if (folder !== undefined && !noteId && !notePath) {
      const cleanFolder = stripNotesPrefix(String(folder || '').trim()).replace(/\/+$/, '');
      if (cleanFolder) {
        validatePortableFolderPath(cleanFolder);
        await repo.createFolder?.({ vaultId, path: cleanFolder });
      }
      dir = cleanFolder;
    } else {
      const note = noteId
        ? await repo.findNote({ vaultId, noteId })
        : await repo.findNoteByPath({ vaultId, path: stripNotesPrefix(notePath) });
      if (!note) throw noteNotFound();
      dir = noteFolderOf(note.path);
    }
    const { path: portablePath, name: finalName } = await uniqueAttachmentPath(repo, vaultId, dir, name);
    const attachmentId = generateId();
    let blobId;
    if (hasTempFile) {
      const digest = sha256 || createHash('sha256').update(fs.readFileSync(tempPath)).digest('hex');
      blobId = contentBlobId(digest);
      if (typeof objects.putBlobFromFile === 'function') await objects.putBlobFromFile({ vaultId, blobId, tempPath });
      else await objects.putBlob({ vaultId, blobId, data: fs.readFileSync(tempPath) });
    } else {
      blobId = contentBlobId(createHash('sha256').update(data).digest('hex'));
      await objects.putBlob({ vaultId, blobId, data });
    }
    const attachment = { id: attachmentId, vaultId, blobId, path: portablePath, name: finalName, size: finalSize, mime: attachmentMimeForPath(finalName), created: now, modified: now };
    await repo.insertAttachment({ vaultId, attachment });
    void enqueueOcr(vaultId, attachment);
    if (jobClient && typeof jobClient.prewarmThumbnail === 'function') {
      void jobClient.prewarmThumbnail({
        vaultId,
        blobId: attachment.blobId,
        modified: attachment.modified,
        name: attachment.name,
        width: 480,
      }).catch(() => {});
    }
    publishChange(userId, { kind: 'attachments_changed' });
    return {
      id: attachment.id,
      path: displayPathOf(attachment.path),
      relativePath: `_attachments/${finalName}`,
      name: finalName,
      size: attachment.size,
      mime: attachment.mime,
      url: `/api/cloud/attachments/raw?path=${encodeURIComponent(displayPathOf(attachment.path))}`,
    };
  }

  async function getAttachmentStreamInfo({ userId, attachmentPath }) {
    const clean = stripNotesPrefix(attachmentPath);
    validateAttachmentPath(clean);
    const vaultId = await ensureVaultId(userId);
    const item = await repo.findAttachmentByPath({ vaultId, path: clean });
    if (!item) throw new CloudError(404, 'not_found', 'Attachment not found');
    const meta = typeof objects.getBlobMeta === 'function' ? await objects.getBlobMeta({ vaultId, blobId: item.blobId }) : null;
    if (typeof objects.getBlobMeta === 'function' && !meta) throw new CloudError(404, 'not_found', 'Attachment data not found');
    return {
      item,
      vaultId,
      size: meta ? meta.size : Number(item.size ?? 0),
      mtimeMs: meta?.mtimeMs ?? Number(item.modified ?? 0),
      blobPath: meta?.path ?? null,
      createStream: (range) => (typeof objects.createBlobStream === 'function'
        ? objects.createBlobStream({ vaultId, blobId: item.blobId, ...(range || {}) })
        : null),
      readBuffer: () => objects.getBlob({ vaultId, blobId: item.blobId }),
    };
  }

  async function* exportArchiveEntries({ userId, folderPath = '' }) {
    const now = readNow();
    const vaultId = await ensureVaultId(userId);
    const cleanFolder = stripNotesPrefix(String(folderPath || '').trim()).replace(/\/+$/, '');
    if (cleanFolder) validatePortableFolderPath(cleanFolder);
    const prefix = cleanFolder ? `${cleanFolder}/` : '';
    const records = (await repo.listAllNotes({ vaultId }))
      .filter((r) => (!prefix || r.path.startsWith(prefix)))
      .sort((a, b) => a.path.localeCompare(b.path));
    const attachments = (await repo.listAttachments({ vaultId }))
      .filter((a) => (!prefix || a.path.startsWith(prefix)))
      .sort((a, b) => a.path.localeCompare(b.path));
    const configs = await repo.getFolderConfigs({ vaultId });
    const templates = cleanFolder ? { customTemplates: [], hiddenLibraryTemplateIds: [] } : await repo.getTemplates({ vaultId });
    const savedSearches = cleanFolder ? [] : await repo.getSavedSearches({ vaultId });
    const relPath = (p) => (prefix && p.startsWith(prefix) ? p.slice(prefix.length) : p);

    yield {
      name: TRANSFER_MANIFEST_FILE,
      data: Buffer.from(JSON.stringify({
        formatVersion: 1,
        direction: cleanFolder ? 'cloud-folder-export' : 'cloud-export',
        folder: cleanFolder || null,
        exportedAt: new Date(now).toISOString(),
        notes: records.map((rec) => ({ path: relPath(rec.path), version: rec.currentVersion })),
        attachments: attachments.map((att) => ({ path: relPath(att.path), size: att.size, mime: att.mime })),
      }, null, 2), 'utf8'),
    };
    for (const rec of records) yield { name: relPath(rec.path), data: Buffer.from(await readRawContent(vaultId, rec), 'utf8') };
    for (const att of attachments) {
      const blob = await objects.getBlob({ vaultId, blobId: att.blobId });
      if (blob) yield { name: relPath(att.path), data: blob };
    }
    if (!cleanFolder && configs.size > 0) yield { name: 'monos-folders.json', data: Buffer.from(JSON.stringify(Object.fromEntries(configs.entries()), null, 2), 'utf8') };
    if (!cleanFolder && (templates.customTemplates?.length || templates.hiddenLibraryTemplateIds?.length)) {
      yield { name: 'monos-templates.json', data: Buffer.from(JSON.stringify(templates, null, 2), 'utf8') };
    }
    if (!cleanFolder && savedSearches.length > 0) yield { name: 'monos-saved-searches.json', data: Buffer.from(JSON.stringify(savedSearches, null, 2), 'utf8') };
  }

  async function inspectImportArchive({ userId, buffer, filename = '' }) {
    const vaultId = await ensureVaultId(userId);
    const parsed = detectAndParseImportArchive(buffer, filename);
    const notes = [];
    const attachments = [];
    const collisions = [];
    const skipped = [...parsed.skipped];
    for (const n of parsed.notes) {
      try {
        validatePortableNotePath(n.path);
        if (await repo.findNoteByPath({ vaultId, path: n.path })) collisions.push(n.path);
        notes.push(n);
      } catch {
        skipped.push(n.path);
      }
    }
    for (const att of parsed.attachments) {
      try { validateAttachmentPath(att.path); attachments.push(att); } catch { skipped.push(att.path); }
    }
    return {
      format: parsed.format,
      manifest: parsed.manifest,
      notesCount: notes.length,
      attachmentsCount: attachments.length,
      relinkedCount: parsed.relinkedCount || 0,
      unresolved: parsed.unresolved || [],
      collisions,
      skipped,
      totalBytes: parsed.totalBytes,
      parsed: { ...parsed, notes, attachments },
    };
  }

  return {
    uploadAttachment,
    getAttachmentStreamInfo,
    exportArchiveEntries,
    inspectImportArchive,

    async exportArchive({ userId }) {
      const entries = [];
      for await (const entry of exportArchiveEntries({ userId })) entries.push(entry);
      return buildZipBuffer(entries);
    },

    async getAttachmentBlob({ userId, attachmentPath }) {
      const clean = stripNotesPrefix(attachmentPath);
      validateAttachmentPath(clean);
      const vaultId = await ensureVaultId(userId);
      const item = await repo.findAttachmentByPath({ vaultId, path: clean });
      if (!item) throw new CloudError(404, 'not_found', 'Attachment not found');
      const data = await objects.getBlob({ vaultId, blobId: item.blobId });
      if (!data) throw new CloudError(404, 'not_found', 'Attachment data not found');
      return { item, data };
    },

    async getAttachmentThumb({ userId, attachmentPath, width }) {
      const info = await getAttachmentStreamInfo({ userId, attachmentPath });
      const safeWidth = clampThumbWidth(width);
      const cacheKey = buildThumbCacheKey({
        blobId: info.item.blobId,
        modified: info.item.modified,
        width: safeWidth,
      });
      if (typeof objects.getThumb === 'function') {
        try {
          const cached = await objects.getThumb({ vaultId: info.vaultId, key: cacheKey });
          if (cached) {
            return { ...info, thumb: { kind: 'resized', data: cached, mime: 'image/webp', width: safeWidth } };
          }
        } catch {
          // cache read miss falls through to render/worker
        }
      }
      if (jobClient && typeof jobClient.requestThumbnail === 'function') {
        try {
          const res = await jobClient.requestThumbnail({
            vaultId: info.vaultId,
            blobId: info.item.blobId,
            modified: info.item.modified,
            name: info.item.name,
            width: safeWidth,
          });
          if (res?.kind === 'resized' && typeof objects.getThumb === 'function') {
            const rendered = await objects.getThumb({ vaultId: info.vaultId, key: cacheKey });
            if (rendered) {
              return { ...info, thumb: { kind: 'resized', data: rendered, mime: 'image/webp', width: safeWidth } };
            }
            return { ...info, thumb: { kind: 'original' } };
          }
          return { ...info, thumb: res || { kind: 'original' } };
        } catch {
          const isPdf = info.item.name.toLowerCase().endsWith('.pdf');
          return { ...info, thumb: isPdf ? { kind: 'none' } : { kind: 'original' } };
        }
      }
      const thumb = await getAttachmentThumbnail({
        blobPath: info.blobPath,
        readBuffer: info.readBuffer,
        name: info.item.name,
        width: safeWidth,
        cacheDir: thumbCacheDir,
        cacheKey: `${info.vaultId}-${info.item.blobId}-${info.item.modified || 0}`,
      });
      if (thumb.kind === 'resized' && thumb.data && !thumbCacheDir && typeof objects.putThumb === 'function') {
        try {
          await objects.putThumb({ vaultId: info.vaultId, key: cacheKey, data: thumb.data });
        } catch {
          // non-fatal thumbnail cache write failure
        }
      }
      return { ...info, thumb };
    },

    async listAttachments({ userId, orphansOnly = false, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const [items, allNotes] = await Promise.all([repo.listAttachments({ vaultId }), loadNotesForQuery(vaultId, sessionKey)]);
      const lockedNotes = allNotes.filter((n) => n.locked && !n.unlocked).length;
      const refsByFileName = new Map();
      for (const note of allNotes) {
        if (note.locked && !note.unlocked) continue;
        const title = note.indexed
          ? (note.title || noteStemOf(note.path))
          : (parseFrontmatter(note.content).title || noteStemOf(note.path));
        const refs = note.indexed ? (note.attachmentRefs || []) : extractAttachmentRefs(note.content);
        for (const ref of refs) {
          let list = refsByFileName.get(ref);
          if (!list) { list = []; refsByFileName.set(ref, list); }
          list.push({ id: note.id, path: displayPathOf(note.path), name: title });
        }
      }
      const mapped = items.map((item) => {
        const displayPath = displayPathOf(item.path);
        return {
          id: item.id,
          path: displayPath,
          name: item.name,
          kind: attachmentKind(item.name),
          folder: attachmentFolderOf(displayPath),
          size: item.size,
          mime: item.mime,
          modified: new Date(item.modified).toISOString(),
          usedBy: refsByFileName.get(item.name) || [],
        };
      }).sort((a, b) => b.modified.localeCompare(a.modified));
      return { items: orphansOnly ? mapped.filter((i) => i.usedBy.length === 0) : mapped, lockedNotes };
    },

    async renameAttachment({ userId, attachmentPath, newName }) {
      const cleanOld = stripNotesPrefix(attachmentPath);
      validateAttachmentPath(cleanOld);
      const validName = validateAttachmentName(newName);
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findAttachmentByPath({ vaultId, path: cleanOld });
      if (!existing) throw new CloudError(404, 'not_found', 'Attachment not found');
      const newPath = `${cleanOld.slice(0, cleanOld.lastIndexOf('/') + 1)}${validName}`;
      const res = await repo.updateAttachmentPath({ vaultId, attachmentId: existing.id, newPath, newName: validName, now: readNow() });
      if (res.status === 'exists') throw new CloudError(409, 'attachment_exists', 'An attachment with that name already exists');
      publishChange(userId, { kind: 'attachments_changed' });
      return { path: displayPathOf(newPath), oldPath: displayPathOf(cleanOld), relativePath: `_attachments/${validName}`, name: validName };
    },

    async deleteAttachments({ userId, paths = [] }) {
      const vaultId = await ensureVaultId(userId);
      const cleanPaths = paths.map((p) => validateAttachmentPath(stripNotesPrefix(p)));
      const batchId = generateId();
      const moved = await repo.trashAttachments({ vaultId, paths: cleanPaths, batchId, now: readNow() });
      if (moved.length > 0) publishChange(userId, { kind: 'attachments_changed' });
      return {
        batchId,
        deleted: moved.length,
        // Which ones went: a file that was gone already is not in the list, and the page says so.
        trashed: moved.map((item) => displayPathOf(item.path)),
        bytes: moved.reduce((sum, item) => sum + Number(item.size || 0), 0),
      };
    },

    async listAttachmentTrash({ userId }) {
      const batches = await repo.listAttachmentTrash({ vaultId: await ensureVaultId(userId) });
      return batches.map((b) => ({
        batchId: b.batchId,
        deletedAt: new Date(b.deletedAt).toISOString(),
        items: b.items.map((i) => ({ path: displayPathOf(i.path), name: i.name, size: i.size })),
      }));
    },

    async restoreAttachments({ userId, batchId, paths = null }) {
      const vaultId = await ensureVaultId(userId);
      const restored = await repo.restoreAttachmentBatch({
        vaultId,
        batchId,
        paths: Array.isArray(paths) ? paths.map((p) => stripNotesPrefix(p)) : null,
      });
      if (restored.length > 0) publishChange(userId, { kind: 'attachments_changed' });
      return { restored: restored.length };
    },

    async printNote({ userId, noteId, notePath, sessionKey = '', autoPrint = false, appearance = '' }) {
      const { vaultId, record, r } = await findReadableNoteForExport({ userId, noteId, notePath, sessionKey });
      const resolveImage = await createInlineImageResolver(vaultId, [{ path: record.path, content: r.content }]);
      return renderPrintableNote({ path: record.path, content: r.content }, { ...printAppearanceOptions(appearance), autoPrint, resolveImage });
    },

    async buildNoteExportBundleZip({ userId, noteId, notePath, fileName = '', content = null, sessionKey = '' }) {
      const { vaultId, record, r } = await findReadableNoteForExport({ userId, noteId, notePath, sessionKey });
      const noteText = typeof content === 'string' ? content : r.content;
      const refs = [...extractAttachmentRefs(noteText)];
      if (refs.length === 0) return null;
      const allAtts = await repo.listAttachments({ vaultId });
      const noteDir = noteFolderOf(record.path);
      const baseName = fileName || record.path.split('/').pop();
      const entries = [{ name: baseName, data: Buffer.from(noteText, 'utf8') }];
      let attached = 0;
      for (const ref of refs) {
        const candidate = noteDir ? `${noteDir}/_attachments/${ref}` : `_attachments/${ref}`;
        const item = allAtts.find((a) => a.path === candidate) || allAtts.find((a) => a.name === ref);
        if (!item) continue;
        const blob = await objects.getBlob({ vaultId, blobId: item.blobId });
        if (!blob) continue;
        entries.push({ name: `_attachments/${item.name}`, data: blob });
        attached += 1;
      }
      if (attached === 0) return null;
      return { zipName: `${baseName.replace(/\.[^.]+$/, '') || 'note'}.zip`, buffer: buildZipBuffer(entries) };
    },

    async printTree({ userId, folderPath = '', ids = null, sessionKey = '', appearance = '' }) {
      const vaultId = await ensureVaultId(userId);
      const all = await loadAllReadableNotes(vaultId, sessionKey);
      const cleanFolder = stripNotesPrefix(folderPath);
      const idSet = Array.isArray(ids) && ids.length > 0 ? new Set(ids) : null;
      const selected = all
        .filter((n) => (!n.locked || n.unlocked))
        .filter((n) => (idSet ? idSet.has(n.id) : (!cleanFolder || n.path.startsWith(`${cleanFolder}/`))))
        .sort((a, b) => a.path.localeCompare(b.path));
      const resolveImage = await createInlineImageResolver(vaultId, selected);
      return renderPrintableTree(selected, cleanFolder || 'Monos Cloud', { ...printAppearanceOptions(appearance), resolveImage });
    },

    async importArchive({ userId, buffer, filename = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const preview = await inspectImportArchive({ userId, buffer, filename });
      const { parsed } = preview;
      for (const [k, v] of Object.entries(parsed.folders || {})) {
        if (!k || k.startsWith('.')) continue;
        try { await repo.setFolderConfig({ vaultId, path: stripNotesPrefix(k), icon: v?.icon, color: v?.color }); } catch { /* skip malformed */ }
      }
      if (parsed.templates && typeof parsed.templates === 'object') {
        try { await repo.setTemplates({ vaultId, data: parsed.templates }); } catch { /* ignore */ }
      }
      if (Array.isArray(parsed.savedSearches)) {
        try { await repo.setSavedSearches({ vaultId, data: parsed.savedSearches }); } catch { /* ignore */ }
      }

      const importedNotes = [];
      const renamed = [];
      const renames = [];
      const attRenamesByDir = new Map();
      let attachmentsImported = 0;

      for (const att of parsed.attachments) {
        try {
          const idx = att.path.lastIndexOf('/_attachments/');
          const dir = idx === -1 ? '' : att.path.slice(0, idx);
          const rawName = att.path.split('/').pop();
          const { path: finalPath, name: finalName } = await uniqueAttachmentPath(repo, vaultId, dir, rawName);
          if (finalName !== rawName) {
            let list = attRenamesByDir.get(dir);
            if (!list) { list = []; attRenamesByDir.set(dir, list); }
            list.push({ from: rawName, to: finalName });
          }
          const blobId = contentBlobId(createHash('sha256').update(att.data).digest('hex'));
          await objects.putBlob({ vaultId, blobId, data: att.data });
          const attachment = { id: generateId(), vaultId, blobId, path: finalPath, name: finalName, size: att.data.length, mime: attachmentMimeForPath(finalName), created: now, modified: now };
          await repo.insertAttachment({ vaultId, attachment });
          void enqueueOcr(vaultId, attachment);
          attachmentsImported += 1;
        } catch {
          // ignore individual malformed attachment
        }
      }

      for (const n of parsed.notes) {
        const finalPath = await uniquePortablePath(repo, vaultId, n.path);
        if (finalPath !== n.path) {
          renamed.push({ from: n.path, to: finalPath });
          renames.push({ oldPath: n.path, newPath: finalPath });
        }
        const noteId = generateId();
        const version = generateId();
        let content = n.data.toString('utf8');
        const attRenames = attRenamesByDir.get(noteFolderOf(n.path));
        if (attRenames && !isLockedNote(content)) {
          for (const ar of attRenames) {
            const escFrom = ar.from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const escEnc = encodeURIComponent(ar.from).replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const toEnc = encodeURIComponent(ar.to).replace(/\(/g, '%28').replace(/\)/g, '%29');
            content = content.replace(new RegExp(`_attachments/(?:${escFrom}|${escEnc})`, 'g'), `_attachments/${toEnc}`);
          }
        }
        await objects.putVersion({ vaultId, noteId, version, content });
        const created = await repo.insertNote({ vaultId, noteId, path: finalPath, currentVersion: version, now, summary: 'imported' });
        await syncNoteIndex(vaultId, created.note, content);
        importedNotes.push({ id: noteId, path: displayPathOf(finalPath) });
      }

      if (renames.length > 0) {
        for (const imported of importedNotes) {
          const rec = await repo.findNote({ vaultId, noteId: imported.id });
          if (!rec) continue;
          const raw = await readRawContent(vaultId, rec);
          if (isLockedNote(raw)) continue;
          const next = relinkContentForRenames(raw, renames);
          if (next !== null) await writeVersionedNote({ vaultId, noteId: rec.id, baseVersion: rec.currentVersion, storedContent: next, now, summary: 'import_relink' });
        }
      }

      if (importedNotes.length > 0 || attachmentsImported > 0) publishChange(userId, { kind: 'vault_imported', imported: importedNotes.length });
      return {
        format: preview.format,
        imported: importedNotes.length,
        attachmentsImported,
        relinkedCount: preview.relinkedCount,
        unresolved: preview.unresolved,
        skipped: preview.skipped,
        renamed,
      };
    },

    async getOcrStatus({ userId }) {
      const vaultId = await ensureVaultId(userId);
      const available = jobClient && typeof jobClient.getOcrCapabilities === 'function'
        ? await jobClient.getOcrCapabilities()
        : await detectOcrAvailability();
      const stats = (await repo.listAttachmentTextStats?.(vaultId)) || { indexedCount: 0 };
      const pendingCount = jobClient && typeof jobClient.getPendingOcrCount === 'function'
        ? await jobClient.getPendingOcrCount({ vaultId })
        : ocrQueue.filter((j) => j.vaultId === vaultId).length;
      return { available, indexedCount: stats.indexedCount, pendingCount };
    },

    async reindexOcr({ userId }) {
      const vaultId = await ensureVaultId(userId);
      const prefix = `${vaultId}:`;
      for (const k of [...ocrSeen]) if (k.startsWith(prefix)) ocrSeen.delete(k);
      const atts = await repo.listAttachments({ vaultId });
      let queued = 0;
      for (const att of atts) {
        if (!isOcrCandidate(att.name, att.mime) || await repo.getAttachmentText?.({ vaultId, blobId: att.blobId })) continue;
        if (await enqueueOcr(vaultId, att)) queued += 1;
      }
      const pendingCount = jobClient && typeof jobClient.getPendingOcrCount === 'function'
        ? await jobClient.getPendingOcrCount({ vaultId })
        : ocrQueue.filter((j) => j.vaultId === vaultId).length;
      return { queued, pendingCount };
    },

    async runGarbageCollection({ maxTrashAgeMs = 30 * 24 * 60 * 60 * 1000, orphanMinAgeMs = 5 * 60 * 1000 } = {}) {
      const now = readNow();
      const expired = typeof repo.purgeExpiredAttachmentTrash === 'function'
        ? (await repo.purgeExpiredAttachmentTrash({ cutoffMs: now - maxTrashAgeMs })) || []
        : [];
      const refs = typeof repo.listReferencedVersionsAndBlobs === 'function' ? await repo.listReferencedVersionsAndBlobs() : null;
      let removedExpiredBlobs = 0;
      const seenExpired = new Set();
      for (const item of expired) {
        if (!item?.vaultId || !item?.blobId) continue;
        const key = `${item.vaultId}/${item.blobId}`;
        if (seenExpired.has(key)) continue;
        seenExpired.add(key);
        if (refs && refs.isBlobReferenced({ vaultId: item.vaultId, blobId: item.blobId })) continue;
        try { await objects.deleteBlob({ vaultId: item.vaultId, blobId: item.blobId }); removedExpiredBlobs += 1; } catch { /* ignore */ }
      }
      const swept = (typeof objects.sweepOrphans === 'function' && refs)
        ? await objects.sweepOrphans({ isVersionReferenced: refs.isVersionReferenced, isBlobReferenced: refs.isBlobReferenced, minAgeMs: orphanMinAgeMs })
        : { removedVersions: 0, removedBlobs: 0 };
      const removedThumbs = thumbCacheDir
        ? purgeOldThumbnails(thumbCacheDir)
        : (typeof objects.purgeOldThumbnails === 'function'
          ? await objects.purgeOldThumbnails({ maxAgeMs: maxTrashAgeMs })
          : 0);
      const authPruned = typeof authRepo?.pruneExpiredAuthRecords === 'function'
        ? await authRepo.pruneExpiredAuthRecords({ now })
        : null;
      return { removedExpiredBlobs, ...swept, removedThumbs, ...(authPruned ? { authPruned } : {}) };
    },
  };
}
