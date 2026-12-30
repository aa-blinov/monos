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

export function searchVaultNotes(rawNotes, { query = '', limit = 50, offset = 0, attachmentHitMap = null } = {}) {
  const tokens = tokenizeQuery(query);
  const positiveTerms = tokens.filter((t) => t.kind === 'term' && !t.negated).map((t) => t.value);
  const matches = [];

  for (const note of rawNotes) {
    const stem = note.path.split('/').pop().replace(/\.md$/i, '');
    const locked = Boolean(note.locked);
    const fm = locked ? { title: stem, category: '', tags: [], due: '', pinned: false } : parseFrontmatter(note.content ?? '');
    const extras = locked ? { sourceUrl: '', todo: false, todoCompleted: false } : parseNoteExtras(note.content ?? '');
    const favorite = locked ? false : extractFavorite(note.content ?? '');
    const props = locked ? [] : extractCustomProperties(note.content ?? '');
    const propLower = Object.fromEntries(props.map((p) => [p.key.toLowerCase(), String(p.value).toLowerCase()]));
    const titleLower = String(fm.title || stem).toLowerCase();
    const pathLower = note.path.toLowerCase();
    const tagsLower = (fm.tags || []).map((t) => t.toLowerCase());
    const bodyLower = locked ? '' : String(note.content ?? '').toLowerCase();
    const hasOpenOrDoneTasks = !locked && /^[ \t]*[-*]\s+\[[ xX]\]\s+/m.test(String(note.content ?? ''));
    const attachmentSnippet = !locked && attachmentHitMap ? (attachmentHitMap.get(note.id) || '') : '';

    let ok = true;
    let score = 0;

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
        hit = !locked && matchesDueToken(fm.due, token.value);
        if (hit) score += 15;
      } else if (token.kind === 'has_tasks') {
        hit = !locked && (hasOpenOrDoneTasks || Boolean(extras.todo));
      } else if (token.kind === 'todo') {
        hit = !locked && Boolean(extras.todo);
      } else if (token.kind === 'completed') {
        hit = !locked && Boolean(extras.todoCompleted);
      } else if (token.kind === 'pinned') {
        hit = Boolean(fm.pinned);
      } else if (token.kind === 'favorite') {
        hit = favorite;
      } else {
        const inTitle = titleLower.includes(token.value);
        const inTags = tagsLower.some((t) => t.includes(token.value));
        const inPath = pathLower.includes(token.value);
        const inBody = bodyLower.includes(token.value);
        const inAtt = Boolean(attachmentSnippet && attachmentSnippet.toLowerCase().includes(token.value));
        hit = inTitle || inTags || inPath || inBody || inAtt;
        if (inTitle) score += titleLower === token.value ? 100 : 50;
        if (inTags) score += 25;
        if (inPath) score += 15;
        if (inBody) score += 5;
        if (inAtt) score += 4;
      }
      if (token.negated ? hit : !hit) {
        ok = false;
        break;
      }
    }

    if (!ok) continue;
    const excerpt = locked
      ? ''
      : (buildExcerpt(note.content ?? '', positiveTerms, fm.title || stem) || attachmentSnippet);
    matches.push({
      score,
      updatedAt: note.updatedAt,
      item: {
        id: note.id,
        path: displayPathOf(note.path),
        name: fm.title || stem,
        title: fm.title || stem,
        category: fm.category || '',
        tags: fm.tags || [],
        due: locked ? '' : (fm.due || ''),
        pinned: Boolean(fm.pinned),
        favorite,
        locked,
        modified: new Date(note.updatedAt).toISOString(),
        excerpt: attachmentSnippet && !bodyLower.includes(positiveTerms[0] || '\u0000') ? attachmentSnippet : excerpt,
      },
    });
  }

  matches.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt || a.item.id.localeCompare(b.item.id));
  const safeLimit = Math.max(1, Math.min(200, Number.isInteger(limit) ? limit : 50));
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

