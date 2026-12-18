import fs from 'fs';
import path from 'path';
import { marked } from 'marked';
import { common, createLowlight } from 'lowlight';
import { NOTES_DIR } from '../config.js';
import { httpError, readTextFile, relPath, resolveNotesChildPath, resolveNotesPath } from '../utils.js';
import { buildExportBundle } from '../export-bundle.js';
import { isLockedNote, readWithSession, sessionFor } from '../note-lock.js';
import { noteHtmlHeaders, NOTE_PAGE_POLICY, sanitizeHtml } from '../html-safety.js';
import { sendError } from './helpers.js';

const TEXT_EXTENSIONS = new Set(['.md', '.markdown']);
const SKIPPED_SEGMENTS = new Set(['.git', '.monos', '__MACOSX']);

// Print runs its own renderer, so the editor's highlighting never reached it:
// every code block came out monochrome while the same note was coloured on
// screen. Same languages as the editor, so a printed note looks like the note.
const printLowlight = createLowlight(common);
printLowlight.registerAlias({ ini: 'env' });

/**
 * Walk a hast tree into spans.
 *
 * Two shapes matter here and getting either wrong fails quietly: a text node
 * carries `value`, while an element carries its classes in `properties.className`
 * and its text in nested `children`. Reading one shape only printed the block
 * either uncoloured or with its keywords missing.
 */
function highlightTree(nodes) {
  let out = '';
  for (const node of nodes || []) {
    if (typeof node.value === 'string') {
      out += escapeHtml(node.value);
      continue;
    }
    const classNames = node.properties?.className || [];
    const inner = highlightTree(node.children || []);
    out += classNames.length
      ? `<span class="${escapeHtml(classNames.join(' '))}">${inner}</span>`
      : inner;
  }
  return out;
}

/**
 * Colourise `<pre><code class="language-x">` in already-rendered HTML.
 *
 * An unknown language falls back to auto-detection rather than failing: the
 * editor does the same, and a mis-guessed block still reads better than none.
 */
function highlightCodeBlocks(html) {
  return String(html).replace(
    /<pre><code class="language-([^"]*)">([\s\S]*?)<\/code><\/pre>/g,
    (full, language, body) => {
      const code = body.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&');
      let nodes;
      try {
        nodes = printLowlight.highlight(language, code).children;
      } catch {
        try {
          nodes = printLowlight.highlightAuto(code).children;
        } catch {
          return full;
        }
      }
      return `<pre><code class="language-${escapeHtml(language)}">${highlightTree(nodes)}</code></pre>`;
    },
  );
}

// The page sends the tokens it is actually drawing with. The defaults keep old
// clients working, while every current print path shares the interface palette,
// code roles, radius and leading instead of maintaining a second theme here.
const PRINT_COLOR_KEYS = [
  '--bg-primary', '--bg-secondary', '--bg-tertiary',
  '--text-primary', '--text-secondary', '--text-tertiary', '--text-muted',
  '--border-subtle', '--blue', '--red',
  '--code-comment', '--code-keyword', '--code-string', '--code-number',
  '--code-function', '--code-type', '--code-tag', '--code-punctuation',
];
const DEFAULT_PRINT_APPEARANCE = {
  mode: 'light',
  locale: 'en',
  radius: 6,
  lineHeight: 1.625,
  colors: {
    '--bg-primary': '#fbf1c7',
    '--bg-secondary': '#ebdbb2',
    '--bg-tertiary': '#d5c4a1',
    '--text-primary': '#3c3836',
    '--text-secondary': '#6a5e55',
    '--text-tertiary': '#6a5e55',
    '--text-muted': '#928374',
    '--border-subtle': '#d5c4a1',
    '--blue': '#458588',
    '--red': '#cc241d',
    '--code-comment': '#685d52',
    '--code-keyword': '#8a4c69',
    '--code-string': '#636211',
    '--code-number': '#9e450a',
    '--code-function': '#356669',
    '--code-type': '#7d5913',
    '--code-tag': '#456846',
    '--code-punctuation': '#695d54',
  },
};

