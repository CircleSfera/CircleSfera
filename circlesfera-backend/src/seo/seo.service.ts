import { isFeatureSlug, isReservedUsername } from '@circlesfera/shared';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable } from '@nestjs/common';
import { type Prisma, Visibility } from '@prisma/client';
import type { Cache } from 'cache-manager';
import { CIRCLESFERA_HELPDESK_ORGANIZATION_ID } from '../helpdesk-host/circlesfera-helpdesk-host.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  SITEMAP_CACHE_PREFIX,
  SITEMAP_GENERATION_KEY,
} from './sitemap-cache.js';

// The youngest a person may be for a link to their Profile or post to show
// their content in its preview card (PD-095): a minor's content shows the
// plain CircleSfera card. An account without a date of birth is not known to
// be an adult, and shows the plain card too, as the ads rule reads it (PD-094).
export const LINK_PREVIEW_MIN_AGE = 18;

/**
 * The latest date of birth of someone `minAge` or older on `day`, as
 * `ageOn` counts (calendar dates at midnight UTC). On a day that the year of
 * birth does not have (29 February), the last day of that month.
 */
export function latestBirthDateOfAge(minAge: number, day: Date): Date {
  const year = day.getUTCFullYear() - minAge;
  const month = day.getUTCMonth();
  const date = new Date(Date.UTC(year, month, day.getUTCDate()));
  return date.getUTCMonth() === month
    ? date
    : new Date(Date.UTC(year, month + 1, 0));
}

// Midnight UTC of the day after `date`.
const dayAfter = (date: Date) =>
  new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1),
  );

// A shared link shows the content of a Profile only when anyone with an
// account could open it and it is fit for a card outside CircleSfera
// (PD-095): a public Profile of an adult, on an account that is active, not
// deactivated, deleted, banned or a Test Account, and not banned or suspended
// itself. Everything else shows the plain CircleSfera card. The same rule
// says which Profiles search engines may list (PD-095, amended 2026-11-29,
// "like Instagram"): name, username, bio and photo of every such Profile.
function previewProfileWhere(now: Date): Prisma.ProfileWhereInput {
  return {
    privacyLevel: Visibility.PUBLIC,
    isAccountBanned: false,
    OR: [{ suspendedUntil: null }, { suspendedUntil: { lte: now } }],
    user: {
      isActive: true,
      deletedAt: null,
      deactivatedAt: null,
      isRootBanned: false,
      isTestAccount: false,
      // Before midnight after the latest date of birth, so the whole of
      // that day counts: dates of birth written before they were kept as
      // a day carry a time.
      dateOfBirth: {
        lt: dayAfter(latestBirthDateOfAge(LINK_PREVIEW_MIN_AGE, now)),
      },
    },
  };
}

// And of a post: public, published, for every age, and not removed, hidden,
// flagged, deleted or archived, by such a Profile.
function previewPostWhere(now: Date): Prisma.PostWhereInput {
  return {
    visibility: Visibility.PUBLIC,
    moderationStatus: 'VISIBLE',
    contentRating: 'GENERAL',
    deletedAt: null,
    archivedAt: null,
    scheduledStatus: 'PUBLISHED',
    profile: previewProfileWhere(now),
  };
}

// The site map lists CircleSfera's own pages and the Profiles search engines
// may list (PD-095). Posts are not listed, and their pages say not to be.
export const SITEMAP_KINDS = ['pages', 'profiles'] as const;
export type SitemapKind = (typeof SITEMAP_KINDS)[number];

// A sitemap file may hold 50,000 addresses; each part here holds fewer, so
// that one request to this public route reads a bounded number of rows.
export const SITEMAP_PART_SIZE = 10_000;

// The index and each part of Profiles are kept in the cache for an hour,
// under a generation that a change of who may be listed retires
// (sitemap-cache.ts). The generation itself outlives them.
export { SITEMAP_CACHE_PREFIX, SITEMAP_GENERATION_KEY };
export const SITEMAP_CACHE_TTL_MS = 60 * 60 * 1000;
const SITEMAP_GENERATION_TTL_MS = 24 * SITEMAP_CACHE_TTL_MS;

const SITE = 'https://circlesfera.com';

