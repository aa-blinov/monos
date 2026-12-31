import {
  CLOUD_PARITY_CAPABILITIES,
  CLOUD_SESSION_CAPABILITY,
  vaultRuntimeMissing,
  capabilityRequired,
} from './contract.js';
import { createCloudAdapter } from './cloud-adapter.js';

// The explicit Cloud vault runtime. Configuration is a deliberate act —
// CloudRoot installs createCloudRuntime() after the session answers, and the
// component-test setup installs it in its beforeEach. There is no silent
// fallback: reading the runtime before it is configured throws
// vault_runtime_missing.

let currentRuntime = null;

/**
 * Install the runtime every vault consumer reads. Passing null clears it — the
 * sign-out path, after which any access throws vault_runtime_missing again.
 */
export function configureVaultRuntime(config) {
  if (config === null || config === undefined) {
    currentRuntime = null;
    return null;
  }
  const { mode, user = null, vaultId, adapter, capabilities = [], onUnauthorized = null } = config;
  currentRuntime = { mode, user, vaultId, adapter, capabilities: [...capabilities], onUnauthorized };
  return currentRuntime;
}

export function getVaultRuntime() {
  if (!currentRuntime) throw vaultRuntimeMissing();
  return currentRuntime;
}

export function hasCapability(name) {
  return getVaultRuntime().capabilities.includes(name);
}

/** Throws capability_required before any transport call when the name is absent. */
export function requireCapability(name) {
  if (!hasCapability(name)) throw capabilityRequired(name);
}

/** True when the configured runtime is Cloud mode; false when unconfigured or another mode. */
export function isCloudRuntime() {
  return currentRuntime?.mode === 'cloud';
}

/** Returns the Cloud runtime with `name` granted; fails closed otherwise. */
export function cloudRuntimeFor(name) {
  const runtime = getVaultRuntime();
  if (runtime.mode !== 'cloud') throw capabilityRequired(name);
  runtime.adapter.requireCapability(name);
  return runtime;
}

/**
 * Installable Cloud runtime carrying only server-returned portable capabilities
 * plus cloud.session; unknown names are dropped and fail closed before transport.
 */
export function createCloudRuntime({ user = null, vaultId, capabilities = [], onUnauthorized = null } = {}) {
  const granted = CLOUD_PARITY_CAPABILITIES.filter((name) => capabilities.includes(name));
  const runtimeCapabilities = [...granted, CLOUD_SESSION_CAPABILITY];
  return {
    mode: 'cloud',
    user,
    vaultId,
    adapter: createCloudAdapter({ capabilities: runtimeCapabilities, onUnauthorized, userId: user?.id || null }),
    capabilities: runtimeCapabilities,
    onUnauthorized,
  };
}
