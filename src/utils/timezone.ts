/**
 * Returns today's date string in Asia/Tashkent timezone as 'YYYY-MM-DD'.
 *
 * All daily-limit logic must use Tashkent midnight as the boundary, not UTC.
 * UTC midnight is 05:00 in Tashkent, so using UTC would leave free users
 * locked out from 00:00–05:00 every night — exactly when evening speakers
 * are most active.
 */
export function tashkentToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tashkent',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

/**
 * Extracts the YYYY-MM-DD portion from a Date, ISO string, or date-only
 * string that came out of PostgreSQL's `date` column.
 *
 * Always returns the calendar date as stored — no timezone reinterpretation.
 */
export function dateToString(dateVal: any): string | null {
  if (!dateVal) return null;

  // A plain YYYY-MM-DD string from Postgres `date` column
  const str = String(dateVal);
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.slice(0, 10);
  }

  if (dateVal instanceof Date) {
    const iso = dateVal.toISOString();
    // DATE columns come back as midnight UTC — that *is* the intended date.
    if (iso.endsWith('T00:00:00.000Z')) {
      return iso.slice(0, 10);
    }
    // Timestamps with real time-of-day: convert to Tashkent calendar date
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Tashkent',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(dateVal);
  }

  const d = new Date(str);
  if (!isNaN(d.getTime())) {
    const iso = d.toISOString();
    if (iso.endsWith('T00:00:00.000Z')) {
      return iso.slice(0, 10);
    }
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Tashkent',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  }

  return str.slice(0, 10);
}
