import { decryptE2eeNote, getActiveE2eePassphrase, isClientE2eeNote } from './e2ee.js';
import { parseFrontmatter } from '../frontmatter.js';

// Strictly volatile in-memory index of unlocked E2EE notes. Wiped on lock/logout.
const decryptedIndex = new Map(); // noteId -> { id, path, title, tags, body, modified, version }

export function clearE2eeSearchIndex() {
  decryptedIndex.clear();
}

export function indexDecryptedE2eeNote(note, plaintext) {
  if (!note?.id || !getActiveE2eePassphrase()) return;
  const text = String(plaintext ?? '');
  const fm = parseFrontmatter(text);
  const stem = String(note.path || '').split('/').pop().replace(/\.md$/i, '');
  decryptedIndex.set(note.id, {
    id: note.id,
    path: note.path || '',
    title: fm.title || note.name || stem,
    tags: Array.isArray(fm.tags) ? fm.tags : [],
    body: text,
    modified: note.modified || note.updatedAt || '',
    version: note.version || '',
  });
}

function makeExcerpt(body, query) {
  const clean = String(body || '').replace(/^---[\s\S]*?---(\r?\n|$)/, '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const idx = clean.toLowerCase().indexOf(query.toLowerCase());
  const start = idx > 40 ? idx - 40 : 0;
  return `${start > 0 ? '…' : ''}${clean.slice(start, start + 140)}${start + 140 < clean.length ? '…' : ''}`;
}

export async function searchUnlockedE2eeNotes(rawQuery, adapter = null) {
  const pass = getActiveE2eePassphrase();
  const query = String(rawQuery || '').trim().toLowerCase();
  if (!pass || !query) return [];

  // Hydrate any unlocked E2EE notes we haven't seen yet when adapter is available
  if (adapter && typeof adapter.listNotes === 'function' && typeof adapter.readNote === 'function') {
    try {
      const listed = await adapter.listNotes({ limit: 100 });
      for (const summary of listed?.notes || []) {
        if (!summary?.locked && !summary?.e2ee) continue;
        const cached = decryptedIndex.get(summary.id);
        if (cached && cached.version === summary.version) continue;
        const detail = await adapter.readNote({ id: summary.id, path: summary.path });
        const raw = detail?.ciphertext || detail?.content || '';
        if (!isClientE2eeNote(raw)) continue;
        try {
          const plain = await decryptE2eeNote(raw, pass);
          indexDecryptedE2eeNote({ ...summary, version: detail?.version || summary.version }, plain);
        } catch {
          // Different passphrase — skip silently
        }
      }
    } catch {
      // Offline or transient error: fall back to already-indexed volatile entries
    }
  }

  const hits = [];
  for (const entry of decryptedIndex.values()) {
    const titleHit = entry.title.toLowerCase().includes(query);
    const tagHit = entry.tags.some((t) => t.toLowerCase().includes(query));
    const bodyHit = entry.body.toLowerCase().includes(query);
    if (!titleHit && !tagHit && !bodyHit) continue;
    hits.push({
      id: entry.id,
      path: entry.path,
      name: entry.title,
      title: entry.title,
      tags: entry.tags,
      modified: entry.modified,
      locked: true,
      e2ee: true,
      matchKind: 'e2ee',
      excerpt: makeExcerpt(entry.body, query),
    });
  }
  return hits;
}