function printAppearance(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_PRINT_APPEARANCE;
  let input = value;
  if (typeof input === 'string') {
    try { input = JSON.parse(input); }
    catch { throw httpError(400, 'Invalid print appearance', 'invalid_print_appearance'); }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw httpError(400, 'Invalid print appearance', 'invalid_print_appearance');
  }
  const mode = input.mode === undefined ? DEFAULT_PRINT_APPEARANCE.mode : input.mode;
  if (!['light', 'dark'].includes(mode)) throw httpError(400, 'Invalid print appearance', 'invalid_print_appearance');
  // The document's language follows the interface language the sheet was captured in: a Russian note printed
  // as lang="en" reads with the wrong voice in a screen reader and gets English hyphenation in the PDF.
  const locale = input.locale === undefined ? DEFAULT_PRINT_APPEARANCE.locale : input.locale;
  if (!['en', 'ru'].includes(locale)) throw httpError(400, 'Invalid print appearance', 'invalid_print_appearance');
  const radius = input.radius === undefined ? DEFAULT_PRINT_APPEARANCE.radius : Number(input.radius);
  const lineHeight = input.lineHeight === undefined ? DEFAULT_PRINT_APPEARANCE.lineHeight : Number(input.lineHeight);
  if (!Number.isFinite(radius) || radius < 0 || radius > 32) {
    throw httpError(400, 'Invalid print appearance', 'invalid_print_appearance');
  }
  if (!Number.isFinite(lineHeight) || lineHeight < 1 || lineHeight > 3) {
    throw httpError(400, 'Invalid print appearance', 'invalid_print_appearance');
  }
  if (input.colors !== undefined && (!input.colors || typeof input.colors !== 'object' || Array.isArray(input.colors))) {
    throw httpError(400, 'Invalid print appearance', 'invalid_print_appearance');
  }
  const colors = { ...DEFAULT_PRINT_APPEARANCE.colors };
  for (const key of PRINT_COLOR_KEYS) {
    const color = input.colors?.[key];
    if (color === undefined) continue;
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) {
      throw httpError(400, 'Invalid print appearance', 'invalid_print_appearance');
    }
    colors[key] = color;
  }
  return { mode, locale, radius, lineHeight, colors };
}

function printStylesheet(appearance) {
  const c = appearance.colors;
  return `
  :root {
    color-scheme: ${appearance.mode};
    --print-bg: ${c['--bg-primary']};
    --print-surface: ${c['--bg-secondary']};
    --print-surface-2: ${c['--bg-tertiary']};
    --print-text: ${c['--text-primary']};
    --print-muted: ${c['--text-secondary']};
    --print-border: ${c['--border-subtle']};
    --print-link: ${c['--blue']};
    --print-danger: ${c['--red']};
    --print-radius: ${appearance.radius}px;
    --print-leading: ${appearance.lineHeight};
    --print-code-comment: ${c['--code-comment']};
    --print-code-keyword: ${c['--code-keyword']};
    --print-code-string: ${c['--code-string']};
    --print-code-number: ${c['--code-number']};
    --print-code-function: ${c['--code-function']};
    --print-code-type: ${c['--code-type']};
    --print-code-tag: ${c['--code-tag']};
    --print-code-punctuation: ${c['--code-punctuation']};
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--print-bg);
    color: var(--print-text);
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif;
    font-size: 11pt;
    line-height: var(--print-leading);
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .sheet { max-width: 46em; margin: 0 auto; padding: 18mm 16mm; }
  .meta {
    color: var(--print-muted);
    font-size: 8.5pt;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    border-bottom: 1px solid var(--print-border);
    padding-bottom: 6pt;
    margin-bottom: 18pt;
  }
  h1, h2, h3, h4, h5, h6 { line-height: 1.25; letter-spacing: -0.02em; page-break-after: avoid; }
  h1 { font-size: 20pt; }
  h2 { font-size: 15pt; margin-top: 20pt; }
  h3 { font-size: 12.5pt; margin-top: 16pt; }
  p { orphans: 3; widows: 3; }
  a { color: var(--print-link); }
  code { background: var(--print-surface); padding: 0.1em 0.3em; border-radius: calc(var(--print-radius) / 3); font-size: 0.92em; }
  pre { background: var(--print-surface); padding: 10pt; border-radius: var(--print-radius); overflow: visible; white-space: pre-wrap; word-break: break-word; page-break-inside: avoid; }
  pre code { background: transparent; padding: 0; }
  .hljs-comment, .hljs-quote { color: var(--print-code-comment); font-style: italic; }
  .hljs-keyword, .hljs-literal, .hljs-doctag, .hljs-formula { color: var(--print-code-keyword); }
  .hljs-string, .hljs-regexp, .hljs-addition { color: var(--print-code-string); }
  .hljs-number, .hljs-symbol, .hljs-bullet, .hljs-link, .hljs-variable,
  .hljs-template-variable, .hljs-params, .hljs-property { color: var(--print-code-number); }
  .hljs-title, .hljs-title.function_, .hljs-section, .hljs-name { color: var(--print-code-function); }
  .hljs-type, .hljs-title.class_, .hljs-built_in { color: var(--print-code-type); }
  .hljs-tag, .hljs-attr, .hljs-selector-tag, .hljs-selector-attr,
  .hljs-selector-class, .hljs-selector-id, .hljs-meta { color: var(--print-code-tag); }
  .hljs-punctuation, .hljs-operator, .hljs-subst { color: var(--print-code-punctuation); }
  .hljs-deletion { color: var(--print-danger); }
  .hljs-emphasis { font-style: italic; }
  .hljs-strong { font-weight: 700; }
  blockquote { border-left: 2px solid var(--print-border); margin-left: 0; padding-left: 12pt; color: var(--print-muted); }
  img { max-width: 100%; }
  table { border-collapse: collapse; width: 100%; page-break-inside: avoid; }
  th, td { border: 1px solid var(--print-border); padding: 5pt 7pt; text-align: left; }
  th { background: var(--print-surface); }
  hr { border: 0; border-top: 1px solid var(--print-border); margin: 18pt 0; }
  .chapter { page-break-before: always; }
  .chapter:first-of-type { page-break-before: avoid; }
  .chapter-path {
    color: var(--print-link);
    font-size: 8.5pt;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    margin-bottom: 4pt;
  }
  ul, ol { padding-left: 1.4em; }
  li { margin-bottom: 2pt; }
  `;
}

