// Editor construction for RichEditor.svelte, lifted out so the TipTap configuration exists in one
// testable place. The component keeps the lifecycle (mount into its element, remember the markdown
// baseline, destroy) and every callback's body; this factory only assembles the instance: extensions,
// initial content, editable flag, the accessibility label, and the burst-aware text input.
import { Editor } from '@tiptap/core';
import { createRichEditorExtensions } from '../lib/richEditorExtensions.js';
import { markdownToEditorContent } from '../lib/markdown-editor-content.js';
import { insertMarkdownBurst } from '../lib/rich-editor-input.js';

/**
 * @param {object} options
 * @param {string} options.placeholder placeholder text for an empty note
 * @param {string} options.content Markdown the note starts from
 * @param {boolean} options.editable
 * @param {string} options.bodyLabel aria-label for the editable surface
 * @param {Function} options.resolveImageSrc
 * @param {Function} options.resolveImagePath
 * @param {Function} options.onWikiLinkActivate receives ({ target }) for Ctrl/⌘ gestures on wiki links
 * @param {Function} options.resolveLocalPath a path of the text or of an attachment card → an app path
 * @param {Function} options.onOpenLocalPath receives ({ path, kind }) for Ctrl/⌘ gestures on a path
 * @param {boolean} options.hasShell whether a file can be opened by the system (the app) or only linked (a browser)
 * @param {Function} options.onUpdate TipTap onUpdate passthrough
 * @param {Function} options.onSelectionUpdate TipTap onSelectionUpdate passthrough
 * @param {Function} options.onTransaction TipTap onTransaction passthrough
 * @param {Function} options.onFocus TipTap onFocus passthrough
 * @param {Function} options.onBlur TipTap onBlur passthrough
 * @returns {Editor} unmounted editor (element: null) — the caller mounts it into its surface element
 */
export function createRichEditor({
  placeholder,
  content,
  editable,
  bodyLabel,
  resolveImageSrc,
  resolveImagePath,
  onWikiLinkActivate,
  resolveLocalPath,
  onOpenLocalPath,
  onReadOnlyTaskChecked = null,
  hasShell,
  collab = null,
  onUpdate,
  onSelectionUpdate,
  onTransaction,
  onFocus,
  onBlur,
}) {
  const editor = new Editor({
    element: null,
    extensions: createRichEditorExtensions(placeholder, {
      resolveImageSrc,
      resolveImagePath,
      onWikiLinkActivate,
      resolveLocalPath,
      onOpenLocalPath,
      onReadOnlyTaskChecked,
      hasShell,
      collab,
    }),
    content: collab ? undefined : markdownToEditorContent(content),
    editable,
    onUpdate,
    onSelectionUpdate,
    onTransaction,
    onFocus,
    onBlur,
    editorProps: {
      attributes: { 'aria-label': bodyLabel },
      // Dictation, an IME commit or a tool can insert a whole line in one text event,
      // and input rules only see the keystroke that completes a marker. Such a burst
      // is parsed like a paste, so `# Title` becomes a heading, not escaped text.
      handleTextInput(_view, from, to, text) {
        return insertMarkdownBurst(editor, from, to, text);
      },
    },
  });
  return editor;
}
