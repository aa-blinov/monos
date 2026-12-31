/**
 * Note history, served by git in Local mode or by versioned object revisions in Cloud mode.
 */
import { getVaultRuntime } from './vault/runtime.js';
import { capabilityRequired } from './vault/contract.js';

function cloudRuntimeForHistory() {
  const runtime = getVaultRuntime();
  if (runtime.mode === 'cloud') {
    runtime.adapter.requireCapability('history');
    return runtime;
  }
  if (runtime.mode !== 'local' || !runtime.capabilities.includes('history')) {
    throw capabilityRequired('history');
  }
  return null;
}

function localPathOf(refOrPath) {
  if (typeof refOrPath === 'string') return refOrPath;
  return String(refOrPath?.path ?? refOrPath?.id ?? '');
}

async function readJson(url, options) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || `HTTP ${response.status}`);
  return data;
}

/**
 * Every recorded version of one note, newest first.
 * @param {string|object} noteRefOrPath path relative to the notes folder (Local) or ref/UUID (Cloud)
 * @returns {Promise<{revisions: Array, tracked: boolean}>}
 */
export async function noteHistoryRequest(noteRefOrPath) {
  const cloud = cloudRuntimeForHistory();
  if (cloud) {
    const id = cloud.adapter.requireResolvedId(noteRefOrPath);
    const data = await cloud.adapter.cloudGet(`/api/cloud/notes/${encodeURIComponent(id)}/history`);
    const revisions = (Array.isArray(data?.revisions) ? data.revisions : []).map((rev) => ({
      ...rev,
      short: rev?.short || String(rev?.sha || rev?.version || '').slice(0, 8),
    }));
    return { ...data, revisions };
  }
  return readJson(`/api/git/history?path=${encodeURIComponent(localPathOf(noteRefOrPath) || '')}`);
}

/**
 * One version's text plus its diff against the note as it stands now.
 * @param {string|object} noteRefOrPath
 * @param {string} sha
 */
export async function noteRevisionRequest(noteRefOrPath, sha) {
  const cloud = cloudRuntimeForHistory();
  if (cloud) {
    const id = cloud.adapter.requireResolvedId(noteRefOrPath);
    const data = await cloud.adapter.cloudGet(`/api/cloud/notes/${encodeURIComponent(id)}/history/${encodeURIComponent(sha)}`);
    return {
      ...data,
      content: data?.content ?? '',
      diff: data?.diff ?? '',
      changed: typeof data?.changed === 'boolean' ? data.changed : true,
    };
  }
  const query = `path=${encodeURIComponent(localPathOf(noteRefOrPath) || '')}&sha=${encodeURIComponent(sha)}`;
  return readJson(`/api/git/history/content?${query}`);
}

/**
 * Put the note back the way it was at a revision. History is not rewritten.
 */
export async function restoreNoteRevisionRequest(noteRefOrPath, sha) {
  const cloud = cloudRuntimeForHistory();
  if (cloud) {
    const id = cloud.adapter.requireResolvedId(noteRefOrPath);
    const data = await cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/history/${encodeURIComponent(sha)}/restore`, {});
    if (data?.note?.id && data?.note?.path) cloud.adapter.registerNoteRef({ id: data.note.id, path: data.note.path });
    return data;
  }
  return readJson('/api/git/history/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: localPathOf(noteRefOrPath), sha }),
  });
}
/**
 * A version's title in the interface language. Commit messages are written in English on every device (a
 * history shared by devices set to different languages has to pick one), so the known ones are named here;
 * the device is already on the line under the title.
 *
 * @param {string} message
 * @param {{ synced: string, savedBeforePull: string, connected: string, resolved: string, merged: string, agent: string }} words
 */
export function revisionTitle(message, words) {
  const text = String(message || '').trim();
  if (/^Auto-sync from .+ \(pending pull\)$/.test(text)) return words.savedBeforePull;
  if (/^Auto-sync from /.test(text)) return words.synced;
  if (/^Init from /.test(text)) return words.connected;
  if (/^Agent edits on /.test(text)) return words.agent;
  if (/^Resolve conflicts?\b/.test(text)) return words.resolved;
  if (/^Merge\b/.test(text)) return words.merged;
  if (text === 'edited' && words.edited) return words.edited;
  if (text === 'created' && words.created) return words.created;
  if (text === 'restored' && words.restored) return words.restored;
  if (text === 'linked' && words.linked) return words.linked;
  if (text === 'unlocked' && words.unlocked) return words.unlocked;
  return text;
}


/**
 * Revisions (newest first) cut into days for the timeline: `{ key, date, revisions }` per calendar day in the
 * reader's time zone, in the order they arrive. `date` is the day's first revision, for labelling.
 */
export function groupRevisionsByDay(revisions) {
  const groups = [];
  for (const revision of revisions || []) {
    const when = new Date(revision.date);
    const key = `${when.getFullYear()}-${when.getMonth()}-${when.getDate()}`;
    const last = groups[groups.length - 1];
    if (last?.key === key) last.revisions.push(revision);
    else groups.push({ key, date: revision.date, revisions: [revision] });
  }
  return groups;
}

/** 'today' | 'yesterday' | null for the day of `date` against `now`. */
export function relativeDay(date, now = new Date()) {
  const day = (value) => { const d = new Date(value); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  const diff = Math.round((day(now) - day(date)) / 86400000);
  if (diff === 0) return 'today';
  if (diff === 1) return 'yesterday';
  return null;
}
