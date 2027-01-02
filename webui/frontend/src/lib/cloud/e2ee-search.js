import { e2eeSession, getActiveE2eePassphrase, isClientE2eeNote } from './e2ee.js';
import { parseFrontmatter } from '../frontmatter.js';

// Strictly volatile in-memory index of unlocked E2EE notes. Wiped on lock/logout.
const decryptedIndex = new Map(); // noteId -> { id, path, title, tags, body, modified, version }
const seenVersions = new Map(); // noteId -> version already looked at, opened or not

export function clearE2eeSearchIndex() {
  decryptedIndex.clear();
  seenVersions.clear();
}

// Locking the key, or unlocking with another one, leaves nothing decrypted behind.
let indexedFingerprint = '';
e2eeSession.subscribe(({ fingerprint }) => {
  if (fingerprint === indexedFingerprint) return;
  indexedFingerprint = fingerprint;
  clearE2eeSearchIndex();
});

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
      for (let offset = 0; ;) {
        const listed = await adapter.listNotes({ limit: 100, offset });
        const batch = listed?.notes || [];
        for (const summary of batch) {
          if (!summary?.locked && !summary?.e2ee) continue;
          const key = summary.version || summary.modified || '';
          if (key && seenVersions.get(summary.id) === key) continue;
          let snapshot;
          try {
            snapshot = await adapter.readNote(summary);
          } catch {
            continue;
          }
          // The session may have been locked while the note was on its way.
          if (getActiveE2eePassphrase() !== pass) return [];
          // The adapter decrypts with the active secret; a note it could not open stays locked.
          if (snapshot?.info?.e2ee && !snapshot.info.locked && !isClientE2eeNote(snapshot.content)) {
            indexDecryptedE2eeNote({ ...summary, ...snapshot.ref }, snapshot.content);
          }
          if (key) seenVersions.set(summary.id, key);
        }
        offset += batch.length;
        if (!batch.length || !listed?.hasMore) break;
      }
    } catch {
      // Offline or transient error: fall back to already-indexed volatile entries
    }
  }

  const rawTokens = String(rawQuery || '').trim().split(/\s+/).filter(Boolean);
  const tagFilters = [];
  const wordTerms = [];
  for (const tok of rawTokens) {
    const low = tok.toLowerCase();
    if (low.startsWith('tag:') && tok.length > 4) tagFilters.push(low.slice(4));
    else if (low.startsWith('#') && tok.length > 1) tagFilters.push(low.slice(1));
    else wordTerms.push(low);
  }
  const hits = [];
  for (const entry of decryptedIndex.values()) {
    const tagsLower = entry.tags.map((t) => t.toLowerCase());
    if (tagFilters.length > 0 && !tagFilters.every((tf) => tagsLower.some((t) => t.includes(tf)))) continue;
    const hay = `${entry.title}\n${entry.tags.join(' ')}\n${entry.body}`.toLowerCase();
    if (wordTerms.length > 0 && !wordTerms.every((term) => hay.includes(term))) continue;
    hits.push({
      id: entry.id,
      path: entry.path,
      name: entry.title,
      title: entry.title,
      tags: entry.tags,
      modified: entry.modified,
      locked: true,
      unlocked: true,
      e2ee: true,
      matchKind: 'e2ee',
      excerpt: makeExcerpt(entry.body, wordTerms[0] || query),
    });
  }
  return hits;
}
