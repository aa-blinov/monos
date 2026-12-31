// Custom properties: the frontmatter keys a note carries besides the ones the app manages itself
// (title, tags, category, pinned, aliases). A value's type is read from its text: checkbox
// (true/false, yes/no), number, date (YYYY-MM-DD), list ([a, b] or a block list) or text. A quoted
// value is always text, so `status: "yes"` stays a word.

import {
  PROPERTY_TYPES,
  DATE_RE as DATE,
  NUMBER_RE as NUMBER,
  PROPERTY_NAME_RE as NAME,
  FRONTMATTER_PROP_RE as FRONTMATTER,
  extractCustomProperties,
} from '../../shared/properties.js';

export { PROPERTY_TYPES };

// Keys with their own place in the app. Properties leave them out, so they are never shown twice.
export const MANAGED_PROPERTY_KEYS = ['title', 'tags', 'category', 'pinned', 'aliases'];

export function isCustomPropertyKey(key) {
  const name = String(key || '').trim().toLowerCase();
  return Boolean(name) && !MANAGED_PROPERTY_KEYS.includes(name);
}

/**
 * The custom properties of a note, in the order they are written.
 * @param {string} content
 * @returns {Array<{ key: string, type: 'text'|'number'|'date'|'checkbox'|'list', value: string|number|boolean|string[] }>}
 */
export function readProperties(content) {
  const match = FRONTMATTER.exec(String(content || ''));
  return match ? extractCustomProperties(match[2], MANAGED_PROPERTY_KEYS) : [];
}

/** How a value is written into the frontmatter. Numbers, checkboxes and dates are written bare, so YAML reads them back as their type. */
export function formatPropertyValue(type, value) {
  if (type === 'checkbox') return value ? 'true' : 'false';
  if (type === 'number') {
    const number = Number(value);
    return Number.isFinite(number) ? String(number) : JSON.stringify(String(value ?? ''));
  }
  if (type === 'date') {
    const iso = String(value ?? '').trim();
    return DATE.test(iso) ? iso : JSON.stringify(iso);
  }
  if (type === 'list') {
    const items = (Array.isArray(value) ? value : String(value ?? '').split(','))
      .map((item) => String(item).trim())
      .filter(Boolean);
    return `[${items.map((item) => JSON.stringify(item)).join(', ')}]`;
  }
  return JSON.stringify(String(value ?? ''));
}

/** The value as the search reads it: a list is its items, a checkbox is `true` or `false`. */
export function propertyText(property) {
  if (Array.isArray(property?.value)) return property.value.join(', ');
  return String(property?.value ?? '');
}

/** The property name trimmed, or null when it cannot be written as a top-level frontmatter key. */
export function normalizePropertyKey(key) {
  const name = String(key ?? '').trim().replace(/\s+/g, ' ');
  if (!NAME.test(name) || MANAGED_PROPERTY_KEYS.includes(name.toLowerCase())) return null;
  return name;
}

/** The type when it is one of PROPERTY_TYPES, otherwise null. */
export function normalizePropertyType(type) {
  return PROPERTY_TYPES.includes(type) ? type : null;
}

/**
 * The value for `type`, or null when it does not fit that type. A frontmatter value sits on one
 * line, so text loses its line breaks. A list takes an array or a comma-separated string.
 */
export function normalizePropertyValue(type, value) {
  if (type === 'checkbox') {
    if (typeof value === 'boolean') return value;
    if (/^(true|yes)$/i.test(String(value))) return true;
    if (/^(false|no)$/i.test(String(value))) return false;
    return null;
  }
  if (type === 'number') {
    const text = typeof value === 'number' ? String(value) : String(value ?? '').trim();
    return NUMBER.test(text) ? Number(text) : null;
  }
  if (type === 'date') {
    const iso = String(value ?? '').trim();
    if (!DATE.test(iso)) return null;
    // Rejects dates the calendar does not have, such as 2026-02-30.
    const [year, month, day] = iso.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    const exists = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
    return exists ? iso : null;
  }
  if (type === 'list') {
    const items = Array.isArray(value) ? value : String(value ?? '').split(',');
    return items.map((item) => String(item).replace(/[\r\n]+/g, ' ').trim()).filter(Boolean);
  }
  if (type === 'text') return String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
  return null;
}

/** The properties kept in the index column (a JSON array). An empty or broken column reads as none. */
export function parseStoredProperties(raw) {
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
