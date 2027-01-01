/**
 * Shared recurring due-date rules for Monos Cloud API and frontend.
 */

export const RECURRENCE_RULES = Object.freeze([
  'daily',
  'weekdays',
  'weekly',
  'biweekly',
  'monthly',
  'yearly',
]);

const RECURRENCE_SET = new Set(RECURRENCE_RULES);
const DUE_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:([T ])(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

export function normalizeRepeat(value) {
  const clean = String(value ?? '').trim().toLowerCase();
  if (!clean) return '';
  if (clean === 'every day' || clean === 'ежедневно') return 'daily';
  if (clean === 'weekday' || clean === 'будни') return 'weekdays';
  if (clean === 'every week' || clean === 'еженедельно') return 'weekly';
  if (clean === 'fortnightly' || clean === '2w') return 'biweekly';
  if (clean === 'every month' || clean === 'ежемесячно') return 'monthly';
  if (clean === 'every year' || clean === 'annually' || clean === 'ежегодно') return 'yearly';
  return RECURRENCE_SET.has(clean) ? clean : '';
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function daysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate();
}

function formatDueParts(year, monthIndex, day, timeSuffix) {
  return `${year}-${pad2(monthIndex + 1)}-${pad2(day)}${timeSuffix}`;
}

function advanceOnce(parts, rule) {
  const { year, monthIndex, day, anchorDay } = parts;
  if (rule === 'daily') {
    const d = new Date(year, monthIndex, day + 1);
    return { year: d.getFullYear(), monthIndex: d.getMonth(), day: d.getDate(), anchorDay: d.getDate() };
  }
  if (rule === 'weekdays') {
    const d = new Date(year, monthIndex, day + 1);
    while (d.getDay() === 0 || d.getDay() === 6) {
      d.setDate(d.getDate() + 1);
    }
    return { year: d.getFullYear(), monthIndex: d.getMonth(), day: d.getDate(), anchorDay: d.getDate() };
  }
  if (rule === 'weekly' || rule === 'biweekly') {
    const step = rule === 'weekly' ? 7 : 14;
    const d = new Date(year, monthIndex, day + step);
    return { year: d.getFullYear(), monthIndex: d.getMonth(), day: d.getDate(), anchorDay: d.getDate() };
  }
  if (rule === 'monthly') {
    const totalMonths = year * 12 + monthIndex + 1;
    const nextYear = Math.floor(totalMonths / 12);
    const nextMonth = totalMonths % 12;
    const nextDay = Math.min(anchorDay, daysInMonth(nextYear, nextMonth));
    return { year: nextYear, monthIndex: nextMonth, day: nextDay, anchorDay };
  }
  if (rule === 'yearly') {
    const nextYear = year + 1;
    const nextDay = Math.min(anchorDay, daysInMonth(nextYear, monthIndex));
    return { year: nextYear, monthIndex, day: nextDay, anchorDay };
  }
  return parts;
}

/**
 * The day a monthly or yearly date belongs to when a short month pushed it back: 31 while the due date
 * says February 28. Empty when the date itself already says it, or when the person moved the date since.
 */
export function repeatDayFor(dueValue, repeat, chosenDay) {
  const rule = normalizeRepeat(repeat);
  const match = DUE_RE.exec(String(dueValue ?? '').trim());
  const chosen = Number(chosenDay);
  if (!match || (rule !== 'monthly' && rule !== 'yearly') || !Number.isInteger(chosen) || chosen > 31) return 0;
  const day = Number(match[3]);
  return chosen > day && day === daysInMonth(Number(match[1]), Number(match[2]) - 1) ? chosen : 0;
}

/**
 * Compute the next recurring due date strictly after today's calendar day
 * when the current due date is today or overdue, preserving any HH:MM suffix.
 * `repeatDay` is the day of the month the person chose (see `repeatDayFor`).
 */
export function nextRecurringDue(dueValue, repeat, now = new Date(), repeatDay = 0) {
  const rule = normalizeRepeat(repeat);
  const raw = String(dueValue ?? '').trim();
  if (!rule || !raw) return '';
  const match = DUE_RE.exec(raw);
  if (!match) return '';

  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  const check = new Date(year, monthIndex, day);
  if (
    Number.isNaN(check.getTime())
    || check.getFullYear() !== year
    || check.getMonth() !== monthIndex
    || check.getDate() !== day
  ) {
    return '';
  }

  const timeSuffix = match[5] !== undefined
    ? `${match[4] === ' ' ? ' ' : 'T'}${pad2(Number(match[5]))}:${match[6]}`
    : '';

  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  let parts = { year, monthIndex, day, anchorDay: repeatDayFor(dueValue, rule, repeatDay) || day };
  let guard = 0;
  do {
    parts = advanceOnce(parts, rule);
    guard += 1;
  } while (
    new Date(parts.year, parts.monthIndex, parts.day).getTime() <= todayStart
    && guard < 2000
  );
  return formatDueParts(parts.year, parts.monthIndex, parts.day, timeSuffix);
}
