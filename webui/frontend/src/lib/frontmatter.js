/**
 * Reading and writing the YAML frontmatter of a note.
 *
 * The note is a Markdown file on disk, so the frontmatter is not decoration:
 * whatever the UI does with it ends up in git. That shapes two rules here.
 *
 * 1. Unknown keys are never dropped. `upsertFrontmatter` only rewrites the keys
 *    it owns (title, category, tags, pinned, and due when a caller names it) and
 *    passes everything else through byte-for-byte, so a key someone added by hand
 *    survives editing in the app.
 * 2. Dates are stored plain (`2026-10-20`) rather than quoted, because that is
 *    what other Markdown tools read and what git diff shows legibly.
 */

/**
 * Keys the UI owns and rewrites on every save. This is the same set as RESERVED_KEYS in the
 * backend's frontmatter.js, which is the reference; everything else in the block is preserved.
 */
// `pinned` тоже управляемый: без него setFrontmatterKey возвращал текст
// без изменений, и закрепление из редактора не записывалось вовсе.
const MANAGED_KEYS = ['title', 'category', 'tags', 'pinned'];
// Срок не входит в MANAGED_KEYS: он переписывается, только когда его явно передали
// (кнопка срока идёт через setFrontmatterKey). Сохранение без срока оставляет строку как есть.
const SETTABLE_KEYS = [...MANAGED_KEYS, 'due', 'todo', 'todo_completed'];
const BOM = '\uFEFF';

function quoteYamlString(value) {
  return JSON.stringify(String(value || ''));
}

function unquoteYamlString(value) {
  return String(value || '').trim().replace(/^"(.*)"$/s, '$1');
}

/**
 * Keep a note's byte-level conventions: its BOM and its line endings.
 *
 * A note is a file someone may have written on Windows. Emitting LF into a CRLF
 * file (or dropping a BOM) makes git redraw the whole file as rewritten, which
 * buries the real change in noise — so both are detected and reproduced.
 */
function fileConventions(content) {
  const raw = String(content || '');
  const body = raw.replace(BOM, '');
  return {
    bom: raw.startsWith(BOM) ? BOM : '',
    eol: body.includes('\r\n') ? '\r\n' : '\n',
  };
}

/**
 * Split a note into its frontmatter block and body.
 * @param {string} content
 * @returns {{ frontmatter: string, body: string }}
 */
// A header is YAML-looking lines between two `---`. A horizontal rule that opens a note, with another further
// down, is not one: the text between them stays the body.
function yamlLooking(block) {
  // The first line says what it is; a value that runs over several lines may continue in any form.
  const first = String(block).split(/\r?\n/).find((line) => line.trim() !== '');
  return first === undefined || /^#/.test(first) || /^[^\s:][^:]*:(\s|$)/.test(first) || /^-(\s|$)/.test(first);
}
function headerMatch(match) {
  return match && yamlLooking(match[1]) ? match : null;
}

export function splitFrontmatter(content) {
  const raw = String(content || '');
  const match = headerMatch(raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/));
  if (!match) return { frontmatter: '', body: raw };
  return { frontmatter: match[1], body: raw.slice(match[0].length).replace(/^\s*\n/, '') };
}

/**
 * Put a new body under a note's frontmatter. The `---` fences and the line endings
 * stay exactly as they were, so editing a body never rewrites the metadata.
 * A note without frontmatter becomes just its body.
 * @param {string} content the note as it is now
 * @param {string} body the body the editor produced
 * @returns {string}
 */
export function replaceFrontmatterBody(content, body) {
  const raw = String(content || '');
  const match = headerMatch(raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/));
  const eol = match && match[0].includes('\r\n') ? '\r\n' : '\n';
  const nextBody = String(body || '').replace(/^\s*\n/, '');
  if (!match) return nextBody;
  const converted = nextBody.replace(/\r?\n/g, eol);
  const block = match[0].replace(/\r?\n$/, '');
  // The blank lines between the fence and the text stay as the person left them; a note that had no text yet
  // gets one blank line.
  const afterFence = raw.slice(match[0].length);
  const separator = afterFence.trim() === ''
    ? `${eol}${eol}`
    : (match[0].endsWith('\n') ? eol : '') + (afterFence.match(/^\s*\n/)?.[0] ?? '');
  return `${block}${separator}${converted}`;
}

/**
 * Read the keys the UI owns out of a note's frontmatter.
 * @param {string} content
 * @returns {{ title: string, category: string, tags: string[], due: string }}
 */
