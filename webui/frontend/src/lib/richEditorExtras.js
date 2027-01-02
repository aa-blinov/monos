/**
 * Editor nodes for formulas and diagrams.
 *
 * Both are plain Markdown constructs that a CommonMark parser does not know
 * about, so the conversion in `markdown-extras.js` turns them into these nodes
 * on the way in, and the `markdown.serialize` specs below turn them back on the
 * way out. The round trip is what keeps a note readable anywhere: a formula stays
 * `$…$`, a diagram stays a ```mermaid fence.
 *
 * Rendering is done in NodeViews rather than in `renderHTML` for two reasons:
 * KaTeX needs a DOM to measure, and Mermaid is ~1 MB of JavaScript that must
 * stay out of the initial bundle — hence the dynamic import.
 */

import { isE2eeAttachmentPath, plainAttachmentName } from './cloud/e2ee.js';
import { Extension, Node, mergeAttributes } from '@tiptap/core';
import { Marked } from 'marked';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { getKatexSync, loadKatex } from './katex-loader.js';
import { get } from 'svelte/store';
import { localizedText } from './strings.js';
import { calloutMarker, calloutTone } from './callouts.js';
import { NOTE_CONTENT_CHANGED_EVENT, NOTES_PULLED_EVENT } from './note-refresh.js';
import { attachmentExtension, attachmentKindFromName, displayImageSrc } from './attachments.js';
import { collectBareUrls, collectWikiLinks, isOpenableUrl, wikiLinkAt, wikiLinkKey, wikiLinkStatus } from './wiki-link-decorations.js';

let mermaidPromise = null;

/**
 * Mermaid paints itself with its own palette, and `theme: 'neutral'` gives the
 * nodes a lavender fill that has no business in this app. Reading the live CSS
 * variables keeps the diagram in the Gruvbox the person actually chose, and it
 * follows a theme switch instead of keeping the colours it was drawn with.
 */
function readPalette() {
  const styles = getComputedStyle(document.documentElement);
  const read = (name, fallback) => (styles.getPropertyValue(name) || '').trim() || fallback;
  return {
    bg: read('--bg-primary', '#fbf1c7'),
    panel: read('--bg-secondary', '#ebdbb2'),
    text: read('--text-primary', '#282828'),
    muted: read('--text-secondary', '#928374'),
    border: read('--border-subtle', '#d5c4a1'),
    accent: read('--note-accent', read('--text-primary', '#282828')),
  };
}

function paletteSignature(palette) {
  return Object.values(palette).join('|');
}

let lastSignature = '';
let mermaidIdSeq = 0;

async function getMermaid(palette) {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid')
      .then(({ default: mermaid }) => mermaid)
      .catch((err) => {
        mermaidPromise = null;
        throw err;
      });
  }
  const mermaid = await mermaidPromise;

  const signature = paletteSignature(palette);
  if (signature !== lastSignature) {
    lastSignature = signature;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'base',
      fontFamily: 'inherit',
      themeVariables: {
        background: palette.bg,
        primaryColor: palette.panel,
        primaryTextColor: palette.text,
        primaryBorderColor: palette.border,
        secondaryColor: palette.panel,
        tertiaryColor: palette.bg,
        lineColor: palette.muted,
        textColor: palette.text,
        mainBkg: palette.panel,
        nodeBorder: palette.border,
        clusterBkg: palette.bg,
        clusterBorder: palette.border,
        edgeLabelBackground: palette.bg,
      },
    });
  }
  return mermaid;
}

/** KaTeX with `throwOnError: false` so a typo shows as red text, not a crash. */
function renderKatex(latex, displayMode) {
  const holder = document.createElement(displayMode ? 'div' : 'span');
  const write = (katex) => {
    try {
      katex.render(latex, holder, { displayMode, throwOnError: false, output: 'html' });
    } catch {
      holder.textContent = displayMode ? `$$${latex}$$` : `$${latex}$`;
      holder.classList.add('math-error');
    }
  };
  const ready = getKatexSync();
  if (ready) {
    write(ready);
    return holder;
  }
  holder.textContent = displayMode ? `$$${latex}$$` : `$${latex}$`;
  holder.classList.add('math-pending');
  loadKatex()
    .then((katex) => {
      if (!holder.isConnected) return;
      holder.classList.remove('math-pending');
      holder.textContent = '';
      write(katex);
    })
    .catch(() => {
      // Keep the raw LaTeX fallback visible if the chunk fails to load.
    });
  return holder;
}

