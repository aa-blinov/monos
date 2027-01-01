import { dueStatus, parseFrontmatter, parseNoteExtras } from '../../../../webui/frontend/src/lib/frontmatter.js';
import { extractCustomProperties, extractFavorite } from './frontmatter-ops.js';
import { displayPathOf } from './path.js';

export function tokenizeQuery(rawQuery) {
  const tokens = [];
  const re = /(-?"[^"]+"|-?\S+)/g;
  for (const match of String(rawQuery ?? '').matchAll(re)) {
    const raw = match[1];
    const negated = raw.startsWith('-');
    const body = negated ? raw.slice(1) : raw;
    if (!body) continue;
    if (body.startsWith('"') && body.endsWith('"') && body.length > 2) {
      tokens.push({ kind: 'term', negated, value: body.slice(1, -1).toLowerCase() });
    } else if (/^tag:/i.test(body)) {
      tokens.push({ kind: 'tag', negated, value: body.slice(4).replace(/^#/, '').toLowerCase() });
    } else if (/^path:/i.test(body)) {
      tokens.push({ kind: 'path', negated, value: body.slice(5).replace(/^notes\/?/, '').toLowerCase() });
    } else if (/^prop:/i.test(body)) {
      const rest = body.slice(5);
      const eq = rest.indexOf('=');
      if (eq === -1) tokens.push({ kind: 'prop', negated, key: rest.toLowerCase(), value: null });
      else tokens.push({ kind: 'prop', negated, key: rest.slice(0, eq).toLowerCase(), value: rest.slice(eq + 1).toLowerCase() });
    } else if (/^due:/i.test(body)) {
      tokens.push({ kind: 'due', negated, value: body.slice(4).toLowerCase() });
    } else if (/^has:tasks$/i.test(body)) {
      tokens.push({ kind: 'has_tasks', negated });
    } else if (/^is:pinned$/i.test(body)) {
      tokens.push({ kind: 'pinned', negated });
    } else if (/^is:favorite$/i.test(body)) {
      tokens.push({ kind: 'favorite', negated });
    } else if (/^is:todo$/i.test(body)) {
      tokens.push({ kind: 'todo', negated });
    } else if (/^is:completed$/i.test(body)) {
      tokens.push({ kind: 'completed', negated });
    } else {
      tokens.push({ kind: 'term', negated, value: body.toLowerCase() });
    }
  }
  return tokens;
}

function matchesDueToken(dueValue, expected) {
  if (!dueValue) return false;
  if (expected === 'any') return true;
  return dueStatus(dueValue) === expected;
}

function buildExcerpt(body, terms, title = '') {
  let raw = String(body ?? '').replace(/^---[\s\S]*?---(\r?\n|$)/, '').trimStart();
  const normalizedTitle = String(title || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (normalizedTitle) {
    const headingMatch = /^\s*#{1,6}\s+(.+?)\s*#*\s*(?:\r?\n|$)/.exec(raw);
    if (headingMatch && headingMatch[1].replace(/\s+/g, ' ').trim().toLowerCase() === normalizedTitle) {
      raw = raw.slice(headingMatch[0].length).trimStart();
    }
  }
  const clean = raw
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  const lower = clean.toLowerCase();
  let bestIdx = 0;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx !== -1) { bestIdx = idx; break; }
  }
  const start = Math.max(0, bestIdx - 60);
  const end = Math.min(clean.length, start + 180);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return `${prefix}${clean.slice(start, end)}${suffix}`;
}

function normalizeRawNote(note, attachmentHitMap) {
  const stem = note.path.split('/').pop().replace(/\.md$/i, '');
  const locked = Boolean(note.locked);
  const rawContent = String(note.content ?? '');
  const fm = locked ? { title: stem, category: '', tags: [], due: '', pinned: false } : parseFrontmatter(rawContent);
  const extras = locked ? { sourceUrl: '', todo: false, todoCompleted: false } : parseNoteExtras(rawContent);
  return {
    note,
    locked,
    title: fm.title || stem,
    category: fm.category || '',
    tags: fm.tags || [],
    props: locked ? [] : extractCustomProperties(rawContent),
    dueValue: locked ? '' : (fm.due || ''),
    pinned: Boolean(fm.pinned),
    favorite: locked ? false : extractFavorite(rawContent),
    todo: !locked && Boolean(extras.todo),
    todoCompleted: !locked && Boolean(extras.todoCompleted),
    hasTasks: !locked && (/^[ \t]*[-*]\s+\[[ xX]\]\s+/m.test(rawContent) || Boolean(extras.todo)),
    hasInlineContent: !locked,
    bodyText: locked ? '' : rawContent,
    fallbackExcerpt: '',
    attachmentSnippet: !locked && attachmentHitMap ? (attachmentHitMap.get(note.id) || '') : '',
  };
}

function normalizeIndexedNote(note, attachmentHitMap) {
  const stem = note.path.split('/').pop().replace(/\.md$/i, '');
  const locked = Boolean(note.locked) && !note.unlocked;
  const hasInlineContent = typeof note.content === 'string' && !locked;
  return {
    note,
    locked,
    title: note.title || stem,
    category: note.category || '',
    tags: Array.isArray(note.tags) ? note.tags : [],
    props: Array.isArray(note.props) ? note.props : [],
    dueValue: locked ? '' : (note.due || ''),
    pinned: Boolean(note.pinned),
    favorite: Boolean(note.favorite),
    todo: !locked && Boolean(note.todo),
    todoCompleted: !locked && Boolean(note.todoCompleted),
    hasTasks: !locked && ((Number(note.tasksOpen ?? 0) + Number(note.tasksDone ?? 0)) > 0 || Boolean(note.todo)),
    hasInlineContent,
    bodyText: hasInlineContent ? note.content : '',
    fallbackExcerpt: locked ? '' : String(note.excerpt ?? ''),
    attachmentSnippet: !locked && attachmentHitMap ? (attachmentHitMap.get(note.id) || '') : '',
  };
}

function rankAndFilterNotes(notes, { query = '', ftsHitIds = null, attachmentHitMap = null, limit = 50, offset = 0, indexed = false } = {}) {
  const tokens = tokenizeQuery(query);
  const positiveTerms = tokens.filter((t) => t.kind === 'term' && !t.negated).map((t) => t.value);
  const hitSet = ftsHitIds ? new Set(ftsHitIds) : null;
  const matches = [];

  for (const raw of notes) {
    const n = indexed ? normalizeIndexedNote(raw, attachmentHitMap) : normalizeRawNote(raw, attachmentHitMap);
    const propLower = Object.fromEntries(n.props.map((p) => [p.key.toLowerCase(), String(p.value).toLowerCase()]));
    const titleLower = String(n.title).toLowerCase();
    const pathLower = n.note.path.toLowerCase();
    const tagsLower = n.tags.map((t) => t.toLowerCase());
    const bodyLower = n.bodyText.toLowerCase();
    const excerptLower = n.fallbackExcerpt.toLowerCase();
    const attLower = n.attachmentSnippet.toLowerCase();

    let ok = true;
    let score = 0;
    let matchedViaAttachment = false;

    for (const token of tokens) {
      let hit = false;
      if (token.kind === 'tag') {
        hit = tagsLower.some((t) => t === token.value || t.includes(token.value));
        if (hit) score += 20;
      } else if (token.kind === 'path') {
        hit = pathLower.includes(token.value);
        if (hit) score += 10;
      } else if (token.kind === 'prop') {
        hit = (token.key in propLower) && (token.value === null || propLower[token.key].includes(token.value));
        if (hit) score += 15;
      } else if (token.kind === 'due') {
        hit = !n.locked && matchesDueToken(n.dueValue, token.value);
        if (hit) score += 15;
      } else if (token.kind === 'has_tasks') {
        hit = n.hasTasks;
      } else if (token.kind === 'todo') {
        hit = n.todo;
      } else if (token.kind === 'completed') {
        hit = n.todoCompleted;
      } else if (token.kind === 'pinned') {
        hit = n.pinned;
      } else if (token.kind === 'favorite') {
        hit = n.favorite;
      } else {
        const inTitle = titleLower.includes(token.value);
        const inTags = tagsLower.some((t) => t.includes(token.value));
        const inPath = pathLower.includes(token.value);
        const inBody = n.hasInlineContent
          ? bodyLower.includes(token.value)
          : (hitSet ? hitSet.has(n.note.id) : excerptLower.includes(token.value));
        const inAtt = Boolean(n.attachmentSnippet && attLower.includes(token.value));
        hit = inTitle || inTags || inPath || inBody || inAtt;
        if (inTitle) score += titleLower === token.value ? 100 : 50;
        if (inTags) score += 25;
        if (inPath) score += 15;
        if (inBody) score += 5;
        if (inAtt && (!indexed || (!inTitle && !inTags && !inPath && !inBody))) {
          score += 4;
          matchedViaAttachment = true;
        }
      }
      if (token.negated ? hit : !hit) {
        ok = false;
        break;
      }
    }

    if (!ok) continue;
    let excerpt = '';
    if (!n.locked) {
      if (indexed) {
        excerpt = matchedViaAttachment && n.attachmentSnippet
          ? n.attachmentSnippet
          : (n.hasInlineContent ? buildExcerpt(n.bodyText, positiveTerms, n.title) : n.fallbackExcerpt);
      } else {
        const built = buildExcerpt(n.bodyText, positiveTerms, n.title) || n.attachmentSnippet;
        excerpt = n.attachmentSnippet && !bodyLower.includes(positiveTerms[0] || '\u0000')
          ? n.attachmentSnippet
          : built;
      }
    }
    matches.push({
      score,
      updatedAt: n.note.updatedAt,
      item: {
        id: n.note.id,
        path: displayPathOf(n.note.path),
        name: n.title,
        title: n.title,
        category: n.category,
        tags: n.tags,
        due: n.dueValue,
        pinned: n.pinned,
        favorite: n.favorite,
        locked: indexed ? Boolean(n.note.locked) : n.locked,
        modified: new Date(n.note.updatedAt).toISOString(),
        excerpt,
      },
    });
  }

  matches.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt || a.item.id.localeCompare(b.item.id));
  const safeLimit = limit === Infinity ? Infinity : Math.max(1, Math.min(200, Number.isInteger(limit) ? limit : 50));
  const safeOffset = Math.max(0, Number.isInteger(offset) ? offset : 0);
  const page = matches.slice(safeOffset, safeOffset + safeLimit).map((m) => m.item);
  return {
    results: page,
    total: matches.length,
    limit: safeLimit,
    offset: safeOffset,
    hasMore: safeOffset + page.length < matches.length,
  };
}

export function searchVaultNotes(rawNotes, options = {}) {
  return rankAndFilterNotes(rawNotes, { ...options, indexed: false });
}

/**
 * Ranks pre-indexed notes using FTS5 body-match ids so routine searches never
 * load Markdown files from disk. Unlocked locked-note overlays pass `content`
 * so active session unlocks remain searchable in memory without writing plaintext
 * to SQLite.
 */
export function searchIndexedVaultNotes(indexedNotes, options = {}) {
  return rankAndFilterNotes(indexedNotes, { ...options, indexed: true });
}
