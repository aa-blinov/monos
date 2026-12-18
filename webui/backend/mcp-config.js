import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { NOTES_DIR, ROOT_DIR } from './config.js';

const CONFIG_FILE = path.join(ROOT_DIR, '.data', 'mcp-config.json');
const ENDPOINT_FILE = path.join(ROOT_DIR, '.data', 'mcp-endpoint.json');
const TOKEN_PREFIX = 'mcp_';
let cached = null;

function defaults() {
  return { enabled: false, token: null };
}

function privateWrite(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600 });
    fs.chmodSync(temporary, 0o600);
    fs.renameSync(temporary, filePath);
    fs.chmodSync(filePath, 0o600);
  } finally {
    try { fs.unlinkSync(temporary); } catch { /* renamed, or nothing was written */ }
  }
}

/** MCP has its own opt-in switch and credential; neither the LAN nor the clipper can turn it on. */
export function readMcpConfig() {
  if (cached) return cached;
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
    cached = {
      enabled: parsed.enabled === true,
      token: typeof parsed.token === 'string' && parsed.token.startsWith(TOKEN_PREFIX) && parsed.token.length >= 40
        ? parsed.token
        : null,
    };
  } catch {
    cached = defaults();
  }
  return cached;
}

/** Drops the read-once cache so the next read comes from disk again (the e2e fixture's vault reset). */
export function clearMcpConfigCache() {
  cached = null;
}

function writeMcpConfig(config) {
  privateWrite(CONFIG_FILE, config);
  cached = { ...config };
  return cached;
}

export function setMcpEnabled(enabled) {
  const current = readMcpConfig();
  return writeMcpConfig({ enabled: Boolean(enabled), token: current.token || `${TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}` });
}

export function regenerateMcpToken() {
  const current = readMcpConfig();
  return writeMcpConfig({ enabled: current.enabled, token: `${TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}` });
}

/**
 * A local stdio client discovers the running desktop app here. The file contains a bearer token, so it is
 * owner-only and is removed when MCP is disabled or this server stops. A stale file from a crashed process
 * cannot redirect a client: the bridge accepts only a loopback URL and verifies the live server.
 */
export function writeMcpEndpoint({ port, instanceId, protocolVersions }) {
  if (!readMcpConfig().enabled || !port) return false;
  privateWrite(ENDPOINT_FILE, {
    schema: 1,
    url: `http://127.0.0.1:${port}/mcp`,
    token: readMcpConfig().token,
    pid: process.pid,
    instanceId,
    startedAt: new Date().toISOString(),
    notesDir: NOTES_DIR,
    protocolVersions,
  });
  return true;
}

export function removeMcpEndpoint(instanceId) {
  try {
    const current = JSON.parse(fs.readFileSync(ENDPOINT_FILE, 'utf-8'));
    if (instanceId && current.instanceId !== instanceId) return;
    fs.unlinkSync(ENDPOINT_FILE);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export { CONFIG_FILE as MCP_CONFIG_FILE, ENDPOINT_FILE as MCP_ENDPOINT_FILE };
