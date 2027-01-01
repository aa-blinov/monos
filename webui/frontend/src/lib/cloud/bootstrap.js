import { getVaultRuntime } from '../vault/runtime.js';
import { cacheBootstrap, getCachedBootstrap } from './offline.js';

let cachedBootstrap = null;
let bootstrapInFlight = null;
let bootstrapEpoch = 0;

export function getCloudBootstrap() {
  return cachedBootstrap;
}

export function seedCloudBootstrap(data) {
  cachedBootstrap = data && typeof data === 'object' ? data : null;
  return cachedBootstrap;
}

export function clearCloudBootstrap() {
  bootstrapEpoch += 1;
  cachedBootstrap = null;
  bootstrapInFlight = null;
}

/**
 * Loads the consolidated `/api/cloud/bootstrap` payload once per session.
 * Mirrors it into IndexedDB for cold offline boot, deduplicates concurrent
 * callers, and falls back to the cached mirror when offline.
 */
export async function loadCloudBootstrap({ force = false } = {}) {
  if (!force && cachedBootstrap) return cachedBootstrap;
  if (!force && bootstrapInFlight) return bootstrapInFlight;
  let runtime;
  try {
    runtime = getVaultRuntime();
  } catch {
    return null;
  }
  if (runtime?.mode !== 'cloud' || typeof runtime?.adapter?.cloudGet !== 'function') {
    return null;
  }
  const userId = runtime.user?.id ?? null;
  const reqEpoch = bootstrapEpoch;
  const flight = (async () => {
    try {
      const data = await runtime.adapter.cloudGet('/api/cloud/bootstrap');
      if (reqEpoch !== bootstrapEpoch) return null;
      if (!data || typeof data !== 'object' || !data.tree) return null;
      cachedBootstrap = data;
      if (userId) void cacheBootstrap(userId, data);
      return data;
    } catch {
      if (reqEpoch !== bootstrapEpoch) return null;
      if (userId) {
        const fallback = await getCachedBootstrap(userId);
        if (reqEpoch === bootstrapEpoch && fallback && typeof fallback === 'object' && fallback.tree) {
          cachedBootstrap = fallback;
          return fallback;
        }
      }
      return null;
    } finally {
      if (bootstrapInFlight === flight) bootstrapInFlight = null;
    }
  })();
  bootstrapInFlight = flight;
  return flight;
}
