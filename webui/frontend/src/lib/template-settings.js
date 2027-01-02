import { writable } from 'svelte/store';
import { getVaultRuntime } from './vault/runtime.js';

function requireTemplateRuntime() {
  const runtime = getVaultRuntime();
  runtime.adapter.requireCapability('templates');
  return runtime;
}

let templateSettingsLoaded = false;
let templateSettingsLoading = null;
let suppressSave = false;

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
  let customTemplates = [];
  let hiddenIds = new Set();
  customNoteTemplates.subscribe((value) => { customTemplates = value; })();
  hiddenLibraryTemplateIds.subscribe((value) => { hiddenIds = value; })();
  return {
    customTemplates: customTemplates.map(normalizeCustomTemplate),
    hiddenLibraryTemplateIds: [...hiddenIds],
  };
}

async function saveTemplateSettings({ force = false } = {}) {
  if ((!templateSettingsLoaded && !force) || suppressSave) return;
  await requireTemplateRuntime().adapter.cloudPut('/api/cloud/templates', snapshotStores());
}

hiddenLibraryTemplateIds.subscribe(() => { void saveTemplateSettings().catch(() => {}); });
customNoteTemplates.subscribe(() => { void saveTemplateSettings().catch(() => {}); });

export function seedTemplateSettings(remote) {
  if (!remote || typeof remote !== 'object') return;
  const nextCustom = (Array.isArray(remote?.customTemplates) ? remote.customTemplates : [])
    .map(normalizeCustomTemplate)
    .filter((template) => template.title);
  const nextHidden = Array.isArray(remote?.hiddenLibraryTemplateIds) ? remote.hiddenLibraryTemplateIds : [];
  suppressSave = true;
  customNoteTemplates.set(nextCustom);
  hiddenLibraryTemplateIds.set(new Set(nextHidden));
  suppressSave = false;
  templateSettingsLoaded = true;
  templateSettingsReady.set(true);
}

export async function loadTemplateSettings() {
  if (templateSettingsLoading) return templateSettingsLoading;
  templateSettingsLoading = (async () => {
    try {
      seedTemplateSettings(await requireTemplateRuntime().adapter.cloudGet('/api/cloud/templates') ?? {});
    } catch {
      templateSettingsLoaded = true;
      templateSettingsReady.set(true);
    } finally {
      suppressSave = false;
      templateSettingsLoading = null;
    }
  })();
  return templateSettingsLoading;
}

export async function hideLibraryTemplate(templateId) {
  hiddenLibraryTemplateIds.update((ids) => new Set([...ids, templateId]));
  await saveTemplateSettings({ force: true });
}

export async function showLibraryTemplate(templateId) {
  hiddenLibraryTemplateIds.update((ids) => {
    const next = new Set(ids);
    next.delete(templateId);
    return next;
  });
  await saveTemplateSettings({ force: true });
}

export async function saveCustomTemplate(template) {
  const normalized = normalizeCustomTemplate(template);
  if (!normalized.title) return null;
  customNoteTemplates.update((templates) => {
    const exists = templates.some((item) => item.id === normalized.id);
    return exists
      ? templates.map((item) => item.id === normalized.id ? { ...normalized, createdAt: item.createdAt } : item)
      : [normalized, ...templates];
  });
  await saveTemplateSettings({ force: true });
  return normalized;
}

export async function deleteCustomTemplate(templateId) {
  customNoteTemplates.update((templates) => templates.filter((template) => template.id !== templateId));
  await saveTemplateSettings({ force: true });
}