marked.setOptions({ mangle: false, headerIds: false, gfm: true, breaks: false });

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Resolve attachment src to a data URI so the printed sheet is self-contained. `budget` counts the
 *  bytes inlined across a whole document (or book): the character cap on the Markdown says nothing about
 *  pictures, and short notes pointing at large PNGs assembled a multi-gigabyte page in memory. */
function inlineAttachments(html, absoluteDir, budget) {
  return html.replace(/<img[^>]+src="([^"]+)"[^>]*>/g, (tag, src) => {
    if (/^(https?:|data:)/.test(src)) return tag;
    let decoded = src;
    try { decoded = decodeURIComponent(src); } catch { /* a stray % is part of the name */ }
    const filePath = path.resolve(absoluteDir, decoded);
    if (!filePath.startsWith(path.resolve(absoluteDir) + path.sep) || !fs.existsSync(filePath)) return tag;
    try {
      if (!fs.realpathSync(filePath).startsWith(fs.realpathSync(absoluteDir) + path.sep)) return tag;
    } catch {
      return tag;
    }
    const mime = {
      '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
      '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
    }[path.extname(filePath).toLowerCase()];
    if (!mime) return tag;
    let bytes;
    try {
      bytes = fs.readFileSync(filePath);
    } catch {
      return tag;
    }
    if (budget) {
      budget.used += bytes.length;
      if (budget.used > budget.limit) {
        throw httpError(413, 'The pictures are too large to print at once', 'pictures_too_large');
      }
    }
    return tag.replace(/src="[^"]*"/, `src="data:${mime};base64,${bytes.toString('base64')}"`);
  });
}

/**
 * The note without its YAML header: tags, dates and colour are properties, not text to print. The header is a
 * `---` on the very first line, lines that look like YAML, and a closing `---`. Anything else (a horizontal
 * rule that opens the note, an unclosed fence) is body text and is kept whole.
 */
export function stripFrontmatter(markdown) {
  const text = String(markdown ?? '');
  const match = /^\uFEFF?---[ \t]*\r?\n((?:[^\r\n]*\r?\n)*?)---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return text;
  const first = match[1].split(/\r?\n/).find((line) => line.trim() !== '');
  const looksLikeYaml = first === undefined || /^#/.test(first) || /^-\s/.test(first) || /^[^\s:][^:]*:(\s|$)/.test(first);
  return looksLikeYaml ? text.slice(match[0].length) : text;
}

