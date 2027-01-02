import { parseFrontmatter } from '../../../../webui/frontend/src/lib/frontmatter.js';
import { cardExcerpt } from '../../../../webui/frontend/src/lib/card-excerpt.js';
import { extractCustomProperties, extractDate, extractFavorite } from './frontmatter-ops.js';
import { isClientE2eeNote, isLockedNote } from './lock.js';

// The only JSON representation of a note leaving the Cloud boundary. Uses the
// exact same pure presentation helpers as the Local frontend so both surfaces
// render cards identically. Locked notes never leak plaintext body, excerpt,
// tags, or properties unless unlocked with the active session key.

function fileNameWithoutSuffix(path) {
  const segment = String(path).split('/').pop() ?? '';
  return segment.endsWith('.md') ? segment.slice(0, -'.md'.length) : segment;
}

export function presentNoteSummary(record, content, options = {}) {
  const e2ee = Boolean(options.e2ee ?? isClientE2eeNote(content));
  const locked = Boolean(options.locked ?? isLockedNote(content));
  const unlocked = Boolean(options.unlocked ?? false);
  const readable = !locked || unlocked;
  const displayContent = readable ? String(content ?? '') : '';
  const frontmatter = readable ? parseFrontmatter(displayContent) : { title: '', category: '', tags: [], pinned: false };
  const stem = fileNameWithoutSuffix(record.path);
  return {
    id: record.id,
    path: record.path,
    name: frontmatter.title || stem,
    excerpt: readable ? cardExcerpt(displayContent, undefined, frontmatter.title || stem) : '',
    category: frontmatter.category,
    tags: frontmatter.tags,
    pinned: frontmatter.pinned,
    color: record.color ?? null,
    date: readable ? extractDate(displayContent) : null,
    favorite: readable ? extractFavorite(displayContent) : false,
    properties: readable ? extractCustomProperties(displayContent) : [],
    locked,
    unlocked,
    ...(e2ee ? { e2ee: true } : {}),
    lastOpened: record.lastOpened ?? null,
    version: record.currentVersion,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function presentNoteSummaryFromIndex(note) {
  const locked = Boolean(note.locked);
  const unlocked = Boolean(note.unlocked);
  const readable = !locked || unlocked;
  const stem = fileNameWithoutSuffix(note.path);
  return {
    id: note.id,
    path: note.path,
    name: readable ? (note.title || stem) : stem,
    excerpt: readable ? (note.excerpt || '') : '',
    category: readable ? (note.category || '') : '',
    tags: readable ? (Array.isArray(note.tags) ? note.tags : []) : [],
    pinned: readable ? Boolean(note.pinned) : false,
    color: note.color ?? null,
    date: readable ? (note.date ?? null) : null,
    favorite: readable ? Boolean(note.favorite) : false,
    properties: readable ? (Array.isArray(note.props) ? note.props : []) : [],
    locked,
    unlocked,
    lastOpened: note.lastOpened ?? null,
    version: note.currentVersion,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
  };
}

export function presentNoteDetail(record, content, options = {}) {
  const summary = presentNoteSummary(record, content, options);
  const readable = !summary.locked || summary.unlocked;
  const out = { ...summary, content: readable ? String(content ?? '') : '' };
  if (options.e2ee && options.ciphertext !== undefined) {
    out.e2ee = true;
    out.ciphertext = String(options.ciphertext);
  }
  return out;
}
