import { ApiError, get, post, put } from '../api/client.js';
import { parseFrontmatter, upsertFrontmatter } from '../frontmatter.js';
import {
  baseVersionRequired,
  capabilityRequired,
  cloudNoteRef,
  requireCloudNoteId,
} from './contract.js';

// The Cloud vault adapter over the Task 2 personal-vault API at /api/cloud.
// Cloud identity is the note UUID and only the UUID: `path` is display-only and
// never authorizes a request, so every ref-taking method refuses a path-only
// ref with note_ref_required before any transport. Every request is same-origin
// with credentials; each 401 response invokes the injected onUnauthorized once
// and rethrows. This adapter never constructs or calls the Local adapter — a Cloud
// failure stays a Cloud failure, with no silent fallback and no sync.

const SAME_ORIGIN = { credentials: 'same-origin' };

export function createCloudAdapter({ capabilities = [], onUnauthorized = null } = {}) {
  const granted = new Set(capabilities);

  function requireCapability(name) {
    if (!granted.has(name)) throw capabilityRequired(name);
  }

  async function call(transport) {
    try {
      return await transport();
    } catch (err) {
      // Once per 401 response, never suppressed across the adapter's lifetime:
      // a later session expiry must still fire. Burst handling belongs to the
      // injected reload/idempotent session gate (Task 4), not to this adapter.
      if (err instanceof ApiError && err.status === 401 && typeof onUnauthorized === 'function') {
        onUnauthorized();
      }
      throw err;
    }
  }

  function snapshotOf(note) {
    const ref = cloudNoteRef(note);
    const frontmatter = parseFrontmatter(note?.content ?? '');
    return {
      ref,
      content: note?.content ?? '',
      info: {
        path: ref.path,
        name: ref.name,
        color: null, // unsupported in Cloud: null, not fetched
        modified: note?.updatedAt ?? null,
        created: note?.createdAt ?? null,
        metadata: {
          title: frontmatter.title || null,
          date: null, // the Cloud DTO carries no frontmatter date: null, not fetched
          category: frontmatter.category || null,
          tags: frontmatter.tags,
          pinned: Boolean(frontmatter.pinned), // Cloud always supplies pinned
        },
        properties: [], // unsupported in Cloud: empty, not fetched
        locked: false,
        unlocked: false,
      },
    };
  }

  async function readNoteById(id) {
    const data = await get(`/api/cloud/notes/${encodeURIComponent(id)}`, undefined, SAME_ORIGIN);
    return snapshotOf(data?.note);
  }

  async function listNotes({ limit, offset = 0 } = {}) {
    requireCapability('notes.list');
    return call(async () => {
      // Only limit and offset: the persisted Local sort/tag never leak into a
      // Cloud request — the server order is updatedAt DESC, id ASC.
      const data = await get('/api/cloud/notes', { limit, offset }, SAME_ORIGIN);
      const notes = (Array.isArray(data?.notes) ? data.notes : []).map(cloudNoteRef);
      return { notes, total: Number(data?.total) || 0, hasMore: Boolean(data?.hasMore) };
    });
  }

  // The Cloud route key is a UUID; one GET answers both the ref and the snapshot.
  async function openRoute(routeKey) {
    requireCapability('notes.read');
    const id = requireCloudNoteId(routeKey);
    const snapshot = await call(() => readNoteById(id));
    return { ref: snapshot.ref, snapshot };
  }

  async function readNote(ref) {
    requireCapability('notes.read');
    const id = requireCloudNoteId(ref);
    return call(() => readNoteById(id));
  }

  async function createNote({ title, category = '', tags = [], content = '' } = {}) {
    requireCapability('notes.create');
    // The normal create writes the same frontmatter the Local editor writes,
    // then creates at the derived portable path (category folder + title.md).
    const cleanTitle = String(title ?? '').trim();
    const body = upsertFrontmatter(content, { title: cleanTitle, category, tags, pinned: false });
    const portablePath = category ? `${category}/${cleanTitle}.md` : `${cleanTitle}.md`;
    return createNoteAt({ portablePath, content: body });
  }

  async function createNoteAt({ portablePath, content } = {}) {
    requireCapability('notes.create');
    return call(async () => {
      const data = await post('/api/cloud/notes', { path: portablePath, content }, SAME_ORIGIN);
      return cloudNoteRef(data?.note);
    });
  }

  async function updateNote(ref, { content, baseVersion, keepalive = false } = {}) {
    requireCapability('notes.update');
    const id = requireCloudNoteId(ref);
    // baseVersion is required on every Cloud update: JSON serialization would
    // drop an undefined one and emit an unversioned PUT, defeating the
    // compare-and-swap. Fail closed before transport, like note_ref_required.
    if (baseVersion === null || baseVersion === undefined || baseVersion === '') {
      throw baseVersionRequired();
    }
    return call(async () => {
      const data = await put(
        `/api/cloud/notes/${encodeURIComponent(id)}`,
        { content, baseVersion },
        { ...SAME_ORIGIN, ...(keepalive ? { keepalive: true } : {}) },
      );
      const note = data?.note;
      const nextRef = cloudNoteRef(note);
      return { ref: nextRef, version: note?.version ?? null, modified: note?.updatedAt ?? null };
    });
  }

  return { listNotes, openRoute, readNote, createNote, createNoteAt, updateNote };
}