export const InlineMath = Node.create({
  name: 'inlineMath',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return { latex: { default: '' } };
  },

  parseHTML() {
    return [{ tag: 'span[data-type="inline-math"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, {
      'data-type': 'inline-math',
      'data-latex': node.attrs.latex,
    })];
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('span');
      dom.dataset.type = 'inline-math';
      dom.dataset.latex = node.attrs.latex;
      dom.appendChild(renderKatex(node.attrs.latex, false));

      return {
        dom,
        update(updated) {
          if (updated.type.name !== 'inlineMath') return false;
          dom.dataset.latex = updated.attrs.latex;
          dom.replaceChildren(renderKatex(updated.attrs.latex, false));
          return true;
        },
      };
    };
  },

  addStorage() {
    return {
      markdown: {
        serialize(state, node) {
          state.text(`$${node.attrs.latex}$`, false);
        },
      },
    };
  },
});

export const MathBlock = Node.create({
  name: 'mathBlock',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return { latex: { default: '' } };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="math-block"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, {
      'data-type': 'math-block',
      'data-latex': node.attrs.latex,
    })];
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('div');
      dom.dataset.type = 'math-block';
      dom.className = 'math-block';
      dom.appendChild(renderKatex(node.attrs.latex, true));

      return {
        dom,
        update(updated) {
          if (updated.type.name !== 'mathBlock') return false;
          dom.dataset.latex = updated.attrs.latex;
          dom.replaceChildren(renderKatex(updated.attrs.latex, true));
          return true;
        },
      };
    };
  },

  addStorage() {
    return {
      markdown: {
        serialize(state, node) {
          state.write('$$');
          state.ensureNewLine();
          state.text(node.attrs.latex, false);
          state.ensureNewLine();
          state.write('$$');
          state.closeBlock(node);
        },
      },
    };
  },
});

export const MermaidBlock = Node.create({
  name: 'mermaidBlock',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return { code: { default: '' } };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="mermaid-block"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, {
      'data-type': 'mermaid-block',
      'data-code': node.attrs.code,
    })];
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('div');
      dom.dataset.type = 'mermaid-block';
      dom.className = 'mermaid-block';

      // Пока модуль грузится, показываем исходник: пустой блок выглядит как
      // сломанная заметка.
      const source = document.createElement('pre');
      source.className = 'mermaid-source';
      source.textContent = node.attrs.code;
      dom.appendChild(source);

      let token = 0;
      const draw = async (code) => {
        const myToken = ++token;
        source.textContent = code;
        source.classList.remove('math-error');
        source.title = '';
        try {
          const mermaid = await getMermaid(readPalette());
          // Mermaid находит свои элементы по id в документе; без уникального id он отдаёт
          // устаревший SVG от предыдущей перерисовки.
          mermaidIdSeq += 1;
          const { svg } = await mermaid.render(`monos-mermaid-${mermaidIdSeq}`, code);
          if (myToken !== token) return;
          const host = document.createElement('div');
          host.innerHTML = svg;
          dom.replaceChildren(host);
        } catch (error) {
          if (myToken !== token) return;
          dom.replaceChildren(source);
          source.classList.add('math-error');
          source.title = String(error?.message || error);
        }
      };

      void draw(node.attrs.code);

      return {
        dom,
        update(updated) {
          if (updated.type.name !== 'mermaidBlock') return false;
          dom.dataset.code = updated.attrs.code;
          void draw(updated.attrs.code);
          return true;
        },
        destroy() {
          // Ничего чистить не нужно: узел удаляется вместе с DOM.
          token += 1;
        },
      };
    };
  },

  addStorage() {
    return {
      markdown: {
        serialize(state, node) {
          state.write('```mermaid');
          state.ensureNewLine();
          state.text(node.attrs.code, false);
          state.ensureNewLine();
          state.write('```');
          state.closeBlock(node);
        },
      },
    };
  },
});
/**
 * Встраивание другой заметки: `![[Заметка]]`.
 *
 * Obsidian и Logseq показывают на месте содержимое связанной заметки. Здесь то
 * же, но с двумя предосторожностями, без которых такое ломает редактор:
 *
 * - цикл (A встраивает B, B встраивает A) обрывается на имени, которое уже
 *   разворачивается выше по стеку, и показывается плашкой, а не пустым блоком;
 * - содержимое только читается: правка внутри вставки расходилась бы с
 *   оригиналом, а при сохранении ещё и размножилась бы по двум файлам.
 */

const MAX_EMBED_DEPTH = 8;
const MAX_EMBED_EXPANSIONS = 32;
/** Сырой текст заметок, а не готовый HTML: один embed под разными предками имеет разный стек цикла. */
const embedCache = new Map();
const embedPending = new Map();
let embedCacheGeneration = 0;

export function clearEmbedCache() {
  embedCacheGeneration += 1;
  embedCache.clear();
  embedPending.clear();
}

if (typeof window !== 'undefined') {
  const clear = () => clearEmbedCache();
  window.addEventListener(NOTE_CONTENT_CHANGED_EVENT, clear);
  window.addEventListener(NOTES_PULLED_EVENT, clear);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;',
  }[char]));
}

function stripEmbedFrontmatter(text) {
  return String(text || '').replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
}

