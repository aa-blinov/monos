import { parseFrontmatter, upsertFrontmatter } from '../../../../webui/frontend/src/lib/frontmatter.js';
import { CloudError } from '../errors.js';

const RESERVED_KEYS = new Set(['title', 'tags', 'category', 'date', 'pinned', 'favorite', 'monos-locked']);
const FRONTMATTER_RE = /^(\uFEFF)?---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/;

function splitFrontmatter(content) {
  const text = String(content ?? '');
  const match = FRONTMATTER_RE.exec(text);
  if (!match) return { bom: '', yaml: null, eol: '\n', body: text };
  const bom = match[1] || '';
  const eol = match[0].includes('\r\n') ? '\r\n' : '\n';
  return { bom, yaml: match[2], eol, body: text.slice(match[0].length) };
}

function unquoteYaml(raw) {
  const text = String(raw ?? '').trim();
  if (text.startsWith('"')) {
    try {
      const parsed = JSON.parse(text);
      if (typeof parsed === 'string') return parsed;
    } catch {
      // Fall through to simple outer quote strip for hand-typed YAML.
    }
  }
  const quoted = /^(["'])([\s\S]*)\1$/.exec(text);
  return quoted ? quoted[2] : text;
}

function splitFlowList(raw) {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map((item) => String(item).trim()).filter((item) => item !== '');
  } catch {
    // Not JSON: a hand-typed flow list, split on commas outside quotes.
  }
  const items = [];
  let current = '';
  let quote = null;
  for (const char of raw.slice(1, -1)) {
    if (quote) {
      current += char;
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
      current += char;
    } else if (char === ',') {
      items.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  items.push(current);
  return items.map((item) => unquoteYaml(item)).filter((item) => item !== '');
}

function classifyYamlValue(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { type: 'text', value: '' };
  if (/^["']/.test(text)) return { type: 'text', value: unquoteYaml(text) };
  if (text.startsWith('[') && text.endsWith(']')) return { type: 'list', value: splitFlowList(text) };
  if (/^(true|false|yes|no)$/i.test(text)) return { type: 'checkbox', value: /^(true|yes)$/i.test(text) };
  if (/^-?\d+(\.\d+)?$/.test(text)) return { type: 'number', value: Number(text) };
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return { type: 'date', value: text };
  return { type: 'text', value: text };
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
  if (yaml === null) return [];
  const lines = yaml.split(/\r?\n/);
  const props = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line || /^\s/.test(line) || line.trim().startsWith('#')) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    if (!key || RESERVED_KEYS.has(key.toLowerCase())) continue;
    const rawValue = line.slice(colon + 1).trim();
    if (rawValue === '') {
      const items = [];
      while (index + 1 < lines.length && /^\s*-\s/.test(lines[index + 1])) {
        index += 1;
        const item = unquoteYaml(lines[index].trim().replace(/^-\s*/, ''));
        if (item !== '') items.push(item);
      }
      props.push(items.length > 0 ? { key, type: 'list', value: items } : { key, type: 'text', value: '' });
      continue;
    }
    props.push({ key, ...classifyYamlValue(rawValue) });
  }
  return props;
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
  if (!cleanKey || !/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,63}$/u.test(cleanKey)) {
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

export function buildPropertyTable(unlockedNotes, { query = '', sort = 'modified', dir = 'desc', displayPathOf }) {
  const propFilters = [];
  const plainTerms = [];
  for (const token of String(query ?? '').trim().split(/\s+/).filter(Boolean)) {
    const propMatch = /^prop:([^=]+)=(.*)$/i.exec(token);
    if (propMatch) {
      propFilters.push({ key: propMatch[1].toLowerCase(), value: propMatch[2].toLowerCase() });
    } else if (token.toLowerCase().startsWith('prop:')) {
      propFilters.push({ key: token.slice(5).toLowerCase(), value: null });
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
    const propLower = Object.fromEntries(props.map((p) => [p.key.toLowerCase(), String(p.value).toLowerCase()]));

    const matchesProps = propFilters.every(({ key, value }) => {
      if (!(key in propLower)) return false;
      if (value === null) return true;
      return propLower[key].includes(value);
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
