import { CloudError } from './errors.js';

// Fixed session lifetime from the global constraints: sessions expire after 30 days.
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const NODE_ENVS = new Set(['development', 'test', 'production']);

// Brand for configs that passed loadConfig validation. createApp accepts only
// these exact objects, so an omitted, forged, or tampered config fails closed
// with invalid_config instead of silently re-opening composition. The brand is
// a WeakSet owned by this module; has() returns false for non-objects.
const loadedConfigs = new WeakSet();

export function isLoadedConfig(config) {
  return loadedConfigs.has(config);
}

function invalidOrigins(detail) {
  return new CloudError(500, 'invalid_allowed_origins', detail);
}

// M-1: every configuration error detail is a fixed, leak-free string. Raw
// environment values — origins (which can embed userinfo credentials or query
// tokens), NODE_ENV, and the bootstrap token — are never echoed into an error,
// because startup errors can reach logs and CLI stderr. The stable
// machine-readable code is preserved; only the detail text is fixed.

// An allowed origin is an exact serialized origin (scheme://host[:port]) — the
// same string a browser sends in the Origin header. Wildcards, paths, and
// non-canonical forms are refused so exact string membership stays meaningful.
function parseAllowedOrigin(entry) {
  if (entry.includes('*')) {
    throw invalidOrigins('CLOUD_ALLOWED_ORIGINS entries must be exact origins, not wildcards');
  }
  let url;
  try {
    url = new URL(entry);
  } catch {
    throw invalidOrigins('CLOUD_ALLOWED_ORIGINS entries must be valid origins');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw invalidOrigins('CLOUD_ALLOWED_ORIGINS entries must use http or https');
  }
  if (url.origin !== entry) {
    throw invalidOrigins('CLOUD_ALLOWED_ORIGINS entries must be exact origins with no path, query, or trailing slash');
  }
  return entry;
}

export function loadConfig(env = process.env) {
  const rawNodeEnv = env.NODE_ENV;
  if (rawNodeEnv !== undefined && typeof rawNodeEnv !== 'string') {
    throw new CloudError(500, 'invalid_config', 'NODE_ENV must be a string');
  }
  const nodeEnv = rawNodeEnv || 'development';
  if (!NODE_ENVS.has(nodeEnv)) {
    throw new CloudError(500, 'invalid_config', 'NODE_ENV must be one of development, test, production');
  }
  const isProduction = nodeEnv === 'production';

  const rawOrigins = env.CLOUD_ALLOWED_ORIGINS;
  if (rawOrigins !== undefined && typeof rawOrigins !== 'string') {
    throw invalidOrigins('CLOUD_ALLOWED_ORIGINS must be a comma-separated string');
  }
  const allowedOrigins = (rawOrigins ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map(parseAllowedOrigin);

  const rawBootstrapToken = env.CLOUD_BOOTSTRAP_TOKEN;
  if (rawBootstrapToken !== undefined && typeof rawBootstrapToken !== 'string') {
    throw new CloudError(500, 'invalid_config', 'CLOUD_BOOTSTRAP_TOKEN must be a string');
  }
  const bootstrapToken = rawBootstrapToken ?? '';

  if (isProduction) {
    if (allowedOrigins.length === 0) {
      throw new CloudError(
        500,
        'missing_production_config',
        'CLOUD_ALLOWED_ORIGINS must list at least one exact origin in production',
      );
    }
    for (const origin of allowedOrigins) {
      if (!origin.startsWith('https://')) {
        throw invalidOrigins('Production CLOUD_ALLOWED_ORIGINS entries must use HTTPS');
      }
    }
    if (bootstrapToken.trim().length === 0) {
      throw new CloudError(500, 'missing_production_config', 'CLOUD_BOOTSTRAP_TOKEN must be set in production');
    }
  }

  // Freeze the validated state so a branded config cannot be mutated into an
  // inconsistent one after the fact (ESM strict mode makes mutations throw).
  const config = Object.freeze({
    nodeEnv,
    isProduction,
    allowedOrigins: Object.freeze(allowedOrigins),
    bootstrapToken,
  });
  loadedConfigs.add(config);
  return config;
}