function safeEmbedHref(value) {
  const href = String(value || '').trim();
  if (!href || /[\u0000-\u001f\u007f\\]/.test(href)) return '';
  if (/^(https?:|mailto:|tel:|#|\/(?!\/)|\.{1,2}\/)/i.test(href)) return href;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return '';
  return href;
}

function safeEmbedImageSrc(notePath, value) {
  const raw = String(value || '').trim();
  if (!raw || /[\u0000-\u001f\u007f\\]/.test(raw)) return '';
  if (/^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(raw)) return raw;
  try {
    const resolved = displayImageSrc(notePath, raw);
    if (/^(https?:\/\/|\/api\/(?:cloud\/)?attachments\/(?:raw|thumb)\?)/i.test(resolved)) return resolved;
  } catch {
    // Невалидный percent-encoding не должен ронять весь embed.
  }
  return '';
}

function parseEmbedMarkdown(markdown, notePath, renderEmbed) {
  const body = stripEmbedFrontmatter(markdown);
  if (!body) return '';
  const parser = new Marked({
    gfm: true,
    renderer: {
      html({ text }) { return escapeHtml(text); },
      link({ href, title, tokens }) {
        const label = this.parser.parseInline(tokens);
        const safe = safeEmbedHref(href);
        if (!safe) return label;
        return `<a href="${escapeHtml(safe)}"${title ? ` title="${escapeHtml(title)}"` : ''} target="_blank" rel="noreferrer">${label}</a>`;
      },
      image({ href, title, text, tokens }) {
        const src = safeEmbedImageSrc(notePath, href);
        const alt = tokens ? this.parser.parseInline(tokens, this.parser.textRenderer) : String(text || '');
        if (!src) return escapeHtml(alt);
        return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}"${title ? ` title="${escapeHtml(title)}"` : ''} loading="lazy">`;
      },
      heading({ depth, tokens }) {
        const level = Math.min(depth + 2, 6);
        return `<h${level}>${this.parser.parseInline(tokens)}</h${level}>`;
      },
      code({ text, lang }) {
        const language = String(lang || '').match(/^[A-Za-z0-9_-]+$/)?.[0];
        return `<pre class="embed-code"><code${language ? ` class="language-${language}"` : ''}>${escapeHtml(text)}</code></pre>`;
      },
    },
    extensions: [{
      name: 'noteEmbed',
      level: 'block',
      start(src) {
        const match = /(?:^|\n)!\[\[/.exec(src);
        return match ? match.index + (match[0].startsWith('\n') ? 1 : 0) : -1;
      },
      tokenizer(src) {
        const match = /^!\[\[([^\]\n]+)\]\][ \t]*(?:\n|$)/.exec(src);
        if (match) return { type: 'noteEmbed', raw: match[0], name: match[1].trim() };
      },
      renderer(token) { return renderEmbed(token); },
    }],
  });
  return parser.parse(body).trim();
}

/** Синхронный рендер без сети: вложенные `![[…]]` остаются видимой ссылкой. */
export function embedHtml(markdown, notePath = '') {
  return parseEmbedMarkdown(markdown, notePath, (token) => (
    `<div class="note-embed-inline">${escapeHtml(`![[${token.name}]]`)}</div>`
  ));
}

async function loadEmbedNote(name) {
  const key = String(name || '').trim().toLowerCase();
  if (!key) return { ok: false, reason: 'empty' };
  if (embedCache.has(key)) return embedCache.get(key);
  if (embedPending.has(key)) return embedPending.get(key);

  const generation = embedCacheGeneration;
  const pending = (async () => {
    try {
      const { loadFileContent, resolveWikiLink } = await import('./editor-api.js');
      const resolved = await resolveWikiLink(name);
      // У неоднозначного ответа нет path: сначала различаем его и отсутствие заметки.
      if (resolved?.ambiguous) {
        return { ok: false, reason: 'ambiguous', matches: resolved.matches || [] };
      }
      if (!resolved?.path) return { ok: false, reason: 'missing' };
      const file = await loadFileContent(resolved.id ? { id: resolved.id, path: resolved.path } : resolved.path);
      return { ok: true, path: resolved.path, content: String(file?.content || '') };
    } catch {
      return { ok: false, reason: 'error' };
    }
  })();
  embedPending.set(key, pending);
  try {
    const value = await pending;
    if (generation === embedCacheGeneration && (value.ok || ['missing', 'ambiguous', 'empty'].includes(value.reason))) {
      embedCache.set(key, value);
    }
    return value;
  } finally {
    if (embedPending.get(key) === pending) embedPending.delete(key);
  }
}

// The embed error words come from the interface language (RichEditor sets them via setEmbedText);
// the defaults below are the Russian texts notes were first read in, so any other caller keeps them.
const EMBED_TEXT_DEFAULTS = {
  missing: 'Заметка не найдена',
  cycle: 'Циклическая ссылка — содержимое не разворачивается',
  depth: 'Слишком глубокая вложенность заметок',
  limit: 'Слишком много вложенных заметок',
  empty: 'Пустая ссылка',
  error: 'Не удалось развернуть заметку',
  fallback: 'Не удалось развернуть',
  emptyNote: 'Заметка пуста',
  ambiguous: (count) => {
    const word = count % 10 === 1 && count % 100 !== 11
      ? 'заметка'
      : count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 10 || count % 100 >= 20)
        ? 'заметки'
        : 'заметок';
    return `Под этим именем ${count} ${word} — вставка не знает какую`;
  },
};
let embedText = EMBED_TEXT_DEFAULTS;

export function setEmbedText(texts) {
  embedText = { ...EMBED_TEXT_DEFAULTS, ...(texts || {}) };
  // Already-open embeds redraw on NOTE_CONTENT_CHANGED_EVENT, and a language switch is exactly the
  // moment their error words change language: dispatch it so open embeds do not stay in the old
  // language until the next content change. The event's other listener here only clears the embed
  // cache, which a language switch may safely do.
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(NOTE_CONTENT_CHANGED_EVENT));
  }
}

