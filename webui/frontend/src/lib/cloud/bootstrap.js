import { getVaultRuntime } from '../vault/runtime.js';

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
 * Deduplicates concurrent callers and degrades cleanly to `null` when the
 * endpoint is unavailable (e.g. unit tests mocking legacy routes).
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
  const reqEpoch = bootstrapEpoch;
  const flight = runtime.adapter.cloudGet('/api/cloud/bootstrap')
    .then((data) => {
      if (reqEpoch !== bootstrapEpoch) return null;
      if (!data || typeof data !== 'object' || !data.tree) return null;
      cachedBootstrap = data;
      return data;
    })
    .catch(() => null)
    .finally(() => {
      if (bootstrapInFlight === flight) bootstrapInFlight = null;
    });
  bootstrapInFlight = flight;
  return flight;
}
