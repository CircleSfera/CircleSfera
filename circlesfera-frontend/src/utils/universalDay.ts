const DAY_MS = 24 * 60 * 60 * 1000;

/** Today in universal time, as YYYY-MM-DD, or so many days from it. */
export function universalDay(daysFromNow = 0): string {
  return new Date(Date.now() + daysFromNow * DAY_MS).toISOString().slice(0, 10);
}

/** So many days after a day. */
export function addDays(day: string, days: number): string {
  return new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The days from one to the other, both included; 0 when they are no days. */
export function daysBetween(first: string, last: string): number {
  const days = Math.round((Date.parse(last) - Date.parse(first)) / DAY_MS) + 1;
  return Number.isFinite(days) ? Math.max(0, days) : 0;
}

/** A day (YYYY-MM-DD) as it is read, the same day wherever the reader is. */
export function formatUniversalDay(day: string, language: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(language, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}
