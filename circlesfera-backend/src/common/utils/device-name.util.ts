import type { Locale } from '@prisma/client';

// The first that matches names it: the browsers built on another one carry
// its name too, so they go before it.
const BROWSERS: [RegExp, string][] = [
  [/\bEdg(e|A|iOS)?\//, 'Edge'],
  [/\b(OPR|OPT|Opera)\//, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(Firefox|FxiOS)\//, 'Firefox'],
  [/\b(Chrome|CriOS)\//, 'Chrome'],
  [/\bVersion\/.*\bSafari\//, 'Safari'],
];

const SYSTEMS: [RegExp, string][] = [
  [/\biPhone\b/, 'iPhone'],
  [/\biPad\b/, 'iPad'],
  [/\bAndroid\b/, 'Android'],
  [/\bWindows\b/, 'Windows'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bMac OS X\b/, 'Mac'],
  [/\bLinux\b/, 'Linux'],
];

const JOINED: Record<Locale, string> = { en: ' on ', es: ' en ' };

function nameIn(list: [RegExp, string][], userAgent: string) {
  return list.find(([pattern]) => pattern.test(userAgent))?.[1];
}

/**
 * What a person would call the device that sent a request ("Chrome on
 * Windows"), read from its user agent, or nothing when it names none we know.
 * Only names of the lists above come out, never a part of what was sent: it
 * is safe to write in an email.
 */
export function deviceName(
  userAgent: string | null | undefined,
  locale: Locale,
): string | null {
  if (!userAgent) return null;
  const parts = [nameIn(BROWSERS, userAgent), nameIn(SYSTEMS, userAgent)];
  return parts.filter(Boolean).join(JOINED[locale]) || null;
}
