import { mergeAttributes, Extension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import { common, createLowlight } from 'lowlight';
import Image from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import { Table, TableRow, TableCell, TableHeader } from '@tiptap/extension-table';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { Callouts, ExternalLinks, FileAttachment, InlineMath, MathBlock, MermaidBlock, NoteEmbed, PdfEmbed, WikiLinks } from './richEditorExtras.js';
import { LocalFileLinks } from './rich-editor-file-links.js';
import { SoftBreak } from './soft-break.js';
import { EditableParagraph } from './blank-line.js';
import { Markdown } from 'tiptap-markdown';
import { search } from 'prosemirror-search';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { MarkdownFidelity, serializeImage } from './markdown-fidelity.js';
import { plainAttachmentName } from './cloud/e2ee.js';
import { BlockDragHandle } from './block-drag.js';
import { ExtendedMarkdown } from './extended-markdown-nodes.js';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';

// 150 блоков в хранилище уже размечены языком (105 bash, 19 python, 8 shell…),
// а редактор их игнорировал. `common` покрывает 11 языков из 12 встречающихся;
// `docker` и `cron` не входят в набор — для них расширение само откатывается на
// highlightAuto, а не падает.
const lowlight = createLowlight(common);
// Ключ — язык, значение — синонимы (не наоборот). Без `env` блок .env ушёл бы
// в автоопределение вместо ini.
lowlight.registerAlias({ ini: 'env' });

function imageCaption(attributes, attachmentPath) {
  const alt = String(attributes.alt || '').trim();
  if (alt) return plainAttachmentName(alt).replace(/\.[^.]+$/, '');

  const rawPath = attachmentPath || attributes.src || '';
  const segment = String(rawPath).split('/').pop() || '';
  let fileName = segment;
  try { fileName = decodeURIComponent(segment).trim(); } catch { fileName = segment.trim(); }
  return plainAttachmentName(fileName).replace(/\.[^.]+$/, '') || 'image';
}

function parseImageAltWidth(rawAlt) {
  const text = String(rawAlt || '');
  const m = /^(.*?)\|(\d{1,4}(?:%|px)?)\s*$/.exec(text);
  if (!m) return { alt: text, width: null };
  return { alt: m[1].trim(), width: m[2] };
}

function normalizeImageWidthCss(width) {
  if (!width) return '';
  const clean = String(width).trim();
  if (/^\d{1,3}%$/.test(clean)) return clean;
  if (/^\d{2,4}px$/.test(clean)) return clean;
  if (/^\d{2,4}$/.test(clean)) return `${clean}px`;
  return '';
}

const AttachmentImage = Image.extend({
  addOptions() {
    return {
      ...this.parent?.(),
      resolveImageSrc: (src) => src,
      resolveImagePath: () => '',
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span.editor-image-frame',
        getAttrs(dom) {
          const img = dom.querySelector?.('img');
          if (!img) return false;
          const rawSrc = dom.getAttribute('data-raw-src') || img.getAttribute('data-raw-src') || img.getAttribute('src') || '';
            const rawAlt = img.getAttribute('alt') || '';
            const parsedAlt = parseImageAltWidth(rawAlt);
            return {
              src: rawSrc,
              alt: parsedAlt.alt,
              title: img.getAttribute('title') || null,
              wiki: dom.getAttribute('data-wiki') === 'true',
              width: dom.getAttribute('data-width') || parsedAlt.width || null,
            };
        },
        contentElement: () => null,
      },
      ...(this.parent?.() || []).map((rule) => (
        typeof rule === 'object' && rule.tag === 'img[src]'
          ? {
              ...rule,
              getAttrs(dom) {
                const base = typeof rule.getAttrs === 'function' ? rule.getAttrs(dom) : {};
                if (base === false) return false;
                const rawSrc = dom.getAttribute('data-raw-src') || dom.getAttribute('src') || '';
                const parsedAlt = parseImageAltWidth(base.alt || dom.getAttribute('alt') || '');
                return {
                  ...base,
                  src: rawSrc,
                  alt: parsedAlt.alt,
                  wiki: dom.getAttribute('data-wiki') === 'true',
                  width: dom.getAttribute('data-width') || parsedAlt.width || null,
                };
              },
            }
          : rule
      )),
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const rawSrc = HTMLAttributes.src || '';
    const src = this.options.resolveImageSrc(rawSrc);
    const attachmentPath = this.options.resolveImagePath(rawSrc);
    const attrs = {
      src,
      loading: 'lazy',
      decoding: 'async',
      'data-raw-src': rawSrc,
      ...(HTMLAttributes.wiki ? { 'data-wiki': 'true' } : {}),
      ...(attachmentPath ? { 'data-attachment-path': attachmentPath } : {}),
    };
    const imageAttrs = mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, attrs);
    const caption = imageCaption(HTMLAttributes, attachmentPath);
    // A dated name the app made up (image-20261016-105833) says nothing; the picture goes without a caption.
    const showsCaption = !/^image-\d{8}-\d{6}(?:[-\s]\d+)?$/.test(caption);
    const widthCss = normalizeImageWidthCss(HTMLAttributes.width);
    return [
      'span',
      {
        class: 'editor-image-frame',
        contenteditable: 'false',
        'data-raw-src': rawSrc,
        ...(HTMLAttributes.wiki ? { 'data-wiki': 'true' } : {}),
        ...(HTMLAttributes.width ? { 'data-width': String(HTMLAttributes.width) } : {}),
        ...(widthCss ? { style: `width: ${widthCss}; max-width: 100%;` } : {}),
      },
      ['img', imageAttrs],
      ...(showsCaption ? [['span', { class: 'editor-image-caption' }, caption]] : []),
    ];
  },

  // `wiki`: the picture was written as `![[name.png]]` and is written back that way.
  addAttributes() {
    return { ...this.parent?.(), wiki: { default: false, rendered: false }, width: { default: null, rendered: false } };
  },

  addStorage() {
    return {
      markdown: {
        serialize: serializeImage,
        parse: {},
      },
    };
  },
});