// The pages search engines may list, with how often they change (PD-095):
// the landing, pricing, features, principles, the help centre, the legal
// pages, and where to sign in or up.
const STATIC_PAGES = [
  { path: '/', changefreq: 'daily', priority: '1.0' },
  { path: '/pricing', changefreq: 'weekly', priority: '0.8' },
  { path: '/features', changefreq: 'weekly', priority: '0.8' },
  { path: '/principles', changefreq: 'monthly', priority: '0.7' },
  { path: '/help', changefreq: 'weekly', priority: '0.7' },
  { path: '/terms', changefreq: 'monthly', priority: '0.4' },
  { path: '/privacy', changefreq: 'monthly', priority: '0.4' },
  { path: '/guidelines', changefreq: 'monthly', priority: '0.4' },
  { path: '/accounts/login', changefreq: 'monthly', priority: '0.5' },
  { path: '/accounts/signup', changefreq: 'monthly', priority: '0.5' },
];

// The address without its query, its fragment or trailing slashes. The
// slashes are cut by hand: a regular expression on an address anyone can
// send would be slow on a long run of them.
function barePath(requestedPath: string): string {
  const bare = sanitizeSitePath(requestedPath).split(/[?#]/)[0];
  let end = bare.length;
  while (end > 1 && bare[end - 1] === '/') end--;
  return bare.slice(0, end);
}

// Whether search engines may list one of CircleSfera's own pages: those
// above and the page of a feature that has one. An article of the help
// centre is listed when it is published (read from the database, see
// helpArticleSlug), and a Profile's page when the Profile may be; any other
// address, a post among them, is marked not to be listed.
export function isIndexablePath(requestedPath: string): boolean {
  const path = barePath(requestedPath);
  if (STATIC_PAGES.some((p) => p.path === path)) return true;
  const feature = /^\/features\/([^/]+)$/.exec(path)?.[1];
  return feature !== undefined && isFeatureSlug(feature);
}

// The slug of a help centre article an address names, shaped as the help
// desk writes them, or null.
const HELP_SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export function helpArticleSlug(requestedPath: string): string | null {
  const slug = /^\/help\/([^/]+)$/.exec(barePath(requestedPath))?.[1];
  return slug && slug.length <= 120 && HELP_SLUG.test(slug) ? slug : null;
}

// The start of a caption or a bio, for a preview card.
function startOf(text: string, length: number): string {
  return text.length > length ? `${text.substring(0, length)}...` : text;
}

// The plain CircleSfera card: what a link shows when its Profile or post may
// not be previewed, or does not exist. It names no one.
export const PLAIN_CARD_SVG = `<svg width="1200" height="630" viewBox="0 0 1200 630" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="bgGradPlain" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#0B0F19" />
          <stop offset="100%" stop-color="#111827" />
        </linearGradient>
        <linearGradient id="brandGradPlain" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#0EA5E9" />
          <stop offset="100%" stop-color="#6366F1" />
        </linearGradient>
      </defs>
      <rect width="1200" height="630" fill="url(#bgGradPlain)" />
      <rect x="0" y="0" width="1200" height="8" fill="url(#brandGradPlain)" />
      <text x="600" y="320" font-family="Inter, sans-serif" font-size="72" font-weight="900" fill="url(#brandGradPlain)" text-anchor="middle">CircleSfera</text>
      <text x="600" y="380" font-family="Inter, sans-serif" font-size="28" fill="#9CA3AF" text-anchor="middle">Sign in to see it on CircleSfera</text>
    </svg>`;

// Where each part is published: at the root of the site, so that it may list
// any address of the site (a sitemap lists only addresses under its own
// folder) and is not under /api/, which robots.txt closes.
export const sitemapPartUrl = (kind: SitemapKind, page: number) =>
  `${SITE}/sitemap-${kind}-${page}.xml`;

const day = (date: Date) => date.toISOString().split('T')[0];

function urlEntry(
  loc: string,
  changefreq: string,
  priority: string,
  lastmod?: Date,
) {
  return `  <url>
    <loc>${escapeMarkup(loc)}</loc>
${lastmod ? `    <lastmod>${day(lastmod)}</lastmod>\n` : ''}    <changefreq>${changefreq}</changefreq>
    <priority>${priority}</priority>
  </url>
`;
}

const urlset = (entries: string[]) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.join('')}</urlset>`;

function escapeMarkup(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const USERNAME_PATTERN = /^[A-Za-z0-9._]{3,30}$/;

// The username a Profile's page names: the one part of the address, when it
// may be a username and is not an address of the site (RESERVED_USERNAMES,
// compared whole: /explorer.mike and /apiary are Profiles).
export function profileSegment(path: string): string | null {
  const bare = path.split(/[?#]/)[0];
  const segment = /^\/([^/]+)\/?$/.exec(bare)?.[1];
  if (!segment || !USERNAME_PATTERN.test(segment)) return null;
  return isReservedUsername(segment) ? null : segment;
}

// A case-insensitive `equals` is a LIKE in the database, where `_` and `%`
// match any character: they are escaped so that `john_doe` never finds
// `john.doe`.
const escapeLike = (value: string) => value.replace(/[\\%_]/g, '\\$&');

// Only same-origin absolute paths are echoed into the page. Anything else
// (scheme-relative, userinfo tricks, control characters) falls back to the home
// page instead of being reflected.
function sanitizeSitePath(path: string): string {
  if (!path.startsWith('/') || path.startsWith('//')) return '/';
  for (const char of path) {
    if (char === '\\' || char.charCodeAt(0) < 0x20) return '/';
  }
  return path;
}

@Injectable()
export class SeoService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {}

  // The generation the site map's entries are kept under (sitemap-cache.ts):
  // the one in the cache, or a new one when it was dropped; null when the
  // cache cannot be reached.
  private async generation(): Promise<string | null> {
    try {
      const current = await this.cache.get<string>(SITEMAP_GENERATION_KEY);
      if (typeof current === 'string' && current) return current;
      const next = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      await this.cache.set(
        SITEMAP_GENERATION_KEY,
        next,
        SITEMAP_GENERATION_TTL_MS,
      );
      return next;
    } catch {
      return null;
    }
  }

  // What the site map reads from the database is kept for an hour: search
  // engines fetch it often, and a part read at a large offset is costly. An
  // empty answer is not kept: the part it stands for may have Profiles at
  // the next request.
  private async cached(
    key: string,
    build: () => Promise<string>,
  ): Promise<string> {
    const generation = await this.generation();
    // Without the cache the site map is read from the database, and nothing
    // is kept that no drop of the generation could retire.
    if (generation === null) return build();
    const fullKey = `${SITEMAP_CACHE_PREFIX}${generation}:${key}`;
    try {
      const hit = await this.cache.get<string>(fullKey);
      if (typeof hit === 'string') return hit;
    } catch {
      // Without the cache the site map is read from the database.
    }
    const value = await build();
    if (!value) return value;
    try {
      await this.cache.set(fullKey, value, SITEMAP_CACHE_TTL_MS);
    } catch {
      // Served all the same; read again next time.
    }
    return value;
  }

  // How many Profiles the site map lists. The index and the parts read this
  // one cached count, so they agree for the same hour, and a part past it is
  // answered without reading the database or keeping anything.
  private async listedProfiles(): Promise<number> {
    const count = await this.cached('count', async () =>
      String(
        await this.prisma.profile.count({
          where: previewProfileWhere(new Date()),
        }),
      ),
    );
    return Number(count) || 0;
  }

  // The site map index: the part of CircleSfera's own pages, then as many
  // parts of listable Profiles as they fill.
  async generateSitemapIndex(): Promise<string> {
    const profiles = await this.listedProfiles();
    return this.cached(`index:${profiles}`, async () => {
      const parts = [
        sitemapPartUrl('pages', 1),
        ...Array.from(
          { length: Math.ceil(profiles / SITEMAP_PART_SIZE) },
          (_, i) => sitemapPartUrl('profiles', i + 1),
        ),
      ];
      return `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${parts.map((loc) => `  <sitemap>\n    <loc>${loc}</loc>\n  </sitemap>\n`).join('')}</sitemapindex>`;
    });
  }

  // One part of the site map, or null when there is no such part. Profiles
  // are read in a fixed order (oldest first): a new one goes to the last
  // part, but one that leaves (made private, deleted, sanctioned) moves the
  // later ones back a place, so a Profile may change parts. A Profile named
  // like an address of the site is left out (its page is that address).
  async generateSitemapPart(
    kind: SitemapKind,
    page: number,
  ): Promise<string | null> {
    if (!Number.isInteger(page) || page < 1) return null;
    if (kind === 'pages') {
      if (page !== 1) return null;
      return urlset(
        STATIC_PAGES.map((p) =>
          urlEntry(`${SITE}${p.path}`, p.changefreq, p.priority),
        ),
      );
    }
    if (kind !== 'profiles') return null;

    // A part past the end is not a part: nothing is read or kept for it, so
    // asking for any page number cannot fill the cache.
    const profiles = await this.listedProfiles();
    if (page > Math.ceil(profiles / SITEMAP_PART_SIZE)) return null;

    const part = await this.cached(`profiles:${page}`, async () => {
      const rows = await this.prisma.profile.findMany({
        where: previewProfileWhere(new Date()),
        select: { username: true, updatedAt: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * SITEMAP_PART_SIZE,
        take: SITEMAP_PART_SIZE,
      });
      if (rows.length === 0) return '';
      // Not kept when empty (see cached): this part may fill again.
      return urlset(
        rows
          .filter((r) => !isReservedUsername(r.username))
          .map((r) =>
            urlEntry(`${SITE}/${r.username}`, 'daily', '0.7', r.updatedAt),
          ),
      );
    });
    return part || null;
  }

  // The Profile named `username`, whatever its case, when the preview may
  // show it. Compared again by value: no pattern ever finds another name.
  private async findPreviewProfile(username: string, now: Date) {
    const profile = await this.prisma.profile.findFirst({
      where: {
        username: { equals: escapeLike(username), mode: 'insensitive' },
        ...previewProfileWhere(now),
      },
    });
    return profile &&
      profile.username.toLowerCase() === username.toLowerCase() &&
      !isReservedUsername(profile.username)
      ? profile
      : null;
  }

  // Whether CircleSfera's help centre publishes an article at this slug, in
  // some language (as the help centre itself answers it: published only).
  private async isPublishedHelpArticle(slug: string): Promise<boolean> {
    const found = await this.prisma.helpdeskArticle.count({
      where: {
        organizationId: CIRCLESFERA_HELPDESK_ORGANIZATION_ID,
        slug,
        status: 'PUBLISHED',
        texts: { some: {} },
      },
    });
    return found > 0;
  }

  // Crawlers may still fetch every address: a post or any page not to be
  // listed answers with a "noindex" (meta and X-Robots-Tag) rather than being
  // closed here, so that link previews, which read robots.txt too, still
  // find their card.
  // The closed pages are closed with what is under them, never by prefix
  // alone: /settings would also close the Profile /settingsfan.
  generateRobotsTxt(): string {
    const baseUrl = 'https://circlesfera.com';
    const closed = ['settings', 'wallet', 'admin', 'messages']
      .map((page) => `Disallow: /${page}$\nDisallow: /${page}/\n`)
      .join('');
    return `User-agent: *
Allow: /
${closed}Disallow: /api/
Allow: /api/v1/og-image/

Sitemap: ${baseUrl}/sitemap.xml
`;
  }

  // The page a crawler or a link preview reads for an address of the site,
  // and whether search engines may list it. A public post or Profile of an
  // adult shows its card (image, author and the start of the caption or
  // bio, and no count); anything else shows the plain CircleSfera card
  // (PD-095). Listed: CircleSfera's own pages and such a Profile; every
  // other address, a post among them, carries "noindex".
  async generateOpenGraphPage(
    requestedPath: string,
  ): Promise<{ html: string; indexable: boolean }> {
    const baseUrl = 'https://circlesfera.com';
    const path = sanitizeSitePath(requestedPath);
    let indexable = isIndexablePath(path);
    let canonicalUrl: string | undefined;
    const fallbackImage = 'https://circlesfera.com/assets/og-default.jpg';
    const now = new Date();

    // Default meta tags
    let title = 'CircleSfera - The Next-Gen Social Network';
    let description = 'Connect and share your content on CircleSfera.';
    let imageUrl = fallbackImage;

    try {
      const helpSlug = helpArticleSlug(path);
      // An article of the help centre: listed when it is published. A
      // draft, or an address that names nothing, is not.
      if (helpSlug) {
        indexable = await this.isPublishedHelpArticle(helpSlug);
      }
      // 1. Post Route Match: /p/:id
      else if (path.startsWith('/p/')) {
        const postId = path.split('/p/')[1]?.split('?')[0];
        if (postId) {
          const post = await this.prisma.post.findFirst({
            where: { id: postId, ...previewPostWhere(now) },
            include: { profile: true },
          });

          if (post) {
            title = post.caption
              ? `${post.profile?.fullName || post.profile?.username} on CircleSfera: "${post.caption.substring(0, 50)}..."`
              : `Post by ${post.profile?.fullName || post.profile?.username}`;
            description = post.caption
              ? startOf(post.caption, 100)
              : description;

            // Point to dynamic OpenGraph image generator endpoint
            imageUrl = `${baseUrl}/api/v1/og-image/post/${encodeURIComponent(post.id)}`;
          }
        }
      }
      // 2. A Profile's page: /<username>, one part that may be a username
      // and is not an address of the site.
      else {
        const username = profileSegment(path);
        const profile = username
          ? await this.findPreviewProfile(username, now)
          : null;

        if (profile) {
          // Listed only at its own address: exactly its name, with no
          // query. Any other spelling (/ANA, /ana/, /ana?x=1) shows the same
          // card, points to that address and is not listed.
          indexable = path === `/${profile.username}`;
          canonicalUrl = `${baseUrl}/${profile.username}`;
          title = `${profile.fullName || profile.username} (@${profile.username}) | CircleSfera`;
          description = profile.bio
            ? startOf(profile.bio, 100)
            : `@${profile.username} on CircleSfera.`;

          // Point to dynamic OpenGraph image generator endpoint
          imageUrl = `${baseUrl}/api/v1/og-image/profile/${encodeURIComponent(profile.username)}`;
        }
      }
    } catch (error) {
      console.error('Error generating OG metadata:', error);
      // Fallback to default metadata on error
    }

    const safeTitle = escapeMarkup(title);
    const safeDescription = escapeMarkup(description);
    const safeImage = escapeMarkup(imageUrl);
    const pageUrl = `${baseUrl}${path}`;
    const safeUrl = escapeMarkup(canonicalUrl ?? pageUrl);
    const redirectTarget = JSON.stringify(pageUrl).replace(/</g, '\\u003c');

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="utf-8">
${indexable ? '' : '    <meta name="robots" content="noindex">\n'}${canonicalUrl ? `    <link rel="canonical" href="${safeUrl}">\n` : ''}    <title>${safeTitle}</title>
    <meta name="description" content="${safeDescription}">
    
    <!-- Open Graph meta tags -->
    <meta property="og:type" content="website">
    <meta property="og:url" content="${safeUrl}">
    <meta property="og:title" content="${safeTitle}">
    <meta property="og:description" content="${safeDescription}">
    <meta property="og:image" content="${safeImage}">

    <!-- Twitter Card meta tags -->
    <meta property="twitter:card" content="summary_large_image">
    <meta property="twitter:url" content="${safeUrl}">
    <meta property="twitter:title" content="${safeTitle}">
    <meta property="twitter:description" content="${safeDescription}">
    <meta property="twitter:image" content="${safeImage}">
</head>
<body>
    <p>CircleSfera preview. Redirecting...</p>
    <script>window.location.replace(${redirectTarget});</script>
</body>
</html>`;
    return { html, indexable };
  }

  // Dynamically renders a 1200x630 SVG OpenGraph Card for a Post: the
  // author's name and username and the start of the caption, no count and no
  // mark (PD-095); the plain CircleSfera card for a post that may not be
  // previewed.
  async generatePostOgImage(postId: string): Promise<string> {
    const post = await this.prisma.post.findFirst({
      where: { id: postId, ...previewPostWhere(new Date()) },
      include: { profile: true },
    });
    if (!post) return PLAIN_CARD_SVG;

    const authorName = escapeMarkup(
      post.profile?.fullName || post.profile?.username || 'CircleSfera User',
    );
    const username = escapeMarkup(post.profile?.username || 'user');
    const caption = escapeMarkup(
      post.caption
        ? startOf(post.caption, 90)
        : 'Visual content on CircleSfera',
    );

    return `<svg width="1200" height="630" viewBox="0 0 1200 630" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#0B0F19" />
          <stop offset="100%" stop-color="#111827" />
        </linearGradient>
        <linearGradient id="accentGrad" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#0EA5E9" />
          <stop offset="100%" stop-color="#6366F1" />
        </linearGradient>
      </defs>
      <rect width="1200" height="630" fill="url(#bgGrad)" />
      <rect x="0" y="0" width="1200" height="8" fill="url(#accentGrad)" />
      <rect x="60" y="60" width="1080" height="510" rx="24" fill="#1F2937" fill-opacity="0.5" stroke="#374151" stroke-width="2" />
      <circle cx="130" cy="140" r="40" fill="#0EA5E9" fill-opacity="0.3" />
      <text x="130" y="150" font-family="Inter, sans-serif" font-size="32" font-weight="bold" fill="#0EA5E9" text-anchor="middle">${username[0].toUpperCase()}</text>
      <text x="190" y="135" font-family="Inter, sans-serif" font-size="28" font-weight="bold" fill="#FFFFFF">${authorName}</text>
      <text x="190" y="165" font-family="Inter, sans-serif" font-size="20" fill="#9CA3AF">@${username}</text>
      <text x="100" y="270" font-family="Inter, sans-serif" font-size="32" font-weight="500" fill="#F3F4F6">"${caption}"</text>
      <text x="1020" y="520" font-family="Inter, sans-serif" font-size="24" font-weight="900" fill="url(#accentGrad)" text-anchor="end">CircleSfera</text>
    </svg>`;
  }

  // Dynamically renders a 1200x630 SVG OpenGraph Card for a Profile: its
  // name, username and the start of its bio, no count (PD-095); the plain
  // CircleSfera card for one that may not be previewed.
  async generateProfileOgImage(username: string): Promise<string> {
    const profile = USERNAME_PATTERN.test(username)
      ? await this.findPreviewProfile(username, new Date())
      : null;
    if (!profile) return PLAIN_CARD_SVG;

    const fullName = escapeMarkup(profile.fullName || profile.username);
    const userHandle = escapeMarkup(profile.username);
    const bio = escapeMarkup(
      profile.bio
        ? startOf(profile.bio, 100)
        : `Explore @${profile.username} profile on CircleSfera.`,
    );

    return `<svg width="1200" height="630" viewBox="0 0 1200 630" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="bgGradProfile" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#0B0F19" />
          <stop offset="100%" stop-color="#1F2937" />
        </linearGradient>
        <linearGradient id="brandGrad" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#38BDF8" />
          <stop offset="100%" stop-color="#818CF8" />
        </linearGradient>
      </defs>
      <rect width="1200" height="630" fill="url(#bgGradProfile)" />
      <rect x="60" y="60" width="1080" height="510" rx="24" fill="#111827" fill-opacity="0.8" stroke="#374151" stroke-width="2" />
      <circle cx="160" cy="180" r="55" fill="url(#brandGrad)" />
      <text x="160" y="195" font-family="Inter, sans-serif" font-size="44" font-weight="bold" fill="#FFFFFF" text-anchor="middle">${userHandle[0].toUpperCase()}</text>
      <text x="240" y="170" font-family="Inter, sans-serif" font-size="36" font-weight="bold" fill="#FFFFFF">${fullName}</text>
      <text x="240" y="205" font-family="Inter, sans-serif" font-size="24" fill="#38BDF8">@${userHandle}</text>
      <text x="100" y="300" font-family="Inter, sans-serif" font-size="26" font-weight="400" fill="#D1D5DB">"${bio}"</text>
      <text x="1020" y="520" font-family="Inter, sans-serif" font-size="24" font-weight="900" fill="url(#brandGrad)" text-anchor="end">CircleSfera</text>
    </svg>`;
  }
}
