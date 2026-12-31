import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { NOTES_DIR } from './config.js';
import { getDb } from './database.js';
import { indexDirectoryTree, indexFile, indexPaths } from './indexing.js';
import { upsertFrontmatter } from './frontmatter.js';
import { isLockedNote, moveSession, readWithSession, sealWithSession, sessionFor } from './note-lock.js';
import { findTrashedRow, moveNoteToTrash, restoreFromTrash } from './trash.js';
import { isNoteName } from './trash-store.js';
import { planLinkUpdate, refreshNotesAfterRename } from './link-rename.js';
import { carryNoteAttachments } from './move-attachments.js';
import { relocateIndexRows } from './index-rows.js';
import { announceMutation, prepareAgentWrite } from './agent-write.js';
import { parseSearchQuery, searchEntriesPage } from './search.js';
import { searchFts } from './fts.js';
import {
  assertFileName,
  canonicalAppPath,
  decodeTextBuffer,
  folderLinkPatterns,
  headingLinkPattern,
  httpError,
  isPathInside,
  noteLinkNames,
  nowISO,
  readTextForRewrite,
  relPath,
  resolveNotesChildPath,
  resolveNotesPath,
  safePathName,
  textFileProblem,
  writeFileAtomic,
} from './utils.js';

const NOTE_NAME = /\.(md|txt)$/i;

/** A short fingerprint of a note's text. The editor sends back the one it started from with every save. */
export function textVersion(text) {
  return crypto.createHash('sha1').update(String(text ?? ''), 'utf8').digest('hex').slice(0, 16);
}

function missingNote(filePath) {
  if (findTrashedRow(getDb(), filePath)) throw httpError(410, 'File is in trash', 'trashed');
  throw httpError(404, 'File not found', 'not_found');
}

function lockedNoteError() {
  const error = httpError(423, 'This note is locked', 'locked');
  error.locked = true;
  return error;
}

function noteTextForEdit(fullPath, filePath, { allowUnlockedSession = true } = {}) {
  const stored = readTextForRewrite(fullPath);
  if (!isLockedNote(stored)) return { text: stored, session: null };
  // An external MCP client never inherits the window's unlock session. The note stays sealed unless the
  // person opens it in Monos, and even then the protocol does not become a way around the lock.
  if (!allowUnlockedSession) throw lockedNoteError();
  const session = sessionFor(filePath);
  if (!session) throw lockedNoteError();
  return { text: readWithSession(stored, session), session };
}

export class NoteChangedError extends Error {
  constructor(content, version) {
    super('The note changed on disk');
    this.name = 'NoteChangedError';
    this.statusCode = 409;
    this.apiCode = 'note_changed';
    this.changed = true;
    this.content = content;
    this.version = version;
  }
}

/** Reads the file itself, never the index. REST touches recency; an MCP read does not reorder the board. */
export function readNote(requestPath, { touch = false, allowUnlockedSession = true } = {}) {
  const fullPath = resolveNotesPath(requestPath);
  const filePath = relPath(fullPath);
  if (!fs.existsSync(fullPath)) missingNote(filePath);
  if (fs.statSync(fullPath).isDirectory()) throw httpError(400, 'Path is a directory', 'is_directory');

  const buffer = fs.readFileSync(fullPath);
  const problem = textFileProblem(buffer);
  const stored = decodeTextBuffer(buffer);
  let content = stored;
  if (isLockedNote(stored)) {
    if (!allowUnlockedSession) throw lockedNoteError();
    const session = sessionFor(filePath);
    if (!session) throw lockedNoteError();
    content = readWithSession(stored, session);
  }
  if (touch) getDb().prepare('UPDATE notes_index SET last_opened = ? WHERE path = ?').run(nowISO(), filePath);
  return {
    path: filePath,
    content,
    version: textVersion(content),
    ...(problem ? { readOnly: true, code: problem === 'nul-bytes' ? 'nul_bytes' : 'not_utf8' } : {}),
  };
}

