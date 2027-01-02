import { buildTemplateContent as buildLibraryTemplateContent, getLocalizedTemplates, getTemplateContext } from './note-templates.js';
import {
  customNoteTemplates,
  deleteCustomTemplate,
  hiddenLibraryTemplateIds,
  hideLibraryTemplate,
  loadTemplateSettings,
  normalizeCustomTemplate,
  saveCustomTemplate,
  showLibraryTemplate,
  templateSettingsReady,
} from './template-settings.js';

export {
  customNoteTemplates,
  deleteCustomTemplate,
  hiddenLibraryTemplateIds,
  hideLibraryTemplate,
  loadTemplateSettings,
  normalizeCustomTemplate,
  saveCustomTemplate,
  showLibraryTemplate,
  templateSettingsReady,
};

function renderCustomTemplateContent(source, ctx) {
  return String(source || '')
    .replaceAll('{{title}}', ctx.title)
    .replaceAll('{{date}}', ctx.localDate)
    .replaceAll('{{shortDate}}', ctx.shortDate)
    .replaceAll('{{time}}', ctx.time);
}

export const APPROACH_ORDER = ['knowledge', 'work', 'planning', 'life', 'household', 'system'];
export const FIRST_SHEETS = ['chapter-draft', 'lecture-notes', 'book-notes', 'research-note'];

const approachRank = (key) => {
  const index = APPROACH_ORDER.indexOf(key);
  return index === -1 ? APPROACH_ORDER.length : index;
};
const sheetRank = (template) => {
  const index = FIRST_SHEETS.indexOf(template.id);
  return index === -1 ? FIRST_SHEETS.length : index;
};

export function sortTemplateGroups(groups) {
  return [...groups]
    .sort((a, b) => {
      if (a.key === 'custom' && b.key !== 'custom') return -1;
      if (b.key === 'custom' && a.key !== 'custom') return 1;
      return approachRank(a.key) - approachRank(b.key);
    })
    .map((group) => ({ ...group, templates: [...group.templates].sort((a, b) => sheetRank(a) - sheetRank(b)) }));
}

export function customTemplateToRuntime(template, currentLocale = 'en') {
  const normalized = normalizeCustomTemplate(template);
  const isRu = currentLocale === 'ru';
  return {
    ...normalized,
    source: 'custom',
    approach: 'custom',
    approachTitle: isRu ? 'Свои шаблоны' : 'Custom',
    approachDescription: isRu ? 'Шаблоны, которые вы создали' : 'Templates you created',
    suggestedTitle: (ctx) => normalized.title || (isRu ? `Заметка ${ctx.localDate}` : `Note ${ctx.localDate}`),
    content: (ctx) => renderCustomTemplateContent(normalized.content || `# ${ctx.title}\n`, ctx),
  };
}

export function getTemplateCatalog(currentLocale = 'en', hiddenIds = new Set(), customTemplates = []) {
  const hiddenSet = hiddenIds instanceof Set ? hiddenIds : new Set(hiddenIds || []);
  const libraryTemplates = getLocalizedTemplates(currentLocale)
    .map((template) => ({ ...template, source: 'library' }))
    .filter((template) => !hiddenSet.has(template.id));
  const customRuntimeTemplates = customTemplates.map((template) => customTemplateToRuntime(template, currentLocale));
  return [...customRuntimeTemplates, ...libraryTemplates];
}

export function getTemplateCatalogById(id, currentLocale = 'en', hiddenIds = new Set(), customTemplates = []) {
  const templates = getTemplateCatalog(currentLocale, hiddenIds, customTemplates);
  return templates.find((template) => template.id === id) || templates[0] || null;
}

export function getLibraryTemplatesForManagement(currentLocale = 'en', hiddenIds = new Set()) {
  const hiddenSet = hiddenIds instanceof Set ? hiddenIds : new Set(hiddenIds || []);
  return getLocalizedTemplates(currentLocale).map((template) => ({
    ...template,
    source: 'library',
    hidden: hiddenSet.has(template.id),
  }));
}

export function filterTemplates(templates, searchQuery) {
  const needle = String(searchQuery || '').trim().toLowerCase();
  if (!needle) return templates;
  return templates.filter((template) => [
    template.title,
    template.description,
    template.approachTitle,
    template.approachDescription,
    template.group,
    template.category,
    ...(template.tags || []),
  ].join(' ').toLowerCase().includes(needle));
}

export function groupTemplates(templates, keyFn = (template) => template.approach || 'system') {
  return Array.from(new Set(templates.map(keyFn))).map((key) => {
    const groupItems = templates.filter((template) => keyFn(template) === key);
    const firstTemplate = groupItems[0];
    return {
      key,
      approach: key,
      title: firstTemplate?.approachTitle || firstTemplate?.group || key,
      description: firstTemplate?.approachDescription || '',
      templates: groupItems,
    };
  });
}

export function buildRuntimeTemplateContent(template, title, date = new Date(), locale = 'en') {
  if (template?.source === 'custom') {
    return template.content(getTemplateContext(title, date, locale)).trimStart();
  }
  return buildLibraryTemplateContent(template, title, date, locale);
}