export function parseFrontmatter(content) {
  const { frontmatter } = splitFrontmatter(content);
  const result = { title: '', category: '', tags: [], due: '', pinned: false };
  if (!frontmatter) return result;

  const lines = frontmatter.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const separator = line.indexOf(':');
    if (separator === -1) continue;
    const key = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();

    if (key === 'title' || key === 'category' || key === 'due') {
      result[key] = unquoteYamlString(value);
      continue;
    }
    if (key === 'pinned') {
      // Разбор нужен не только вставке свойств: без него кнопка закрепления
      // всегда показывала «откреплено», потому что ключ просто не читался.
      result.pinned = /^(true|yes|1)$/i.test(unquoteYamlString(value));
      continue;
    }
    if (key === 'tags') {
      const items = [];
      // Блочный стиль — обычный YAML: `tags:` и список ниже. Раньше читался
      // только однострочный вариант, и теги были не видны в панели, а при
      // первом же сохранении пропадали совсем.
      if (!value) {
        while (index + 1 < lines.length && /^\s+-\s/.test(lines[index + 1])) {
          index += 1;
          const item = lines[index].trim().replace(/^-\s*/, '');
          const unquoted = unquoteYamlString(item);
          if (unquoted) items.push(unquoted);
        }
      } else {
        for (const item of value.match(/"([^"]*)"|'([^']*)'|[^,\[\]]+/g) || []) {
          const trimmed = item.trim();
          if (!trimmed) continue;
          items.push(unquoteYamlString(trimmed));
        }
      }
      result.tags = items;
    }
  }
  return result;
}

/**
 * Read optional extended metadata (`source_url`, `todo`, `todo_completed`)
 * without altering the canonical 5-key shape returned by `parseFrontmatter`.
 * @param {string} content
 * @returns {{ sourceUrl: string, todo: boolean, todoCompleted: boolean }}
 */
export function parseNoteExtras(content) {
  const { frontmatter } = splitFrontmatter(content);
  const result = { sourceUrl: '', todo: false, todoCompleted: false };
  if (!frontmatter) return result;
  for (const line of frontmatter.split(/\r?\n/)) {
    const separator = line.indexOf(':');
    if (separator === -1) continue;
    const key = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    if ((key === 'source_url' || key === 'source') && !result.sourceUrl) {
      result.sourceUrl = unquoteYamlString(value);
    } else if (key === 'todo' || key === 'is_todo') {
      result.todo = /^(true|yes|1)$/i.test(unquoteYamlString(value));
    } else if (key === 'todo_completed') {
      result.todoCompleted = /^(true|yes|1)$/i.test(unquoteYamlString(value));
    }
  }
  return result;
}

/**
 * Keep only the lines the UI does not manage.
 *
 * A key may be written as a block — `tags:` on one line and the list under it.
 * Such continuation lines carry no `:` and used to survive here, so after the
 * first metadata save they ended up dangling inside the frontmatter, right
 * under `due`. Two notes in the corpus still use the inline form, but the
 * properties panel writes tags on every keystroke, so the trap was close.
 */
function preservedLines(frontmatter, rewrittenKeys) {
  const kept = [];
  let inManagedBlock = false;
  for (const line of frontmatter.split(/\r?\n/)) {
    if (!line.trim()) { inManagedBlock = false; continue; }
    // Пункт списка начинается с «-» и может содержать двоеточие внутри
    // значения: `- "срочно: очень"`. Раньше такая строка читалась как новый
    // ключ, `inManagedBlock` сбрасывался, и она оставалась в шапке сиротой —
    // YAML переставал разбираться во всём frontmatter.
    if (/^\s+-\s/.test(line)) {
      if (!inManagedBlock) kept.push(line);
      continue;
    }
    const separator = line.indexOf(':');
    if (separator === -1) {
      // Продолжение предыдущего ключа: чужое — оставляем, управляемое — нет.
      if (!inManagedBlock) kept.push(line);
      continue;
    }
    const key = line.slice(0, separator).trim().toLowerCase();
    inManagedBlock = rewrittenKeys.includes(key);
    if (!inManagedBlock) kept.push(line);
  }
  return kept;
}

/**
 * Rewrite the managed keys and keep everything else.
 *
 * Ключ из MANAGED_KEYS, которого нет в `metadata`, считается снятым: так пустое
 * закрепление убирает строку. Поэтому вызывающий обязан передавать все управляемые
 * ключи, а не только изменившиеся — иначе молча теряется, например, закрепление.
 *
 * Срок — исключение. `due` переписывается только если передан (пустая строка тогда
 * его убирает). Если не передан, строка остаётся как была: срок, записанный в заметку
 * вручную, переживает переименование и смену тегов.
 *
 * @param {string} content full note text
 * @param {{title?: string, category?: string, tags?: string[], due?: string, pinned?: boolean}} metadata
 * @returns {string}
 */