/** Creates a note through the same frontmatter and no-overwrite rules as the editor. */
export function createNote({ title, category = '', tags = [], content = '', openIfExists = false, agent = false } = {}) {
  if (typeof title !== 'string') throw httpError(400, 'title must be text', 'invalid_title');
  if (category !== undefined && category !== null && typeof category !== 'string') throw httpError(400, 'category must be text', 'invalid_category');
  const cleanTags = tags == null ? [] : tags;
  const cleanContent = content == null ? '' : content;
  if (!Array.isArray(cleanTags) || cleanTags.some((tag) => typeof tag !== 'string')) throw httpError(400, 'tags must be a list of text', 'invalid_tags');
  if (typeof cleanContent !== 'string') throw httpError(400, 'content must be text', 'invalid_content');

  const cleanTitle = assertFileName(title.trim());
  const cleanCategory = category || '';
  const fileName = `${cleanTitle}.md`;
  const dirPath = cleanCategory ? resolveNotesChildPath(cleanCategory, { forCreate: true }) : NOTES_DIR;
  const requested = path.join(dirPath, fileName);
  // The final path goes through the realpath-aware resolver too: a folder inside the vault may be a symlink.
  const filePath = resolveNotesPath(relPath(requested));
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (cleanCategory) indexDirectoryTree(path.dirname(filePath));

  if (fs.existsSync(filePath)) {
    if (openIfExists) return { path: relPath(filePath), name: fileName, isDir: false, existing: true };
    const error = httpError(409, `A note named "${fileName.replace(/\.md$/, '')}" already exists in this folder.`, 'exists');
    error.path = relPath(filePath);
    throw error;
  }

  const noteContent = upsertFrontmatter(cleanContent, { title: cleanTitle, category: cleanCategory, tags: cleanTags, pinned: false });
  prepareAgentWrite(agent);
  writeFileAtomic(filePath, noteContent, 'utf-8');
  try {
    indexFile(filePath, noteContent);
  } catch (error) {
    console.error('Note created, index not updated:', error);
  }
  const relativePath = relPath(filePath);
  announceMutation([relativePath], { agent });
  return { path: relativePath, name: fileName, isDir: false };
}

/** The editor's explicit "save as new" path writes the supplied bytes, without adding frontmatter. */
export function saveNewNote(requestPath, content) {
  if (typeof content !== 'string') throw httpError(400, 'content must be a string', 'invalid_content');
  const fullPath = resolveNotesPath(requestPath);
  const filePath = relPath(fullPath);
  if (fs.existsSync(fullPath)) throw httpError(409, 'File already exists', 'exists');
  assertFileName(path.basename(fullPath));
  if (!NOTE_NAME.test(path.basename(fullPath))) throw httpError(400, 'A note is a .md or .txt file', 'note_extension');
  const folder = path.dirname(fullPath);
  if (!fs.existsSync(folder)) throw httpError(404, 'Folder not found', 'folder_not_found');
  if (!fs.statSync(folder).isDirectory()) throw httpError(400, 'Parent is not a folder', 'not_a_folder');
  writeFileAtomic(fullPath, content, 'utf-8');
  let modified = fs.statSync(fullPath).mtime.toISOString();
  try {
    indexFile(fullPath, content);
    modified = getDb().prepare('SELECT modified_at FROM notes_index WHERE path = ?').get(filePath)?.modified_at || modified;
  } catch (error) {
    console.error('Note created, index not updated:', error);
  }
  announceMutation([filePath]);
  return { path: filePath, name: path.basename(fullPath), isDir: false, message: 'Saved', modified, version: textVersion(content) };
}

