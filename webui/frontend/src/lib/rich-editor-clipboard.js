// Paste and drop handling for the rich editor, lifted out of the component so the rules can be tested
// without a mounted editor: the editor instance and the upload callbacks arrive as arguments, and the
// only side effects are on that editor and the callbacks. RichEditor keeps thin wrappers (and the
// exported insertImageFile/insertNoteLink surface other components call).

import { firstImageFileFromDataTransfer, firstPdfFileFromDataTransfer, imageDisplayName, markdownLinkPath } from './attachments.js';
import { NOTE_LINK_DRAG_TYPE, wikiLinkForNote } from './drag-data.js';
import { markdownToEditorContent } from './markdown-editor-content.js';
import { markdownTextFromClipboard } from './rich-editor-paste.js';

/** Uploads the image beside the note and inserts it as its own paragraph at the caret. */
export async function insertImageFile(editor, file, onImageFile) {
  if (!file || !onImageFile || !editor) return false;
  const image = await onImageFile(file);
  if (!image?.relativePath) return false;
  editor.chain().focus().insertContent({
    type: 'paragraph',
    content: [{
      type: 'image',
      // Spaces escaped: a Markdown link must not hold them, or other editors and GitHub will not show the picture.
      attrs: { src: markdownLinkPath(image.relativePath), alt: imageDisplayName(image.name) },
    }],
  }).run();
  return true;
}

/** An image on the clipboard wins over text; otherwise pasted Markdown is parsed like typed text. */
export async function handlePaste(editor, event, { onImageFile } = {}) {
  const file = firstImageFileFromDataTransfer(event.clipboardData);
  if (file) {
    event.preventDefault();
    await insertImageFile(editor, file, onImageFile);
    return;
  }

  const markdown = markdownTextFromClipboard(event.clipboardData);
  if (!markdown || !editor) return;
  const documentContent = markdownToEditorContent(markdown).content || [];
  if (!documentContent.length) return;
  event.preventDefault();
  editor.chain().focus().insertContent(documentContent).run();
}

export function draggedNotePayload(dataTransfer) {
  const rawPayload = dataTransfer?.getData?.(NOTE_LINK_DRAG_TYPE);
  if (!rawPayload) return null;
  try {
    return JSON.parse(rawPayload);
  } catch {
    return null;
  }
}

function dropPosition(editor, event) {
  return Number.isFinite(event?.clientX) && Number.isFinite(event?.clientY)
    ? editor.view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
    : null;
}

export function insertTextAtDropPosition(editor, event, text) {
  if (!editor || !text) return false;
  const pos = dropPosition(editor, event);
  const chain = editor.chain().focus();
  if (Number.isFinite(pos)) chain.setTextSelection(pos);
  chain.insertContent(text).run();
  return true;
}

// Puts a node where the file was dropped, or at the caret when the drop position is unknown.
export function insertNodeAtDropPosition(editor, event, node) {
  if (!editor) return false;
  const pos = dropPosition(editor, event);
  const chain = editor.chain().focus();
  if (Number.isFinite(pos)) chain.setTextSelection(pos);
  chain.insertContent(node).run();
  return true;
}

// The PDF is attached to the note first; the embed is written where it was dropped.
export async function insertPdfFile(editor, file, event, onDocumentFile) {
  if (!file || !onDocumentFile || !editor) return false;
  const uploaded = await onDocumentFile(file);
  if (!uploaded?.name || !uploaded.relativePath) return false;
  return insertNodeAtDropPosition(editor, event, {
    type: 'pdfEmbed',
    attrs: { name: uploaded.name, src: uploaded.relativePath },
  });
}

export function insertNoteLink(editor, note, event = {}) {
  return insertTextAtDropPosition(editor, event, wikiLinkForNote(note));
}

/** What a drag over the editor carries: a note link, an attachable file, or nothing the editor wants. */
export function dragKind(dataTransfer) {
  if (wikiLinkForNote(draggedNotePayload(dataTransfer))) return 'note';
  if (firstImageFileFromDataTransfer(dataTransfer) || firstPdfFileFromDataTransfer(dataTransfer)) return 'file';
  return null;
}

export async function handleDrop(editor, event, { onImageFile, onDocumentFile, setDragging } = {}) {
  const notePayload = draggedNotePayload(event.dataTransfer);
  if (wikiLinkForNote(notePayload)) {
    event.preventDefault();
    event.stopPropagation();
    setDragging?.(false);
    insertNoteLink(editor, notePayload, event);
    return;
  }

  const file = firstImageFileFromDataTransfer(event.dataTransfer);
  const pdf = file ? null : firstPdfFileFromDataTransfer(event.dataTransfer);
  setDragging?.(false);
  if (pdf) {
    event.preventDefault();
    await insertPdfFile(editor, pdf, event, onDocumentFile);
    return;
  }
  if (!file) return;
  event.preventDefault();
  await insertImageFile(editor, file, onImageFile);
}
