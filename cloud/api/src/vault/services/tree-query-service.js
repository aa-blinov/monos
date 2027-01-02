import { CloudError } from '../../errors.js';
import { parseFrontmatter } from '../../../../../webui/frontend/src/lib/frontmatter.js';
import { displayPathOf, stripNotesPrefix, validatePortableFolderPath } from '../path.js';
import {
  applyBulkTagInContent,
  buildPropertyTable,
  collectCategories,
  collectTags,
  replaceTagInContent,
} from '../frontmatter-ops.js';
import {
  buildGraph,
  buildVaultMaintenance,
  extractAttachmentRefs,
  findBacklinks,
  findBrokenLinks,
  findNeighbors,
  findUnlinkedMentions,
  linkFirstMention,
  resolveWikiLink,
  suggestNotes,
} from '../links.js';
import { searchIndexedVaultNotes, searchVaultNotes, tokenizeQuery } from '../search.js';
import { computeLocalEmbedding, cosineSimilarity, fuzzyTrigramSimilarity } from '../semantic.js';
import { sealWithSession } from '../lock.js';
import {
  invalidPagination,
  invalidTreeCursor,
  lockedError,
  noteFolderOf,
  noteNotFound,
  noteStemOf,
  sanitizeSegment,
  toTreeNoteNode,
} from './vault-context.js';

function encodeTreeCursor(parentPath, row) {
  return Buffer.from(JSON.stringify({ v: 1, parent: parentPath, is_dir: row.is_dir, name: row.name, path: row.path }), 'utf8').toString('base64url');
}

function decodeTreeCursor(cursor, parentPath) {
  try {
    if (typeof cursor !== 'string' || !cursor || cursor.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
      throw invalidTreeCursor();
    }
    const decoded = Buffer.from(cursor, 'base64url');
    if (decoded.toString('base64url') !== cursor) throw invalidTreeCursor();
    const val = JSON.parse(decoded.toString('utf8'));
    if (val?.v !== 1 || val.parent !== parentPath || ![0, 1].includes(val.is_dir)
      || typeof val.name !== 'string' || typeof val.path !== 'string'
      || val.path !== `${parentPath}/${val.name}`) {
      throw invalidTreeCursor();
    }
    return val;
  } catch (err) {
    if (err instanceof CloudError) throw err;
    throw invalidTreeCursor();
  }
}

