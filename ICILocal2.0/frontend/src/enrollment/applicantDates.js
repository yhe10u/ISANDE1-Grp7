// The directory mixes plain dates (submittedAt) with zoned timestamps (updatedAt, requirementsUpdatedAt).

/** A plain `YYYY-MM-DD` is a local calendar day; `new Date()` alone would read it as UTC midnight and shift it. */
export function parseStamp(value) {
  if (!value) return null;
  const day = typeof value === 'string' && value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const date = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** The later of the application and checklist changes, falling back to the submission date. */
export function lastUpdated(row) {
  const changes = [row.updatedAt, row.requirementsUpdatedAt].map(parseStamp).filter(Boolean);
  return changes.length ? new Date(Math.max(...changes)) : parseStamp(row.submittedAt);
}

export const formatDay = date => (date ? date.toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' }) : '—');

export function formatMoment(value) {
  const date = parseStamp(value);
  return date ? date.toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
}

export function relativeDay(date, now = new Date()) {
  if (!date) return '—';
  const midnight = value => new Date(value.getFullYear(), value.getMonth(), value.getDate());
  // Rounded, so a 23 or 25 hour day around a clock change still counts as one.
  const days = Math.round((midnight(now) - midnight(date)) / 86400000);
  if (days === 0) return 'Today';
  return days === 1 ? 'Yesterday' : formatDay(date);
}
