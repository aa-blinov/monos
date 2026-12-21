import { parseFrontmatter } from '../../../../webui/frontend/src/lib/frontmatter.js';
import { cardExcerpt } from '../../../../webui/frontend/src/lib/card-excerpt.js';

// The only JSON representation of a note leaving the Cloud boundary. These
// two pure presentation chains are the approved frontend imports: the Cloud
// DTO derives name, category, tags, pinned, and the card excerpt with the
// exact same code the Local frontend uses, so both surfaces present a note
// identically. Nothing else from webui is imported — Local and Cloud remain
// independent, and no process-global Local backend module is touched.
//
// NoteSummary = { id, path, name, excerpt, category, tags, pinned, version,
//                 createdAt, updatedAt }
// NoteDetail  = NoteSummary & { content }
//
// `name` is the frontmatter title or the filename without the canonical
// lowercase .md suffix; `version` is the record's currentVersion. List
// responses never include content. The content itself is passed through
// byte-for-byte: wiki links and relative attachment references are never
// rewritten, and no UUID is ever injected into it.

function fileNameWithoutSuffix(path) {
  const segment = String(path).split('/').pop() ?? '';
  return segment.endsWith('.md') ? segment.slice(0, -'.md'.length) : segment;
}

export function presentNoteSummary(record, content) {
  const frontmatter = parseFrontmatter(content);
  return {
    id: record.id,
    path: record.path,
    name: frontmatter.title || fileNameWithoutSuffix(record.path),
    excerpt: cardExcerpt(content),
    category: frontmatter.category,
    tags: frontmatter.tags,
    pinned: frontmatter.pinned,
    version: record.currentVersion,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function presentNoteDetail(record, content) {
  return { ...presentNoteSummary(record, content), content };
}