export function createTreeQueryService(ctx) {
  const {
    repo,
    hasIndex,
    readNow,
    ensureVaultId,
    publishChange,
    readReadableContent,
    loadIndexedNotesForSession,
    loadAllReadableNotes,
    loadNotesForQuery,
    writeVersionedNote,
    relinkVault,
  } = ctx;

  async function buildAttachmentHitMap(vaultId, notes, positiveTerms) {
    if (positiveTerms.length === 0 || typeof repo.searchAttachmentFts !== 'function') return null;
    const attHits = (await repo.searchAttachmentFts({ vaultId, terms: positiveTerms })) || [];
    if (attHits.length === 0) return null;
    const allAtts = await repo.listAttachments({ vaultId });
    const snippetByPath = new Map();
    const snippetByName = new Map();
    const textByBlob = new Map(attHits.map((h) => [h.blobId, h.text]));
    for (const att of allAtts) {
      const text = textByBlob.get(att.blobId);
      if (!text) continue;
      const lower = text.toLowerCase();
      const idx = positiveTerms.map((t) => lower.indexOf(t)).find((i) => i !== -1) ?? 0;
      const start = Math.max(0, idx - 40);
      const snippet = `[${att.name}] ${start > 0 ? '…' : ''}${text.slice(start, start + 140).replace(/\s+/g, ' ').trim()}`;
      snippetByPath.set(att.path, snippet);
      if (!snippetByName.has(att.name)) snippetByName.set(att.name, snippet);
    }
    if (snippetByPath.size === 0) return null;
    const hitMap = new Map();
    for (const n of notes) {
      if (n.locked && !n.unlocked) continue;
      const noteDir = noteFolderOf(n.path);
      const refs = n.indexed ? (n.attachmentRefs || []) : extractAttachmentRefs(n.content || '');
      for (const ref of refs) {
        const candidate = noteDir ? `${noteDir}/_attachments/${ref}` : `_attachments/${ref}`;
        const hit = snippetByPath.get(candidate) || snippetByName.get(ref);
        if (hit) { hitMap.set(n.id, hit); break; }
      }
    }
    return hitMap.size > 0 ? hitMap : null;
  }

  async function requireTargetAndLoad(userId, noteId, sessionKey) {
    const vaultId = await ensureVaultId(userId);
    if (!await repo.findNote({ vaultId, noteId })) throw noteNotFound();
    return loadNotesForQuery(vaultId, sessionKey);
  }

  function makeKvAccessors(getter, setter, changeKind) {
    return {
      async get({ userId }) {
        return repo[getter]({ vaultId: await ensureVaultId(userId) });
      },
      async set({ userId, data }) {
        const saved = await repo[setter]({ vaultId: await ensureVaultId(userId), data });
        publishChange(userId, { kind: changeKind });
        return saved;
      },
    };
  }

  const templatesKv = makeKvAccessors('getTemplates', 'setTemplates', 'templates_changed');
  const savedSearchesKv = makeKvAccessors('getSavedSearches', 'setSavedSearches', 'saved_searches_changed');
  const preferencesKv = makeKvAccessors('getPreferences', 'setPreferences', 'preferences_changed');

  async function getTagStats({ userId, sessionKey = '' }) {
    const vaultId = await ensureVaultId(userId);
    if (hasIndex && typeof repo.getTagStatsAggregated === 'function') {
      const activeLocks = sessionKey && typeof repo.listActiveLockSessionsForVault === 'function'
        ? (await repo.listActiveLockSessionsForVault({ sessionKey, vaultId })) || []
        : [];
      if (activeLocks.length === 0) {
        await ctx.ensureVaultIndexed(vaultId);
        return repo.getTagStatsAggregated({ vaultId });
      }
    }
    const all = (await loadNotesForQuery(vaultId, sessionKey)).filter((n) => !n.locked || n.unlocked);
    return collectTags(all);
  }

  function buildTreeFromLoaded(all, folders, configs) {
    const root = { path: 'notes', name: 'notes', is_dir: true, children: [], total_notes: all.length };
    const folderNodes = new Map([['notes', root]]);

    const ensureFolderNode = (portableFolder) => {
      const full = displayPathOf(portableFolder);
      if (folderNodes.has(full)) return folderNodes.get(full);
      const parentPortable = noteFolderOf(portableFolder);
      const parentNode = parentPortable ? ensureFolderNode(parentPortable) : root;
      const cfg = configs.get(portableFolder) || {};
      const node = { path: full, name: portableFolder.split('/').pop(), is_dir: true, children: [], icon: cfg.icon || null, color: cfg.color || null, children_loaded: true };
      parentNode.children.push(node);
      folderNodes.set(full, node);
      return node;
    };

    for (const f of folders) ensureFolderNode(f);
    for (const note of all) {
      const parentPortable = noteFolderOf(note.path);
      (parentPortable ? ensureFolderNode(parentPortable) : root).children.push(toTreeNoteNode(note));
    }

    const sortTree = (node) => {
      node.children.sort((a, b) => (a.is_dir !== b.is_dir ? (a.is_dir ? -1 : 1) : (a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.path.localeCompare(b.path))));
      for (const child of node.children) if (child.is_dir) sortTree(child);
    };
    sortTree(root);
    return root;
  }

  async function renameTag({ userId, from, to, sessionKey = '' }) {
    const now = readNow();
    const vaultId = await ensureVaultId(userId);
    const all = (await loadAllReadableNotes(vaultId, sessionKey)).filter((n) => !n.locked || n.unlocked);
    let updated = 0;
    for (const note of all) {
      const nextPlain = replaceTagInContent(note.content, from, to);
      if (nextPlain === null) continue;
      const stored = note.locked ? sealWithSession(nextPlain, note.lockSession) : nextPlain;
      await writeVersionedNote({ vaultId, noteId: note.id, baseVersion: note.currentVersion, storedContent: stored, now, summary: 'tag_rename' });
      updated += 1;
    }
    if (updated > 0) publishChange(userId, { kind: 'tags_changed' });
    return { updated };
  }

  return {
    getTemplates: templatesKv.get,
    setTemplates: templatesKv.set,
    getSavedSearches: savedSearchesKv.get,
    setSavedSearches: savedSearchesKv.set,
    getPreferences: preferencesKv.get,
    setPreferences: preferencesKv.set,
    getTagStats,
    renameTag,

    buildTreeFromLoaded,

    async getTree({ userId, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const [all, folders, configs] = await Promise.all([
        loadNotesForQuery(vaultId, sessionKey),
        repo.listFolders({ vaultId }),
        repo.getFolderConfigs({ vaultId }),
      ]);
      return buildTreeFromLoaded(all, folders, configs);
    },

    async getTreeChildren({ userId, requestPath = 'notes', limit = 200, offset = 0, cursor, sessionKey = '' }) {
      const cleanParent = stripNotesPrefix(requestPath);
      const parentPath = cleanParent ? `notes/${cleanParent}` : 'notes';
      if (cleanParent) validatePortableFolderPath(cleanParent);
      if (!Number.isInteger(limit) || limit < 1 || limit > 500 || !Number.isInteger(offset) || offset < 0) throw invalidPagination();
      const hasCursor = cursor !== undefined && cursor !== null;
      if (hasCursor && offset !== 0) throw invalidTreeCursor();
      const cursorPos = hasCursor ? decodeTreeCursor(cursor, parentPath) : null;

      const vaultId = await ensureVaultId(userId);
      const [all, folders, configs] = await Promise.all([
        loadNotesForQuery(vaultId, sessionKey),
        repo.listFolders({ vaultId }),
        repo.getFolderConfigs({ vaultId }),
      ]);
      if (cleanParent && !folders.includes(cleanParent)) throw new CloudError(404, 'folder_not_found', 'Folder not found');

      const directFolders = folders.filter((f) => noteFolderOf(f) === cleanParent).map((f) => {
        const cfg = configs.get(f) || {};
        return {
          path: displayPathOf(f),
          name: f.split('/').pop(),
          is_dir: 1,
          icon: cfg.icon || null,
          color: cfg.color || null,
          children: [],
          children_loaded: false,
          children_loading: false,
          children_has_more: false,
          children_total: 0,
          metadata: null,
        };
      });
      const directNotes = all.filter((n) => noteFolderOf(n.path) === cleanParent).map((n) => ({ ...toTreeNoteNode(n), is_dir: 0, children: [] }));

      const rows = [...directFolders, ...directNotes].sort((a, b) => {
        if (a.is_dir !== b.is_dir) return b.is_dir - a.is_dir;
        const cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
        return cmp !== 0 ? cmp : (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
      });

      let startIdx = offset;
      if (cursorPos) {
        startIdx = rows.findIndex((r) => {
          if (r.is_dir < cursorPos.is_dir) return true;
          if (r.is_dir > cursorPos.is_dir) return false;
          const cmp = r.name.toLowerCase().localeCompare(cursorPos.name.toLowerCase());
          return cmp > 0 || (cmp === 0 && r.path > cursorPos.path);
        });
        if (startIdx === -1) startIdx = rows.length;
      }

      const pageRows = rows.slice(startIdx, startIdx + limit);
      const hasMore = startIdx + pageRows.length < rows.length;
      const nextCursor = hasMore && pageRows.length > 0 ? encodeTreeCursor(parentPath, pageRows.at(-1)) : null;
      const rootExtras = cleanParent === ''
        ? {
            total_notes: all.length,
            pinned: all
              .filter((n) => !n.locked && (n.indexed ? n.pinned : parseFrontmatter(n.content).pinned))
              .map((n) => ({ id: n.id, path: displayPathOf(n.path), name: (n.indexed ? n.title : parseFrontmatter(n.content).title) || noteStemOf(n.path) })),
          }
        : {};

      return {
        path: parentPath,
        name: parentPath.split('/').pop(),
        is_dir: true,
        children: pageRows.map((row) => ({ ...row, is_dir: Boolean(row.is_dir) })),
        children_loaded: true,
        children_loading: false,
        children_has_more: hasMore,
        children_total: rows.length,
        limit,
        offset: startIdx,
        next_cursor: nextCursor,
        ...rootExtras,
      };
    },

    async listDirectories({ userId }) {
      const folders = await repo.listFolders({ vaultId: await ensureVaultId(userId) });
      return ['notes', ...folders.map((f) => displayPathOf(f))];
    },

    async createFolder({ userId, folderPath }) {
      const valid = validatePortableFolderPath(stripNotesPrefix(folderPath));
      await repo.createFolder({ vaultId: await ensureVaultId(userId), path: valid });
      publishChange(userId, { kind: 'folder_created', path: displayPathOf(valid) });
      return { path: displayPathOf(valid), name: valid.split('/').pop() };
    },

    async renameFolder({ userId, folderPath, newName, sessionKey = '' }) {
      const now = readNow();
      const oldClean = stripNotesPrefix(folderPath);
      validatePortableFolderPath(oldClean);
      const cleanName = sanitizeSegment(newName);
      if (!cleanName) throw new CloudError(400, 'invalid_path', 'Invalid folder name');
      const parent = noteFolderOf(oldClean);
      const newClean = validatePortableFolderPath(parent ? `${parent}/${cleanName}` : cleanName);
      const vaultId = await ensureVaultId(userId);
      const renames = await repo.renameFolder({ vaultId, oldPath: oldClean, newPath: newClean, now });
      const linkInfo = await relinkVault(vaultId, renames, now, sessionKey);
      publishChange(userId, { kind: 'folder_renamed', path: displayPathOf(newClean) });
      return { path: displayPathOf(newClean), ...linkInfo };
    },

    async moveFolder({ userId, sourcePath, targetPath, sessionKey = '' }) {
      const now = readNow();
      const srcClean = stripNotesPrefix(sourcePath);
      validatePortableFolderPath(srcClean);
      const dstClean = stripNotesPrefix(targetPath);
      if (dstClean) validatePortableFolderPath(dstClean);
      if (dstClean === srcClean || dstClean.startsWith(`${srcClean}/`)) {
        throw new CloudError(400, 'invalid_path', 'Cannot move a folder into itself');
      }
      const newClean = validatePortableFolderPath(dstClean ? `${dstClean}/${srcClean.split('/').pop()}` : srcClean.split('/').pop());
      const vaultId = await ensureVaultId(userId);
      const renames = await repo.renameFolder({ vaultId, oldPath: srcClean, newPath: newClean, now });
      const linkInfo = await relinkVault(vaultId, renames, now, sessionKey);
      publishChange(userId, { kind: 'folder_moved', path: displayPathOf(newClean) });
      return { path: displayPathOf(newClean), ...linkInfo };
    },

    async deleteFolder({ userId, folderPath }) {
      const now = readNow();
      const clean = stripNotesPrefix(folderPath);
      validatePortableFolderPath(clean);
      const trashed = await repo.deleteFolder({ vaultId: await ensureVaultId(userId), path: clean, now });
      publishChange(userId, { kind: 'folder_deleted', path: displayPathOf(clean) });
      return { deleted: true, trashedCount: trashed.length };
    },

    async setFolderIcon({ userId, itemPath, icon, color }) {
      const clean = stripNotesPrefix(itemPath);
      const vaultId = await ensureVaultId(userId);
      const cleanIcon = icon === undefined ? undefined : (typeof icon === 'string' ? (icon.replace(/[\u0000-\u001F\u007F]/g, '').trim() || null) : icon);
      const cleanColor = color === undefined ? undefined : (typeof color === 'string' ? (color.replace(/[\u0000-\u001F\u007F]/g, '').trim() || null) : color);
      if (clean.endsWith('.md')) {
        const note = await repo.findNoteByPath({ vaultId, path: clean });
        if (!note) throw noteNotFound();
        if (cleanColor !== undefined) await repo.setNoteColor({ vaultId, noteId: note.id, color: cleanColor });
        publishChange(userId, { kind: 'note_color', noteId: note.id, path: displayPathOf(clean) });
        return { path: displayPathOf(clean), icon: cleanIcon || null, color: cleanColor || null };
      }
      if (clean) validatePortableFolderPath(clean);
      const cfg = await repo.setFolderConfig({ vaultId, path: clean, icon: cleanIcon, color: cleanColor });
      publishChange(userId, { kind: 'folder_updated', path: displayPathOf(clean) });
      return { path: displayPathOf(clean), ...cfg };
    },

    async listTags({ userId, sessionKey = '' }) {
      return (await getTagStats({ userId, sessionKey })).map((item) => item.tag);
    },

    async deleteTag({ userId, tag, sessionKey = '' }) {
      return renameTag({ userId, from: tag, to: null, sessionKey });
    },

    async bulkTag({ userId, ids = [], paths = [], tag, remove = false, sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const targets = new Map();
      for (const id of ids) {
        const rec = await repo.findNote({ vaultId, noteId: id });
        if (rec) targets.set(rec.id, rec);
      }
      for (const p of paths) {
        const rec = await repo.findNoteByPath({ vaultId, path: stripNotesPrefix(p) });
        if (rec) targets.set(rec.id, rec);
      }
      let updated = 0;
      const failed = [];
      for (const rec of targets.values()) {
        try {
          const r = await readReadableContent(vaultId, rec, sessionKey);
          if (r.locked && !r.unlocked) throw lockedError();
          const nextPlain = applyBulkTagInContent(r.content, tag, remove);
          if (nextPlain === null) continue;
          const stored = r.locked ? sealWithSession(nextPlain, r.lockSession) : nextPlain;
          await writeVersionedNote({ vaultId, noteId: rec.id, baseVersion: rec.currentVersion, storedContent: stored, now, summary: 'bulk_tag' });
          updated += 1;
        } catch (err) {
          failed.push({ id: rec.id, code: err?.code || 'failed' });
        }
      }
      if (updated > 0) publishChange(userId, { kind: 'tags_changed' });
      return { updated, failed };
    },

    async listCategories({ userId, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      return collectCategories((await loadNotesForQuery(vaultId, sessionKey)).filter((n) => !n.locked || n.unlocked));
    },

    async getPropertyTable({ userId, query = '', sort = 'modified', dir = 'desc', limit = 500, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const all = (await loadNotesForQuery(vaultId, sessionKey)).filter((n) => !n.locked || n.unlocked);
      const table = buildPropertyTable(all, { query, sort, dir, displayPathOf });
      return { ...table, rows: table.rows.slice(0, Math.max(1, Math.min(2000, Number(limit) || 500))) };
    },

    async search({ userId, query = '', limit = 50, offset = 0, mode = 'hybrid', sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const parsedTokens = tokenizeQuery(query);
      const positiveTerms = parsedTokens.filter((t) => t.kind === 'term' && !t.negated).map((t) => t.value);
      const hasOnlyTerms = parsedTokens.length > 0 && parsedTokens.every((t) => t.kind === 'term' && !t.negated);
      const safeMode = mode === 'exact' || mode === 'semantic' ? mode : 'hybrid';

      const safeLimit = Math.max(1, Math.min(200, Number.isInteger(limit) ? limit : 50));
      const safeOffset = Math.max(0, Number.isInteger(offset) ? offset : 0);
      const exactOnly = safeMode === 'exact' || !hasOnlyTerms || positiveTerms.length === 0;
      // Exact and related matches are one list to the person, so a page is cut from both put together:
      // a page of exact matches alone cannot know which notes the earlier pages already showed.
      const pageOptions = exactOnly ? { limit, offset } : { limit: Infinity, offset: 0 };

      let exactResult;
      let all;
      if (hasIndex) {
        all = await loadIndexedNotesForSession(vaultId, sessionKey);
        const ftsHitIds = positiveTerms.length > 0 ? await repo.searchFtsNoteIds({ vaultId, terms: positiveTerms }) : null;
        const attachmentHitMap = await buildAttachmentHitMap(vaultId, all, positiveTerms);
        exactResult = searchIndexedVaultNotes(all, { query, ftsHitIds, attachmentHitMap, ...pageOptions });
      } else {
        all = await loadAllReadableNotes(vaultId, sessionKey);
        const attachmentHitMap = await buildAttachmentHitMap(vaultId, all, positiveTerms);
        exactResult = searchVaultNotes(all, { query, attachmentHitMap, ...pageOptions });
      }

      if (exactOnly) {
        return exactResult;
      }

      const queryVec = computeLocalEmbedding(query);
      const storedEmbeddings = typeof repo.listNoteEmbeddings === 'function'
        ? await repo.listNoteEmbeddings({ vaultId })
        : [];
      const embedById = new Map(storedEmbeddings.map((e) => [e.noteId, e.vector]));
      const exactIds = new Set(exactResult.results.map((r) => r.id));
      const semanticHits = [];

      for (const note of all) {
        if (note.locked && !note.unlocked) continue;
        if (safeMode === 'hybrid' && exactIds.has(note.id)) continue;
        const titleText = String(note.title || note.name || noteStemOf(note.path || ''));
        const tagText = Array.isArray(note.tags) ? note.tags.join(' ') : '';
        const bodySample = String(note.content || note.excerpt || '');
        const docVec = embedById.get(note.id) || computeLocalEmbedding(`${titleText}\n${tagText}\n${bodySample}`);
        const cos = cosineSimilarity(queryVec, docVec);
        const fuzzy = fuzzyTrigramSimilarity(query, `${titleText} ${tagText} ${bodySample.slice(0, 600)}`);
        const combined = Math.max(cos, fuzzy * 0.85, cos * 0.75 + fuzzy * 0.45);
        if (combined < 0.24) continue;
        semanticHits.push({
          score: combined,
          updatedAt: note.updatedAt || 0,
          item: {
            id: note.id,
            path: displayPathOf(note.path),
            name: titleText,
            title: titleText,
            category: note.category || '',
            tags: Array.isArray(note.tags) ? note.tags : [],
            due: note.due || '',
            pinned: Boolean(note.pinned),
            favorite: Boolean(note.favorite),
            locked: Boolean(note.locked),
            modified: new Date(note.updatedAt || 0).toISOString(),
            excerpt: String(note.excerpt || '').slice(0, 180),
            matchKind: 'semantic',
            score: Math.round(combined * 100) / 100,
          },
        });
      }

      semanticHits.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
      const related = semanticHits.map((m) => m.item);
      const merged = safeMode === 'semantic' ? related : [...exactResult.results, ...related];
      const page = merged.slice(safeOffset, safeOffset + safeLimit);
      return {
        results: page,
        total: merged.length,
        limit: safeLimit,
        offset: safeOffset,
        hasMore: safeOffset + page.length < merged.length,
        mode: safeMode,
      };
    },

    async suggest({ userId, query = '', limit = 15, exclude = '', sessionKey = '' }) {
      return suggestNotes(await loadNotesForQuery(await ensureVaultId(userId), sessionKey), query, limit, exclude);
    },

    async resolveLink({ userId, name, sessionKey = '' }) {
      return resolveWikiLink(await loadNotesForQuery(await ensureVaultId(userId), sessionKey), name);
    },

    async getBacklinks({ userId, noteId, sessionKey = '' }) {
      return findBacklinks(await requireTargetAndLoad(userId, noteId, sessionKey), noteId);
    },

    async getUnlinkedMentions({ userId, noteId, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      if (!await repo.findNote({ vaultId, noteId })) throw noteNotFound();
      return findUnlinkedMentions(await loadAllReadableNotes(vaultId, sessionKey), noteId);
    },

    async linkMention({ userId, sourceId, targetId, targetName, sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const source = await repo.findNote({ vaultId, noteId: sourceId });
      if (!source) throw noteNotFound();
      const r = await readReadableContent(vaultId, source, sessionKey);
      if (r.locked && !r.unlocked) throw lockedError();
      let name = targetName;
      if (!name && targetId) {
        const target = await repo.findNote({ vaultId, noteId: targetId });
        if (target) {
          const tr = await readReadableContent(vaultId, target, sessionKey);
          name = (!tr.locked || tr.unlocked ? parseFrontmatter(tr.content).title : '') || noteStemOf(target.path);
        }
      }
      const res = linkFirstMention(r.content, name);
      if (!res.linked) return { linked: false };
      const stored = r.locked ? sealWithSession(res.content, r.lockSession) : res.content;
      const updated = await writeVersionedNote({ vaultId, noteId: source.id, baseVersion: source.currentVersion, storedContent: stored, now, summary: 'linked' });
      publishChange(userId, { kind: 'note_updated', noteId: source.id, path: displayPathOf(source.path), version: updated.currentVersion });
      return { linked: true, version: updated.currentVersion };
    },

    async getNeighbors({ userId, noteId, sessionKey = '' }) {
      return findNeighbors(await requireTargetAndLoad(userId, noteId, sessionKey), noteId);
    },

    async getBrokenLinks({ userId, sessionKey = '' }) {
      return findBrokenLinks(await loadNotesForQuery(await ensureVaultId(userId), sessionKey));
    },

    async getMaintenance({ userId, sessionKey = '', staleDays = 180 }) {
      const notes = await loadNotesForQuery(await ensureVaultId(userId), sessionKey);
      return buildVaultMaintenance(notes, { nowMs: readNow(), staleDays });
    },

    async getGraph({ userId, includeOrphans = true, sessionKey = '' }) {
      return buildGraph(await loadNotesForQuery(await ensureVaultId(userId), sessionKey), { includeOrphans });
    },
  };
}
