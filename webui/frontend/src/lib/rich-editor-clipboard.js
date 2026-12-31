// Paste and drop handling for the rich editor, lifted out of the component so the rules can be tested
// without a mounted editor: the editor instance and the upload callbacks arrive as arguments, and the
// only side effects are on that editor and the callbacks. RichEditor keeps thin wrappers (and the
// exported insertImageFile/insertNoteLink surface other components call).

import { firstAttachableFileFromDataTransfer, firstImageFileFromDataTransfer, imageDisplayName, isPdfFile, markdownLinkPath } from './attachments.js';
import { NOTE_LINK_DRAG_TYPE, wikiLinkForNote } from './drag-payload.js';
import { markdownToEditorContent } from './markdown-editor-content.js';

const MARKDOWN_CLIPBOARD_PATTERN = /(^|\n)\s{0,3}(#{1,6}\s|[-*+]\s+\S|\d+\.\s+\S|>\s+\S|```|~~~|---\s*$|\[[ xX]\]\s+\S)|(\*\*[^*]+\*\*|__[^_]+__|!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)]+\)|`[^`]+`|\[\[[^\]]+\]\])/m;

function clipboardTypes(dataTransfer) {
  return [...(dataTransfer?.types || [])].map((type) => String(type).toLowerCase());
}

export function markdownTextFromClipboard(dataTransfer) {
  if (!dataTransfer) return '';
  const explicitMarkdown = dataTransfer.getData?.('text/markdown') || '';
  if (explicitMarkdown.trim()) return explicitMarkdown;
  if (clipboardTypes(dataTransfer).includes('text/html')) return '';

  const text = dataTransfer.getData?.('text/plain') || '';
  return MARKDOWN_CLIPBOARD_PATTERN.test(text) ? text : '';
}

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
export async function handlePaste(editor, event, { onImageFile, onDocumentFile } = {}) {
  const file = firstImageFileFromDataTransfer(event.clipboardData);
  if (file) {
    event.preventDefault();
    await insertImageFile(editor, file, onImageFile);
    return;
  }
  // A file that was copied, not its name: a film, a recording, a document. A picture from the clipboard
  // has no name of its own, and one was handled above.
  const attached = firstAttachableFileFromDataTransfer(event.clipboardData);
  if (attached && onDocumentFile) {
    event.preventDefault();
    await insertAttachedFile(editor, attached, event, onDocumentFile);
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

/**
 * Any other file — a film, a recording, an archive: it is copied next to the note like a picture, and the
 * note gets a card that opens it with the application the system has for it. The app shows no player of
 * its own: what a person attaches is theirs to open.
 */
export async function insertAttachedFile(editor, file, event, onDocumentFile) {
  if (!file || !onDocumentFile || !editor) return false;
  const uploaded = await onDocumentFile(file);
  if (!uploaded?.name || !uploaded.relativePath) return false;
  return insertNodeAtDropPosition(editor, event, {
    type: 'fileAttachment',
    attrs: { name: uploaded.name, src: uploaded.relativePath },
  });
}

export function insertNoteLink(editor, note, event = {}) {
  return insertTextAtDropPosition(editor, event, wikiLinkForNote(note));
}

/** What a drag over the editor carries: a note link, an attachable file, or nothing the editor wants. */
export function dragKind(dataTransfer) {
  if (wikiLinkForNote(draggedNotePayload(dataTransfer))) return 'note';
  if (firstImageFileFromDataTransfer(dataTransfer) || firstAttachableFileFromDataTransfer(dataTransfer)) return 'file';
  return null;
}

/**
 * The path of a file dropped from outside, as the shell knows it (`⌥`+drop keeps the path instead of copying the
 * file). `pathForFile` comes from the preload: the page cannot know a file's path, and `File.path` is gone.
 */
export function droppedFilePath(file, event, pathForFile) {
  if (!event?.altKey || !file || !pathForFile) return '';
  try {
    return String(pathForFile(file) || '').trim();
  } catch {
    return '';
  }
}

export async function handleDrop(editor, event, { onImageFile, onDocumentFile, setDragging, pathForFile } = {}) {
  const notePayload = draggedNotePayload(event.dataTransfer);
  if (wikiLinkForNote(notePayload)) {
    event.preventDefault();
    event.stopPropagation();
    setDragging?.(false);
    insertNoteLink(editor, notePayload, event);
    return;
  }

  const file = firstImageFileFromDataTransfer(event.dataTransfer);
  const other = file ? null : firstAttachableFileFromDataTransfer(event.dataTransfer);
  const dropped = file || other;
  // With ⌥ the file is not copied: its path is written into the note, where a click opens the file itself —
  // the file stays where the person keeps it, which is what a link to a film on an external disk needs.
  const keptPath = droppedFilePath(dropped, event, pathForFile);
  setDragging?.(false);
  if (keptPath) {
    event.preventDefault();
    insertTextAtDropPosition(editor, event, keptPath);
    return;
  }
  if (other) {
    event.preventDefault();
    // A PDF draws its pages in the note; everything else is a card the system opens.
    if (isPdfFile(other)) await insertPdfFile(editor, other, event, onDocumentFile);
    else await insertAttachedFile(editor, other, event, onDocumentFile);
    return;
  }
  if (!file) return;
  event.preventDefault();
  await insertImageFile(editor, file, onImageFile);
}