function embedErrorMessage(reason, matches = []) {
  if (reason === 'ambiguous') return embedText.ambiguous(matches.length);
  return embedText[reason] || embedText.fallback;
}

function embedResultHtml(result) {
  if (!result.ok) {
    return `<div class="note-embed-error embed-${escapeHtml(result.reason)}">${escapeHtml(embedErrorMessage(result.reason, result.matches))}</div>`;
  }
  return `<div class="note-embed-nested" data-note-path="${escapeHtml(result.path)}">${result.html || `<p>${escapeHtml(embedText.emptyNote)}</p>`}</div>`;
}

async function renderEmbedMarkdown(markdown, notePath, context) {
  const embeds = [];
  const html = parseEmbedMarkdown(markdown, notePath, (token) => {
    const index = embeds.length;
    embeds.push(token.name);
    return `<div data-monos-embed-index="${index}"></div>`;
  });
  let rendered = html;
  for (let index = 0; index < embeds.length; index += 1) {
    const result = await resolveEmbed(embeds[index], context);
    const marker = `<div data-monos-embed-index="${index}"></div>`;
    rendered = rendered.replace(marker, () => embedResultHtml(result));
  }
  return rendered;
}

export async function resolveEmbed(name, context = {
  names: [],
  paths: [],
  depth: 0,
  budget: { remaining: MAX_EMBED_EXPANSIONS },
  loadNote: loadEmbedNote,
}) {
  const key = String(name || '').trim().toLowerCase();
  if (!key) return { ok: false, reason: 'empty' };
  if (context.names.includes(key)) return { ok: false, reason: 'cycle' };
  if (context.depth >= MAX_EMBED_DEPTH) return { ok: false, reason: 'depth' };
  if (context.budget.remaining <= 0) return { ok: false, reason: 'limit' };

  const note = await context.loadNote(name);
  if (!note.ok) return note;
  const pathKey = String(note.path || '').toLowerCase();
  if (pathKey && context.paths.includes(pathKey)) return { ok: false, reason: 'cycle' };

  context.budget.remaining -= 1;
  const html = await renderEmbedMarkdown(note.content, note.path, {
    names: [...context.names, key],
    paths: pathKey ? [...context.paths, pathKey] : context.paths,
    depth: context.depth + 1,
    budget: context.budget,
    loadNote: context.loadNote,
  });
  return { ok: true, path: note.path, html };
}

export const NoteEmbed = Node.create({
  name: 'noteEmbed',
  group: 'block',
  atom: true,
  selectable: true,

  addAttributes() {
    return { name: { default: '' } };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="note-embed"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, {
      'data-type': 'note-embed',
      'data-note-name': node.attrs.name,
    })];
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('div');
      dom.dataset.type = 'note-embed';
      dom.className = 'note-embed';

      const head = document.createElement('div');
      head.className = 'note-embed-head';
      head.textContent = node.attrs.name;

      const body = document.createElement('div');
      body.className = 'note-embed-body';
      body.textContent = '…';

      dom.append(head, body);

      let token = 0;
      const draw = async (name) => {
        const myToken = ++token;
        let result;
        try {
          result = await resolveEmbed(name);
        } catch {
          result = { ok: false, reason: 'error' };
        }
        if (myToken !== token) return;
        body.classList.remove(
          'embed-missing', 'embed-cycle', 'embed-ambiguous', 'embed-empty',
          'embed-depth', 'embed-limit', 'embed-error',
        );
        if (!result.ok) {
          delete dom.dataset.notePath;
          body.classList.add(`embed-${result.reason}`);
          body.textContent = embedErrorMessage(result.reason, result.matches);
          return;
        }
        dom.dataset.notePath = result.path;
        body.innerHTML = result.html || `<p>${escapeHtml(embedText.emptyNote)}</p>`;
      };

      let currentName = node.attrs.name;
      const redraw = () => { void draw(currentName); };
      window.addEventListener(NOTE_CONTENT_CHANGED_EVENT, redraw);
      window.addEventListener(NOTES_PULLED_EVENT, redraw);
      void draw(currentName);

      return {
        dom,
        update(updated) {
          if (updated.type.name !== 'noteEmbed') return false;
          currentName = updated.attrs.name;
          dom.dataset.noteName = currentName;
          head.textContent = currentName;
          void draw(currentName);
          return true;
        },
        destroy() {
          token += 1;
          window.removeEventListener(NOTE_CONTENT_CHANGED_EVENT, redraw);
          window.removeEventListener(NOTES_PULLED_EVENT, redraw);
        },
      };
    };
  },

  addStorage() {
    return {
      markdown: {
        serialize(state, node) {
          state.write(`![[${node.attrs.name}]]`);
          state.closeBlock(node);
        },
      },
    };
  },
});

