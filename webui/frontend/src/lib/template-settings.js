import { get, writable } from 'svelte/store';
import { getVaultRuntime } from './vault/runtime.js';

function requireTemplateRuntime() {
  const runtime = getVaultRuntime();
  runtime.adapter.requireCapability('templates');
  return runtime;
}

let templateSettingsLoaded = false;
let templateSettingsLoading = null;
let loadError = null;

function uniqueId() {
  return `custom-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.floor(Math.random() * 10000)}`}`;
}

function normalizeTags(value) {
  if (Array.isArray(value)) return value.map((tag) => String(tag).trim()).filter(Boolean);
  return String(value || '')
    .split(',')
    .map((tag) => tag.trim().replace(/^#/, ''))
    .filter(Boolean);
}

export function normalizeCustomTemplate(template = {}) {
  const title = String(template.title || '').trim();
  return {
    id: template.id || uniqueId(),
    title,
    description: String(template.description || '').trim(),
    category: String(template.category || '').trim(),
    tags: normalizeTags(template.tags),
    content: String(template.content || '').trimEnd(),
    createdAt: template.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

export const hiddenLibraryTemplateIds = writable(new Set());
export const customNoteTemplates = writable([]);
export const templateSettingsReady = writable(false);

function snapshotStores() {
  return {
    customTemplates: get(customNoteTemplates).map(normalizeCustomTemplate),
    hiddenLibraryTemplateIds: [...get(hiddenLibraryTemplateIds)],
  };
}

// Both lists are written back whole, so a change waits for what it changes: one made before they arrived, or
// after they failed to, would leave the vault with that one template. A change that was not stored is undone.
async function change(update) {
  if (!templateSettingsLoaded) await loadTemplateSettings();
  if (!templateSettingsLoaded) throw loadError;
  const custom = get(customNoteTemplates);
  const hidden = get(hiddenLibraryTemplateIds);
  update();
  try {
    await requireTemplateRuntime().adapter.cloudPut('/api/cloud/templates', snapshotStores());
  } catch (error) {
    customNoteTemplates.set(custom);
    hiddenLibraryTemplateIds.set(hidden);
    throw error;
  }
}

export function seedTemplateSettings(remote) {
  if (!remote || typeof remote !== 'object') return;
  const nextCustom = (Array.isArray(remote?.customTemplates) ? remote.customTemplates : [])
    .map(normalizeCustomTemplate)
    .filter((template) => template.title);
  const nextHidden = Array.isArray(remote?.hiddenLibraryTemplateIds) ? remote.hiddenLibraryTemplateIds : [];
  customNoteTemplates.set(nextCustom);
  hiddenLibraryTemplateIds.set(new Set(nextHidden));
  templateSettingsLoaded = true;
  templateSettingsReady.set(true);
}

export async function loadTemplateSettings() {
  if (templateSettingsLoading) return templateSettingsLoading;
  templateSettingsLoading = (async () => {
    try {
      seedTemplateSettings(await requireTemplateRuntime().adapter.cloudGet('/api/cloud/templates') ?? {});
    } catch (error) {
      loadError = error;
      templateSettingsReady.set(true);
    } finally {
      templateSettingsLoading = null;
    }
  })();
  return templateSettingsLoading;
}

export async function hideLibraryTemplate(templateId) {
  await change(() => hiddenLibraryTemplateIds.update((ids) => new Set([...ids, templateId])));
}

export async function showLibraryTemplate(templateId) {
  await change(() => hiddenLibraryTemplateIds.update((ids) => new Set([...ids].filter((id) => id !== templateId))));
}

export async function saveCustomTemplate(template) {
  const normalized = normalizeCustomTemplate(template);
  if (!normalized.title) return null;
  await change(() => customNoteTemplates.update((templates) => {
    const exists = templates.some((item) => item.id === normalized.id);
    return exists
      ? templates.map((item) => item.id === normalized.id ? { ...normalized, createdAt: item.createdAt } : item)
      : [normalized, ...templates];
  }));
  return normalized;
}

export async function deleteCustomTemplate(templateId) {
  await change(() => customNoteTemplates.update((templates) => templates.filter((template) => template.id !== templateId)));
}
