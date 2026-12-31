import { replaceOutsideCode } from './markdown-links.js';

export const MARKDOWN_REF_RE = /(!?)\[([^\]]*)\]\(\s*(<[^>]+>|[^)\s]+)((?:\s+"[^"]*")?)\s*\)/g;
export const EMBED_REF_RE = /!\[\[([^\]|#\n]+?)(?:\|([^\]\n]*))?\]\]/g;
export const HTML_IMG_RE = /(<img\b[^>]*?\bsrc\s*=\s*)(["'])((?:(?!\2).)+)\2/gi;
export const EXTERNAL_URL_RE = /^(https?:|data:|mailto:|#|\/\/)/i;
export const JOPLIN_ID_RE = /^:\/([0-9a-f]{16,})$/i;

export function decodeTarget(raw) {
  let target = String(raw).trim().replace(/^<|>$/g, '');
  target = target.split('#')[0].split('?')[0];
  try {
    target = decodeURI(target);
  } catch {
    // Keep malformed escape sequences as written so basename fallback still runs.
  }
  return target;
}

export function isExternalTarget(rawTarget) {
  return EXTERNAL_URL_RE.test(String(rawTarget).trim());
}

export function relinkNoteReferences(text, {
  resolve,
  place,
  formatHref,
  formatEmbed,
  shouldIncludeMarkdown = () => true,
  onUnresolved = () => {},
}) {
  let relinked = 0;
  let next = replaceOutsideCode(text, MARKDOWN_REF_RE, (whole, bang, label, rawTarget, titleAttr) => {
    const resolved = resolve(rawTarget);
    if (!resolved) {
      onUnresolved({ bang, rawTarget, target: decodeTarget(rawTarget) });
      return null;
    }
    if (!bang && !shouldIncludeMarkdown(resolved)) return null;
    relinked += 1;
    const placed = place(resolved);
    return `${bang}[${label}](${formatHref(placed)}${titleAttr || ''})`;
  }).content;

  next = replaceOutsideCode(next, EMBED_REF_RE, (whole, target, alias) => {
    const resolved = resolve(target.trim());
    if (!resolved) return null;
    relinked += 1;
    const placed = place(resolved);
    return formatEmbed(placed, alias);
  }).content;

  next = replaceOutsideCode(next, HTML_IMG_RE, (whole, head, quote, src) => {
    const resolved = resolve(src);
    if (!resolved) return null;
    relinked += 1;
    return `${head}${quote}${formatHref(place(resolved))}${quote}`;
  }).content;

  return { content: next, relinked };
}
