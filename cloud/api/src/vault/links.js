import { parseFrontmatter } from '../../../../webui/frontend/src/lib/frontmatter.js';
import { displayPathOf } from './path.js';
import {
  linkFirstMention as linkFirstMentionShared,
  plainTextForMentions,
  phraseRegExp,
  stripCode,
  wikiLinkSpans,
} from '../../../../shared/markdown-links.js';

const WIKI_LINK_RE = /(!?)\[\[([^\]\r\n]+)\]\]/g;
const ATTACHMENT_REF_RE = /(?:!?\[[^\]]*\]\(([^)]+)\)|\[\[([^\]]+)\]\])/g;

function stemOf(portablePath) {
  const seg = String(portablePath ?? '').split('/').pop() ?? '';
  return seg.replace(/\.md$/i, '');
}

function stripExtPath(portablePath) {
  return String(portablePath ?? '').replace(/\.md$/i, '');
}

function blankCodeBlocks(text) {
  return stripCode(text);
}

function parseWikiTarget(raw) {
  const [left, alias] = String(raw ?? '').split('|');
  const hashIdx = left.indexOf('#');
  const target = (hashIdx === -1 ? left : left.slice(0, hashIdx)).trim();
  const heading = hashIdx === -1 ? '' : left.slice(hashIdx + 1).trim();
  return { target, heading, alias: alias !== undefined ? alias.trim() : null };
}

function linkNamesForNote(note) {
  const names = new Set();
  const stem = stemOf(note.path);
  const fullNoExt = stripExtPath(note.path);
  if (stem) names.add(stem.toLowerCase());
  if (fullNoExt) names.add(fullNoExt.toLowerCase());
  if (note.path) names.add(note.path.toLowerCase());
  if (note.title) names.add(String(note.title).trim().toLowerCase());
  return names;
}

function normalizeNote(note) {
  const stem = stemOf(note.path);
  if (note.indexed) {
    return {
      id: note.id,
      path: note.path,
      displayPath: displayPathOf(note.path),
      stem,
      title: note.title || stem,
      category: note.category || '',
      tags: Array.isArray(note.tags) ? note.tags : [],
      content: note.locked ? '' : String(note.content ?? ''),
      links: Array.isArray(note.links) ? note.links : null,
      locked: Boolean(note.locked),
      indexed: true,
      color: note.color || null,
      updatedAt: note.updatedAt,
    };
  }
  const fm = note.locked ? { title: '', category: '', tags: [] } : parseFrontmatter(note.content ?? '');
  return {
    id: note.id,
    path: note.path,
    displayPath: displayPathOf(note.path),
    stem,
    title: fm.title || stem,
    category: fm.category || '',
    tags: fm.tags || [],
    content: note.locked ? '' : String(note.content ?? ''),
    links: null,
    locked: Boolean(note.locked),
    indexed: false,
    color: note.color || null,
    updatedAt: note.updatedAt,
  };
}

function linksOfNote(note) {
  return Array.isArray(note.links) ? note.links : extractWikiLinks(note.content);
}

export function extractWikiLinks(content) {
  const masked = blankCodeBlocks(content);
  const out = [];
  for (const span of wikiLinkSpans(masked)) {
    const isEmbed = span.index > 0 && masked[span.index - 1] === '!';
    const start = isEmbed ? span.index - 1 : span.index;
    const parsed = parseWikiTarget(span.inner);
    if (!parsed.target) continue;
    out.push({
      isEmbed,
      raw: (isEmbed ? '!' : '') + `[[${span.inner}]]`,
      target: parsed.target,
      heading: parsed.heading,
      alias: parsed.alias,
      index: start,
    });
  }
  return out;
}