/** Full Markdown replacement. A supplied base version makes a concurrent edit a conflict, never an overwrite. */
export function updateNote(requestPath, content, { baseVersion, allowUnlockedSession = true, agent = false } = {}) {
  if (typeof content !== 'string') throw httpError(400, 'content must be a string', 'invalid_content');
  if (baseVersion !== undefined && baseVersion !== null && typeof baseVersion !== 'string') {
    throw httpError(400, 'base_version must be a string', 'invalid_base_version');
  }
  const fullPath = resolveNotesPath(requestPath);
  const filePath = relPath(fullPath);
  if (!fs.existsSync(fullPath)) missingNote(filePath);
  if (fs.statSync(fullPath).isDirectory()) throw httpError(400, 'Path is a directory', 'is_directory');

  const onDisk = fs.readFileSync(fullPath);
  const problem = textFileProblem(onDisk);
  if (problem) throw httpError(409, 'The note is not valid UTF-8 text, so it was left unchanged', problem === 'nul-bytes' ? 'nul_bytes' : 'not_utf8');

  const storedOnDisk = decodeTextBuffer(onDisk);
  let current = { text: storedOnDisk, session: null };
  if (isLockedNote(storedOnDisk)) {
    if (!allowUnlockedSession) throw lockedNoteError();
    const session = sessionFor(filePath);
    if (!session) throw lockedNoteError();
    current = { text: readWithSession(storedOnDisk, session), session };
  }
  if (typeof baseVersion === 'string' && baseVersion && textVersion(current.text) !== baseVersion) {
    throw new NoteChangedError(current.text, textVersion(current.text));
  }
  const stored = current.session ? sealWithSession(content, current.session) : content;
  prepareAgentWrite(agent);
  writeFileAtomic(fullPath, stored, 'utf-8');
  let modified = fs.statSync(fullPath).mtime.toISOString();
  try {
    indexFile(fullPath, stored);
    modified = getDb().prepare('SELECT modified_at FROM notes_index WHERE path = ?').get(filePath)?.modified_at || modified;
  } catch (error) {
    console.error('Note saved, index not updated:', error);
  }
  announceMutation([filePath], { agent });
  return { message: 'Saved', modified, version: textVersion(content) };
}

/** Recoverable trash only. Permanent deletion, folders and attachments are deliberately not MCP tools. */
export function trashNote(requestPath, { agent = false } = {}) {
  const fullPath = resolveNotesPath(requestPath);
  const filePath = relPath(fullPath);
  if (!fs.existsSync(fullPath)) missingNote(filePath);
  if (fs.statSync(fullPath).isDirectory()) throw httpError(400, 'Only notes go to the trash from MCP', 'not_deletable');
  if (!isNoteName(path.basename(fullPath))) throw httpError(400, 'Only notes go to the trash from MCP', 'not_deletable');
  prepareAgentWrite(agent);
  const result = moveNoteToTrash(getDb(), fullPath);
  announceMutation([filePath], { agent });
  return { message: 'Moved to trash', trashedAt: result.trashedAt, trashPath: result.trashPath };
}

/** One page of notes in the recoverable trash. The file and its sidecar remain the source of truth. */
export function listTrashNotes({ limit = 50, offset = 0 } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw httpError(400, 'limit must be an integer from 1 to 200', 'invalid_limit');
  if (!Number.isInteger(offset) || offset < 0) throw httpError(400, 'offset must be a non-negative integer', 'invalid_offset');
  const db = getDb();
  const total = db.prepare("SELECT COUNT(*) AS count FROM notes_index WHERE is_dir = 0 AND trashed_at IS NOT NULL AND trashed_at != ''").get().count;
  const entries = db.prepare(`
    SELECT notes_index.*, folder_config.color
    FROM notes_index
    LEFT JOIN folder_config ON folder_config.path = notes_index.path
    WHERE notes_index.is_dir = 0 AND notes_index.trashed_at IS NOT NULL AND notes_index.trashed_at != ''
    ORDER BY notes_index.trashed_at DESC
    LIMIT ? OFFSET ?
  `).all(limit, offset);
  return { entries, total, hasMore: offset + entries.length < total, limit, offset };
}

/** Restore by the path the trash list returns, or by the real path under `.trash/`. */
export function restoreNote(requestPath, { agent = false } = {}) {
  const appPath = canonicalAppPath(requestPath);
  if (!appPath) throw httpError(400, 'Path required', 'path_required');
  const db = getDb();
  const row = findTrashedRow(db, appPath);
  if (!row) {
    const live = db.prepare("SELECT * FROM notes_index WHERE path = ? AND is_dir = 0 AND (trashed_at IS NULL OR trashed_at = '')").get(appPath);
    if (live) return { path: appPath, renamed: false, alreadyLive: true };
    throw httpError(404, 'File not found', 'not_found');
  }
  prepareAgentWrite(agent);
  const restored = restoreFromTrash(db, row);
  announceMutation([restored.path], { agent });
  return { path: restored.path, renamed: restored.renamed };
}

