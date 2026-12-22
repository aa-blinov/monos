import { normalizeNotePath } from '../app-shell.js';

// The shared vault contract: the capability vocabulary, the NoteRef identity
// rules, and the error codes every vault module speaks. Local and Cloud are
// independent identities and stores — a Local ref is identified by its
// notes/… path, a Cloud ref by its note UUID, and `path` is display-only in
// both modes, never an authorization identifier.

// The exact capability vocabulary. The Local runtime enumerates every name
// except cloud.session (bridge-gated names only while their bridge exists);
// the Cloud runtime holds only the server-returned four note capabilities
// plus cloud.session. Anything else fails closed before transport.
export const VAULT_CAPABILITIES = Object.freeze([
  'notes.list', 'notes.read', 'notes.create', 'notes.update', 'notes.delete', 'notes.rename', 'notes.move',
  'tree.read', 'search', 'links.resolve', 'tags.list', 'notes.properties', 'notes.color', 'notes.pins',
  'favorites', 'map', 'attachments', 'trash', 'templates', 'savedSearches', 'locks', 'history', 'export',
  'settings.sync', 'localGit', 'terminal', 'nativeMenu', 'localFiles', 'localPublish', 'lan', 'mcp',
  'commandPalette', 'help', 'cloud.session',
]);

// The four core note capabilities (kept exported for minimal-slice tests).
export const CLOUD_NOTE_CAPABILITIES = Object.freeze(['notes.list', 'notes.read', 'notes.create', 'notes.update']);
// All 25 portable Cloud capabilities granted by the full-parity Cloud API.
export const CLOUD_PARITY_CAPABILITIES = Object.freeze([
  'notes.list', 'notes.read', 'notes.create', 'notes.update', 'notes.delete', 'notes.rename', 'notes.move',
  'tree.read', 'search', 'links.resolve', 'tags.list', 'notes.properties', 'notes.color', 'notes.pins',
  'favorites', 'map', 'attachments', 'trash', 'templates', 'savedSearches', 'locks', 'history', 'export',
  'commandPalette', 'help',
]);
export const CLOUD_SESSION_CAPABILITY = 'cloud.session';

/** A domain error with a stable machine-readable code. */
export class VaultError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'VaultError';
    this.code = code;
  }
}

export function vaultRuntimeMissing() {
  return new VaultError('vault_runtime_missing', 'The vault runtime is not configured');
}

export function capabilityRequired(name) {
  return new VaultError('capability_required', `The vault runtime lacks the capability: ${name}`);
}

export function noteRefRequired() {
  return new VaultError('note_ref_required', 'A note ref with a Cloud UUID id is required');
}

export function baseVersionRequired() {
  return new VaultError('base_version_required', 'A baseVersion is required on every Cloud update');
}

// The same UUID shape the Task 2 API validates on :id, so a malformed identity
// fails here exactly like it fails there.
const CLOUD_NOTE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isCloudNoteId(value) {
  return typeof value === 'string' && CLOUD_NOTE_ID_PATTERN.test(value);
}

/**
 * The Cloud identity of a ref or route key: the note UUID, or a note_ref_required
 * error. A path — display or portable — never authorizes a Cloud request.
 */
export function requireCloudNoteId(refOrId) {
  const id = typeof refOrId === 'string' ? refOrId : refOrId?.id;
  if (!isCloudNoteId(id)) throw noteRefRequired();
  return id;
}

/** The portable path of a note: `Folder/A.md`, without the UI `notes/` prefix. */
export function portablePathOf(path) {
  return normalizeNotePath(String(path ?? ''));
}

/** The display path of a note: `notes/Folder/A.md` in both modes. Idempotent. */
export function displayPathOf(portablePath) {
  return `notes/${normalizeNotePath(String(portablePath ?? ''))}`;
}

/** The display name of a note: the last segment without the canonical lowercase .md suffix. */
export function noteNameFromPath(path) {
  const segment = String(path ?? '').split('/').pop() ?? '';
  return segment.endsWith('.md') ? segment.slice(0, -'.md'.length) : segment;
}

/**
 * A Local NoteRef: the path IS the identity, so id === path. Extra fields
 * override the defaults; undefined values are ignored so a caller cannot
 * accidentally blank a field it did not mean to set.
 */
export function localNoteRef(path, fields = {}) {
  const displayPath = displayPathOf(path);
  const ref = {
    id: displayPath,
    path: displayPath,
    portablePath: portablePathOf(displayPath),
    name: noteNameFromPath(displayPath),
    isDir: false,
    version: null,
    modified: null,
    excerpt: '',
    category: '',
    tags: [],
    pinned: false,
  };
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) ref[key] = value;
  }
  return ref;
}

/**
 * A Cloud NoteRef from a Task 2 NoteSummary/NoteDetail DTO. The UUID is the
 * identity; the DTO's portable path only builds the display path.
 */
export function cloudNoteRef(summary) {
  const portablePath = String(summary?.path ?? '');
  const ref = {
    id: summary?.id ?? null,
    path: displayPathOf(portablePath),
    portablePath,
    name: summary?.name ?? noteNameFromPath(portablePath),
    isDir: false,
    version: summary?.version ?? null,
    modified: summary?.updatedAt ?? null,
    excerpt: summary?.excerpt ?? '',
    category: summary?.category ?? '',
    tags: Array.isArray(summary?.tags) ? summary.tags : [],
    pinned: Boolean(summary?.pinned),
  };
  if (summary?.color !== undefined && summary.color !== null) ref.color = summary.color;
  if (summary?.date !== undefined && summary.date !== null) ref.date = summary.date;
  if (summary?.favorite !== undefined) ref.favorite = Boolean(summary.favorite);
  if (summary?.locked !== undefined) ref.locked = Boolean(summary.locked);
  if (summary?.unlocked !== undefined) ref.unlocked = Boolean(summary.unlocked);
  if (summary?.lastOpened !== undefined && summary.lastOpened !== null) ref.lastOpened = summary.lastOpened;
  return ref;
}
