/**
 * Pinned notes.
 *
 * A pin lives in the note's own frontmatter (`pinned: true`), not in the
 * browser. The old localStorage list looked fine on one machine and was wrong
 * everywhere else: it did not follow the note to another device, never reached
 * git, and vanished with the browser data — and nothing told the person why.
 * The note is the product, so the pin is part of the note.
 *
 * The list itself comes from the lazy tree root response, so a pin in an
 * unopened folder is still known and survives a rename or a move for free: the
 * flag travels inside the file that was renamed.
 */

import { writable, get } from 'svelte/store';
import { put } from './api/client.js';
import { basename, displayNoteName } from './sidebar-utils.js';
import { getVaultRuntime } from './vault/runtime.js';

/** Where pins used to live. Read once for migration, then cleared. */
const LEGACY_KEY = 'pinnedNotes';

export const pinnedNotes = writable([]);
/** False until the tree has loaded once: before that the list is empty because nothing is known, not because nothing is pinned. */
export const pinsKnown = writable(false);

// The board and the tree name the same note with or without the leading `notes/`.
const samePath = (a, b) => String(a || '').replace(/^notes\//, '') === String(b || '').replace(/^notes\//, '');

export function isPinned(path, list) {
  return (list || get(pinnedNotes)).some((note) => samePath(note.path, path));
}

/**
 * One mechanism, three readers (the sidebar's list, the board's marks, the open note's button).
 *
 * The truth is the note's own `pinned` flag on disk. Every change a person makes, wherever they make it, goes
 * through `recordPin`: it updates the list at once, remembers the change under a sequence number, and announces it
 * on `pinEvents`, which the open note follows. A tree that was requested before a change and arrives after it must
 * not undo it, so a load is applied with the sequence number it started at: changes made since then, and changes
 * whose write is still out, win over the tree's older answer.
 */
let writeSeq = 0;
const lastChange = new Map(); // normalised path -> { seq, pinned, name, id }
const pendingWrites = new Map(); // normalised path -> { seq, pinned, name, id }

const keyOf = (path) => String(path || '').replace(/^notes\//, '');

/** Announces the last change: `{ path, pinned, seq }`. The open note listens and follows. */
export const pinEvents = writable(null);

/** Call before requesting the tree; pass the result to `setPinnedFromList`. */
export function pinSyncMark() {
  return writeSeq;
}

/** The lazy root carries pins separately, so a pin in an unopened folder is still known. */
export function setPinnedFromList(list, since = writeSeq) {
  const next = Array.isArray(list) ? list.map((note) => ({ ...note })) : [];
  const apply = (path, pinned, name, id) => {
    const at = next.findIndex((note) => samePath(note.path, path));
    if (pinned && at < 0) next.unshift({ ...(id ? { id } : {}), path, name: displayNoteName(name || basename(path)) });
    if (!pinned && at >= 0) next.splice(at, 1);
  };
  for (const [key, change] of lastChange) {
    if (change.seq > since) apply(key, change.pinned, change.name, change.id);
  }
  for (const [key, pending] of pendingWrites) apply(key, pending.pinned, pending.name, pending.id);
  pinnedNotes.set(next);
  pinsKnown.set(true);
}

/** A pin changed by a person: list, sequence and announcement in one place. */
function recordPin(path, pinned, name, id) {
  if (!path) return 0;
  writeSeq += 1;
  const seq = writeSeq;
  lastChange.set(keyOf(path), { seq, pinned, name, ...(id ? { id } : {}) });
  setPinnedInStore(path, pinned, name, id);
  pinEvents.set({ path, pinned, seq });
  return seq;
}

/** Pinning from the open note, which writes the file itself: the other readers follow at once. */
export function markPinned(path, pinned, name, id) {
  recordPin(path, pinned, name, id);
}

function setPinnedInStore(path, pinned, name, id) {
  pinsKnown.set(true);
  pinnedNotes.update((current) => (
    pinned
      ? current.some((note) => samePath(note.path, path))
        ? current
        : [{ ...(id ? { id } : {}), path, name: displayNoteName(name || basename(path)) }, ...current]
      : current.filter((note) => !samePath(note.path, path))
  ));
}

async function writePin(refOrPath, pinned) {
  const runtime = getVaultRuntime();
  if (runtime.mode === 'cloud') {
    runtime.adapter.requireCapability('notes.pins');
    const id = runtime.adapter.requireResolvedId(refOrPath);
    await runtime.adapter.cloudPut(`/api/cloud/notes/${encodeURIComponent(id)}/metadata`, { pinned });
    return;
  }
  // `put` разбирает ответ и бросает ApiError на неуспехе — проверять `.ok`
  // здесь нечего, успех это отсутствие исключения.
  const path = typeof refOrPath === 'string' ? refOrPath : String(refOrPath?.path ?? refOrPath?.id ?? '');
  await put('/api/file/metadata', { pinned }, { query: { path } });
}

async function writeChange(path, pinned, name, id = null) {
  if (!path) return;
  let resolvedId = id;
  if (!resolvedId) {
    try {
      const runtime = getVaultRuntime();
      if (runtime.mode === 'cloud') resolvedId = runtime.adapter.resolveNoteId?.(path) || null;
    } catch { /* ignore */ }
  }
  const key = keyOf(path);
  const mySeq = recordPin(path, pinned, name, resolvedId);
  pendingWrites.set(key, { seq: mySeq, pinned, name, id: resolvedId });
  try {
    await writePin(resolvedId ? { id: resolvedId, path } : path, pinned);
  } catch (error) {
    // Only revert if no newer toggle superseded this write.
    if (pendingWrites.get(key)?.seq === mySeq) {
      recordPin(path, !pinned, name, resolvedId);
    }
    throw error;
  } finally {
    if (pendingWrites.get(key)?.seq === mySeq) pendingWrites.delete(key);
  }
}

/** A deleted or moved-away note leaves the list; there is no file left to write. */
export function forgetPin(path) {
  recordPin(path, false);
}

export async function pinNote(path, name) {
  await writeChange(path, true, name);
}

export async function unpinNote(path, name) {
  await writeChange(path, false, name);
}

/** Pins that predate the move into frontmatter, still sitting in localStorage. */
function readLegacyPins() {
  if (typeof localStorage === 'undefined') return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(LEGACY_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((note) => note?.path) : [];
  } catch {
    return [];
  }
}

/**
 * Move browser-only pins into the notes themselves.
 *
 * Runs once, writes every pin it finds, and only then clears the old key — so
 * an interrupted migration keeps what it has not yet written, and the next
 * start finishes the job. Notes that no longer exist are dropped silently:
 * there is nothing to pin them to.
 *
 * @returns {Promise<{ migrated: string[], skipped: number }>}
 */
export async function migrateLegacyPins() {
  if (getVaultRuntime().mode === 'cloud') return { migrated: [], skipped: 0 };
  const legacy = readLegacyPins();
  if (legacy.length === 0) return { migrated: [], skipped: 0 };

  const migrated = [];
  let skipped = 0;
  for (const note of legacy) {
    try {
      await writePin(note.path, true);
      migrated.push(note.path);
    } catch {
      skipped += 1;
    }
  }

  if (skipped === 0 && typeof localStorage !== 'undefined') {
    localStorage.removeItem(LEGACY_KEY);
  }
  return { migrated, skipped };
}