function isSameFile(left, right) {
  try {
    const a = fs.statSync(left);
    const b = fs.statSync(right);
    return a.ino === b.ino && a.dev === b.dev;
  } catch {
    return false;
  }
}

function notesBelow(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name.startsWith('_') || entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) notesBelow(full, out);
    else if (isNoteName(entry.name)) out.push(full);
  }
  return out;
}

/** Rename a note or folder, preserving index rows, lock sessions and wiki links. */
export function renameNote(requestPath, newName, { agent = false, allowFolders = true } = {}) {
  const cleanName = safePathName(newName);
  const fullPath = resolveNotesPath(requestPath);
  const filePath = relPath(fullPath);
  if (!fs.existsSync(fullPath)) missingNote(filePath);
  const isDir = fs.statSync(fullPath).isDirectory();
  if (isDir && !allowFolders) throw httpError(400, 'Only notes can be renamed over MCP', 'not_deletable');
  if (!isDir && isNoteName(path.basename(fullPath)) && !NOTE_NAME.test(cleanName)) {
    throw httpError(400, 'A note is a .md or .txt file', 'note_extension');
  }
  const newFullPath = path.join(path.dirname(fullPath), cleanName);
  if (newFullPath !== fullPath && fs.existsSync(newFullPath) && !isSameFile(fullPath, newFullPath)) {
    throw httpError(409, 'Target already exists', 'exists');
  }
  const newRelativePath = relPath(newFullPath);
  const linkPlan = isDir ? null : planLinkUpdate(getDb(), filePath, newRelativePath);
  prepareAgentWrite(agent);
  fs.renameSync(fullPath, newFullPath);
  relocateIndexRows(getDb(), filePath, newRelativePath, cleanName, path.dirname(newRelativePath).replace(/\\/g, '/'));
  moveSession(filePath, newRelativePath);
  let links = { updatedLinks: 0, updatedPaths: [], failedPaths: [] };
  if (isDir) indexPaths([newFullPath]);
  else links = refreshNotesAfterRename({ oldPath: filePath, newPath: newRelativePath, ...linkPlan });
  announceMutation([filePath, newRelativePath, ...(links.updatedPaths || [])], { agent });
  return { path: newRelativePath, name: cleanName, ...links };
}

/** Move a note or folder inside the vault, carrying the note's attachments with it. */
export function moveNote(requestPath, target, { agent = false, allowFolders = true } = {}) {
  const sourceFull = resolveNotesPath(requestPath);
  const sourcePath = relPath(sourceFull);
  const targetDir = resolveNotesPath(target, { allowRoot: true });
  if (!fs.existsSync(sourceFull)) missingNote(sourcePath);
  if (!fs.existsSync(targetDir)) throw httpError(404, 'Folder not found', 'folder_not_found');
  if (!fs.statSync(targetDir).isDirectory()) throw httpError(400, 'Target is not a folder', 'not_a_folder');
  const isDir = fs.statSync(sourceFull).isDirectory();
  if (isDir && !allowFolders) throw httpError(400, 'Only notes can be moved over MCP', 'not_deletable');
  if (isDir && isPathInside(sourceFull, targetDir)) throw httpError(400, 'A folder cannot be moved into itself', 'move_into_itself');
  const destination = path.join(targetDir, path.basename(sourceFull));
  if (path.resolve(destination) !== path.resolve(sourceFull) && fs.existsSync(destination)) {
    throw httpError(409, 'Target already exists', 'exists');
  }
  const newRelativePath = relPath(destination);
  prepareAgentWrite(agent);
  fs.renameSync(sourceFull, destination);
  relocateIndexRows(getDb(), sourcePath, newRelativePath, path.basename(destination), path.dirname(newRelativePath).replace(/\\/g, '/'));
  moveSession(sourcePath, newRelativePath);
  let carried = 0;
  try {
    if (isDir) {
      for (const note of notesBelow(destination)) {
        const before = path.join(sourceFull, path.relative(destination, note));
        carried += carryNoteAttachments({ oldNoteFull: before, newNoteFull: note, moved: { from: sourceFull, to: destination } }).carried;
      }
    } else if (isNoteName(path.basename(destination))) {
      carried = carryNoteAttachments({ oldNoteFull: sourceFull, newNoteFull: destination }).carried;
    }
  } catch (error) {
    console.error('Moved, but the pictures could not all be carried along:', error);
  }
  indexPaths([destination]);
  announceMutation([sourcePath, newRelativePath], { agent });
  return { message: 'Moved', path: newRelativePath, attachments: carried };
}

