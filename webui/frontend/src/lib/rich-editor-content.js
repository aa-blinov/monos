// The editor content lifecycle lifted out of RichEditor.svelte: keeping the editor document and the
// Markdown handed to the parent in step without serializing the whole note on every keystroke.
// Serialization is debounced (a full serialize cost ~2ms per character, and long notes lagged typing);
// everything that reads the content outward flushes first. External content is applied only when it
// is neither what was last applied nor our own just-emitted Markdown echoed back by the parent.

import { createNoteMarkdown as createNoteMarkdownDefault } from './note-markdown.js';
import { markdownToEditorContent } from './markdown-editor-content.js';

export const MARKDOWN_FLUSH_DELAY = 250;

/**
 * Whether externally supplied content should replace the editor's: not when it is what was last
 * applied or what we ourselves just emitted (the echo costs a full re-serialize and rebuild per
 * keystroke), and not when the editor already shows exactly that text.
 */
export function shouldApplyExternal({ nextContent, lastAppliedContent, lastEmittedMarkdown, currentMarkdown }) {
  if (nextContent === lastAppliedContent) return false;
  if (nextContent === lastEmittedMarkdown) return false;
  return currentMarkdown !== nextContent;
}

/**
 * @param {object} options
 * @param {(markdown: string) => void} options.emitUpdate hands flushed Markdown to the parent
 * @param {() => string} [options.fallbackContent] content before an editor is bound (the prop value)
 * @param {number} [options.flushDelay] debounce pause before an automatic flush
 * @param {Function} [options.createNoteMarkdown] seam for tests; defaults to the real factory
 */
export function createEditorContentSync({
  emitUpdate,
  fallbackContent = () => '',
  flushDelay = MARKDOWN_FLUSH_DELAY,
  createNoteMarkdown = createNoteMarkdownDefault,
}) {
  let editor = null;
  let noteMarkdown = null;
  let lastAppliedContent = '';
  let lastEmittedMarkdown = null;
  let dirty = false;
  let timer = null;

  function serialize(candidate = editor) {
    if (candidate && candidate === editor && noteMarkdown) return noteMarkdown.serialize();
    return fallbackContent() || '';
  }

  function flush() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!dirty || !editor) return;
    dirty = false;
    const md = serialize(editor);
    lastEmittedMarkdown = md;
    emitUpdate(md);
  }

  return {
    get lastAppliedContent() {
      return lastAppliedContent;
    },
    get lastEmittedMarkdown() {
      return lastEmittedMarkdown;
    },
    get dirty() {
      return dirty;
    },
    /** Binds the mounted editor and remembers where its opening content came from. */
    bind(instance, initialContent = '') {
      editor = instance;
      noteMarkdown = createNoteMarkdown(editor);
      noteMarkdown.remember(initialContent || '');
      lastAppliedContent = initialContent || '';
    },
    serialize,
    /** Marks the document changed; the flush fires once when typing pauses. */
    noteDirty() {
      dirty = true;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        flush();
      }, flushDelay);
    },
    flush,
    markApplied(nextContent) {
      lastAppliedContent = nextContent || '';
    },
    /** Replaces the whole document without a history entry; another note's links are looked up afresh. */
    applyContent(instance, nextContent) {
      if (!instance) return;
      instance.storage.wikiLinks?.statuses.clear();
      instance
        .chain()
        .setMeta('addToHistory', false)
        .setContent(markdownToEditorContent(nextContent), { emitUpdate: false })
        .run();
      noteMarkdown?.remember(nextContent);
    },
  };
}