// Obsidian callouts: a quote whose first line is `[!type] Title` is drawn as a callout. The document keeps
// the quote as it was, so this is a decoration (a class and a data attribute), not a new node.
export const Callouts = Extension.create({
  name: 'callouts',

  addProseMirrorPlugins() {
    return [new Plugin({
      key: new PluginKey('callouts'),
      props: {
        decorations(state) {
          const decorations = [];
          state.doc.descendants((node, pos) => {
            if (node.type.name !== 'blockquote') return true;
            const first = node.firstChild;
            const marker = first?.type.name === 'paragraph' ? calloutMarker(first.textContent) : null;
            if (marker) {
              decorations.push(Decoration.node(pos, pos + node.nodeSize, {
                class: `callout callout-${calloutTone(marker.type)}`,
                'data-callout': marker.type,
              }));
              // As Obsidian shows it: the `[!type]` marker is hidden unless the caret is on that line, and the
              // title is a line of its own, in bold. Only the look changes; the text and the file stay as written.
              const lineStart = pos + 2;
              let lineEnd = lineStart + first.content.size;
              first.forEach((child, offset) => {
                if (child.type.name === 'softBreak' && lineEnd === lineStart + first.content.size) lineEnd = lineStart + offset;
              });
              const head = state.selection.$head.pos;
              const editingTitle = head >= lineStart && head <= lineEnd;
              const markerMatch = /^\s*\[![^\]]+\][+-]?\s*/.exec(first.textBetween(0, lineEnd - lineStart, ''));
              const markerEnd = lineStart + (markerMatch ? markerMatch[0].length : 0);
              if (markerMatch && !editingTitle) {
                decorations.push(Decoration.inline(lineStart, markerEnd, { class: 'callout-marker' }));
              }
              if (lineEnd > markerEnd) decorations.push(Decoration.inline(markerEnd, lineEnd, { class: 'callout-title' }));
            }
            return true;
          });
          return decorations.length ? DecorationSet.create(state.doc, decorations) : null;
        },
      },
    })];
  },
});