/** The same FTS narrowing, ranking and excerpts as POST /api/search. */
export function searchNotes({ query = '', searchContent = false, limit = 50, offset = 0, paginated = false } = {}) {
  if (query !== undefined && typeof query !== 'string') throw httpError(400, 'query must be a string', 'invalid_query');
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw httpError(400, 'limit must be an integer from 1 to 200', 'invalid_limit');
  if (!Number.isInteger(offset) || offset < 0) throw httpError(400, 'offset must be a non-negative integer', 'invalid_offset');
  const db = getDb();
  let candidatePaths = null;
  let parsedQuery = null;
  try {
    parsedQuery = parseSearchQuery(String(query || ''));
    candidatePaths = searchFts(db, parsedQuery, { searchContent: Boolean(searchContent) });
  } catch {
    candidatePaths = null;
  }
  const base = `
    FROM notes_index
    LEFT JOIN folder_config ON folder_config.path = notes_index.path
    WHERE notes_index.is_dir = 0
      AND (notes_index.trashed_at IS NULL OR notes_index.trashed_at = '')
  `;
  // Without a content search the fallback is still a whole-vault scan (short, negated and
  // filter-only queries never reach FTS), and pulling every note's text into memory for it made
  // each such search copy the corpus. The rows then carry no content; a page excerpt loads its
  // own note's text on demand through the getter below.
  const needsContent = Boolean(searchContent) || Boolean(parsedQuery?.body?.terms?.length);
  const columns = needsContent
    ? 'notes_index.*'
    : 'notes_index.path, notes_index.name, notes_index.name_nfc, notes_index.is_dir, notes_index.parent_path, notes_index.title, notes_index.tags, notes_index.category, notes_index.date_created, notes_index.modified_at, notes_index.last_opened, notes_index.board_order, notes_index.trashed_at, notes_index.pinned, notes_index.props, notes_index.original_path, notes_index.locked, notes_index.conflict';
  const rows = candidatePaths === null
    ? db.prepare(`SELECT ${columns}, folder_config.color ${base}`).all()
    : candidatePaths.length === 0
      ? []
      : db.prepare(`
          SELECT ${columns}, folder_config.color
          ${base}
            AND notes_index.path IN (${candidatePaths.map(() => '?').join(',')})
        `).all(...candidatePaths);
  const entries = needsContent ? rows : rows.map((row) => {
    let loaded = false;
    let value = '';
    Object.defineProperty(row, 'content', {
      enumerable: true,
      get() {
        if (!loaded) {
          loaded = true;
          value = db.prepare('SELECT content FROM notes_index WHERE path = ?').get(row.path)?.content || '';
        }
        return value;
      },
    });
    return row;
  });
  const page = searchEntriesPage(entries, { query, searchContent: Boolean(searchContent), limit, offset });
  return paginated ? page : page.results;
}

/** The indexed tree, without note bodies. Explicit call only: a large vault makes a large answer. */
export function getTree() {
  const db = getDb();
  const rows = db.prepare(`
    SELECT path, name, is_dir, parent_path, title, date_created, category, tags, pinned
    FROM notes_index
    WHERE trashed_at IS NULL OR trashed_at = ''
    ORDER BY is_dir DESC, name COLLATE NOCASE ASC
  `).all();
  const configs = new Map(db.prepare('SELECT path, icon, color FROM folder_config').all().map((row) => [row.path, row]));
  const childrenOf = new Map();
  for (const row of rows) {
    const siblings = childrenOf.get(row.parent_path);
    if (siblings) siblings.push(row);
    else childrenOf.set(row.parent_path, [row]);
  }

  function buildNode(relativePath) {
    const name = relativePath === 'notes' ? 'notes' : path.basename(relativePath);
    const folderConfig = configs.get(relativePath);
    return {
      path: relativePath,
      name,
      is_dir: true,
      icon: folderConfig?.icon || null,
      color: folderConfig?.color || null,
      size: 0,
      size_human: '',
      children: (childrenOf.get(relativePath) || []).map((child) => {
        if (child.is_dir) return buildNode(child.path);
        const childConfig = configs.get(child.path);
        return {
          path: child.path,
          name: child.name,
          is_dir: false,
          icon: childConfig?.icon || null,
          color: childConfig?.color || null,
          size: 0,
          size_human: '',
          children: [],
          metadata: {
            title: child.title || null,
            date: child.date_created || null,
            category: child.category || null,
            tags: JSON.parse(child.tags || '[]'),
            pinned: Boolean(child.pinned),
          },
        };
      }),
      metadata: null,
    };
  }
  return buildNode('notes');
}