export function upsertFrontmatter(content, metadata = {}) {
  const { frontmatter, body } = splitFrontmatter(content);
  const { bom, eol } = fileConventions(content);
  // `due`, `todo`, and `todo_completed` are rewritten only when the caller explicitly passes them.
  const rewrittenKeys = [...MANAGED_KEYS];
  if (metadata.due !== undefined) rewrittenKeys.push('due');
  if (metadata.todo !== undefined) rewrittenKeys.push('todo');
  if (metadata.todo_completed !== undefined) rewrittenKeys.push('todo_completed');

  const lines = [];
  if (metadata.title) lines.push(`title: ${quoteYamlString(metadata.title)}`);
  if (metadata.category) lines.push(`category: ${quoteYamlString(metadata.category)}`);
  const tags = Array.isArray(metadata.tags) ? metadata.tags : [];
  lines.push(`tags: [${tags.map((tag) => quoteYamlString(tag)).join(', ')}]`);
  // An empty value removes the key instead of writing `due: ""`.
  if (metadata.due) lines.push(`due: ${metadata.due}`);
  if (metadata.todo) lines.push('todo: true');
  if (metadata.todo_completed) lines.push('todo_completed: true');
  if (metadata.pinned) lines.push('pinned: true');
  lines.push(...preservedLines(frontmatter, rewrittenKeys));

  return `${bom}---${eol}${lines.join(eol)}${eol}---${eol}${eol}${body.replace(/^\s*\r?\n/, '')}`;
}

/**
 * Set or clear a single frontmatter key without touching the others.
 * @param {string} content
 * @param {string} key
 * @param {string|boolean} value empty string or false removes the key
 * @returns {string}
 */
export function setFrontmatterKey(content, key, value) {
  const name = String(key || '').toLowerCase();
  if (!SETTABLE_KEYS.includes(name)) return String(content || '');
  // Any other key leaves optional keys alone: `undefined` tells upsertFrontmatter to keep their lines.
  const parsed = parseFrontmatter(content);
  const next = {
    title: parsed.title,
    category: parsed.category,
    tags: parsed.tags,
    pinned: parsed.pinned,
    due: undefined,
    todo: undefined,
    todo_completed: undefined,
  };
  next[name] = value || '';
  return upsertFrontmatter(content, next);
}

/**
 * How a due date (or datetime `YYYY-MM-DDTHH:MM`) relates to now:
 * `overdue`, `today`, `soon` or `later`. Date-only comparisons happen on the
 * calendar day, so a note due today never looks overdue at 23:30; when a time
 * of day is present and already passed, status becomes `overdue`.
 *
 * @param {string} due ISO `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`
 * @param {Date} [now]
 * @returns {'none' | 'overdue' | 'today' | 'soon' | 'later'}
 */
export function dueStatus(due, now = new Date()) {
  const iso = String(due || '').trim();
  if (!iso) return 'none';

  const hasTime = /[T ]\d{2}:\d{2}/.test(iso);
  const dueDate = new Date(hasTime ? iso.replace(' ', 'T') : `${iso}T00:00:00`);
  if (Number.isNaN(dueDate.getTime())) return 'none';

  if (hasTime && dueDate.getTime() < now.getTime()) return 'overdue';

  const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const days = Math.round((startOfDay(dueDate) - startOfDay(now)) / 86400000);

  if (days < 0) return 'overdue';
  if (days === 0) return 'today';
  if (days <= 3) return 'soon';
  return 'later';
}

/** Human label for a due date (or datetime), e.g. «просрочено на 3 дн.» or «сегодня 14:30». */
export function dueLabel(due, now = new Date(), strings = {}) {
  const iso = String(due || '').trim();
  if (!iso) return '';

  const timeMatch = /[T ](\d{2}:\d{2})/.exec(iso);
  const dueDate = new Date(timeMatch ? iso.replace(' ', 'T') : `${iso}T00:00:00`);
  if (Number.isNaN(dueDate.getTime())) return '';
  const suffix = timeMatch ? ` ${timeMatch[1]}` : '';
  const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const days = Math.round((startOfDay(dueDate) - startOfDay(now)) / 86400000);

  if (days < 0) return `${strings.overdue(Math.abs(days))}${suffix}`;
  if (days === 0) return `${strings.today}${suffix}`;
  if (days === 1) return `${strings.tomorrow}${suffix}`;
  if (days <= 3) return `${strings.inDays(days)}${suffix}`;
  return `${strings.onDate(dueDate)}${suffix}`;
}
