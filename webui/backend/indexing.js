import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'node:url';
import { isAgentRuleFile } from './agent-rules.js';
import { getDb } from './database.js';
import { indexNoteForFts, removeNoteFromFts, ensureFtsSchema, ftsInSync, rebuildFts } from './fts.js';
import { parseFrontmatterMetadata } from './search.js';
import { NOTES_DIR } from './config.js';
import { upsertFrontmatter } from './frontmatter.js';
import { readProperties } from './properties.js';
import { isLockedNote } from './note-lock.js';
import { looksConflicted } from './conflict-markers.js';
import { loadFolderConfig } from './folder-config.js';
import { TRASH_NAME, SIDECAR_SUFFIX, isSidecarName, trashInfo } from './trash-store.js';
// trash.js indexes the notes it moves, so the two import each other; neither uses the other while loading.
import { migrateLegacyTrash } from './trash.js';
import { extractWikiLinks, nowISO, readTextFile, relPath, resolveNotesPath, writeFileAtomic } from './utils.js';

function parseCachedTags(rawTags) {
  if (!rawTags) return [];
  try {
    const parsed = JSON.parse(rawTags);
    return Array.isArray(parsed)
      ? parsed.map((tag) => String(tag).trim()).filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

function metadataEqual(left, right) {
  return left.title === right.title
    && left.category === right.category
    && left.pinned === right.pinned
    && JSON.stringify(left.tags) === JSON.stringify(right.tags);
}

function indexFileRow(filePath, storedContent) {
  // A locked note's text is sealed on disk: the index keeps none of it, so search cannot read it.
  const content = isLockedNote(storedContent) ? '' : storedContent;
  const db = getDb();
  const relativePath = relPath(filePath);
  const name = path.basename(filePath);
  // Имена с диска приходят разложенными (NFD), связи набирают сложёнными
  // (NFC). Ключ поиска нормализован, чтобы сравнение не зависело от формы.
  const nameNfc = name.normalize('NFC');
  const parentPath = path.dirname(relativePath).replace(/\\/g, '/');
  const stats = fs.statSync(filePath);
  const isDir = stats.isDirectory();
  const modifiedAt = stats.mtime.toISOString();
  const metadata = !isDir ? parseFrontmatterMetadata(content) : { title: '', tags: [], category: '' };
  const properties = !isDir ? readProperties(content || '') : [];
  const existing = db.prepare('SELECT * FROM notes_index WHERE path = ?').get(relativePath);

  if (existing) {
    db.prepare(`
      UPDATE notes_index SET name = ?, name_nfc = ?, is_dir = ?, parent_path = ?, title = ?, tags = ?, category = ?, content = ?, modified_at = ?, pinned = ?, props = ?
      WHERE path = ?
    `).run(
      name,
      nameNfc,
      isDir ? 1 : 0,
      parentPath,
      metadata.title || '',
      JSON.stringify(metadata.tags),
      metadata.category || '',
      content || '',
      modifiedAt,
      metadata.pinned ? 1 : 0,
      JSON.stringify(properties),
      relativePath
    );
  } else {
    db.prepare(`
      INSERT INTO notes_index (path, name, name_nfc, is_dir, parent_path, title, content, tags, category, date_created, modified_at, last_opened, pinned, props)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      relativePath,
      name,
      nameNfc,
      isDir ? 1 : 0,
      parentPath,
      metadata.title,
      content || '',
      JSON.stringify(metadata.tags),
      metadata.category || '',
      nowISO(),
      modifiedAt,
      nowISO(),
      metadata.pinned ? 1 : 0,
      JSON.stringify(properties)
    );
  }

  if (!isDir) {
    const sealed = isLockedNote(storedContent);
    db.prepare('UPDATE notes_index SET locked = ?, conflict = ? WHERE path = ?')
      .run(sealed ? 1 : 0, !sealed && looksConflicted(content) ? 1 : 0, relativePath);
    // A note in the trash is told from the others by its place, not by the index: the sidecar next to it says
    // where it came from and when it went (trash-store.js).
    const trash = trashInfo(filePath);
    if (trash) {
      db.prepare('UPDATE notes_index SET trashed_at = ?, original_path = ?, board_order = NULL WHERE path = ?')
        .run(trash.trashedAt, trash.originalApp, relativePath);
    }
  }

  db.prepare('DELETE FROM note_links WHERE source_path = ?').run(relativePath);
  if (content && !isDir) {
    const links = extractWikiLinks(content);
    const insertLink = db.prepare('INSERT INTO note_links (source_path, target_name) VALUES (?, ?)');
    const transaction = db.transaction((sourcePath, linkNames) => {
      for (const target of linkNames) insertLink.run(sourcePath, target);
    });
    transaction(relativePath, links);
  }

  db.prepare('DELETE FROM note_aliases WHERE path = ?').run(relativePath);
  if (!isDir) {
    const insertAlias = db.prepare('INSERT OR IGNORE INTO note_aliases (path, alias, alias_nfc) VALUES (?, ?, ?)');
    for (const alias of metadata.aliases || []) insertAlias.run(relativePath, alias, alias.normalize('NFC'));
  }

  return { relativePath, name, metadata, content, isDir };
}

/**
 * One file into the index, in a single transaction: the row, its links and its aliases land together or
 * not at all. Written statement by statement, a crash in the middle left a half-updated row that the
 * holds-check (content/mtime/name) then trusted forever — backlinks and alias search silently wrong.
 * The FTS text index follows after the commit, best effort: it is an accelerator, rebuilt by the next
 * full pass when it falls out of step, and losing it must not block a save.
 */
export function indexFile(filePath, storedContent) {
  const db = getDb();
  const written = db.transaction(() => indexFileRow(filePath, storedContent))();
  try {
    indexNoteForFts(db, {
      path: written.relativePath,
      name: written.name,
      title: written.metadata.title || '',
      tags: JSON.stringify(written.metadata.tags),
      content: written.content || '',
      is_dir: written.isDir ? 1 : 0,
    });
  } catch {
    // The FTS table is an accelerator; losing it must not block a save.
  }
}

/**
 * Indexing after a file is already written must never fail the request that wrote it: the text is on
 * disk, and a 500 would send the client into a retry that meets its own save as a stale-base conflict.
 * The failure is logged; the watcher and the next full pass bring the index back.
 */
export function indexFileSafely(filePath, storedContent) {
  try {
    indexFile(filePath, storedContent);
    return true;
  } catch (error) {
    console.error(`Indexing failed for ${path.basename(filePath)}: ${error.message}`);
    return false;
  }
}

/**
 * Reads the file and indexes it, with the read inside the guard: evaluating `readTextFile(...)` as an
 * argument of `indexFileSafely` throws before the call, so a file that became unreadable after its write
 * answered 500 on a note that is safely on disk. Returns whether the index now holds the file.
 */
export function indexFileFromDiskSafely(filePath) {
  try {
    return indexFileSafely(filePath, readTextFile(filePath));
  } catch (error) {
    console.error(`Indexing failed for ${path.basename(filePath)}: ${error.message}`);
    return false;
  }
}

export function indexDirectoryTree(dirPath) {
  const notesRoot = path.resolve(NOTES_DIR);
  const currentPath = path.resolve(dirPath);

  if (currentPath === notesRoot || !currentPath.startsWith(notesRoot + path.sep)) return;

  indexDirectoryTree(path.dirname(currentPath));
  indexFile(currentPath, '');
}

/** Есть ли в файле блок шапки вообще. */
// Блок без единого ключа (`---\n---`) — тоже шапка: раньше такой файл
// считался легаси, и удалённые метаданные возвращались из кэша.
const FRONTMATTER_BLOCK = /^\uFEFF?---(?:\r?\n)([\s\S]*?)(?:\r?\n)?---(?:\r?\n|$)/;

export function migrateCachedMetadataToFrontmatter(db = getDb()) {
  const rows = db.prepare(`
    SELECT path, title, tags, category
    FROM notes_index
    WHERE is_dir = 0
      AND (
        title IS NOT NULL AND title != ''
        OR tags IS NOT NULL AND tags != '' AND tags != '[]'
        OR category IS NOT NULL AND category != ''
      )
  `).all();

  for (const row of rows) {
    if (!/\.md$/i.test(row.path || '')) continue;

    let fullPath;
    try {
      fullPath = resolveNotesPath(row.path);
    } catch {
      continue;
    }

    if (!fs.existsSync(fullPath)) continue;

    let content;
    try {
      content = readTextFile(fullPath);
    } catch {
      // Unreadable: left alone here. The pass below reads the same file and reports it.
      continue;
    }
    // Миграция существует для старых файлов, у которых метаданные жили только в
    // БД. Файл, у которого шапка УЖЕ есть, — не легаси: шапка это источник
    // истины. Раньше здесь бралось `currentMetadata.x || row.x`, и удалённое
    // пользователем значение возвращалось из кэша при каждом старте бэкенда —
    // ручная правка шапки отменялась молча.
    if (FRONTMATTER_BLOCK.test(content)) continue;

    const currentMetadata = parseFrontmatterMetadata(content);
    const cachedTags = parseCachedTags(row.tags);
    const nextMetadata = {
      title: currentMetadata.title || row.title || '',
      category: currentMetadata.category || row.category || '',
      tags: currentMetadata.tags.length ? currentMetadata.tags : cachedTags,
      pinned: currentMetadata.pinned,
    };

    if (!metadataEqual(currentMetadata, nextMetadata)) {
      writeFileAtomic(fullPath, upsertFrontmatter(content, nextMetadata), 'utf-8');
    }
  }
}

/**
 * Whether the index already holds this file exactly: same text, same modification time, same place. Such a file
 * is left alone — reading every note back into the database on each start, each sync and each setup was a
 * minute of frozen app on a big vault, for no change.
 */
function indexHolds(row, filePath, storedContent, stats) {
  if (!row) return false;
  const content = isLockedNote(storedContent) ? '' : storedContent;
  const trash = trashInfo(filePath);
  return row.modified_at === stats.mtime.toISOString()
    && row.content === content
    && row.name === path.basename(filePath)
    && row.parent_path === path.dirname(relPath(filePath)).replace(/\\/g, '/')
    && (!trash || (row.trashed_at === trash.trashedAt && row.original_path === trash.originalApp));
}

// Per connection: the prepared statements, and whether the one-off metadata migration has run.
const contexts = new WeakMap();
function contextOf(db) {
  let context = contexts.get(db);
  if (!context) {
    context = {
      migrated: false,
      trashMigrated: false,
      rowOf: db.prepare('SELECT * FROM notes_index WHERE path = ?'),
      insertDir: db.prepare(`
        INSERT INTO notes_index (path, name, name_nfc, is_dir, parent_path, content, date_created, modified_at, last_opened)
        VALUES (?, ?, ?, 1, ?, '', ?, ?, ?)
      `),
      updateDir: db.prepare('UPDATE notes_index SET name = ?, parent_path = ?, modified_at = ? WHERE path = ?'),
      familyOf: db.prepare("SELECT path FROM notes_index WHERE path = ? OR path LIKE ? || '/%'"),
      deleteFamily: db.prepare("DELETE FROM notes_index WHERE path = ? OR path LIKE ? || '/%'"),
    };
    contexts.set(db, context);
  }
  return context;
}

/** A folder's row, made or brought up to date. */
function upsertDirectory(db, fullPath, name) {
  const { rowOf, insertDir, updateDir } = contextOf(db);
  const relativePath = relPath(fullPath);
  const existing = rowOf.get(relativePath);
  const parentPath = path.dirname(relativePath).replace(/\\/g, '/');
  const modifiedAt = fs.statSync(fullPath).mtime.toISOString();
  if (!existing) {
    insertDir.run(relativePath, name, name.normalize('NFC'), parentPath, nowISO(), modifiedAt, nowISO());
  } else if (existing.name !== name || existing.parent_path !== parentPath || existing.modified_at !== modifiedAt) {
    updateDir.run(name, parentPath, modifiedAt, relativePath);
  }
}

// The notes, and the folders, that the last look could not read, by path under the notes folder. Settings lists them.
const unreadable = new Set();
let indexQueue = Promise.resolve();
let activeIndexWorker = null;
let fullIndexRunning = false;
let pendingFullIndexes = 0;
const deferredIndexPaths = new Set();

export function unreadableNotes() {
  return [...unreadable].sort();
}

function replaceUnreadable(paths) {
  unreadable.clear();
  for (const item of Array.isArray(paths) ? paths : []) unreadable.add(String(item));
}

async function runIndexWorker() {
  const { utilityProcess } = await import('electron');
  const workerPath = fileURLToPath(new URL('./index-worker.js', import.meta.url));
  const child = utilityProcess.fork(workerPath, [], {
    env: process.env,
    cwd: process.cwd(),
    stdio: 'inherit',
    serviceName: 'Monos Notes Indexer',
  });
  activeIndexWorker = child;
  fullIndexRunning = true;

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(value);
    };
    child.once('message', (message) => {
      child.kill();
      finish(message?.ok ? null : new Error(message?.error || 'Index worker failed'), message);
    });
    child.once('exit', (code) => finish(new Error(`Index worker exited with code ${code}`)));
    child.once('error', (error) => finish(error));
    child.postMessage({ id: 1, type: 'index-all' });
  });
}

/** Full indexing blocks in Node/tests; Electron performs the same pass outside its main process. */
export function indexAllFilesAsync() {
  if (!process.versions?.electron) {
    indexAllFiles();
    return Promise.resolve();
  }
  pendingFullIndexes += 1;
  const run = indexQueue.then(async () => {
    try {
      const result = await runIndexWorker();
      replaceUnreadable(result?.unreadable);
    } finally {
      fullIndexRunning = false;
      activeIndexWorker = null;
      pendingFullIndexes -= 1;
      if (pendingFullIndexes === 0 && deferredIndexPaths.size) {
        const paths = [...deferredIndexPaths];
        deferredIndexPaths.clear();
        indexPaths(paths);
      }
    }
  });
  indexQueue = run.catch(() => {});
  return run;
}

export function waitForIndexing() {
  return indexQueue;
}

export function stopIndexWorker() {
  if (activeIndexWorker) activeIndexWorker.kill();
  activeIndexWorker = null;
}

function underNotes(fullPath) {
  return path.relative(NOTES_DIR, fullPath).split(path.sep).join('/') || fullPath;
}

// A file or folder that cannot be read is skipped, and the pass goes on. Its rows stay as they were.
function skipUnreadable(fullPath, error) {
  const name = underNotes(fullPath);
  unreadable.add(name);
  console.warn(`Could not read ${name}, so it was skipped: ${error.message}`);
}

/**
 * A note file, read into the index unless the index already holds it exactly. A note that cannot be read is skipped
 * and the pass goes on; a failure of the index itself is not caught here and ends the pass, as before.
 */
function indexNoteSafely(db, fullPath) {
  let text;
  let stats;
  try {
    text = readTextFile(fullPath);
    stats = fs.statSync(fullPath);
  } catch (error) {
    skipUnreadable(fullPath, error);
    return;
  }
  if (indexHolds(contextOf(db).rowOf.get(relPath(fullPath)), fullPath, text, stats)) return;
  indexFile(fullPath, text);
}

const isNoteFile = (name) => /\.(md|txt)$/i.test(name);
const isHiddenSegment = (segment) => segment.startsWith('_') || segment.startsWith('.');

/** Everything under a folder; `seen` collects the paths met, for the sweep of what is gone. */
function indexSubtree(db, dir, seen) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    // Nothing under a folder that cannot be listed is looked at, so its rows are kept: the sweep must not drop them.
    for (const row of contextOf(db).familyOf.all(relPath(dir), relPath(dir))) seen?.add(row.path);
    skipUnreadable(dir, error);
    return;
  }
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    // A link may lead out of the folder, to files that are not notes of this vault, and then they would turn up in
    // search, on the board and in a print. A link is skipped whole, and any row it had is swept as gone.
    if (entry.isSymbolicLink()) continue;
    if (dir === NOTES_DIR && entry.name === TRASH_NAME && entry.isDirectory()) {
      indexTrash(db, fullPath, seen);
      continue;
    }
    // Hidden names are not notes in any pass: the incremental look skips them (indexPathsSync), so the
    // full pass must too — and must not add them to `seen`, or the sweep would keep their stale rows.
    if (isHiddenSegment(entry.name)) continue;
    seen?.add(relPath(fullPath));

    if (entry.isDirectory()) {
      upsertDirectory(db, fullPath, entry.name);
      indexSubtree(db, fullPath, seen);
      continue;
    }

    // The agent's rule files at the top of the folder (AGENTS.md, CLAUDE.md…) are not notes.
    if (isAgentRuleFile(fullPath)) continue;
    if (isNoteFile(entry.name)) indexNoteSafely(db, fullPath);
  }
}

/**
 * The notes in `.trash/`: indexed like any note, marked by their place (see indexFile). The trash has no folder rows,
 * so it never shows in the tree, and its sidecar files are not notes.
 */
function indexTrash(db, dir, seen) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    for (const row of contextOf(db).familyOf.all(relPath(dir), relPath(dir))) seen?.add(row.path);
    skipUnreadable(dir, error);
    return;
  }
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      indexTrash(db, fullPath, seen);
    } else if (isNoteFile(entry.name) && !isSidecarName(entry.name)) {
      seen?.add(relPath(fullPath));
      indexNoteSafely(db, fullPath);
    }
  }
}

export function indexAllFiles() {
  const db = getDb();
  const indexedPaths = new Set();
  let ftsAvailable = true;
  unreadable.clear();

  fs.mkdirSync(NOTES_DIR, { recursive: true });
  try {
    ensureFtsSchema(db);
  } catch {
    // No FTS5 in this build — search falls back to the linear scan.
    ftsAvailable = false;
  }
  // Notes from before metadata lived in the file: moved over once. It reads every note that has any metadata,
  // which is most of them, so it does not run again for each pass.
  const context = contextOf(db);
  if (!context.migrated) {
    migrateCachedMetadataToFrontmatter(db);
    context.migrated = true;
  }
  // A trash that lived in the index only moves into `.trash/` before anything is read, once per start.
  if (!context.trashMigrated) {
    migrateLegacyTrash(db);
    context.trashMigrated = true;
  }
  // The icons and colours come from their file; a vault that only has them in the table gets the file first.
  loadFolderConfig(db);

  // One transaction for the whole pass: every statement committing on its own made each note cost a disk sync.
  db.transaction(() => {
    indexSubtree(db, NOTES_DIR, indexedPaths);

    const allPaths = db.prepare('SELECT path FROM notes_index').all().map((row) => row.path);
    for (const itemPath of allPaths) {
      if (!indexedPaths.has(itemPath)) forgetPath(db, itemPath);
    }

    ensureTextIndex(db, ftsAvailable);
  })();
}

/** A note, or a folder with everything in it, gone from the disk: out of the index and the text index. */
function forgetPath(db, itemPath) {
  const { familyOf, deleteFamily } = contextOf(db);
  const family = familyOf.all(itemPath, itemPath).map((row) => row.path);
  deleteFamily.run(itemPath, itemPath);
  for (const gone of family) {
    try {
      removeNoteFromFts(db, gone);
    } catch {
      // A missing FTS index must not break reindexing.
    }
  }
}

// Notes left alone are not written to the text index again, so an index that fell out of step (a new tokenizer,
// a table dropped by an older build) has to be filled from the rows.
function ensureTextIndex(db, available = true) {
  if (!available) return;
  try {
    if (!ftsInSync(db)) rebuildFts(db);
  } catch {
    // Search falls back to the scan.
  }
}

/**
 * Brings the index up to date for these files only (absolute paths): what a pull or an agent changed, rather than
 * every note again. A file that is gone leaves the index; a folder is read through; a file under a hidden folder
 * is not a note.
 */
export function indexPaths(fullPaths) {
  if (fullIndexRunning || pendingFullIndexes > 0) {
    for (const fullPath of fullPaths) deferredIndexPaths.add(path.resolve(fullPath));
    return;
  }
  indexPathsSync(fullPaths);
}

function indexPathsSync(fullPaths) {
  const db = getDb();
  const notesRoot = path.resolve(NOTES_DIR);
  db.transaction(() => {
    const ensured = new Set();
    // A clone can bring a whole `.trash/` tree with it. Any change under notes is
    // enough reason to refresh that tree: sidecars and nested folders arrive together.
    const trashRoot = path.join(notesRoot, TRASH_NAME);
    if (fs.existsSync(trashRoot)) indexTrash(db, trashRoot, null);
    const ensureAncestors = (dir) => {
      const absolute = path.resolve(dir);
      if (absolute === notesRoot || !absolute.startsWith(notesRoot + path.sep) || ensured.has(absolute)) return;
      ensureAncestors(path.dirname(absolute));
      upsertDirectory(db, absolute, path.basename(absolute));
      ensured.add(absolute);
    };
    for (const fullPath of fullPaths) {
      let absolute = path.resolve(fullPath);
      const relative = path.relative(notesRoot, absolute);
      if (!relative || relative.startsWith('..')) continue;
      const segments = relative.split(path.sep);
      const inTrash = segments[0] === TRASH_NAME;
      if (inTrash && segments.length === 1) {
        indexTrash(db, absolute, null);
        continue;
      }
      // A file under a hidden folder is not a note; the trash is the one hidden folder that holds notes.
      if (segments.slice(inTrash ? 1 : 0).some(isHiddenSegment)) continue;
      // The file that says where a trashed note came from changes with the note: the note is the one to read again.
      if (inTrash && absolute.endsWith(SIDECAR_SUFFIX)) absolute = absolute.slice(0, -SIDECAR_SUFFIX.length);
      // This look decides again whatever it was before: readable, unreadable, or gone.
      unreadable.delete(underNotes(absolute));

      let stats = null;
      try { stats = fs.lstatSync(absolute); } catch { /* gone */ }
      if (!stats || stats.isSymbolicLink()) {
        forgetPath(db, relPath(absolute));
        continue;
      }
      if (inTrash) {
        if (stats.isDirectory()) indexTrash(db, absolute, null);
        else if (isNoteFile(path.basename(absolute)) && !isSidecarName(path.basename(absolute))) indexNoteSafely(db, absolute);
        continue;
      }
      ensureAncestors(path.dirname(absolute));
      if (stats.isDirectory()) {
        upsertDirectory(db, absolute, path.basename(absolute));
        indexSubtree(db, absolute, null);
      } else if (!isAgentRuleFile(absolute) && isNoteFile(path.basename(absolute))) {
        indexNoteSafely(db, absolute);
      }
    }
    ensureTextIndex(db);
  })();
}
