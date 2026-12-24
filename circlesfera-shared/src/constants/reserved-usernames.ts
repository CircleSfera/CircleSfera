/**
 * Names no Profile may take: a Profile's page is circlesfera.com/<username>,
 * so a name equal to the first part of an address of the app, of the API or
 * of a file the site serves would hide that page, or be hidden by it.
 * Refused when a Profile is created or renamed; a Profile that already has
 * one keeps it, and is only left out of what search engines may list.
 * The web app's routes are checked against this list by a test
 * (circlesfera-frontend, App.reserved.test).
 */
export const RESERVED_USERNAMES = [
  // Pages of the web app (circlesfera-frontend/src/App.tsx).
  'accounts',
  'admin',
  'advertising-terms',
  'audio',
  'create',
  'creator',
  'direct',
  'edits',
  'explore',
  'faq',
  'features',
  'forgot-password',
  'frames',
  'guidelines',
  'help',
  'legal-notice',
  'live',
  'login',
  'messages',
  'newsletter',
  'notifications',
  'onboarding',
  'p',
  'post',
  'pricing',
  'principles',
  'privacy',
  'profile',
  'report-illegal-content',
  'reset-password',
  'saved',
  'settings',
  'stories',
  'support',
  'tags',
  'terms',
  'verify-email',
  'waitlist',
  // Served by the proxy beside the app.
  'api',
  'uploads',
  'internal',
  'socket.io',
  'assets',
  'icons',
  'fonts',
  'email',
  'ffmpeg',
  '.well-known',
  'robots.txt',
  'sitemap.xml',
  'index.html',
  'favicon.png',
  'favicon.ico',
  'manifest.webmanifest',
  'service-worker.js',
  'ringtone.mp3',
] as const;

const RESERVED = new Set<string>(RESERVED_USERNAMES);

/** Whether `username` names an address of the site, whatever its case. */
export function isReservedUsername(username: string): boolean {
  return RESERVED.has(username.toLowerCase());
}