// A PDF from the note's attachments, shown as a frame of its pages with a way to open it whole. In the app
// that way is the system's own viewer: a page-in-a-window is what the app does not do. In a browser there is
// no shell, so the same words are a link to the document itself. The node writes `![[name.pdf]]` back, so the
// note reads the same anywhere as the embed it came from.
export const PdfEmbed = Node.create({
  name: 'pdfEmbed',
  group: 'block',
  atom: true,
  selectable: true,

  addOptions() {
    // `resolveSrc` turns the note-relative path into an address the window can load; `resolvePath` and `open`
    // hand that path to the shell, which opens it with the system's viewer.
    return { resolveSrc: (src) => src, resolvePath: null, open: null, shell: false };
  },

  addAttributes() {
    return {
      name: { default: '' },
      src: { default: '' },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="pdf-embed"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, {
      'data-type': 'pdf-embed',
      'data-name': node.attrs.name,
      'data-src': node.attrs.src,
    })];
  },

  addNodeView() {
    const options = this.options;
    return ({ node }) => {
      const dom = document.createElement('div');
      dom.dataset.type = 'pdf-embed';
      dom.className = 'pdf-embed';

      const head = document.createElement('div');
      head.className = 'pdf-embed-head';
      const title = document.createElement('span');
      const open = document.createElement('a');
      open.target = '_blank';
      open.rel = 'noopener noreferrer';
      open.className = 'min-h-11 inline-flex items-center px-2';
      open.textContent = get(localizedText).richEditor.pdfOpen;
      head.append(title, open);

      const isTouchOrPhone = typeof window !== 'undefined'
        && (Boolean(window.matchMedia?.('(max-width: 639px), (pointer: coarse)')?.matches)
          || /Android/i.test(navigator?.userAgent || ''));

      let frame = null;
      let thumb = null;
      if (isTouchOrPhone) {
        thumb = document.createElement('img');
        thumb.alt = '';
        thumb.loading = 'lazy';
        thumb.className = 'w-full max-h-80 object-contain rounded-ui bg-[var(--bg-secondary)]';
        thumb.style.display = 'none';
        thumb.onload = () => { thumb.style.display = 'block'; };
        thumb.onerror = () => { thumb.style.display = 'none'; };
        dom.append(head, thumb);
      } else {
        frame = document.createElement('iframe');
        frame.className = 'pdf-embed-frame';
        dom.append(head, frame);
      }

      let lastUrl = '';
      const paint = (attrs) => {
        const url = options.resolveSrc(attrs.src);
        title.textContent = attrs.name;
        open.href = url;
        if (url !== lastUrl) {
          lastUrl = url;
          if (frame) {
            frame.title = attrs.name;
            frame.src = url;
          } else if (thumb) {
            thumb.style.display = 'none';
            const cleanPath = String(attrs.src || '').replace(/^notes\/?/, '');
            if (cleanPath && !/^https?:/i.test(cleanPath)) {
              thumb.src = `/api/cloud/attachments/thumb?path=${encodeURIComponent(cleanPath)}&w=1000`;
            }
          }
        }
      };
      paint(node.attrs);

      return {
        dom,
        update(updated) {
          if (updated.type.name !== 'pdfEmbed') return false;
          paint(updated.attrs);
          return true;
        },
      };
    };
  },

  addStorage() {
    return {
      markdown: {
        serialize(state, node) {
          const target = String(node.attrs.src || '').replace(/^(?:\.\.\/)*_attachments\//i, '') || node.attrs.name;
          state.write(`![[${target}]]`);
          state.closeBlock(node);
        },
      },
    };
  },
});

// A file the note holds and the app does not draw: a film, a recording, an archive, a presentation. It is a
// card with the file's name and kind, and a click opens or downloads it — the
// app does not build a player or a viewer for every format a person might attach.
//
// The note keeps `![[name.ext]]`, the form Obsidian writes, so the file still reads as itself in another
// editor; the card is a node view, not a change to the text.
export const FileAttachment = Node.create({
  name: 'fileAttachment',
  group: 'block',
  atom: true,
  selectable: true,

  addOptions() {
    // A browser-loadable URL for the note-relative path: the link of the card and the source of inline audio.
    return { resolveSrc: (src) => src };
  },

  addAttributes() {
    return {
      name: { default: '' },
      src: { default: '' },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="file-attachment"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, {
      'data-type': 'file-attachment',
      'data-name': node.attrs.name,
      'data-src': node.attrs.src,
    })];
  },

  addNodeView() {
    const options = this.options;
    return ({ node }) => {
      const words = () => get(localizedText).richEditor;
      const dom = document.createElement('div');
      dom.dataset.type = 'file-attachment';
      dom.className = 'file-attachment';
      // The card is a click target, so it says so to a keyboard and to a screen reader: Enter opens the file,
      // the same as a click, and the name is its label.
      dom.tabIndex = 0;
      dom.setAttribute('role', 'button');

      const badge = document.createElement('span');
      badge.className = 'file-attachment-badge';
      const text = document.createElement('span');
      text.className = 'file-attachment-text';
      const name = document.createElement('span');
      name.className = 'file-attachment-name';
      const hint = document.createElement('span');
      hint.className = 'file-attachment-hint';
      const open = document.createElement('a');
      open.target = '_blank';
      open.rel = 'noopener noreferrer';
      open.className = 'file-attachment-open';
      text.append(name, hint);
      dom.append(badge, text, open);

      let audioEl = null;
      let lastAudioUrl = '';
      let current = node.attrs;
      const paint = (attrs) => {
        current = attrs;
        const encrypted = isE2eeAttachmentPath(attrs.name);
        const shownName = plainAttachmentName(attrs.name);
        const kind = attachmentKindFromName(shownName);
        const extension = attachmentExtension(shownName);
        badge.textContent = extension || (kind === 'audio' ? 'AUDIO' : 'FILE');
        name.textContent = shownName;
        hint.textContent = words().fileHint;
        open.textContent = words().fileOpen;
        dom.setAttribute('aria-label', `${shownName}. ${words().fileHint}`);
        badge.title = shownName;
        const resolvedUrl = typeof options.resolveSrc === 'function' ? options.resolveSrc(attrs.src) : '';
        if (resolvedUrl) {
          open.href = resolvedUrl;
          if (encrypted && kind !== 'pdf') open.download = shownName;
        } else open.removeAttribute('href');
        if (kind === 'audio' && resolvedUrl) {
          if (!audioEl) {
            audioEl = document.createElement('audio');
            audioEl.controls = true;
            audioEl.preload = 'metadata';
            audioEl.className = 'mt-2 w-full max-w-md';
            audioEl.addEventListener('click', (e) => e.stopPropagation());
            text.append(audioEl);
          }
          if (resolvedUrl !== lastAudioUrl) {
            lastAudioUrl = resolvedUrl;
            audioEl.src = resolvedUrl;
          }
        } else if (audioEl) {
          audioEl.remove();
          audioEl = null;
          lastAudioUrl = '';
        }
      };
      paint(node.attrs);
      dom.addEventListener('monos:repaint', () => paint(current));

      const activate = (event) => {
        if (audioEl?.contains(event.target)) return;
        if (!open.href) return;
        event.stopPropagation();
        if (event.target !== open) open.click();
      };
      dom.addEventListener('click', activate);
      dom.addEventListener('keydown', (event) => {
        if (audioEl?.contains(event.target)) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        activate(event);
      });

      return {
        dom,
        stopEvent(event) {
          return Boolean(audioEl && audioEl.contains(event.target));
        },
        update(updated) {
          if (updated.type.name !== 'fileAttachment') return false;
          paint(updated.attrs);
          return true;
        },
      };
    };
  },

  addStorage() {
    return {
      markdown: {
        serialize(state, node) {
          const target = String(node.attrs.src || '').replace(/^(?:\.\.\/)*_attachments\//i, '') || node.attrs.name;
          state.write(`![[${target}]]`);
          state.closeBlock(node);
        },
      },
    };
  },
});

