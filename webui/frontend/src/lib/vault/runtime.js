import {
  VAULT_CAPABILITIES,
  CLOUD_PARITY_CAPABILITIES,
  CLOUD_SESSION_CAPABILITY,
  vaultRuntimeMissing,
  capabilityRequired,
} from './contract.js';
import { createLocalAdapter } from './local-adapter.js';
import { createCloudAdapter } from './cloud-adapter.js';

// The explicit vault runtime. Configuration is a deliberate act — main.js
// installs createLocalRuntime() before mounting App, the component-test setup
// installs it in its beforeEach, and Task 4 installs a Cloud runtime after the
// session answers. There is no production or test-global silent Local default:
// reading the runtime before it is configured throws vault_runtime_missing.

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

function bridgePresent(name) {
  return typeof window !== 'undefined' && Boolean(window[name]);
}

// Local capabilities reflect the bridges that actually exist, never assumed
// Electron APIs: the terminal needs monosTerminal, the native menu monosMenu,
// and opening local files the shell's monosMenu.openPath.
export function localCapabilities() {
  return VAULT_CAPABILITIES.filter((name) => {
    if (name === CLOUD_SESSION_CAPABILITY) return false;
    if (name === 'terminal') return bridgePresent('monosTerminal');
    if (name === 'nativeMenu') return bridgePresent('monosMenu');
    if (name === 'localFiles') {
      return typeof window !== 'undefined' && typeof window.monosMenu?.openPath === 'function';
    }
    return true;
  });
}

/** The Local runtime: no user, the fixed 'local' vault id, no unauthorized handler. */
export function createLocalRuntime() {
  const capabilities = localCapabilities();
  return {
    mode: 'local',
    user: null,
    vaultId: 'local',
    adapter: createLocalAdapter({ capabilities }),
    capabilities,
    onUnauthorized: null,
  };
}

/** The Local transport path of a ref: a string passes through, a ref gives its display path. */
export function localPathOf(refOrPath) {
  if (typeof refOrPath === 'string') return refOrPath;
  return String(refOrPath?.path ?? refOrPath?.id ?? '');
}

/** True when the configured runtime is Cloud mode; false when Local or unconfigured. */
export function isCloudRuntime() {
  return currentRuntime?.mode === 'cloud';
}

/** Local-only surfaces fail closed before any fetch: Local mode AND the capability. */
export function requireLocalCapability(name) {
  const runtime = getVaultRuntime();
  if (runtime.mode !== 'local' || !runtime.capabilities.includes(name)) {
    throw capabilityRequired(name);
  }
}

/** Returns the Cloud runtime when in Cloud mode with `name` granted; otherwise enforces Local mode + `name` and returns null. */
export function cloudRuntimeFor(name) {
  const runtime = getVaultRuntime();
  if (runtime.mode === 'cloud') {
    runtime.adapter.requireCapability(name);
    return runtime;
  }
  if (runtime.mode !== 'local' || !runtime.capabilities.includes(name)) {
    throw capabilityRequired(name);
  }
  return null;
}

/**
 * The Cloud runtime Task 4 installs once the session answers. Only the four
 * server-returned note capabilities survive, plus cloud.session; anything else
 * the server names is dropped and fails closed before transport.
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
