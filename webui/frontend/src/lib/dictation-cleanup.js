// Pure RU+EN dictation post-processor: cleans filler words, replaces spoken
// punctuation, deduplicates immediate stutters, capitalizes sentences, and
// splits long monologues into readable paragraphs.

const SPOKEN_PUNCTUATION = [
  [/(?<![\p{L}\p{N}])(?:новая строка|перенос строки|new line)(?![\p{L}\p{N}])/giu, '\n'],
  [/(?<![\p{L}\p{N}])(?:новый абзац|new paragraph)(?![\p{L}\p{N}])/giu, '\n\n'],
  [/(?<![\p{L}\p{N}])(?:вопросительный знак|вопрос|question mark)(?![\p{L}\p{N}])/giu, '?'],
  [/(?<![\p{L}\p{N}])(?:восклицательный знак|exclamation mark|exclamation point)(?![\p{L}\p{N}])/giu, '!'],
  [/(?<![\p{L}\p{N}])(?:двоеточие|colon)(?![\p{L}\p{N}])/giu, ':'],
  [/(?<![\p{L}\p{N}])(?:точка с запятой|semicolon)(?![\p{L}\p{N}])/giu, ';'],
  [/(?<![\p{L}\p{N}])(?:запятая|comma)(?![\p{L}\p{N}])/giu, ','],
  [/(?<![\p{L}\p{N}])(?:точка|period|full stop)(?![\p{L}\p{N}])/giu, '.'],
];

const FILLER_RE = /(?:^|(?<=[\s,]))(?:э+|ээ+|мм+|ну\s+типа|как\s+бы|в\s+общем-то|типа|короче|um+|uh+|er+|ah+|you\s+know)(?=$|[\s,.!?])/giu;

function capitalizeSegment(text) {
  return String(text).replace(/(^|[.!?]\s+|\n+)([\p{L}])/gu, (_m, prefix, ch) => `${prefix}${ch.toUpperCase()}`);
}

function dedupeStutters(text) {
  return String(text).replace(/(?<![\p{L}\p{N}])([\p{L}]+)\s+\1(?![\p{L}\p{N}])/giu, '$1');
}

function splitLongMonologue(text) {
  if (text.includes('\n')) return text;
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  if (sentences.length < 5) return text;
  const paragraphs = [];
  for (let i = 0; i < sentences.length; i += 3) {
    paragraphs.push(sentences.slice(i, i + 3).join(' '));
  }
  return paragraphs.join('\n\n');
}

export function cleanupDictationText(rawText) {
  let text = String(rawText ?? '').trim();
  if (!text) return '';

  for (const [pattern, replacement] of SPOKEN_PUNCTUATION) {
    text = text.replace(pattern, replacement);
  }
  text = text.replace(FILLER_RE, ' ');
  text = text.replace(/[ \t]+([,.!?;:])/g, '$1');
  text = text.replace(/([,.!?;:])([^\s\n,.!?;:])/g, '$1 $2');
  text = text.replace(/[ \t]{2,}/g, ' ');
  text = text.replace(/[ \t]*\n[ \t]*/g, '\n');
  text = text.replace(/\n{3,}/g, '\n\n');
  text = text.replace(/^[,;:]+\s*/, '');
  text = dedupeStutters(text).trim();
  if (!text) return '';

  text = capitalizeSegment(text);
  if (!/[.!?…\n]$/.test(text)) {
    text = `${text}.`;
  }
  return splitLongMonologue(text);
}
