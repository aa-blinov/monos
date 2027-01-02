import { parseFrontmatter, upsertFrontmatter } from '../../../../webui/frontend/src/lib/frontmatter.js';
import { CloudError } from '../errors.js';
import {
  FRONTMATTER_PROP_RE as FRONTMATTER_RE,
  PROPERTY_NAME_RE,
  unquoteYaml,
  classifyYamlValue,
  extractCustomProperties as extractCustomPropsShared,
} from '../../../../shared/properties.js';

const RESERVED_KEYS = new Set(['title', 'tags', 'category', 'date', 'pinned', 'favorite', 'monos-locked', 'repeat', 'repeat_day', 'todo', 'todo_completed']);

function splitFrontmatter(content) {
  const text = String(content ?? '');
  const match = FRONTMATTER_RE.exec(text);
  if (!match) return { bom: '', yaml: null, eol: '\n', body: text };
  const bom = match[1] || '';
  const eol = match[0].includes('\r\n') ? '\r\n' : '\n';
  return { bom, yaml: match[2], eol, body: text.slice(match[0].length) };
}

function quoteYamlValue(value, type) {
  if (Array.isArray(value) || type === 'list') {
    const items = (Array.isArray(value) ? value : [])
      .map((item) => String(item ?? '').trim())
      .filter((item) => item !== '');
    return JSON.stringify(items);
  }
  if (type === 'checkbox' || typeof value === 'boolean') {
    const checked = typeof value === 'boolean'
      ? value
      : /^(true|yes)$/i.test(String(value ?? '').trim());
    return checked ? 'true' : 'false';
  }
  if (type === 'number' || (typeof value === 'number' && Number.isFinite(value))) {
    const num = Number(value);
    return Number.isFinite(num) ? String(num) : JSON.stringify(String(value ?? ''));
  }
  if (type === 'date') {
    const iso = String(value ?? '').trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : JSON.stringify(iso);
  }
  const str = String(value ?? '');
  if (str === '') return '""';
  if (type === 'text' && (/^(true|false|yes|no|null)$/i.test(str) || /^-?\d+(\.\d+)?$/.test(str) || /^\d{4}-\d{2}-\d{2}$/.test(str) || str.startsWith('['))) {
    return JSON.stringify(str);
  }
  if (/[:#[\]{}&*!|>'"%@`]|^\s|\s$|^(true|false|null|yes|no)$/i.test(str) || /^-?\d+(\.\d+)?$/.test(str)) {
    return JSON.stringify(str);
  }
  return str;
}

export function extractCustomProperties(content) {
  const { yaml } = splitFrontmatter(content);
  return extractCustomPropsShared(yaml, RESERVED_KEYS);
}

export function extractDate(content) {
  const { yaml } = splitFrontmatter(content);
  if (yaml === null) return null;
  for (const line of yaml.split(/\r?\n/)) {
    const match = /^date:\s*(.+)$/.exec(line);
    if (match) {
      const value = unquoteYaml(match[1]);
      return value || null;
    }
  }
  return null;
}

export function extractFavorite(content) {
  const { yaml } = splitFrontmatter(content);
  if (yaml === null) return false;
  return /^(?:monos-favorite|favorite):\s*true\s*$/im.test(yaml);
}

export function setFrontmatterKey(content, key, value, { remove = false, type } = {}) {
  const cleanKey = String(key ?? '').trim().replace(/\s+/g, ' ');
  if (!cleanKey || !PROPERTY_NAME_RE.test(cleanKey)) {
    throw new CloudError(400, 'invalid_request', 'Invalid property key');
  }
  const { bom, yaml, eol, body } = splitFrontmatter(content);
  const lines = yaml === null ? [] : yaml.split(/\r?\n/).filter((line, idx, arr) => !(idx === arr.length - 1 && line === ''));
  const keyRe = new RegExp(`^${cleanKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`);
  const existingIdx = lines.findIndex((line) => keyRe.test(line));
  let removeCount = 0;
  if (existingIdx !== -1) {
    removeCount = 1;
    while (existingIdx + removeCount < lines.length && /^\s*-\s/.test(lines[existingIdx + removeCount])) {
      removeCount += 1;
    }
  }
  if (remove) {
    if (existingIdx !== -1) lines.splice(existingIdx, removeCount);
  } else {
    const entry = `${cleanKey}: ${quoteYamlValue(value, type)}`;
    if (existingIdx !== -1) lines.splice(existingIdx, removeCount, entry);
    else lines.push(entry);
  }
  if (lines.length === 0) return body;
  return `${bom}---${eol}${lines.join(eol)}${eol}---${eol}${body}`;
}

export function updateMetadataInContent(content, patch = {}) {
  let next = String(content ?? '');
  const basePatch = {};
  let hasBase = false;
  if (patch.title !== undefined) { basePatch.title = patch.title; hasBase = true; }
  if (patch.category !== undefined) { basePatch.category = patch.category; hasBase = true; }
  if (patch.tags !== undefined) { basePatch.tags = Array.isArray(patch.tags) ? patch.tags : []; hasBase = true; }
  if (patch.pinned !== undefined) { basePatch.pinned = Boolean(patch.pinned); hasBase = true; }
  if (hasBase) {
    const current = parseFrontmatter(next);
    next = upsertFrontmatter(next, {
      title: basePatch.title !== undefined ? basePatch.title : current.title,
      category: basePatch.category !== undefined ? basePatch.category : current.category,
      tags: basePatch.tags !== undefined ? basePatch.tags : current.tags,
      pinned: basePatch.pinned !== undefined ? basePatch.pinned : current.pinned,
    });
  }
  if (patch.date !== undefined) {
    next = setFrontmatterKey(next, 'date', patch.date || '', { remove: !patch.date });
  }
  if (patch.favorite !== undefined) {
    next = setFrontmatterKey(next, 'favorite', Boolean(patch.favorite), { remove: !patch.favorite });
  }
  return next;
}

export function collectTags(unlockedNotes) {
  const counts = new Map();
  for (const note of unlockedNotes) {
    const tags = note.indexed ? (note.tags || []) : parseFrontmatter(note.content).tags;
    for (const tag of new Set(tags)) {
      if (tag) counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tag, count]) => ({ tag, count }));
}