// A sheet is made in one go from the whole note; past this size the renderer runs out of stack and the answer is
// a failure that says nothing, so the note is refused with a reason instead.
const MAX_PRINT_CHARS = 4_000_000;
const MAX_PRINT_TOTAL_CHARS = 16_000_000;
// Pictures inlined as base64 count against their own byte budget, on top of the character caps above:
// a single note may inline 32MB of pictures, a whole book 64MB across its chapters.
const MAX_PRINT_INLINE_BYTES = 32 * 1024 * 1024;
const MAX_PRINT_BOOK_INLINE_BYTES = 64 * 1024 * 1024;

function renderMarkdownToHtml(markdown, absoluteDir, inlineBudget = null) {
  if (String(markdown).length > MAX_PRINT_CHARS) throw httpError(413, 'The note is too large to print', 'note_too_large');
  let html;
  try {
    html = marked.parse(stripFrontmatter(markdown), { async: false });
  } catch {
    throw httpError(422, 'The note could not be rendered', 'render_failed');
  }
  // The text of a note is not trusted: raw HTML in it, and the target of every link, are filtered (html-safety.js)
  // before the sheet is coloured and its pictures are inlined.
  const budget = inlineBudget || { used: 0, limit: MAX_PRINT_INLINE_BYTES };
  return inlineAttachments(highlightCodeBlocks(sanitizeHtml(html)), absoluteDir, budget);
}

function wrapDocument(title, metaLine, bodyHtml, appearance) {
  return `<!doctype html>
<html lang="${appearance.locale}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${NOTE_PAGE_POLICY}"><title>${escapeHtml(title)}</title>
<style>${printStylesheet(appearance)}</style></head>
<body><main class="sheet">
${metaLine ? `<div class="meta">${escapeHtml(metaLine)}</div>` : ''}
${bodyHtml}
</main></body></html>`;
}

function collectNotes(root) {
  const notesRoot = path.resolve(NOTES_DIR);
  const resolvedRoot = path.resolve(root);
  if (resolvedRoot !== notesRoot && !resolvedRoot.startsWith(notesRoot + path.sep)) {
    throw httpError(403, 'Path must stay inside notes');
  }
  const found = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      // A link may lead out of the notes, to files that are not notes of this vault.
      if (entry.name.startsWith('.') || SKIPPED_SEGMENTS.has(entry.name) || entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) found.push(full);
    }
  };
  walk(root);
  found.sort((a, b) => a.localeCompare(b));
  return found;
}

/** One note as a complete, print-ready document. */
export function buildNoteDocument(requestPath, appearanceInput) {
  const appearance = printAppearance(appearanceInput);
  const filePath = resolveNotesPath(requestPath || '');
  if (!TEXT_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
    throw httpError(400, 'Only Markdown notes can be printed');
  }
  const title = path.basename(filePath, path.extname(filePath));
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) throw httpError(404, 'Note not found', 'not_found');
  const stored = readTextFile(filePath);
  const session = sessionFor(relPath(filePath));
  const text = isLockedNote(stored) ? (session ? readWithSession(stored, session) : null) : stored;
  // A locked note prints only while it is unlocked in this session; a sealed note is never printed.
  if (text === null) throw httpError(423, 'Unlock the note to print it');
  const body = renderMarkdownToHtml(text, path.dirname(filePath));
  return { html: wrapDocument(title, '', body, appearance), title, fileName: `${title}.pdf` };
}

