/** ZIP export of every note, and import of a ZIP, Joplin or Evernote archive. */

import { cloudRuntimeFor } from './vault/runtime.js';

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
    response = await cloudRuntimeFor('export').adapter.cloudFetchRaw('/api/cloud/backup/export');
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
  const runtime = cloudRuntimeFor('export');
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
  const response = await cloudRuntimeFor('export').adapter.cloudFetchRaw('/api/cloud/backup/import', {
    method: 'POST',
    headers: { 'X-File-Name': encodeURIComponent(file.name || 'archive.zip') },
    body,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) return { ok: false, detail: data.detail, code: data.code };
  return { ok: true, data };
}