export const wikiLinksKey = new PluginKey('wikiLinks');
const RESOLVE_DELAY = 250;

/**
 * Wiki links drawn as links. The text stays `[[Target]]` in the document and in the file; this is a
 * decoration over it, so editing the link is ordinary typing. Each target is looked up once per note:
 * a link to a note that does not exist is drawn apart, and one that names several notes says so.
 *
 * `onActivate({ target, status })` runs on ⌘/Ctrl+click and on ⌘/Ctrl+Enter inside a link.
 */
export const WikiLinks = Extension.create({
  name: 'wikiLinks',

  addOptions() {
    return {
      resolve: async (target) => {
        const { resolveWikiLink } = await import('./editor-api.js');
        return resolveWikiLink(target);
      },
      onActivate: null,
    };
  },

  addStorage() {
    return { statuses: new Map() };
  },

  addCommands() {
    return {
      // Forget what the links led to: another note opened, or a note was created for a link.
      refreshWikiLinks: () => ({ tr, dispatch }) => {
        this.storage.statuses.clear();
        if (dispatch) tr.setMeta(wikiLinksKey, 'refresh');
        return true;
      },
    };
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    const { statuses } = this.storage;
    const options = this.options;
    const statusOf = (target) => statuses.get(wikiLinkKey(target)) || { kind: 'pending' };
    const activate = (view, pos) => {
      const link = wikiLinkAt(wikiLinksKey.getState(view.state).links, pos);
      if (!link || typeof options.onActivate !== 'function') return false;
      options.onActivate({ target: link.target, status: statusOf(link.target) });
      return true;
    };

    // Reading, a link opens on a plain click; while editing that only places the caret.
    const linkPressed = (view, event) => (!view.editable || event.metaKey || event.ctrlKey)
      && event.target?.closest?.('.wiki-link[data-wiki-target]')?.dataset.wikiTarget;

    return [new Plugin({
      key: wikiLinksKey,
      state: {
        init: (_, state) => ({ links: collectWikiLinks(state.doc) }),
        apply(tr, value, _old, newState) {
          if (tr.docChanged) return { links: collectWikiLinks(newState.doc) };
          // A new object makes the decorations draw again with the answers that arrived.
          return tr.getMeta(wikiLinksKey) ? { links: value.links } : value;
        },
      },
      props: {
        decorations(state) {
          const { links } = wikiLinksKey.getState(state);
          if (!links.length) return null;
          const { from: selFrom, to: selTo } = state.selection;
          const decorations = [];
          for (const link of links) {
            decorations.push(Decoration.inline(link.from, link.to, {
              class: `wiki-link wiki-link-${statusOf(link.target).kind}`,
              'data-wiki-target': link.target,
            }));
            // The brackets are Markdown, not content: they hide while the caret is elsewhere and come back as
            // soon as it touches the link in edit mode, so the text can still be edited. In read mode they stay hidden.
            const touched = Boolean(editor?.isEditable) && selTo >= link.from && selFrom <= link.to;
            if (touched || link.to - link.from < 5) continue;
            decorations.push(Decoration.inline(link.from, link.from + 2, { class: 'wiki-link-bracket' }));
            decorations.push(Decoration.inline(link.to - 2, link.to, { class: 'wiki-link-bracket' }));
            // `[[target|shown]]` reads as "shown": the target and the bar hide too, when the text is exactly that.
            if (link.alias) {
              const head = `[[${link.target}|`;
              const end = link.from + head.length;
              if (end < link.to - 2 && state.doc.textBetween(link.from, end, '', '\u0001') === head) {
                decorations.push(Decoration.inline(link.from + 2, end, { class: 'wiki-link-bracket' }));
              }
            }
          }
          return DecorationSet.create(state.doc, decorations);
        },
        // The press is stopped so the caret never lands in the link and shows its brackets. ProseMirror takes a
        // stopped press for handled and never calls handleClick, so the link opens on the browser's own click.
        handleDOMEvents: {
          mousedown(view, event) {
            if (linkPressed(view, event)) event.preventDefault();
            return false;
          },
          click(view, event) {
            const target = linkPressed(view, event);
            if (!target || typeof options.onActivate !== 'function') return false;
            event.preventDefault();
            options.onActivate({ target, status: statusOf(target) });
            return true;
          },
        },
        handleKeyDown(view, event) {
          if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || !view.state.selection.empty) return false;
          return activate(view, view.state.selection.from);
        },
      },
      view(view) {
        let timer = null;
        const lookUp = () => {
          timer = null;
          const wanted = new Map();
          for (const link of wikiLinksKey.getState(view.state).links) {
            const key = wikiLinkKey(link.target);
            if (!statuses.has(key) && !wanted.has(key)) wanted.set(key, link.target);
          }
          if (!wanted.size) return;
          for (const key of wanted.keys()) statuses.set(key, { kind: 'pending' });
          Promise.all([...wanted].map(async ([key, target]) => {
            try {
              statuses.set(key, wikiLinkStatus(await options.resolve(target)));
            } catch {
              // Offline or the server is busy: the link stays plain and is looked up with the next note.
              statuses.set(key, { kind: 'unknown' });
            }
          })).then(() => {
            if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(wikiLinksKey, 'resolved'));
          });
        };
        const schedule = () => {
          if (timer) clearTimeout(timer);
          timer = setTimeout(lookUp, RESOLVE_DELAY);
        };
        schedule();
        return {
          update: (_view, previous) => {
            if (wikiLinksKey.getState(view.state) !== wikiLinksKey.getState(previous)) schedule();
          },
          destroy: () => { if (timer) clearTimeout(timer); },
        };
      },
    })];
  },
});

