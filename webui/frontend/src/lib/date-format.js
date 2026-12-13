/**
 * Dates the app writes: note names, titles and template placeholders.
 *
 * A date in a file name is read by a list of files, not by a person in a sentence: `2026-10-14`
 * sorts by year, then month, then day in every language and on every system, and it reads the
 * same everywhere. The day-first Russian habit (`14.10.2026`) sorts by day, then month, then
 * year — the whole journal of a year came out as the 1st of every month before the 2nd.
 *
 * Interface dates with a time are formatted by Intl: the Russian one reads as a phrase
 * (`19 окт. в 21:22`, see `interfaceDateTime`). Only a bare date — the one that may become a
 * file name — comes through here, and it is ISO in both languages.
 */

const pad = (value) => String(value).padStart(2, '0');

/** The date as it sorts: 2026-10-14. */
export function isoDate(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Month only, for the budget and other monthly notes: 2026-10. */
export function isoMonth(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
}

/**
 * Title stamp for quick and daily notes: the date, then the time. Dashes stand in
 * for the colons, which file names cannot hold, and the seconds keep two quick notes
 * made in the same minute apart.
 */
export function isoStamp(date = new Date()) {
  return `${isoDate(date)} ${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

const intlLocale = (locale) => (locale === 'ru' ? 'ru-RU' : locale === 'en' ? 'en-US' : locale || 'en-US');
const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/**
 * The date with the time the interface shows: "19 окт. в 21:22" in Russian, "Oct 19, 09:22 PM"
 * elsewhere. The Russian date reads as a phrase, so its parts are joined by hand instead of
 * by Intl's comma.
 *
 * @param {Date|string|number} value
 * @param {string} locale the interface language
 */
export function interfaceDateTime(value, locale = 'en') {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const options = { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };
  if (locale !== 'ru') return new Intl.DateTimeFormat(intlLocale(locale), options).format(date);
  const parts = new Intl.DateTimeFormat('ru-RU', options).formatToParts(date);
  const part = (type) => parts.find((item) => item.type === type)?.value || '';
  return `${part('day')} ${part('month')} в ${part('hour')}:${part('minute')}`;
}

/**
 * A short date for a card: "Today, 07:54", "Yesterday, 18:10", "12 Oct" within the year, "3 Mar 2025"
 * before it. The exact moment goes into the card's tooltip; on the card the day is what matters.
 *
 * @param {Date|string|number} value
 * @param {string} locale the interface language
 * @param {{ today: string, yesterday: string }} words
 * @param {Date} [now]
 */
export function relativeDay(value, locale, words, now = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (!value || Number.isNaN(date.getTime())) return '';
  const lang = intlLocale(locale);
  const time = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' }).format(date);
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  if (days === 0) return `${words.today}, ${time}`;
  if (days === 1) return `${words.yesterday}, ${time}`;
  const sameYear = date.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(lang, sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
}
