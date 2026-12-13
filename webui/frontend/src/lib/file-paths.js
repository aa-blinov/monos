// Paths in a note's text: `/Users/me/report.pdf`, `~/Documents/Trip`, `C:\Files\a.docx`, `file:///…`.
//
// The text stays exactly as it was typed — this only finds where a path begins and ends, so the editor
// can draw it as something to click and hand the path to the system. Nothing is rewritten, nothing is
// resolved here: whether the path names a file or a folder is the shell's answer, not a guess.

// A path starts after nothing, a space, or an opening bracket/quote; a URL never starts this way, since
// `https:` sits in front of its slashes.
const CANDIDATE = /(^|[\s([{«„"'`])((?:file:\/\/[^\s<>"|?*\u0000-\u001f`]+|[A-Za-z]:[\\/][^\s<>"|?*\u0000-\u001f`]*|~\/[^\s<>"|?*\u0000-\u001f`]*|\/[^\s<>"|?*\u0000-\u001f`]*))/gu;

// Punctuation that belongs to the sentence, not to the path: "see /Users/me/report.pdf, page 4".
const TRAILING = /[.,;:!?»”"'’)\]}>]+$/u;

/**
 * Is this the shape of a path at all?
 *
 * `allowSpaces` is for a whole inline-code span: `` `/Users/me/My Notes/a.txt` `` is one path a person
 * wrote on purpose, while a sentence without code breaks at the first space.
 */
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

/**
 * The paths in a piece of text, as `{ from, to, path }`: `from`/`to` count characters in `text`, so a
 * decoration can point at exactly that run without touching it.
 */
export function findLocalPaths(text) {
  const source = String(text ?? '');
  if (!source) return [];
  const found = [];
  CANDIDATE.lastIndex = 0;
  let match;
  while ((match = CANDIDATE.exec(source)) !== null) {
    const prefixLength = match[1].length;
    let raw = match[2];
    // A `//` is a network address written without its scheme, not a file.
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

/**
 * A Markdown link's target as a path the system may open, or null when it is not one: a web address, a
 * spot in this page, an empty target. `_attachments/Trip.mp4` stays relative — the note resolves it.
 */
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