export const externalLinksKey = new PluginKey('externalLinks');

/** The web address at a position: a Markdown link around it, or a plain address typed in the text. */
export function externalLinkAt(state, pos) {
  const $pos = state.doc.resolve(Math.max(0, Math.min(pos, state.doc.content.size)));
  const linkMark = [...$pos.marks(), ...($pos.nodeAfter?.marks || [])].find((mark) => mark.type.name === 'link');
  if (linkMark?.attrs?.href) return { href: linkMark.attrs.href };
  const bare = externalLinksKey.getState(state)?.urls.find((url) => pos >= url.from && pos <= url.to);
  return bare ? { href: bare.href, from: bare.from, to: bare.to } : null;
}

/**
 * Web addresses open from the editor. A plain `https://…` in the text is drawn as a link (a decoration:
 * the file keeps the address as typed), and it and any Markdown link open in the browser on
 * Ctrl/⌘+click or Ctrl/⌘+Enter. A plain click only places the caret, so the text stays editable.
 */
export const ExternalLinks = Extension.create({
  name: 'externalLinks',

  addOptions() {
    return {
      onOpen: (href) => { window.open(href, '_blank', 'noopener,noreferrer'); },
    };
  },

  addProseMirrorPlugins() {
    const options = this.options;
    const open = (state, pos) => {
      const link = externalLinkAt(state, pos);
      if (!link || !isOpenableUrl(link.href)) return false;
      options.onOpen(link.href);
      return true;
    };
    return [new Plugin({
      key: externalLinksKey,
      state: {
        init: (_, state) => ({ urls: collectBareUrls(state.doc) }),
        apply: (tr, value, _old, newState) => (tr.docChanged ? { urls: collectBareUrls(newState.doc) } : value),
      },
      props: {
        decorations(state) {
          const { urls } = externalLinksKey.getState(state);
          if (!urls.length) return null;
          return DecorationSet.create(state.doc, urls.map((url) => Decoration.inline(url.from, url.to, { class: 'external-link' })));
        },
        handleClick(view, pos, event) {
          if (view.editable && !(event.metaKey || event.ctrlKey)) return false;
          const anchorHref = event.target?.closest?.('a[href]')?.getAttribute?.('href');
          if (anchorHref && isOpenableUrl(anchorHref)) {
            event.preventDefault();
            options.onOpen(anchorHref);
            return true;
          }
          if (!open(view.state, pos)) return false;
          event.preventDefault();
          return true;
        },
        handleKeyDown(view, event) {
          if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || !view.state.selection.empty) return false;
          return open(view.state, view.state.selection.from);
        },
      },
    })];
  },
});