function invalidTreeCursor() {
  return httpError(400, 'Invalid tree cursor', 'invalid_cursor');
}

function encodeTreeCursor(parentPath, row) {
  return Buffer.from(JSON.stringify({
    v: 1,
    parent: parentPath,
    is_dir: row.is_dir,
    name: row.name,
    path: row.path,
  }), 'utf8').toString('base64url');
}

function decodeTreeCursor(cursor, parentPath) {
  try {
    if (typeof cursor !== 'string' || !cursor || cursor.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
      throw invalidTreeCursor();
    }
    const decoded = Buffer.from(cursor, 'base64url');
    if (decoded.toString('base64url') !== cursor) throw invalidTreeCursor();
    const value = JSON.parse(decoded.toString('utf8'));
    if (value?.v !== 1 || value.parent !== parentPath || ![0, 1].includes(value.is_dir)
      || typeof value.name !== 'string' || typeof value.path !== 'string'
      || value.path !== `${parentPath}/${value.name}`) {
      throw invalidTreeCursor();
    }
    return value;
  } catch (error) {
    if (error?.apiCode === 'invalid_cursor') throw error;
    throw invalidTreeCursor();
  }
}

/** One page of direct children for the sidebar. The full tree stays available to MCP and legacy clients. */
export function getTreeChildren(requestPath = 'notes', { limit = 200, offset = 0, cursor } = {}) {
  const parentPath = canonicalAppPath(requestPath);
  if (!parentPath) throw httpError(400, 'Invalid notes folder path', 'invalid_path');
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw httpError(400, 'limit must be an integer from 1 to 500', 'invalid_limit');
  if (!Number.isInteger(offset) || offset < 0) throw httpError(400, 'offset must be a non-negative integer', 'invalid_offset');
  const hasCursor = cursor !== undefined && cursor !== null;
  if (hasCursor && offset !== 0) throw invalidTreeCursor();
  const cursorPosition = hasCursor ? decodeTreeCursor(cursor, parentPath) : null;

  const db = getDb();
  const parent = parentPath === 'notes' ? null : db.prepare('SELECT * FROM notes_index WHERE path = ?').get(parentPath);
  if (parentPath !== 'notes' && (!parent || !parent.is_dir || parent.trashed_at)) {
    throw httpError(404, 'Folder not found', 'folder_not_found');
  }

  const configs = new Map(db.prepare('SELECT path, icon, color FROM folder_config').all().map((row) => [row.path, row]));
  const total = db.prepare(`
    SELECT COUNT(*) AS count FROM notes_index
    WHERE parent_path = ? AND (trashed_at IS NULL OR trashed_at = '')
  `).get(parentPath).count;
  // The path tiebreaker makes rows with case-insensitively equal names deterministic. A keyset page reads one
  // extra row to learn whether another page exists; offset clients keep their original LIMIT/OFFSET query.
  const rows = cursorPosition ? db.prepare(`
    SELECT path, name, is_dir, parent_path, title, date_created, category, tags, pinned
    FROM notes_index
    WHERE parent_path = ? AND (trashed_at IS NULL OR trashed_at = '')
      AND (
        is_dir < ?
        OR (is_dir = ? AND name COLLATE NOCASE > ?)
        OR (is_dir = ? AND name COLLATE NOCASE = ? AND path > ?)
      )
    ORDER BY is_dir DESC, name COLLATE NOCASE ASC, path ASC
    LIMIT ?
  `).all(
    parentPath,
    cursorPosition.is_dir,
    cursorPosition.is_dir, cursorPosition.name,
    cursorPosition.is_dir, cursorPosition.name, cursorPosition.path,
    limit + 1,
  ) : db.prepare(`
    SELECT path, name, is_dir, parent_path, title, date_created, category, tags, pinned
    FROM notes_index
    WHERE parent_path = ? AND (trashed_at IS NULL OR trashed_at = '')
    ORDER BY is_dir DESC, name COLLATE NOCASE ASC, path ASC
    LIMIT ? OFFSET ?
  `).all(parentPath, limit, offset);
  const pageRows = cursorPosition ? rows.slice(0, limit) : rows;
  const hasMore = cursorPosition ? rows.length > limit : offset + pageRows.length < total;

  const parentConfig = configs.get(parentPath);
  const children = pageRows.map((child) => {
    const childConfig = configs.get(child.path);
    if (child.is_dir) {
      return {
        path: child.path,
        name: child.name,
        is_dir: true,
        icon: childConfig?.icon || null,
        color: childConfig?.color || null,
        size: 0,
        size_human: '',
        children: [],
        children_loaded: false,
        children_loading: false,
        children_has_more: false,
        children_total: 0,
        metadata: null,
      };
    }
    return {
      path: child.path,
      name: child.name,
      is_dir: false,
      icon: childConfig?.icon || null,
      color: childConfig?.color || null,
      size: 0,
      size_human: '',
      children: [],
      metadata: {
        title: child.title || null,
        date: child.date_created || null,
        category: child.category || null,
        tags: JSON.parse(child.tags || '[]'),
        pinned: Boolean(child.pinned),
      },
    };
  });

  const result = {
    path: parentPath,
    name: parentPath === 'notes' ? 'notes' : parent.name,
    is_dir: true,
    icon: parentConfig?.icon || null,
    color: parentConfig?.color || null,
    size: 0,
    size_human: '',
    children,
    children_loaded: true,
    children_loading: false,
    children_has_more: hasMore,
    children_total: total,
    metadata: null,
    limit,
    offset,
    next_cursor: hasMore && pageRows.length > 0 ? encodeTreeCursor(parentPath, pageRows[pageRows.length - 1]) : null,
  };

  if (parentPath === 'notes') {
    result.total_notes = db.prepare("SELECT COUNT(*) AS count FROM notes_index WHERE is_dir = 0 AND (trashed_at IS NULL OR trashed_at = '')").get().count;
    result.pinned = db.prepare(`
      SELECT path, title, name FROM notes_index
      WHERE is_dir = 0 AND pinned = 1 AND (trashed_at IS NULL OR trashed_at = '')
      ORDER BY name COLLATE NOCASE ASC
    `).all().map((row) => ({ path: row.path, name: row.title?.trim() || row.name.replace(/\.md$/i, '') }));
  }

  return result;
}

