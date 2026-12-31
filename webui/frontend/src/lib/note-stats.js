import { splitFrontmatter } from './frontmatter.js';

const WORDS_PER_MINUTE = 200;
const TASK_LINE = /^[ \t]*(?:>[ \t]*)*(?:[-*+]|\d+[.)])[ \t]+\[([ xX])\]/;
const FENCE = /^[ \t]*(?:`{3,}|~{3,})/;

export function wordStats(text) {
  const safe = splitFrontmatter(text).body;
  const words = safe.trim() ? safe.trim().split(/\s+/).length : 0;
  const chars = safe.length;
  const charsNoSpaces = safe.replace(/\s+/g, '').length;
  const readingMinutes = words === 0 ? 0 : Math.max(1, Math.ceil(words / WORDS_PER_MINUTE));
  return { words, chars, charsNoSpaces, readingMinutes };
}

export function formatReadingTime(minutes) {
  if (!minutes || minutes < 1) return '< 1 min';
  return `${Math.round(minutes)} min read`;
}

export function taskProgress(markdown) {
  const result = { total: 0, done: 0, percent: 0, isComplete: false };
  if (typeof markdown !== 'string' || markdown === '') return result;

  let inFence = false;
  for (const line of markdown.split('\n')) {
    if (FENCE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = TASK_LINE.exec(line);
    if (!match) continue;
    result.total += 1;
    if (match[1] !== ' ') result.done += 1;
  }

  result.percent = result.total === 0 ? 0 : Math.round((result.done / result.total) * 100);
  result.isComplete = result.total > 0 && result.done === result.total;
  return result;
}

export function formatTaskProgress(progress, strings) {
  if (!progress || progress.total === 0) return '';
  return `${progress.done}/${progress.total}, ${strings.percent(progress.percent)}`;
}
