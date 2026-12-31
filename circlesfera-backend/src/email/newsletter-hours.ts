export const NEWSLETTER_TIME_ZONE = 'Europe/Madrid';

// Newsletters leave by day: from the first hour, until the last one starts.
export const NEWSLETTERS_FROM = 9;
export const NEWSLETTERS_UNTIL = 22;

const hourFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: NEWSLETTER_TIME_ZONE,
  hour: '2-digit',
  hourCycle: 'h23',
});

/** Whether a newsletter may leave now. */
export function isNewsletterTime(now = new Date()): boolean {
  const hour = Number(hourFormat.format(now));
  return hour >= NEWSLETTERS_FROM && hour < NEWSLETTERS_UNTIL;
}
