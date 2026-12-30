// A note's due date is stored as `due: YYYY-MM-DD` (or `YYYY-MM-DDTHH:MM` when a
// reminder time is set) in its frontmatter. People type dates in the form their
// language uses, so the field accepts ISO and dotted dates with optional time and
// turns whatever parses into the stored form. Anything else is refused rather than guessed.
const ISO = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2}))?$/;
const DOTTED = /^(\d{1,2})[./](\d{1,2})[./](\d{4}|\d{2})(?:[T ](\d{1,2}):(\d{2}))?$/;

function daysIn(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * @param {string} text what the user typed into the field
 * @returns {{ ok: true, due: string } | { ok: false }} `due` is '' for an empty field
 */
export function parseDueInput(text) {
  const value = String(text ?? '').trim();
  if (!value) return { ok: true, due: '' };

  let year;
  let month;
  let day;
  let hour = null;
  let minute = null;
  const iso = value.match(ISO);
  if (iso) {
    year = Number(iso[1]);
    month = Number(iso[2]);
    day = Number(iso[3]);
    if (iso[4] !== undefined) {
      hour = Number(iso[4]);
      minute = Number(iso[5]);
    }
  } else {
    const dotted = value.match(DOTTED);
    if (!dotted) return { ok: false };
    day = Number(dotted[1]);
    month = Number(dotted[2]);
    year = dotted[3].length === 2 ? 2000 + Number(dotted[3]) : Number(dotted[3]);
    if (dotted[4] !== undefined) {
      hour = Number(dotted[4]);
      minute = Number(dotted[5]);
    }
  }

  if (month < 1 || month > 12 || day < 1 || day > daysIn(year, month)) return { ok: false };
  if (hour !== null && (hour < 0 || hour > 23 || minute < 0 || minute > 59)) return { ok: false };
  const pad = (n, size) => String(n).padStart(size, '0');
  const datePart = `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
  if (hour === null) return { ok: true, due: datePart };
  return { ok: true, due: `${datePart}T${pad(hour, 2)}:${pad(minute, 2)}` };
}

/** Split a stored due value into `{ date, time }` (`time` is '' when date-only). */
export function splitDueValue(due) {
  const value = String(due || '').trim();
  const iso = value.match(ISO);
  if (!iso) return { date: value, time: '' };
  const pad = (n, size = 2) => String(n).padStart(size, '0');
  const date = `${pad(iso[1], 4)}-${pad(iso[2])}-${pad(iso[3])}`;
  const time = iso[4] !== undefined ? `${pad(iso[4])}:${iso[5]}` : '';
  return { date, time };
}

/** Combine an ISO date and optional `HH:MM` time into stored due form. */
export function combineDueValue(date, time) {
  const d = String(date || '').trim();
  if (!d) return '';
  const t = String(time || '').trim();
  if (!t || !/^\d{1,2}:\d{2}$/.test(t) || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  const [h, m] = t.split(':').map(Number);
  if (h < 0 || h > 23 || m < 0 || m > 59) return d;
  return `${d}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * The stored date as the field shows it: dotted for Russian, ISO otherwise. A value that is
 * not a date is shown as it is, so a hand-edited frontmatter line stays visible.
 * @param {string} due
 * @param {string} [locale]
 * @returns {string}
 */
export function formatDueInput(due, locale = 'en') {
  const value = String(due || '');
  const iso = value.match(ISO);
  if (!iso) return value;
  const [, year, month, day, hour, minute] = iso;
  const base = locale === 'ru'
    ? `${day.padStart(2, '0')}.${month.padStart(2, '0')}.${year}`
    : `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  if (hour === undefined) return base;
  return `${base} ${hour.padStart(2, '0')}:${minute}`;
}