// Поиск по тексту заметки. Плагин prosemirror-search считает совпадения и подсвечивает их;
// клавиша ⌘F остаётся без ускорителя в меню — в терминале она ищет по выводу.
const FindInNote = Extension.create({
  name: 'findInNote',
  addProseMirrorPlugins() {
    return [search()];
  },
});

export const commentHighlightsKey = new PluginKey('commentHighlights');

function buildCommentDecorations(doc, quotes) {
  const list = Array.isArray(quotes) ? quotes.filter((q) => q?.id && String(q.quote || '').trim()) : [];
  if (list.length === 0) return DecorationSet.empty;
  const decorations = [];
  const remaining = list.map((q) => ({ id: String(q.id), needle: String(q.quote).trim().toLowerCase(), found: false }));
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const chunks = [];
    let flat = '';
    node.forEach((child, offset) => {
      if (child.isText && child.text) {
        chunks.push({ start: flat.length, end: flat.length + child.text.length, pos: pos + 1 + offset });
        flat += child.text;
      }
    });
    if (!flat) return false;
    const flatLower = flat.toLowerCase();
    for (const item of remaining) {
      if (item.found) continue;
      const idx = flatLower.indexOf(item.needle);
      if (idx === -1) continue;
      const matchEnd = idx + item.needle.length;
      for (const chunk of chunks) {
        const s = Math.max(idx, chunk.start);
        const e = Math.min(matchEnd, chunk.end);
        if (s < e) {
          decorations.push(
            Decoration.inline(
              chunk.pos + (s - chunk.start),
              chunk.pos + (e - chunk.start),
              { class: 'monos-comment-highlight', 'data-comment-id': item.id },
            ),
          );
        }
      }
      item.found = true;
    }
    return false;
  });
  return DecorationSet.create(doc, decorations);
}

