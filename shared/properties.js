export const PROPERTY_TYPES = ['text', 'number', 'date', 'checkbox', 'list'];
export const CHECKBOX_RE = /^(true|false|yes|no)$/i;
export const NUMBER_RE = /^-?\d+(\.\d+)?$/;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const PROPERTY_NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,63}$/u;
export const FRONTMATTER_PROP_RE = /^(\uFEFF)?---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/;

export function unquoteYaml(raw) {
  const text = String(raw ?? '').trim();
  if (text.startsWith('"')) {
    try {
      const parsed = JSON.parse(text);
      if (typeof parsed === 'string') return parsed;
    } catch {
      // Fall through to simple outer quote strip for hand-typed YAML.
    }
  }
  const quoted = /^(["'])([\s\S]*)\1$/.exec(text);
  return quoted ? quoted[2] : text;
}

export function splitFlowList(raw) {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map((item) => String(item).trim()).filter((item) => item !== '');
  } catch {
    // Hand-typed YAML flow list: split on commas outside quotes.
  }
  const items = [];
  let current = '';
  let quote = null;
  for (const char of raw.slice(1, -1)) {
    if (quote) {
      current += char;
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
      current += char;
    } else if (char === ',') {
      items.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  items.push(current);
  return items.map((item) => unquoteYaml(item)).filter((item) => item !== '');
}

export function classifyYamlValue(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { type: 'text', value: '' };
  if (/^["']/.test(text)) return { type: 'text', value: unquoteYaml(text) };
  if (text.startsWith('[') && text.endsWith(']')) return { type: 'list', value: splitFlowList(text) };
  if (CHECKBOX_RE.test(text)) return { type: 'checkbox', value: /^(true|yes)$/i.test(text) };
  if (NUMBER_RE.test(text)) return { type: 'number', value: Number(text) };
  if (DATE_RE.test(text)) return { type: 'date', value: text };
  return { type: 'text', value: text };
}

export function extractCustomProperties(yaml, reservedKeys) {
  if (yaml === null || yaml === undefined) return [];
  const reserved = reservedKeys instanceof Set
    ? reservedKeys
    : new Set((reservedKeys || []).map((k) => String(k).toLowerCase()));
  const lines = String(yaml).split(/\r?\n/);
  const properties = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line || /^\s/.test(line) || line.trim().startsWith('#')) continue;
    const separator = line.indexOf(':');
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    if (!key || reserved.has(key.toLowerCase())) continue;
    const raw = line.slice(separator + 1).trim();
    if (raw === '') {
      const items = [];
      while (index + 1 < lines.length && /^\s*-\s/.test(lines[index + 1])) {
        index += 1;
        const item = unquoteYaml(lines[index].trim().replace(/^-\s*/, ''));
        if (item !== '') items.push(item);
      }
      properties.push(items.length > 0 ? { key, type: 'list', value: items } : { key, type: 'text', value: '' });
      continue;
    }
    properties.push({ key, ...classifyYamlValue(raw) });
  }
  return properties;
}
