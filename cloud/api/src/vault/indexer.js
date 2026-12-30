import { parseFrontmatter, parseNoteExtras } from '../../../../webui/frontend/src/lib/frontmatter.js';
import { cardExcerpt } from '../../../../webui/frontend/src/lib/card-excerpt.js';
import { extractCustomProperties, extractDate, extractFavorite } from './frontmatter-ops.js';
import { extractAttachmentRefs, extractWikiLinks } from './links.js';
import { isLockedNote } from './lock.js';

function stemOf(portablePath) {
  const seg = String(portablePath ?? '').split('/').pop() ?? '';
  return seg.replace(/\.md$/i, '');
}

const FENCED_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;
const TASK_LINE_RE = /^[ \t]*[-*]\s+\[([ xX])\]\s+/gm;

function countTasks(body) {
  const stripped = String(body ?? '').replace(FENCED_RE, '');
  let open = 0;
  let done = 0;
  for (const m of stripped.matchAll(TASK_LINE_RE)) {
    if (m[1].toLowerCase() === 'x') done += 1;
    else open += 1;
  }
  return { open, done };
}

/**
 * Extracts a safe index entry for SQLite (`note_index` + `notes_fts`).
 * Security invariant: locked notes never write plaintext, excerpts, tags,
 * custom properties, due dates, tasks, source URLs, wiki links, or attachment
 * refs into SQLite.
 */
export function extractNoteIndexEntry(record, rawContent) {
  const stem = stemOf(record.path);
  const raw = String(rawContent ?? '');
  const locked = isLockedNote(raw);

  if (locked) {
    return {
      noteId: record.id,
      vaultId: record.vaultId,
      path: record.path,
      title: stem,
      category: '',
      tags: [],
      props: [],
      pinned: false,
      favorite: false,
      locked: true,
      date: null,
      due: null,
      todo: false,
      todoCompleted: false,
      tasksOpen: 0,
      tasksDone: 0,
      sourceUrl: null,
      excerpt: '',
      links: [],
      attachmentRefs: [],
      indexedVersion: record.currentVersion,
      ftsTitle: stem,
      ftsTags: '',
      ftsBody: '',
    };
  }

  const fm = parseFrontmatter(raw);
  const extras = parseNoteExtras(raw);
  const title = fm.title || stem;
  const tags = Array.isArray(fm.tags) ? fm.tags : [];
  const props = extractCustomProperties(raw);
  const favorite = extractFavorite(raw);
  const excerpt = cardExcerpt(raw, 240, title);
  const links = extractWikiLinks(raw).map((l) => ({
    target: l.target,
    raw: l.raw,
    isEmbed: Boolean(l.isEmbed),
  }));
  const attachmentRefs = [...extractAttachmentRefs(raw)];
  const bodyWithoutFrontmatter = raw.replace(/^---[\s\S]*?---(\r?\n|$)/, '');
  const taskCounts = countTasks(bodyWithoutFrontmatter);

  return {
    noteId: record.id,
    vaultId: record.vaultId,
    path: record.path,
    title,
    category: fm.category || '',
    tags,
    props,
    pinned: Boolean(fm.pinned),
    favorite,
    locked: false,
    date: extractDate(raw),
    due: fm.due || null,
    todo: Boolean(extras.todo),
    todoCompleted: Boolean(extras.todoCompleted),
    tasksOpen: taskCounts.open,
    tasksDone: taskCounts.done,
    sourceUrl: extras.sourceUrl || null,
    excerpt,
    links,
    attachmentRefs,
    indexedVersion: record.currentVersion,
    ftsTitle: title,
    ftsTags: tags.join(' '),
    ftsBody: bodyWithoutFrontmatter,
  };
}

/**
 * Turns a single indexed row + base note record into a lightweight note object
 * compatible with search/graph/board helpers without reading Markdown from disk.
 */
export function hydrateNoteFromIndexRow(row, noteRecord) {
  const tags = safeJsonParse(row.tags_json, []);
  const props = safeJsonParse(row.props_json, []);
  const links = safeJsonParse(row.links_json, []);
  const attachmentRefs = safeJsonParse(row.attachment_refs_json, []);
  return {
    id: noteRecord.id,
    vaultId: noteRecord.vaultId,
    path: noteRecord.path,
    currentVersion: noteRecord.currentVersion,
    createdAt: noteRecord.createdAt,
    updatedAt: noteRecord.updatedAt,
    color: noteRecord.color ?? null,
    lastOpened: noteRecord.lastOpened ?? null,
    locked: Boolean(row.locked),
    date: row.date ?? null,
    due: row.due ?? null,
    todo: Boolean(row.todo),
    todoCompleted: Boolean(row.todo_completed),
    tasksOpen: Number(row.tasks_open ?? 0),
    tasksDone: Number(row.tasks_done ?? 0),
    sourceUrl: row.source_url ?? null,
    unlocked: false,
    indexed: true,
    title: row.title || stemOf(noteRecord.path),
    category: row.category || '',
    tags,
    props,
    pinned: Boolean(row.pinned),
    favorite: Boolean(row.favorite),
    excerpt: row.excerpt || '',
    links,
    attachmentRefs,
  };
}

function safeJsonParse(raw, fallback) {
  try {
    const parsed = JSON.parse(raw || '');
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

/**
 * Escapes arbitrary user input as a literal FTS5 phrase so quotes, wildcards,
 * hyphens, colons, or parentheses never cause SQLite FTS syntax errors.
 */
export function quoteFtsTerm(term) {
  return `"${String(term ?? '').replace(/"/g, '""')}"`;
}

/**
 * Escapes SQL LIKE wildcards for fallback matching on 1–2 char queries.
 */
export function escapeLikePattern(term) {
  return String(term ?? '').replace(/[\\%_]/g, '\\$&');
}
