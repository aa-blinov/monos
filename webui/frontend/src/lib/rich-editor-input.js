// Text-entry paths of the rich editor that are not keystrokes: a whole-line burst from dictation, an
// IME commit or a tool (parsed like a paste), and the URL prompt's answer (a link or an image).
// Lifted out of RichEditor.svelte so the rules can be tested with a fake editor; the component keeps
// only the prompt's open state and the handleTextInput registration.

import { markdownToEditorContent } from './markdown-editor-content.js';

const BLOCK_MARKER = /(^|\n)[ \t]{0,3}(#{1,6}[ \t]|[-*+][ \t]|>[ \t]|```|~~~)/;
const ORDERED_MARKER = /(^|\n)[ \t]{0,3}\d{1,9}[.)][ \t]/;
const INLINE_MARKER = /\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|\[[^\]\n]+\]\([^)\n]+\)/;

/**
 * @param {string} text the text a single input event is about to insert
 * @returns {boolean} true when the text carries Markdown that should be parsed
 */
export function isMarkdownBurst(text) {
  const value = String(text || '');
  if (value.length < 2) return false;
  if (BLOCK_MARKER.test(value) || INLINE_MARKER.test(value)) return true;
  return value.includes('\n') && ORDERED_MARKER.test(value);
}

/**
 * The parsed blocks for a text-input burst, or null when the text should insert as typed:
 * ordinary typing never carries Markdown markers in one event, a burst does.
 *
 * @param {string} text the text a single input event is about to insert
 * @returns {Array|null} TipTap content nodes, or null to fall through to plain insertion
 */
export function markdownBurstContent(text) {
  if (!isMarkdownBurst(text)) return null;
  const content = markdownToEditorContent(text).content || [];
  return content.length ? content : null;
}

/**
 * Inserts a burst replacing exactly the range the input event names — which is not always the
 * selection (autocorrect and IME rewrite the word before the caret).
 *
 * @returns {boolean} true when the burst was handled here
 */
export function insertMarkdownBurst(editor, from, to, text) {
  const content = markdownBurstContent(text);
  if (!content || !editor) return false;
  editor.chain().focus().setTextSelection({ from, to }).insertContent(content).run();
  return true;
}

/**
 * Applies the URL prompt's answer: a link over the extended selection, or an image node.
 * Anything that is not 'link' inserts as an image, as the prompt only ever asks those two.
 *
 * @returns {boolean} true when something was inserted
 */
export function applyUrlPrompt(editor, kind, url) {
  if (!editor || !kind || !url) return false;
  const c = editor.chain().focus();
  if (kind === 'link') {
    const empty = editor.state?.selection?.empty;
    if (empty) c.insertContent({ type: 'text', text: url, marks: [{ type: 'link', attrs: { href: url } }] }).run();
    else c.extendMarkRange('link').setLink({ href: url }).run();
  } else {
    c.setImage({ src: url, alt: '' }).run();
  }
  return true;
}

/**
 * The URL prompt's open state as one small controller (same subscribe contract as the other
 * editor controllers, no Svelte import): `open(kind)` asks, `cancel()` just closes, and `take()`
 * answers-and-closes — the kind must be captured (and the prompt cleared) before applying.
 */
export function createUrlPromptController() {
  let state = { pending: null };
  const listeners = new Set();
  const set = (next) => {
    state = next;
    listeners.forEach((run) => run(state));
  };
  return {
    subscribe(run) {
      listeners.add(run);
      run(state);
      return () => listeners.delete(run);
    },
    get state() {
      return state;
    },
    open(kind) {
      set({ pending: { kind } });
    },
    cancel() {
      if (state.pending) set({ pending: null });
    },
    take() {
      const kind = state.pending?.kind ?? null;
      if (state.pending) set({ pending: null });
      return kind;
    },
  };
}

/** The prompt's title/label pair for its kind, from the already-localized editor strings. */
export function urlPromptCopy(kind, texts) {
  return kind === 'link'
    ? { title: texts.insertLink, label: texts.linkPrompt }
    : { title: texts.insertImage, label: texts.imagePrompt };
}