export function collectCategories(unlockedNotes) {
  const counts = new Map();
  for (const note of unlockedNotes) {
    const category = note.indexed ? (note.category || '') : parseFrontmatter(note.content).category;
    const name = category || '';
    if (name) counts.set(name, (counts.get(name) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => ({ name, count }));
}

export function replaceTagInContent(content, fromTag, toTag = null) {
  const parsed = parseFrontmatter(content);
  if (!parsed.tags.includes(fromTag)) return null;
  const nextTags = [];
  for (const tag of parsed.tags) {
    if (tag === fromTag) {
      if (toTag && !nextTags.includes(toTag)) nextTags.push(toTag);
    } else if (!nextTags.includes(tag)) {
      nextTags.push(tag);
    }
  }
  return upsertFrontmatter(content, { ...parsed, tags: nextTags });
}

export function applyBulkTagInContent(content, tag, remove = false) {
  const parsed = parseFrontmatter(content);
  const has = parsed.tags.includes(tag);
  if (remove) {
    if (!has) return null;
    return upsertFrontmatter(content, { ...parsed, tags: parsed.tags.filter((t) => t !== tag) });
  }
  if (has) return null;
  return upsertFrontmatter(content, { ...parsed, tags: [...parsed.tags, tag] });
}

function tokenizeQuery(input) {
  const tokens = [];
  let buf = '';
  let quote = '';
  for (const ch of String(input ?? '')) {
    if (quote) {
      if (ch === quote) quote = '';
      else buf += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (buf) { tokens.push(buf); buf = ''; }
      continue;
    }
    buf += ch;
  }
  if (buf) tokens.push(buf);
  return tokens;
}

function comparePropValue(actual, op, expected) {
  const raw = String(actual ?? '').trim();
  const exp = String(expected ?? '').trim();
  if (op === '=') return raw.toLowerCase().includes(exp.toLowerCase());
  const aNum = Number(raw);
  const eNum = Number(exp);
  const numeric = raw !== '' && exp !== '' && Number.isFinite(aNum) && Number.isFinite(eNum);
  const cmp = numeric ? aNum - eNum : raw.toLowerCase().localeCompare(exp.toLowerCase());
  if (op === '>=') return cmp >= 0;
  if (op === '<=') return cmp <= 0;
  if (op === '>') return cmp > 0;
  if (op === '<') return cmp < 0;
  return false;
}

export function buildPropertyTable(unlockedNotes, { query = '', sort = 'modified', dir = 'desc', displayPathOf }) {
  const propFilters = [];
  const plainTerms = [];
  for (const token of tokenizeQuery(query)) {
    const negated = token.startsWith('-') && token.slice(1).toLowerCase().startsWith('prop:');
    const body = negated ? token.slice(1) : token;
    const propMatch = /^prop:([^=<>]+?)(>=|<=|>|<|=)(.*)$/i.exec(body);
    if (propMatch) {
      propFilters.push({
        negated,
        key: propMatch[1].trim().toLowerCase(),
        op: propMatch[2],
        value: propMatch[3],
      });
    } else if (body.toLowerCase().startsWith('prop:')) {
      propFilters.push({
        negated,
        key: body.slice(5).trim().toLowerCase(),
        op: 'exists',
        value: null,
      });
    } else {
      plainTerms.push(token.toLowerCase());
    }
  }

  const keyStats = new Map();
  const rows = [];
  for (const note of unlockedNotes) {
    const parsed = note.indexed
      ? { title: note.title || '', category: note.category || '', tags: note.tags || [] }
      : parseFrontmatter(note.content);
    const props = note.indexed ? (note.props || []) : extractCustomProperties(note.content);
    for (const p of props) {
      const existing = keyStats.get(p.key);
      if (existing) existing.count += 1;
      else keyStats.set(p.key, { key: p.key, count: 1, type: p.type });
    }
    const propValues = Object.fromEntries(props.map((p) => [p.key.toLowerCase(), p.value]));
    const propLower = Object.fromEntries(props.map((p) => [p.key.toLowerCase(), String(p.value).toLowerCase()]));

    const matchesProps = propFilters.every(({ negated, key, op, value }) => {
      const exists = Object.prototype.hasOwnProperty.call(propValues, key);
      const hit = !exists ? false : (op === 'exists' ? true : comparePropValue(propValues[key], op, value));
      return negated ? !hit : hit;
    });
    if (!matchesProps) continue;

    if (plainTerms.length > 0) {
      const hay = `${parsed.title} ${note.path} ${parsed.tags.join(' ')} ${Object.values(propLower).join(' ')}`.toLowerCase();
      if (!plainTerms.every((term) => hay.includes(term))) continue;
    }

    const stem = note.path.split('/').pop().replace(/\.md$/i, '');
    rows.push({
      id: note.id,
      path: displayPathOf(note.path),
      name: parsed.title || stem,
      title: parsed.title || stem,
      category: parsed.category || '',
      tags: parsed.tags,
      modified: new Date(note.updatedAt).toISOString(),
      properties: props,
    });
  }

  const keys = [...keyStats.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
  const sign = dir === 'asc' ? 1 : -1;
  const propValueOf = (row, col) => row.properties.find((p) => p.key === col)?.value ?? '';
  rows.sort((a, b) => {
    let av;
    let bv;
    if (sort === 'title' || sort === 'name') { av = a.title; bv = b.title; }
    else if (sort === 'category') { av = a.category; bv = b.category; }
    else if (sort === 'modified') { av = a.modified; bv = b.modified; }
    else { av = propValueOf(a, sort); bv = propValueOf(b, sort); }
    if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * sign;
    return String(av).localeCompare(String(bv)) * sign;
  });

  return { keys, rows, total: rows.length };
}