/** Every note under a folder as one book. */
export function buildTreeDocument(requestPath = '', appearanceInput) {
  const appearance = printAppearance(appearanceInput);
  // Resolved against the notes root; the root itself is a legal target and
  // means "print everything".
  const root = resolveNotesChildPath(requestPath, { allowRoot: true });
  const files = collectNotes(root);
  if (files.length === 0) throw httpError(404, 'No notes found in this folder');

  // Every note is read once, here: the sealed ones are left out (ciphertext is not a chapter), and the
  // whole book is capped before anything renders — each note alone is capped in renderMarkdownToHtml,
  // but a folder of them could still assemble a document no renderer survives.
  const readable = [];
  let totalChars = 0;
  for (const filePath of files) {
    const text = readTextFile(filePath);
    if (isLockedNote(text)) continue;
    totalChars += text.length;
    if (totalChars > MAX_PRINT_TOTAL_CHARS) throw httpError(413, 'Too much to print at once', 'notes_too_large');
    readable.push({ filePath, text });
  }
  if (readable.length === 0) throw httpError(404, 'No notes found in this folder');

  const inlineBudget = { used: 0, limit: MAX_PRINT_BOOK_INLINE_BYTES };
  const chapters = readable.map(({ filePath, text }) => {
    const rel = path.relative(path.resolve(NOTES_DIR), filePath);
    const html = renderMarkdownToHtml(text, path.dirname(filePath), inlineBudget);
    return `<section class="chapter">
  <div class="chapter-path">${escapeHtml(rel.replace(/\.[^.]+$/, ''))}</div>
  ${html}
</section>`;
  }).join('\n');

  const label = requestPath ? requestPath : 'All notes';
  return {
    html: wrapDocument(label, `${readable.length} notes`, chapters, appearance),
    title: label,
    fileName: `monos-${(requestPath ? `${requestPath}-` : '') + new Date().toISOString().slice(0, 10)}.pdf`,
  };
}

/**
 * PDF output is produced by Electron's printToPDF, which only exists when the
 * backend is hosted by the main process. Under plain `node index.js` there is
 * no renderer available, so the endpoint reports that instead of failing
 * obscurely — the HTML endpoints above keep working everywhere.
 */
async function renderPdfWithElectron(html, fileName) {
  const electron = await import('electron').catch(() => null);
  if (!electron?.BrowserWindow || !process.versions?.electron) return null;

  const { BrowserWindow, dialog } = electron;
  const { canceled, filePath } = await dialog.showSaveDialog({
    title: 'Save PDF',
    defaultPath: fileName,
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (canceled || !filePath) return { canceled: true };

  const printer = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true } });
  try {
    await printer.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    const data = await printer.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
    });
    fs.writeFileSync(filePath, data);
    return { canceled: false, filePath };
  } finally {
    printer.destroy();
  }
}

/**
 *   GET  /api/print/note?path=<note>     one note as HTML
 *   GET  /api/print/tree?path=<folder>    every note as one book, as HTML
 *   POST /api/print/pdf  { scope, path }  save a PDF (Electron only)
 */
export function registerPrintRoutes(app) {
  app.get('/api/print/note', (req, res) => {
    try {
      const { html } = buildNoteDocument(req.query.path, req.query.appearance);
      noteHtmlHeaders(res);
      res.type('html').send(html);
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get('/api/print/tree', (req, res) => {
    try {
      const requestPath = typeof req.query.path === 'string' ? req.query.path : '';
      const { html } = buildTreeDocument(requestPath, req.query.appearance);
      noteHtmlHeaders(res);
      res.type('html').send(html);
    } catch (error) {
      sendError(res, error);
    }
  });

  // Markdown and text exports that carry pictures or PDFs leave as one zip with the files beside the note.
  app.post('/api/print/bundle', (req, res) => {
    try {
      const { path: notePath, fileName, content, source } = req.body || {};
      const bundle = buildExportBundle(notePath, fileName, content, source);
      if (!bundle) {
        res.status(204).end();
        return;
      }
      res.type('application/zip').set('X-Bundle-Name', encodeURIComponent(bundle.fileName)).send(bundle.buffer);
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/print/pdf', async (req, res) => {
    try {
      const scope = req.body?.scope === 'tree' ? 'tree' : 'note';
      const requestPath = typeof req.body?.path === 'string' ? req.body.path : '';
      const document = scope === 'tree'
        ? buildTreeDocument(requestPath, req.body?.appearance)
        : buildNoteDocument(requestPath, req.body?.appearance);
      const result = await renderPdfWithElectron(document.html, document.fileName);
      if (!result) {
        throw httpError(501, 'PDF export needs the desktop app — open Notes, then use Print.');
      }
      res.json(result);
    } catch (error) {
      sendError(res, error);
    }
  });
}