export function getBacklinks(requestPath) {
  const filePath = canonicalAppPath(requestPath);
  const db = getDb();
  const note = filePath ? db.prepare('SELECT * FROM notes_index WHERE path = ?').get(filePath) : null;
  if (!note || note.trashed_at) return [];
  const aliases = db.prepare('SELECT alias_nfc FROM note_aliases WHERE path = ?').all(filePath).map((row) => row.alias_nfc);
  const names = noteLinkNames(note, aliases);
  const linkMatch = "(nl.target_name = ? OR nl.target_name LIKE ? ESCAPE '\\' OR nl.target_name LIKE ? ESCAPE '\\' OR nl.target_name LIKE ? ESCAPE '\\')";
  const backlinks = db.prepare(`
    SELECT DISTINCT ni.* FROM notes_index ni
    JOIN note_links nl ON nl.source_path = ni.path
    WHERE (${names.map(() => linkMatch).join(' OR ')})
      AND ni.path != ?
      AND (ni.trashed_at IS NULL OR ni.trashed_at = '')
  `).all(...names.flatMap((name) => [name, headingLinkPattern(name), ...folderLinkPatterns(name)]), filePath);
  return backlinks.map((entry) => ({
    path: entry.path,
    name: entry.title?.trim() || entry.name.replace('.md', ''),
    type: 'backlink',
  }));
}
