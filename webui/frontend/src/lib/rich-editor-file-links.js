// Local paths in the text of a note, drawn as something to click.
//
// The text is never rewritten: this is a decoration over what was typed, like the wiki links and the web
// addresses next to it. `/Users/me/report.pdf` typed in a sentence, a path in inline code (which may hold
// spaces) and a Markdown link to a file of the notes all become the same kind of thing, and Ctrl/⌘+click
// (or Ctrl/⌘+Enter) hands the path to the system: a file opens with its own application, a folder opens in
// the file manager. A plain click only places the caret, so the path stays editable — the same rule the
// wiki links and the web addresses follow.
//
// Whether the path names anything is not decided here. The shell answers (electron/open-target.cjs), and the
// page says "not found" — a path that does not resolve is still a path the person wrote.

import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { Extension } from '@tiptap/core';

const CANDIDATE = /(^|[\s([{«„"'`])((?:file:\/\/[^\s<>"|?*\u0000-\u001f`]+|[A-Za-z]:[\\/][^\s<>"|?*\u0000-\u001f`]*|~\/[^\s<>"|?*\u0000-\u001f`]*|\/[^\s<>"|?*\u0000-\u001f`]*))/gu;
const TRAILING = /[.,;:!?»”"'’)\]}>]+$/u;

export function looksLikeLocalPath(value, { allowSpaces = false } = {}) {
  const text = String(value ?? '').trim();
  if (!text || text.length < 2) return false;
  if (allowSpaces && /\s/.test(text) && !/^(file:\/\/|~\/|[A-Za-z]:[\\/]|\/)/i.test(text)) return false;
  if (/^file:\/\//i.test(text)) return true;
  if (/^[A-Za-z]:[\\/]/.test(text)) return true;
  if (text.startsWith('~/')) return text.length > 2;
  if (text.startsWith('//')) return false;
  return text.startsWith('/') && text.length > 1 && (allowSpaces || !/\s/.test(text));
}

export function findLocalPaths(text) {
  const source = String(text ?? '');
  if (!source) return [];
  const found = [];
  CANDIDATE.lastIndex = 0;
  let match;
  while ((match = CANDIDATE.exec(source)) !== null) {
    const prefixLength = match[1].length;
    let raw = match[2];
    if (raw.startsWith('//')) continue;
    const trimmed = raw.replace(TRAILING, '');
    if (!trimmed || !looksLikeLocalPath(trimmed)) continue;
    raw = trimmed;
    const from = match.index + prefixLength;
    found.push({ from, to: from + raw.length, path: raw, href: raw });
    CANDIDATE.lastIndex = from + raw.length;
  }
  return found;
}

export function localPathFromHref(href) {
  const value = String(href ?? '').trim();
  if (!value) return null;
  if (/^(https?:|mailto:|data:|blob:|javascript:|#)/i.test(value)) return null;
  try {
    return decodeURI(value);
  } catch {
    return value;
  }
}

export const localFileLinksKey = new PluginKey('localFileLinks');

/**
 * Every path in the document, as `{ from, to, path }`, in document order.
 *
 * A link and an inline-code span are taken whole; anywhere else a path is found by its shape, since a
 * sentence may hold one between words.
 */
export function collectLocalFileLinks(doc) {
  const found = [];
  if (!doc) return found;
  doc.descendants((node, pos, parent) => {
    // A block of code is code: its text is not a path to open, even when it looks like one.
    if (parent?.type?.spec?.code) return false;
    if (!node.isText || !node.text) return true;
    const link = node.marks.find((mark) => mark.type.name === 'link');
    if (link) {
      const target = localPathFromHref(link.attrs?.href);
      if (target) found.push({ from: pos, to: pos + node.text.length, path: target, kind: 'link' });
      return true;
    }
    if (node.marks.some((mark) => mark.type.name === 'code')) {
      const text = node.text;
      if (looksLikeLocalPath(text, { allowSpaces: true })) {
        found.push({ from: pos, to: pos + text.length, path: text.trim(), kind: 'code' });
      }
      return true;
    }
    for (const hit of findLocalPaths(node.text)) {
      found.push({ from: pos + hit.from, to: pos + hit.to, path: hit.path, kind: 'text' });
    }
    return true;
  });
  return found;
}

/** The path at a document position, or null. */
export function localFileLinkAt(links, pos) {
  return (links || []).find((link) => pos >= link.from && pos <= link.to) || null;
}

/**
 * `onOpen(path)` runs on Ctrl/⌘+click and on Ctrl/⌘+Enter inside a path; the page resolves the path
 * (`_attachments/x.mp4` → `notes/Folder/_attachments/x.mp4`) and hands it to the system.
 */
export const LocalFileLinks = Extension.create({
  name: 'localFileLinks',

  addOptions() {
    // `resolve` turns a note-relative path (`_attachments/Trip.mp4`) into an app path; `open` hands that to
    // the shell. An absolute path the person typed stays exactly as it is.
    return { resolve: (path) => path, onOpen: null };
  },

  addStorage() {
    return { links: [] };
  },

  addProseMirrorPlugins() {
    const options = this.options;
    const storage = this.storage;
    const open = (state, pos) => {
      const link = localFileLinkAt(storage.links, pos) || collectLocalFileLinks(state.doc).find((item) => pos >= item.from && pos <= item.to);
      if (!link || !options.onOpen) return false;
      options.onOpen(options.resolve(link.path), { kind: link.kind });
      return true;
    };
    return [new Plugin({
      key: localFileLinksKey,
      state: {
        init: (_, state) => {
          storage.links = collectLocalFileLinks(state.doc);
          return { links: storage.links };
        },
        apply: (tr, value) => {
          if (!tr.docChanged) return value;
          storage.links = collectLocalFileLinks(tr.doc);
          return { links: storage.links };
        },
      },
      props: {
        decorations(state) {
          const { links } = localFileLinksKey.getState(state);
          if (!links.length) return null;
          return DecorationSet.create(state.doc, links.map((link) => Decoration.inline(link.from, link.to, {
            class: 'local-file-link',
            'data-file-path': link.path,
          })));
        },
        handleClick(view, pos, event) {
          if (view.editable && !(event.metaKey || event.ctrlKey)) return false;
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