export function extractAttachmentRefs(content) {
  const refs = new Set();
  const masked = blankCodeBlocks(content);
  for (const match of masked.matchAll(ATTACHMENT_REF_RE)) {
    const rawTarget = (match[1] || match[2] || '').trim();
    const isMarkdownLink = match[1] !== undefined;
    // Strip optional Markdown title ("title") and query/hash fragments.
    const withoutTitle = isMarkdownLink ? rawTarget.replace(/\s+"[^"]*"\s*$/, '').replace(/\s+'[^']*'\s*$/, '') : rawTarget;
    const candidate = withoutTitle.split('|')[0].split('#')[0].split('?')[0].trim().replace(/^<|>$/g, '');
    if (!candidate) continue;
    let decoded = candidate;
    try { decoded = decodeURIComponent(candidate); } catch { decoded = candidate; }
    const idx = decoded.lastIndexOf('_attachments/');
    if (idx !== -1) {
      const name = decoded.slice(idx + '_attachments/'.length).replace(/^\/+/, '');
      if (name) refs.add(name);
    } else if (!decoded.includes('/') && /\.[a-z0-9]{1,8}$/i.test(decoded) && !/\.md$/i.test(decoded)) {
      refs.add(decoded);
    }
  }
  return refs;
}

export function resolveWikiLink(rawNotes, rawName) {
  const { target, heading } = parseWikiTarget(rawName);
  const query = String(target ?? '').replace(/^notes\/?/, '').trim();
  if (!query) return null;
  const qLower = query.toLowerCase();
  const qNoExt = qLower.replace(/\.md$/i, '');
  const notes = rawNotes.map(normalizeNote);
  const withHeading = (hit) => ({
    id: hit.id,
    path: hit.displayPath,
    name: hit.title,
    stem: hit.stem,
    ...(heading ? { heading } : {}),
  });

  const exact = notes.find((n) => n.path.toLowerCase() === qLower || stripExtPath(n.path).toLowerCase() === qNoExt);
  if (exact) return withHeading(exact);

  const byStem = notes.find((n) => n.stem.toLowerCase() === qNoExt);
  if (byStem) return withHeading(byStem);

  const byTitle = notes.find((n) => n.title.toLowerCase() === qLower);
  if (byTitle) return withHeading(byTitle);

  return null;
}

export function suggestNotes(rawNotes, query = '', limit = 15, exclude = '') {
  const needle = String(query ?? '').trim().toLowerCase();
  const excludeNorm = String(exclude ?? '').replace(/^notes\/?/, '').trim().toLowerCase();
  const notes = rawNotes.map(normalizeNote).filter((n) => {
    if (!excludeNorm) return true;
    return n.id.toLowerCase() !== excludeNorm
      && n.path.toLowerCase() !== excludeNorm
      && n.displayPath.replace(/^notes\/?/, '').toLowerCase() !== excludeNorm;
  });
  const filtered = needle
    ? notes.filter((n) => n.title.toLowerCase().includes(needle) || n.path.toLowerCase().includes(needle))
    : notes;
  filtered.sort((a, b) => {
    if (needle) {
      const aStarts = a.title.toLowerCase().startsWith(needle) ? 0 : 1;
      const bStarts = b.title.toLowerCase().startsWith(needle) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
    }
    return b.updatedAt - a.updatedAt || a.title.localeCompare(b.title);
  });
  return filtered.slice(0, Math.max(1, Math.min(50, Number(limit) || 15))).map((n) => ({
    id: n.id,
    path: n.displayPath,
    name: n.title,
    stem: n.stem,
    category: n.category,
  }));
}

function buildLinkIndex(notes) {
  const byKey = new Map();
  for (const n of notes) {
    for (const key of linkNamesForNote(n)) {
      if (!byKey.has(key)) byKey.set(key, n);
    }
  }
  const resolveTarget = (target) => {
    const clean = String(target ?? '').replace(/^notes\/?/, '').trim().toLowerCase();
    return byKey.get(clean) || byKey.get(clean.replace(/\.md$/i, '')) || null;
  };
  return resolveTarget;
}

export function findBacklinks(rawNotes, targetId) {
  const notes = rawNotes.map(normalizeNote);
  const target = notes.find((n) => n.id === targetId);
  if (!target) return [];
  const resolve = buildLinkIndex(notes);
  const backlinks = [];
  for (const note of notes) {
    if (note.id === target.id || note.locked) continue;
    const links = linksOfNote(note);
    const matching = links.find((l) => resolve(l.target)?.id === target.id);
    if (!matching) continue;
    let excerpt = '';
    if (typeof matching.index === 'number' && note.content) {
      const lineStart = note.content.lastIndexOf('\n', matching.index) + 1;
      const lineEnd = note.content.indexOf('\n', matching.index);
      excerpt = note.content.slice(lineStart, lineEnd === -1 ? note.content.length : lineEnd).trim().slice(0, 180);
    }
    backlinks.push({
      id: note.id,
      path: note.displayPath,
      name: note.title,
      category: note.category,
      excerpt,
    });
  }
  return backlinks;
}