const CommentHighlights = Extension.create({
  name: 'commentHighlights',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: commentHighlightsKey,
        state: {
          init: () => ({ quotes: [], set: DecorationSet.empty }),
          apply(tr, prev) {
            const incoming = tr.getMeta(commentHighlightsKey);
            if (incoming !== undefined) {
              const quotes = Array.isArray(incoming) ? incoming : [];
              return { quotes, set: buildCommentDecorations(tr.doc, quotes) };
            }
            if (tr.docChanged && prev.quotes.length > 0) {
              return { quotes: prev.quotes, set: buildCommentDecorations(tr.doc, prev.quotes) };
            }
            return prev;
          },
        },
        props: {
          decorations(state) {
            return this.getState(state)?.set || DecorationSet.empty;
          },
        },
      }),
    ];
  },
});

// The note's title is the page's one level-1 heading. A `# Heading` in the text is a heading of the note, so a screen
// reader announces it one level down; the file keeps its `#`.
const BodyHeadingLevel = Extension.create({
  name: 'bodyHeadingLevel',
  addGlobalAttributes() {
    return [{
      types: ['heading'],
      attributes: {
        ariaLevel: {
          default: null,
          parseHTML: () => null,
          renderHTML: (attributes) => (attributes.level === 1 ? { 'aria-level': '2' } : {}),
        },
      },
    }];
  },
});

export function createRichEditorExtensions(placeholder, {
  resolveImageSrc = (src) => src,
  resolveImagePath = () => '',
  onWikiLinkActivate = null,
  // A path in the text, an attachment card: the page resolves it and the shell opens it. Without a
  // handler (a test, a build with no shell) a path is drawn as a path and nothing happens on a click.
  resolveLocalPath = (src) => src,
  onOpenLocalPath = null,
  // Is there a shell to open a file with? In the app there is; in a browser the same words are a link.
  hasShell = false,
  // Optional real-time Yjs collaboration descriptor ({ doc, provider, user }).
  collab = null,
  // Optional read-only task checkbox handler for mobile reading mode.
  onReadOnlyTaskChecked = null,
} = {}) {
  return [
    StarterKit.configure({
      // All six, as Markdown has them: a level the schema does not list is drawn as level 1 (an H5 came out as big as an H1).
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      link: { openOnClick: false },
      // Штатный CodeBlock не умеет подсветку — его заменяет CodeBlockLowlight.
      codeBlock: false,
      // Абзац заменён на EditableParagraph: тот же узел, но пустая строка пишется в markdown как &nbsp;.
      paragraph: false,
      ...(collab ? { undoRedo: false } : {}),
    }),
    ...(collab ? [
      Collaboration.configure({ document: collab.doc, field: 'default' }),
      ...(collab.provider && collab.user
        ? [CollaborationCaret.configure({ provider: collab.provider, user: collab.user })]
        : []),
    ] : []),
    EditableParagraph,
    CodeBlockLowlight.configure({ lowlight }),
    Placeholder.configure({ placeholder }),
    AttachmentImage.configure({
      inline: true,
      resolveImageSrc,
      resolveImagePath,
      HTMLAttributes: {
        class: 'editor-image',
      },
    }),
    Table.configure({ resizable: false }),
    TableRow,
    TableCell,
    TableHeader,
    TaskList,
    TaskItem.configure({
      nested: true,
      ...(onReadOnlyTaskChecked ? { onReadOnlyChecked: onReadOnlyTaskChecked } : {}),
    }),
    InlineMath,
    MathBlock,
    MermaidBlock,
    NoteEmbed,
    PdfEmbed.configure({ resolveSrc: resolveImageSrc, resolvePath: resolveLocalPath, open: onOpenLocalPath, shell: hasShell }),
    FileAttachment.configure({ resolve: resolveLocalPath, resolveSrc: resolveImageSrc, open: onOpenLocalPath, shell: hasShell }),
    LocalFileLinks.configure({ resolve: resolveLocalPath, onOpen: onOpenLocalPath }),
    Callouts,
    WikiLinks.configure({ onActivate: onWikiLinkActivate }),
    ExternalLinks,
    SoftBreak,
    ...ExtendedMarkdown,
    FindInNote,
    BlockDragHandle,
    CommentHighlights,
    BodyHeadingLevel,
    MarkdownFidelity,
    Markdown.configure({ html: false, tightLists: true, bulletListMarker: '-', linkify: true, breaks: false, transformPastedText: true }),
  ];
}
