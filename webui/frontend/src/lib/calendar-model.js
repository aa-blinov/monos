// Pure calendar helpers for Daily Notes and due-date scheduling.

const DAILY_PATH_RE = /(?:^|\/)Daily\/(\d{4}-\d{2}-\d{2})\.md$/i;
const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})/;

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function isoDay(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function shiftIsoDay(iso, deltaDays) {
  const m = ISO_DAY_RE.exec(String(iso || ''));
  if (!m) return isoDay();
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + Number(deltaDays || 0));
  return isoDay(d);
}

export function dailyNotePathFor(iso) {
  const m = ISO_DAY_RE.exec(String(iso || ''));
  const day = m ? `${m[1]}-${m[2]}-${m[3]}` : isoDay();
  return `Daily/${day}.md`;
}

export function dailyDateFromPath(filePath) {
  const m = DAILY_PATH_RE.exec(String(filePath || '').replace(/^notes\//, ''));
  return m ? m[1] : '';
}

/**
 * Returns 42 calendar cells (6 rows x 7 columns, Monday first) for a given year/monthIndex (0-11).
 */
export function monthGrid(year, monthIndex, todayIso = isoDay()) {
  const first = new Date(year, monthIndex, 1);
  // JS getDay(): 0=Sun..6=Sat -> Monday-first offset 0=Mon..6=Sun
  const startOffset = (first.getDay() + 6) % 7;
  const cells = [];
  for (let i = 0; i < 42; i += 1) {
    const d = new Date(year, monthIndex, 1 - startOffset + i);
    const iso = isoDay(d);
    cells.push({
      iso,
      day: d.getDate(),
      monthIndex: d.getMonth(),
      year: d.getFullYear(),
      inMonth: d.getMonth() === monthIndex,
      isToday: iso === todayIso,
      isWeekend: d.getDay() === 0 || d.getDay() === 6,
    });
  }
  return cells;
}

export function mapNotesAndTasksByDay(notes = [], tasks = []) {
  const byDay = new Map();
  const ensure = (iso) => {
    if (!byDay.has(iso)) byDay.set(iso, { dailyNote: null, dueItems: [], hasOverdue: false });
    return byDay.get(iso);
  };
  for (const note of notes) {
    const dailyIso = dailyDateFromPath(note?.portablePath || note?.path || '');
    if (dailyIso) ensure(dailyIso).dailyNote = note;
  }
  for (const item of tasks) {
    const m = ISO_DAY_RE.exec(String(item?.due || ''));
    if (!m) continue;
    const day = `${m[1]}-${m[2]}-${m[3]}`;
    const bucket = ensure(day);
    bucket.dueItems.push(item);
    const done = Boolean(item.todoCompleted || (Array.isArray(item.tasks) && item.tasks.length > 0 && item.tasks.every((t) => t.checked)));
    if (!done && item.dueStatus === 'overdue') bucket.hasOverdue = true;
  }
  return byDay;
}