export function findUnlinkedMentions(rawNotes, targetId) {
  const notes = rawNotes.map(normalizeNote);
  const target = notes.find((n) => n.id === targetId);
  if (!target) return [];
  const candidates = [...new Set([target.title, target.stem].map((v) => String(v ?? '').trim()).filter((v) => v.length >= 2))];
  if (candidates.length === 0) return [];
  const resolve = buildLinkIndex(notes);
  const results = [];
  for (const note of notes) {
    if (note.id === target.id || note.locked) continue;
    const masked = plainTextForMentions(note.content);
    let found = null;
    for (const term of candidates) {
      const m = phraseRegExp(term).exec(masked);
      if (m) { found = { term: m[0], index: m.index }; break; }
    }
    if (!found) continue;
    // Skip notes that already link to the target explicitly.
    if (extractWikiLinks(note.content).some((l) => resolve(l.target)?.id === target.id)) continue;
    const lineStart = note.content.lastIndexOf('\n', found.index) + 1;
    const lineEnd = note.content.indexOf('\n', found.index);
    const excerpt = note.content.slice(lineStart, lineEnd === -1 ? note.content.length : lineEnd).trim().slice(0, 180);
    results.push({
      id: note.id,
      path: note.displayPath,
      name: note.title,
      title: note.title,
      category: note.category,
      mention: found.term,
      phrase: found.term,
      excerpt,
    });
  }
  return results;
}

export function linkFirstMention(sourceContent, targetName) {
  const cleanTarget = String(targetName ?? '').trim();
  if (!cleanTarget) return { content: sourceContent, linked: false };
  const result = linkFirstMentionShared(sourceContent, cleanTarget, cleanTarget);
  return { content: result.content, linked: result.count > 0 };
}

export function findBrokenLinks(rawNotes) {
  const notes = rawNotes.map(normalizeNote);
  const resolve = buildLinkIndex(notes);
  const broken = [];
  for (const note of notes) {
    if (note.locked) continue;
    const seen = new Set();
    for (const link of linksOfNote(note)) {
      // Skip attachment embeds such as ![[image.png]]
      if (/\.(png|jpe?g|gif|webp|avif|svg|bmp|heic|tiff|pdf|mp4|mov|webm|m4v|mkv|avi|mp3|m4a|wav|ogg|flac|aac|opus|zip)$/i.test(link.target)) {
        continue;
      }
      if (resolve(link.target)) continue;
      if (seen.has(link.target)) continue;
      seen.add(link.target);
      broken.push({
        id: note.id,
        path: note.displayPath,
        name: note.title,
        target: link.target,
      });
    }
  }
  return broken;
}

const MAINTENANCE_DAY_MS = 24 * 60 * 60 * 1000;
const MAINTENANCE_LIST_LIMIT = 50;

export function buildVaultMaintenance(rawNotes, { nowMs = Date.now(), staleDays = 180 } = {}) {
  const safeStaleDays = Number.isInteger(staleDays) && staleDays >= 1 && staleDays <= 3650 ? staleDays : 180;
  const graph = buildGraph(rawNotes, { includeOrphans: true });
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const broken = findBrokenLinks(rawNotes);
  const cutoff = nowMs - safeStaleDays * MAINTENANCE_DAY_MS;
  const orphans = [];
  const stale = [];

  for (const raw of rawNotes) {
    const note = normalizeNote(raw);
    if (note.locked) continue;
    const graphNode = nodeById.get(note.id);
    if ((graphNode?.degree || 0) === 0) {
      orphans.push({ id: note.id, path: note.displayPath, name: note.title, category: note.category });
    }
    const updatedAt = Number(note.updatedAt) || 0;
    if (updatedAt > 0 && updatedAt < cutoff) {
      stale.push({ id: note.id, path: note.displayPath, name: note.title, updatedAt });
    }
  }

  orphans.sort((a, b) => a.name.localeCompare(b.name));
  stale.sort((a, b) => a.updatedAt - b.updatedAt);

  return {
    broken,
    orphans: orphans.slice(0, MAINTENANCE_LIST_LIMIT),
    orphanCount: orphans.length,
    stale: stale.slice(0, MAINTENANCE_LIST_LIMIT),
    staleCount: stale.length,
    staleDays: safeStaleDays,
  };
}

