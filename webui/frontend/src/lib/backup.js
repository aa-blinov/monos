/**
 * ZIP export/import for the notes folder.
 *
 * Lives here rather than in Settings because the empty board needs to offer
 * the same import — a first-run user has nothing to look at and must be able to
 * bring their notes across without first finding the settings screen.
 */

import { getVaultRuntime } from './vault/runtime.js';
import { capabilityRequired } from './vault/contract.js';

function cloudRuntimeForBackup() {
  let runtime;
  try {
    runtime = getVaultRuntime();
  } catch (err) {
    if (err?.code === 'vault_runtime_missing') return null;
    throw err;
  }
  if (runtime?.mode === 'cloud') {
    runtime.adapter.requireCapability('export');
    return runtime;
  }
  return null;
}

function archiveNameFromResponse(response) {
  const disposition = response.headers?.get?.('Content-Disposition') || '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  return match?.[1] || `monos-notes-${new Date().toISOString().slice(0, 10)}.zip`;
}

/**
 * Download every note and attachment as a ZIP.
 * @param {{ onError: (message: string) => void }} handlers
 * @returns {Promise<string|null>} filename written, or null on failure
 */
export async function exportNotesArchive({ onError } = {}) {
  let response;
  try {
    const cloud = cloudRuntimeForBackup();
    response = cloud
      ? await cloud.adapter.cloudFetchRaw('/api/cloud/backup/export')
      : await fetch('/api/backup/export');
  } catch (error) {
    if (error?.code === 'capability_required') throw error;
    onError?.(error?.message || String(error));
    return null;
  }
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    onError?.(detail.detail || String(response.status));
    return null;
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = archiveNameFromResponse(response);
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  return link.download;
}

/**
 * Inspect a versioned Cloud transfer ZIP before importing it.
 * @param {File} file
 * @returns {Promise<{ ok: boolean, data?: object, detail?: string }>}
 */
export async function previewNotesImport(file) {
  if (!file) return { ok: false };
  const runtime = getVaultRuntime();
  if (runtime.mode !== 'cloud') throw capabilityRequired('export');
  runtime.adapter.requireCapability('export');
  const body = new FormData();
  body.append('archive', file);
  const response = await runtime.adapter.cloudFetchRaw('/api/cloud/backup/import/preview', {
    method: 'POST',
    headers: { 'X-File-Name': encodeURIComponent(file.name || 'archive.zip') },
    body,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) return { ok: false, detail: data.detail || `HTTP ${response.status}`, code: data.code };
  return { ok: true, data };
}

/**
 * Unpack a ZIP, Joplin .jex, or Evernote .enex archive into the vault.
 * @param {File} file
 * @returns {Promise<{ ok: boolean, data?: object, detail?: string }>}
 */
export async function importNotesArchive(file) {
  if (!file) return { ok: false };
  const body = new FormData();
  body.append('archive', file);
  const cloud = cloudRuntimeForBackup();
  const response = cloud
    ? await cloud.adapter.cloudFetchRaw('/api/cloud/backup/import', {
        method: 'POST',
        headers: { 'X-File-Name': encodeURIComponent(file.name || 'archive.zip') },
        body,
      })
    : await fetch('/api/backup/import', { method: 'POST', body });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) return { ok: false, detail: data.detail, code: data.code };
  return { ok: true, data };
}

/** Open a file picker and run the chosen archive through importNotesArchive. */
export function pickAndImport({ onDone, onError } = {}) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.zip,.jex,.enex,application/zip,application/x-zip-compressed,application/x-tar,application/xml,text/xml';
  input.style.display = 'none';
  document.body.appendChild(input);
  input.addEventListener('cancel', () => { input.remove(); });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.remove();
    if (!file) return;
    try {
      const result = await importNotesArchive(file);
      if (result.ok) onDone?.(result.data);
      else onError?.(result.detail || 'Import failed');
    } catch (err) {
      onError?.(err?.message || 'Import failed');
    }
  });
  input.click();
}