/**
 * Ranks pre-indexed notes using FTS5 body-match ids so routine searches never
 * load Markdown files from disk. Unlocked locked-note overlays pass `content`
 * so active session unlocks remain searchable in memory without writing plaintext
 * to SQLite.
 */
export function searchIndexedVaultNotes(indexedNotes, { query = '', ftsHitIds = null, attachmentHitMap = null, limit = 50, offset = 0 } = {}) {
  const tokens = tokenizeQuery(query);
  const positiveTerms = tokens.filter((t) => t.kind === 'term' && !t.negated).map((t) => t.value);
  const hitSet = ftsHitIds ? new Set(ftsHitIds) : null;
  const matches = [];

  for (const note of indexedNotes) {
    const stem = note.path.split('/').pop().replace(/\.md$/i, '');
    const locked = Boolean(note.locked) && !note.unlocked;
    const title = note.title || stem;
    const category = note.category || '';
    const tags = Array.isArray(note.tags) ? note.tags : [];
    const props = Array.isArray(note.props) ? note.props : [];
    const propLower = Object.fromEntries(props.map((p) => [p.key.toLowerCase(), String(p.value).toLowerCase()]));
    const titleLower = title.toLowerCase();
    const pathLower = note.path.toLowerCase();
    const tagsLower = tags.map((t) => t.toLowerCase());
    const hasInlineContent = typeof note.content === 'string' && !locked;
    const bodyLower = hasInlineContent ? note.content.toLowerCase() : '';
    const excerptLower = locked ? '' : String(note.excerpt ?? '').toLowerCase();
    const dueValue = locked ? '' : (note.due || '');
    const attachmentSnippet = !locked && attachmentHitMap ? (attachmentHitMap.get(note.id) || '') : '';
    const hasTasks = !locked && ((Number(note.tasksOpen ?? 0) + Number(note.tasksDone ?? 0)) > 0 || Boolean(note.todo));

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
        hit = !locked && matchesDueToken(dueValue, token.value);
        if (hit) score += 15;
      } else if (token.kind === 'has_tasks') {
        hit = hasTasks;
      } else if (token.kind === 'todo') {
        hit = !locked && Boolean(note.todo);
      } else if (token.kind === 'completed') {
        hit = !locked && Boolean(note.todoCompleted);
      } else if (token.kind === 'pinned') {
        hit = Boolean(note.pinned);
      } else if (token.kind === 'favorite') {
        hit = Boolean(note.favorite);
      } else {
        const inTitle = titleLower.includes(token.value);
        const inTags = tagsLower.some((t) => t.includes(token.value));
        const inPath = pathLower.includes(token.value);
        const inExcerpt = excerptLower.includes(token.value);
        const inBody = hasInlineContent
          ? bodyLower.includes(token.value)
          : (hitSet ? hitSet.has(note.id) : inExcerpt);
        const inAtt = Boolean(attachmentSnippet && attachmentSnippet.toLowerCase().includes(token.value));
        hit = inTitle || inTags || inPath || inBody || inAtt;
        if (inTitle) score += titleLower === token.value ? 100 : 50;
        if (inTags) score += 25;
        if (inPath) score += 15;
        if (inBody) score += 5;
        if (inAtt && !inTitle && !inTags && !inPath && !inBody) {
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
    const excerpt = locked
      ? ''
      : matchedViaAttachment && attachmentSnippet
        ? attachmentSnippet
        : (hasInlineContent ? buildExcerpt(note.content, positiveTerms, title) : String(note.excerpt ?? ''));
    matches.push({
      score,
      updatedAt: note.updatedAt,
      item: {
        id: note.id,
        path: displayPathOf(note.path),
        name: title,
        title,
        category,
        tags,
        due: dueValue,
        pinned: Boolean(note.pinned),
        favorite: Boolean(note.favorite),
        locked: Boolean(note.locked),
        modified: new Date(note.updatedAt).toISOString(),
        excerpt,
      },
    });
  }

  matches.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt || a.item.id.localeCompare(b.item.id));
  const safeLimit = Math.max(1, Math.min(200, Number.isInteger(limit) ? limit : 50));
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
