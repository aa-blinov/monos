const fs = require('node:fs');
const path = require('node:path');

const FILE = 'desktop-mode.json';
const DEFAULT_MODE = 'cloud';
const DEFAULT_CLOUD_URL = 'https://monos.blinov.monster';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

function desktopModePath(userDataDir) {
  return path.join(userDataDir, FILE);
}

/**
 * Validate and normalize a Cloud server URL to its bare origin.
 * Allows https: on any host, or http: strictly on loopback for local development.
 */
function normalizeCloudUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  if (parsed.protocol === 'https:') return parsed.origin;
  if (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname)) return parsed.origin;
  return null;
}

/**
 * Read the saved Cloud server URL (defaults to monos.blinov.monster).
 * MONOS_CLOUD_URL wins over disk without mutating the saved preference.
 */
function readDesktopMode(userDataDir, { env = process.env } = {}) {
  let cloudUrl = DEFAULT_CLOUD_URL;

  try {
    const saved = JSON.parse(fs.readFileSync(desktopModePath(userDataDir), 'utf8'));
    const savedUrl = normalizeCloudUrl(saved?.cloudUrl);
    if (savedUrl) cloudUrl = savedUrl;
  } catch {
    // Missing or invalid config falls back cleanly to the default Cloud URL.
  }

  const envUrl = normalizeCloudUrl(env?.MONOS_CLOUD_URL);
  if (envUrl) cloudUrl = envUrl;

  return { mode: DEFAULT_MODE, cloudUrl };
}

/** Persist the normalized Cloud server URL inside Electron's userData directory. */
function writeDesktopMode(userDataDir, next = {}) {
  const cloudUrl = normalizeCloudUrl(next.cloudUrl) || DEFAULT_CLOUD_URL;
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(desktopModePath(userDataDir), JSON.stringify({ mode: DEFAULT_MODE, cloudUrl }, null, 2));
  } catch {
    // Persistence failure should not prevent switching in the current session.
  }
  return { mode: DEFAULT_MODE, cloudUrl };
}

module.exports = {
  FILE,
  DEFAULT_MODE,
  DEFAULT_CLOUD_URL,
  normalizeCloudUrl,
  readDesktopMode,
  writeDesktopMode,
};
