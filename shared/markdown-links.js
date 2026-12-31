const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
const LINE_TERMINATOR = /[\n\r\u2028\u2029]/g;
const FRONTMATTER_BLOCK = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;
const WIKI_LINK_BLOCK = /\[\[[^\]\n]*\]\]/g;
const MARKDOWN_LINK_BLOCK = /!?\[[^\]\n]*\]\([^)\n]*\)/g;
const BARE_URL = /https?:\/\/[^\s<>()]+/g;
const HTML_TAG = /<[^>\n]*>/g;
const blankOut = (text) => text.replace(/[^\n]/g, ' ');

function maskIndentedCode(text) {
  const lines = text.split('\n');
  let inCode = false;
  let afterBlank = true;
  let inList = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === '') {
      afterBlank = true;
      continue;
    }
    if (!/^( {4}|\t)/.test(line)) {
      inCode = false;
      inList = LIST_ITEM.test(line);
      afterBlank = false;
      continue;
    }
    if (inCode || (afterBlank && !inList)) {
      inCode = true;
      lines[index] = line.replace(/./g, ' ');
    }
    afterBlank = false;
  }
  return lines.join('\n');
}

export function stripCode(content) {
  return maskIndentedCode(String(content || ''))
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/~~~[\s\S]*?~~~/g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/(`{2,})[^\n]*?\1/g, (span) => span.replace(/[^\n]/g, ' '))
    .replace(/`[^`\n]*`/g, (span) => span.replace(/[^\n]/g, ' '));
}

export function wikiLinkTarget(inner) {
  return String(inner).split('|')[0].trim().normalize('NFC');
}

export function* wikiLinkSpans(text) {
  let position = 0;
  let nextClose = -2;
  let nextBreak = -2;
  while (position < text.length) {
    const open = text.indexOf('[[', position);
    if (open === -1) return;
    if (nextClose !== -1 && nextClose < open + 2) nextClose = text.indexOf(']]', open + 2);
    if (nextClose === -1) return;
    if (nextBreak !== -1 && nextBreak < open + 2) {
      LINE_TERMINATOR.lastIndex = open + 2;
      const found = LINE_TERMINATOR.exec(text);
      nextBreak = found ? found.index : -1;
    }
    if (nextBreak !== -1 && nextBreak < nextClose) {
      position = nextBreak + 1;
      continue;
    }
    yield { index: open, length: nextClose + 2 - open, inner: text.slice(open + 2, nextClose) };
    position = nextClose + 2;
  }
}

export function replaceOutsideCode(content, pattern, replacer) {
  const text = String(content || '');
  const source = stripCode(text);
  let out = '';
  let last = 0;
  let count = 0;
  for (const match of source.matchAll(pattern)) {
    const original = text.slice(match.index, match.index + match[0].length);
    if (original !== match[0]) continue;
    const replacement = replacer(original, ...match.slice(1));
    if (replacement === null || replacement === undefined) continue;
    out += `${text.slice(last, match.index)}${replacement}`;
    last = match.index + original.length;
    count += 1;
  }
  if (count === 0) return { content: text, count };
  return { content: out + text.slice(last), count };
}

export function plainTextForMentions(content) {
  const text = String(content || '').replace(FRONTMATTER_BLOCK, blankOut);
  return stripCode(text)
    .replace(WIKI_LINK_BLOCK, blankOut)
    .replace(MARKDOWN_LINK_BLOCK, blankOut)
    .replace(BARE_URL, blankOut)
    .replace(HTML_TAG, blankOut);
}

export function phraseRegExp(phrase) {
  const forms = [...new Set([String(phrase).normalize('NFC'), String(phrase).normalize('NFD')])]
    .map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])(?:${forms.join('|')})(?![\\p{L}\\p{M}\\p{N}_])`, 'iu');
}

export function linkFirstMention(content, phrase, linkText) {
  const text = String(content || '');
  const match = phraseRegExp(phrase).exec(plainTextForMentions(text));
  if (!match) return { content: text, count: 0 };
  const start = match.index;
  const end = start + match[0].length;
  const original = text.slice(start, end);
  const sameName = original.normalize('NFC') === String(linkText).normalize('NFC');
  const link = sameName ? `[[${linkText}]]` : `[[${linkText}|${original}]]`;
  return { content: text.slice(0, start) + link + text.slice(end), count: 1 };
}
