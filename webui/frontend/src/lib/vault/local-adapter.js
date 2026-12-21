import { get as getStore } from 'svelte/store';
import { get, post } from '../api/client.js';
import { boardSort, boardTag } from '../dashboard.js';
import {
  capabilityRequired,
  displayPathOf,
  localNoteRef,
  noteNameFromPath,
  portablePathOf,
} from './contract.js';

// The Local vault adapter over the existing Local endpoints. It preserves the
// current transport behavior exactly: the board's persisted sort/tag list
// payloads, the /api/file then /api/file-info read sequence, the
// /api/notes/create and explicit-create POST /api/file?path=…&create=1 create
// shapes, and the { content, base_version } save payload. Local identity is the
// notes/… path; nothing here ever calls a Cloud endpoint.

export function createLocalAdapter({ capabilities = [] } = {}) {
  const granted = new Set(capabilities);

  function requireCapability(name) {
    if (!granted.has(name)) throw capabilityRequired(name);
  }

  async function listNotes({ limit, offset = 0 } = {}) {
    requireCapability('notes.list');
    // The recent request is authoritative and keeps the board's payload: the
    // persisted order and tag narrow the list. Its failure rejects.
    const tag = getStore(boardTag);
    const recent = await get('/api/notes/recent', { limit, offset, sort: getStore(boardSort), tag: tag || undefined });
    const cards = Array.isArray(recent) ? recent : [];
    const notes = cards.map((card) => localNoteRef(card?.path, {
      name: card?.name,
      modified: card?.modified ?? null,
      excerpt: card?.excerpt ?? '',
      category: card?.category ?? '',
      tags: Array.isArray(card?.tags) ? card.tags : [],
      pinned: Boolean(card?.pinned),
      // The list carries card state NoteCard reads straight off the ref — the
      // accent color, the opened-date fallback, the locked excerpt and the
      // conflict mark — so it survives the mapping. Raw passthrough: the helper
      // ignores only undefined, so an explicit false or null is preserved and
      // an absent field stays absent. These are Local-only card fields; Cloud
      // refs never gain them.
      color: card?.color,
      lastOpened: card?.lastOpened,
      locked: card?.locked,
      conflict: card?.conflict,
    }));
    // The total is a first-page convenience only, as the dashboard loads it:
    // append pages request no count and keep the caller's prior total, and a
    // count failure never rejects the recent list.
    let total = null;
    if (offset === 0) {
      try {
        const count = await get('/api/notes/recent/count', { tag: tag || undefined });
        total = Number(count?.total) || 0;
      } catch {
        total = null;
      }
    }
    // The existing full-page heuristic, not a total-based policy.
    return { notes, total, hasMore: notes.length === limit };
  }

  // The route key is a path without the notes/ prefix. No prefetch: the ref is
  // all the router needs, and the note is read when it is opened.
  async function openRoute(routeKey) {
    requireCapability('notes.read');
    return { ref: localNoteRef(displayPathOf(routeKey)) };
  }

  async function readNote(ref) {
    requireCapability('notes.read');
    const path = displayPathOf(ref?.id ?? '');
    // The established sequence: the content first, then the file info.
    const file = await get('/api/file', { path });
    const info = await get('/api/file-info', { path });
    const snapshotRef = localNoteRef(path, {
      name: info?.metadata?.title || noteNameFromPath(info?.name || path),
      version: file?.version ?? null,
      modified: info?.modified ?? null,
      excerpt: ref?.excerpt ?? '',
      category: info?.metadata?.category ?? ref?.category ?? '',
      tags: info?.metadata?.tags ?? ref?.tags ?? [],
      pinned: ref?.pinned ?? false,
    });
    return {
      ref: snapshotRef,
      content: file?.content ?? '',
      info: {
        // The Local DTO keeps its additional fields (is_dir, icon, size, …);
        // metadata passes through unchanged, so pinned stays absent when the
        // Local answer omitted it — the editor derives pin state from the text.
        ...info,
        path: info?.path ?? path,
        name: info?.name ?? snapshotRef.name,
        color: info?.color ?? null,
        modified: info?.modified ?? null,
        created: info?.created ?? null,
        metadata: info?.metadata ?? null,
        properties: info?.properties ?? [],
        locked: Boolean(info?.locked),
        unlocked: Boolean(info?.unlocked),
      },
    };
  }

  // The create forwards the caller's payload unchanged — the pre-adapter wrapper
  // posted it whole, and the backend reads extra fields such as openIfExists (an
  // existing note is answered 200 instead of a 409 exists). Future fields ride
  // along the same way. The ref still takes its display fields from the answer
  // and the request; the helper's defaults cover an absent category or tags.
  async function createNote(payload = {}) {
    requireCapability('notes.create');
    const created = await post('/api/notes/create', payload);
    return localNoteRef(created?.path, {
      name: created?.name ? noteNameFromPath(created.name) : undefined,
      category: payload?.category,
      tags: payload?.tags,
    });
  }

  // Conflict copies and other explicit-path creates go through the existing
  // explicit-create form; a plain save never recreates a missing file.
  async function createNoteAt({ portablePath, content } = {}) {
    requireCapability('notes.create');
    const path = displayPathOf(portablePath);
    const created = await post('/api/file', { content }, { query: { path, create: '1' } });
    return localNoteRef(created?.path ?? path, {
      name: noteNameFromPath(created?.name ?? path),
      version: created?.version ?? null,
      modified: created?.modified ?? null,
    });
  }

  async function updateNote(ref, { content, baseVersion, keepalive = false } = {}) {
    requireCapability('notes.update');
    const path = displayPathOf(ref?.id ?? '');
    const body = baseVersion ? { content, base_version: baseVersion } : { content };
    const options = { query: { path } };
    if (keepalive) options.keepalive = true;
    const saved = await post('/api/file', body, options);
    const version = saved?.version ?? null;
    const modified = saved?.modified ?? null;
    return {
      ref: { ...ref, id: path, path, portablePath: portablePathOf(path), version, modified },
      version,
      modified,
    };
  }

  return { listNotes, openRoute, readNote, createNote, createNoteAt, updateNote };
}
