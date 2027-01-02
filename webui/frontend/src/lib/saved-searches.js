/**
 * Saved searches, kept on disk next to the notes so they follow the vault.
 *
 * The list is replaced wholesale: the panel is small, and a whole-list PUT
 * avoids the ordering and delete races an item-by-item API would invite.
 */

import { writable, get } from 'svelte/store';
import { cloudRuntimeFor } from './vault/runtime.js';

const CLOUD_ENDPOINT = '/api/cloud/saved-searches';

export const savedSearches = writable([]);
export const savedSearchesReady = writable(false);

let loading = null;
let loadError = null;

export function seedSavedSearches(data) {
  if (!Array.isArray(data)) return;
  loadError = null;
  savedSearches.set(data);
  savedSearchesReady.set(true);
}

export async function loadSavedSearches() {
  if (loading) return loading;
  loading = (async () => {
    try {
      const cloud = cloudRuntimeFor('savedSearches');
      const data = await cloud.adapter.cloudGet(CLOUD_ENDPOINT);
      savedSearches.set(Array.isArray(data) ? data : []);
      loadError = null;
    } catch (error) {
      loadError = error;
      savedSearches.set([]);
    } finally {
      savedSearchesReady.set(true);
      loading = null;
    }
  })();
  return loading;
}

// The whole list is written back, so a change waits for the list it changes: one made before the list arrived,
// or after it failed to, would leave the vault with that one entry.
async function currentList() {
  if (loading || loadError) await loadSavedSearches();
  if (loadError) throw loadError;
  return get(savedSearches);
}

async function persist(next) {
  const previous = get(savedSearches);
  savedSearches.set(next);
  try {
    const cloud = cloudRuntimeFor('savedSearches');
    await cloud.adapter.cloudPut(CLOUD_ENDPOINT, next);
    return true;
  } catch (error) {
    savedSearches.set(previous);
    throw error;
  }
}

function makeId() {
  return `saved-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

/**
 * Save a query. Re-saving the same query only updates its name, so clicking
 * twice does not produce two identical entries.
 */
export async function addSavedSearch(name, query) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return null;
  const cleanName = String(name || '').trim() || cleanQuery.slice(0, 40);

  const current = await currentList();
  const existing = current.find((s) => s.query === cleanQuery);
  if (existing) {
    if (existing.name === cleanName) return existing;
    const next = current.map((s) => (s.id === existing.id ? { ...s, name: cleanName } : s));
    await persist(next);
    return next.find((s) => s.id === existing.id);
  }

  const created = { id: makeId(), name: cleanName, query: cleanQuery };
  await persist([...current, created]);
  return created;
}

export async function renameSavedSearch(id, name) {
  const clean = String(name || '').trim();
  if (!clean) return;
  const next = (await currentList()).map((s) => (s.id === id ? { ...s, name: clean } : s));
  await persist(next);
}

export async function removeSavedSearch(id) {
  await persist((await currentList()).filter((s) => s.id !== id));
}