export function buildGraph(rawNotes, { includeOrphans = true } = {}) {
  const notes = rawNotes.map(normalizeNote);
  const resolve = buildLinkIndex(notes);
  const edgeKeys = new Set();
  const edges = [];
  const degree = new Map(notes.map((n) => [n.id, 0]));

  for (const note of notes) {
    if (note.locked) continue;
    for (const link of linksOfNote(note)) {
      const target = resolve(link.target);
      if (!target || target.id === note.id) continue;
      const key = `${note.id}->${target.id}`;
      if (edgeKeys.has(key)) continue;
      edgeKeys.add(key);
      edges.push({ source: note.id, target: target.id, from: note.displayPath, to: target.displayPath });
      degree.set(note.id, (degree.get(note.id) || 0) + 1);
      degree.set(target.id, (degree.get(target.id) || 0) + 1);
    }
  }

  const nodes = notes
    .filter((n) => includeOrphans || (degree.get(n.id) || 0) > 0)
    .map((n) => ({
      id: n.id,
      path: n.displayPath,
      title: n.title,
      label: n.title,
      name: n.title,
      category: n.category,
      color: n.color || null,
      degree: degree.get(n.id) || 0,
    }));

  const nodeIds = new Set(nodes.map((n) => n.id));
  const orphanCount = notes.filter((n) => (degree.get(n.id) || 0) === 0).length;
  return {
    nodes,
    edges: edges.filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target)),
    noteCount: notes.length,
    orphanCount,
    truncated: false,
  };
}

export function findNeighbors(rawNotes, targetId) {
  const graph = buildGraph(rawNotes, { includeOrphans: true });
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  const center = nodeMap.get(targetId);
  if (!center) return { center: null, nodes: [], edges: [] };
  const directIds = new Set([targetId]);
  const edges = [];
  for (const edge of graph.edges) {
    if (edge.source === targetId || edge.target === targetId) {
      directIds.add(edge.source);
      directIds.add(edge.target);
      edges.push(edge);
    }
  }
  return {
    center,
    nodes: [...directIds].map((id) => {
      const node = nodeMap.get(id);
      return node ? (id === targetId ? { ...node, center: true } : node) : null;
    }).filter(Boolean),
    edges,
  };
}

export function relinkContentForRenames(content, renames) {
  if (!renames || renames.length === 0) return null;
  const text = String(content ?? '');
  const map = new Map();
  for (const { oldPath, newPath } of renames) {
    const oldStem = stemOf(oldPath);
    const newStem = stemOf(newPath);
    const oldNoExt = stripExtPath(oldPath);
    const newNoExt = stripExtPath(newPath);
    map.set(oldPath.toLowerCase(), newStem);
    map.set(oldNoExt.toLowerCase(), newStem);
    if (oldStem && oldStem.toLowerCase() !== newStem.toLowerCase()) {
      map.set(oldStem.toLowerCase(), newStem);
    } else if (oldNoExt.toLowerCase() !== newNoExt.toLowerCase()) {
      map.set(oldNoExt.toLowerCase(), newNoExt);
    }
  }
  if (map.size === 0) return null;

  let changed = false;
  const masked = blankCodeBlocks(text);
  let out = '';
  let last = 0;
  for (const match of masked.matchAll(WIKI_LINK_RE)) {
    const idx = match.index;
    const rawFull = text.slice(idx, idx + match[0].length);
    const prefix = match[1];
    const parsed = parseWikiTarget(match[2]);
    const clean = parsed.target.replace(/^notes\/?/, '').trim();
    const mapped = map.get(clean.toLowerCase()) || map.get(clean.replace(/\.md$/i, '').toLowerCase());
    if (!mapped || mapped === clean) continue;
    const headingPart = parsed.heading ? `#${parsed.heading}` : '';
    const aliasPart = parsed.alias !== null ? `|${parsed.alias}` : '';
    const nextLink = `${prefix}[[${mapped}${headingPart}${aliasPart}]]`;
    if (nextLink !== rawFull) {
      changed = true;
      out += text.slice(last, idx) + nextLink;
      last = idx + match[0].length;
    }
  }
  if (!changed) return null;
  return out + text.slice(last);
}
