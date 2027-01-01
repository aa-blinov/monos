export const iconOptions = [
  "folder", "folder-open", "inbox", "archive", "layers", "file-text",
  "book-open", "clipboard", "graduation-cap", "calendar", "chart-bar", "target",
  "briefcase", "building", "code", "terminal", "database", "beaker",
  "lightbulb", "rocket", "flame", "compass", "globe", "map",
  "palette", "camera", "music", "puzzle", "tag", "lock",
  "home", "heart", "star", "coffee", "leaf", "wallet",
];

// A folder glyph reads as "this row is a folder" in the tree, so a note never offers one: a note with a folder
// icon looked like a folder that opens the wrong thing.
export const folderIcons = ["folder", "folder-open"];

export const noteIconOptions = iconOptions.filter((icon) => !folderIcons.includes(icon));

export const emojiOptions = [
  "📁", "📂", "💼", "🎯", "🚀", "📌",
  "📝", "📚", "📖", "💡", "🧠", "🔖",
  "💻", "⚙️", "🧪", "🛠️", "🌐", "🔒",
  "📅", "📊", "✅", "⏳", "🗂️", "🧭",
  "🎨", "✨", "🎵", "📷", "🎬", "🌱",
  "🏠", "❤️", "⭐", "🔥", "☕", "✈️",
];

const iconOptionSet = new Set(iconOptions);
const EMOJI_PATTERN = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

export function isNamedIcon(value) {
  return typeof value === 'string' && iconOptionSet.has(value);
}

function firstGrapheme(text) {
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
    const first = segmenter.segment(text)[Symbol.iterator]().next();
    return first.done ? '' : first.value.segment;
  }
  return [...text][0] || '';
}

export function normalizeEmojiIcon(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!cleaned) return null;
  const grapheme = firstGrapheme(cleaned);
  if (!grapheme || grapheme.length > 32) return null;
  return EMOJI_PATTERN.test(grapheme) ? grapheme : null;
}

export function isEmojiIcon(value) {
  if (typeof value !== 'string' || isNamedIcon(value)) return false;
  const trimmed = value.trim();
  return Boolean(trimmed) && normalizeEmojiIcon(trimmed) === trimmed;
}
