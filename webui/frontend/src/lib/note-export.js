/**
 * Export of one note into the formats people open elsewhere.
 *
 * Markdown and plain text come from the editor's text, so they match the note once
 * it is saved. HTML is the print view's document: the backend inlines the note's
 * images, so the saved file opens without the app. PDF is not here: it goes through
 * print.js, because only the desktop shell can render it.
 */
import { marked } from 'marked';
import { getVaultRuntime } from './vault/runtime.js';
import { capabilityRequired } from './vault/contract.js';

function cloudRuntimeForExport() {
  const runtime = getVaultRuntime();
  if (runtime.mode === 'cloud') {
    runtime.adapter.requireCapability('export');
    return runtime;
  }
  if (runtime.mode !== 'local' || !runtime.capabilities.includes('export')) {
    throw capabilityRequired('export');
  }
  return null;
}

function localPathOf(refOrPath) {
  if (typeof refOrPath === 'string') return refOrPath;
  return String(refOrPath?.path ?? refOrPath?.id ?? '');
}

// Символы, запрещённые в именах файлов хотя бы одной из систем.
const UNSAFE_FILE_CHARS = /[\\/?%*:|"<>\u0000-\u001f]/g;

/** A file name taken from the note title, accepted by every system. */
export function exportFileName(title, extension) {
  const base = String(title || '')
    .replace(UNSAFE_FILE_CHARS, '_')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');
  return `${base || 'note'}.${extension}`;
}

// Inline tokens: the words, with links and emphasis reduced to their text.
function inlineText(tokens = []) {
  return tokens
    .map((token) => {
      if (token.type === 'br') return '\n';
      if (token.tokens) return inlineText(token.tokens);
      return token.text ?? '';
    })
    .join('');
}

function blockText(token, depth) {
  switch (token.type) {
    case 'heading':
    case 'paragraph':
      return inlineText(token.tokens);
    case 'text':
      return token.tokens ? inlineText(token.tokens) : (token.text ?? '');
    case 'code':
      return token.text;
    case 'blockquote':
      return blocksText(token.tokens, depth);
    case 'list':
      return token.items
        .map((item, index) => {
          const marker = token.ordered ? `${(token.start ?? 1) + index}. ` : '- ';
          const task = item.task ? (item.checked ? '[x] ' : '[ ] ') : '';
          return `${'  '.repeat(depth)}${marker}${task}${blocksText(item.tokens, depth + 1)}`;
        })
        .join('\n');
    case 'table':
      return [token.header, ...token.rows]
        .map((row) => row.map((cell) => inlineText(cell.tokens)).join('\t'))
        .join('\n');
    case 'hr':
    case 'space':
      return '';
    default:
      return token.text ?? '';
  }
}

function blocksText(tokens = [], depth = 0) {
  return tokens
    .map((token) => blockText(token, depth))
    .filter((part) => part !== '')
    .join('\n\n');
}

/**
 * The Markdown as plain text: the words without the markup. Headings, lists, task
 * marks, code and table rows stay readable.
 */
export function markdownToPlainText(markdown) {
  const text = blocksText(marked.lexer(String(markdown || '')));
  return `${text.replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

/** The note as the print view renders it: one standalone HTML document. */
export async function fetchNoteHtml(noteRefOrPath) {
  const cloud = cloudRuntimeForExport();
  if (cloud) {
    const id = cloud.adapter.resolveNoteId(noteRefOrPath);
    const query = id
      ? `id=${encodeURIComponent(id)}`
      : `path=${encodeURIComponent(localPathOf(noteRefOrPath))}`;
    const response = await cloud.adapter.cloudFetchRaw(`/api/cloud/print/note?${query}`);
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.detail || `HTTP ${response.status}`);
    }
    return response.text();
  }
  const response = await fetch(`/api/print/note?path=${encodeURIComponent(localPathOf(noteRefOrPath))}`);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.detail || `HTTP ${response.status}`);
  }
  return response.text();
}

/**
 * The exported file with the note's attached files: a zip that unpacks into one folder, or null when the
 * note has none (then the plain file is enough).
 */
export async function fetchExportBundle(noteRefOrPath, fileName, content, source = content) {
  const cloud = cloudRuntimeForExport();
  if (cloud) {
    const id = cloud.adapter.resolveNoteId(noteRefOrPath);
    const response = await cloud.adapter.cloudFetchRaw('/api/cloud/print/bundle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(id ? { ids: [id], fileName, content } : { path: localPathOf(noteRefOrPath), fileName, content }),
    });
    if (response.status === 204) return null;
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.detail || `HTTP ${response.status}`);
    }
    return {
      blob: await response.blob(),
      fileName: decodeURIComponent(response.headers.get('X-Bundle-Name') || '') || exportFileName(fileName || 'note', 'zip'),
    };
  }
  const response = await fetch('/api/print/bundle', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: localPathOf(noteRefOrPath), fileName, content, source }),
  });
  if (response.status === 204) return null;
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.detail || `HTTP ${response.status}`);
  }
  return { blob: await response.blob(), fileName: decodeURIComponent(response.headers.get('X-Bundle-Name') || '') || exportFileName('note', 'zip') };
}

/** Start a browser download of text content, the same way the backup export does. */
export function downloadFile(fileName, content, type = 'text/plain') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
