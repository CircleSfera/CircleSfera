import { readFileSync } from 'node:fs';
import { isFeatureSlug, isReservedUsername } from '@circlesfera/shared';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma, Visibility } from '@prisma/client';
import type { Cache } from 'cache-manager';
import sharp from 'sharp';
import {
  usernameEquals,
  withUsername,
} from '../common/utils/like-filter.util.js';
import { safeFetchMedia } from '../common/utils/safe-media-fetcher.js';
import { Semaphore } from '../common/utils/semaphore.js';
import { CIRCLESFERA_HELPDESK_ORGANIZATION_ID } from '../helpdesk-host/circlesfera-helpdesk-host.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { UploadsService } from '../uploads/uploads.service.js';
import { OgImageCache } from './og-image-cache.js';
import {
  LINK_PREVIEW_MIN_AGE,
  ofAgeBornBefore,
  postsInSearchEnginesInForce,
  SEARCH_ENGINE_POST_ACCOUNT_TYPES,
} from './search-engine-posts.js';
import {
  SITEMAP_CACHE_PREFIX,
  SITEMAP_GENERATION_KEY,
} from './sitemap-cache.js';

// The age rule lives with the rule of posts in search engines, which the
// settings read too.
export {
  LINK_PREVIEW_MIN_AGE,
  latestBirthDateOfAge,
} from './search-engine-posts.js';

// A shared link shows the content of a Profile only when anyone with an
// account could open it and it is fit for a card outside CircleSfera
// (PD-095): a public Profile of someone 18 or older, on an account that is active, not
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
      dateOfBirth: { lt: ofAgeBornBefore(now) },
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

// Whether the Profile `profile` of the account `user` (aliases of the query)
// would have its posts listed: the Profile rule above, as SQL, and a
// Creator or Business Profile that allows it (postsInSearchEngines, on by
// default). True or false, never NULL (an account without a date of birth
// is false), so that it can be negated.
function listedProfileSql(profile: string, user: string, now: Date) {
  const p = Prisma.raw(profile);
  const u = Prisma.raw(user);
  const kinds = Prisma.join(
    SEARCH_ENGINE_POST_ACCOUNT_TYPES.map(
      (kind) => Prisma.sql`${kind}::"AccountType"`,
    ),
  );
  return Prisma.sql`COALESCE((
    ${p}."privacyLevel" = 'PUBLIC'
    AND ${p}."isAccountBanned" = false
    AND (${p}."suspendedUntil" IS NULL OR ${p}."suspendedUntil" <= ${now})
    AND ${u}."isActive" = true
    AND ${u}."deletedAt" IS NULL
    AND ${u}."deactivatedAt" IS NULL
    AND ${u}."isRootBanned" = false
    AND ${u}."isTestAccount" = false
    AND ${u}."dateOfBirth" < ${ofAgeBornBefore(now)}
    AND ${p}."accountType" IN (${kinds})
    AND ${p}."postsInSearchEngines" = true
  ), false)`;
}

// The day an account born on `dateOfBirth` turns 18, as latestBirthDateOfAge
// counts: the same day and month 18 years on, in UTC calendar days (a date
// of birth with a time counts as its day). Born on 29 February, a year
// without that day turns it into 1 March: the day of the month is added to
// the first of the month, never cut to its last day as an interval would.
function eighteenthBirthdaySql(user: string) {
  const born = Prisma.sql`${Prisma.raw(user)}."dateOfBirth"::date`;
  // A constant of the code, never a value anyone sends.
  const years = Prisma.raw(`interval '${LINK_PREVIEW_MIN_AGE} years'`);
  return Prisma.sql`((date_trunc('month', ${born}) + ${years})::date + (extract(day from ${born})::int - 1))`;
}

// The posts search engines may list (PD-095, amended 2026-12, as Instagram
// since 10 July 2025): a post the preview may show, by a Profile whose posts
// are listed (listedProfileSql), which automatic moderation has passed (an
// edited caption or cover waits for it again), made on or after its
// author's 18th birthday, and with no accepted collaborator whose own posts
// would not be listed or who was under 18 on the day the post was made
// (the same birthday arithmetic as the author's). And none at all before the Privacy Policy that says
// so is in force (postsInSearchEnginesInForce, on the `now` given). Never a
// Personal Profile's post, a story or a comment. One rule, as the FROM and
// WHERE of a query on `posts p`: the site map counts and reads its parts
// with it, and a post's page asks it of its one post, so they cannot
// disagree. SQL because the age at the post's date
// compares two tables' columns, which a Prisma filter cannot; the window is
// still read by the database, so the parts stay exact.
export function indexablePostsSql(now: Date): Prisma.Sql {
  return Prisma.sql`FROM "posts" p
    JOIN "profiles" pr ON pr.id = p."profileId"
    JOIN "users" u ON u.id = pr."userId"
    WHERE p."visibility" = 'PUBLIC'
      AND p."moderationStatus" = 'VISIBLE'
      AND p."contentRating" = 'GENERAL'
      AND p."deletedAt" IS NULL
      AND p."archivedAt" IS NULL
      AND p."scheduledStatus" = 'PUBLISHED'
      AND p."moderationPassedAt" IS NOT NULL
      AND ${listedProfileSql('pr', 'u', now)}
      AND p."createdAt" >= ${eighteenthBirthdaySql('u')}
      AND NOT EXISTS (
        SELECT 1 FROM "post_collaborators" c
        JOIN "profiles" cp ON cp.id = c."profileId"
        JOIN "users" cu ON cu.id = cp."userId"
        WHERE c."postId" = p.id
          AND c."status" = 'ACCEPTED'
          AND NOT COALESCE((
            ${listedProfileSql('cp', 'cu', now)}
            AND p."createdAt" >= ${eighteenthBirthdaySql('cu')}
          ), false)
      )
      AND ${Prisma.raw(postsInSearchEnginesInForce(now) ? 'TRUE' : 'FALSE')}`;
}

// The site map lists CircleSfera's own pages, the Profiles search engines
// may list and the posts they may list (PD-095). Every other post's page
// says not to be listed.
export const SITEMAP_KINDS = ['pages', 'profiles', 'posts'] as const;
export type SitemapKind = (typeof SITEMAP_KINDS)[number];

// A sitemap file may hold 50,000 addresses; each part here holds fewer, so
// that one request to this public route reads a bounded number of rows.
export const SITEMAP_PART_SIZE = 10_000;

// The index and each part of Profiles or posts are kept in the cache for an hour,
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
// helpArticleSlug), a Profile's page when the Profile may be, and a post's
// page when the post may be (indexablePostsSql); any other address is
// marked not to be listed.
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

// The size of every preview card image, as link previews draw them.
export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;

// A preview card image and what it is.
export interface OgImage {
  body: Buffer;
  contentType: 'image/jpeg' | 'image/png';
}

// The plain CircleSfera card: what a link shows when its Profile or post may
// not be previewed, does not exist or has no picture, and what every other
// page shows. It names no one. A picture kept with the code
// (scripts/make-og-plain-card.ts), not drawn here: the server has no fonts
// to draw the wordmark with. Read once, when the server starts.
export const PLAIN_CARD: OgImage = {
  body: readFileSync(new URL('./og-plain-card.png', import.meta.url)),
  contentType: 'image/png',
};
export const PLAIN_CARD_URL = `${SITE}/api/v1/og-image/plain`;

// A card drawn from a picture is kept for ten minutes, by the address of the
// picture and how it is drawn: the rule of who may be previewed is still
// read on every request, the picture is not drawn again. A picture that
// could not be drawn is kept as such, so that it is not read again each time.
// Kept in this server's memory (OgImageCache), at most 32 MB and 500 cards.
export const OG_IMAGE_CACHE_TTL_MS = 10 * 60 * 1000;
export const OG_IMAGE_CACHE_MAX_BYTES = 32 * 1024 * 1024;
export const OG_IMAGE_CACHE_MAX_ENTRIES = 500;

// What is read to draw a card: a picture of the server's own storage, of a
// kind and size the uploads accept, read one or two at a time.
const OG_SOURCE_MAX_BYTES = 20 * 1024 * 1024;
const OG_SOURCE_MAX_PIXELS = 8192 ** 2;
const OG_SOURCE_TIMEOUT_MS = 5_000;
const OG_SOURCE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/gif',
];
// Two cards are drawn at a time. At most 20 requests wait for their turn,
// each for 3 seconds at most; beyond that the plain card is answered at once.
const OG_RENDER_CONCURRENCY = 2;
export const OG_RENDER_MAX_WAITING = 20;
export const OG_RENDER_MAX_WAIT_MS = 3_000;
// The app's background (--surface-base in circlesfera-frontend/src/index.css).
const BRAND_DARK = '#030303';

type OgVariant = 'post' | 'profile';

// The cover the server made for a video it keeps, beside the stream, in the
// folder named after the video (LocalStorageProvider.storeHlsArtifacts).
const LOCAL_VIDEO_COVER =
  /^\/uploads\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/thumb\.jpg$/i;

// The picture of a post's card: the post's first picture, or the cover of
// its first video. Nothing for any other kind.
function pictureOf(media: {
  type: string;
  url: string;
  standardUrl: string | null;
  thumbnailUrl: string | null;
  coverImageUrl: string | null;
}): string | null {
  if (media.type === 'image') return media.standardUrl ?? media.url;
  if (media.type === 'video') return media.coverImageUrl ?? media.thumbnailUrl;
  return null;
}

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
  private readonly logger = new Logger(SeoService.name);
  private readonly renders = new Semaphore(OG_RENDER_CONCURRENCY);
  private readonly cards = new OgImageCache(
    OG_IMAGE_CACHE_MAX_BYTES,
    OG_IMAGE_CACHE_MAX_ENTRIES,
    OG_IMAGE_CACHE_TTL_MS,
  );

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
    @Inject(UploadsService) private readonly uploads: UploadsService,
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

  // How many Profiles, or posts, the site map lists. The index and the parts
  // read this one cached count, so they agree for the same hour, and a part
  // past it is answered without reading the database or keeping anything.
  private async listed(kind: 'profiles' | 'posts'): Promise<number> {
    const now = new Date();
    // The count of posts is kept under whether posts may be listed yet: a
    // count of none kept the hour before the day they may be is not read
    // once it has come.
    const postsKey = postsInSearchEnginesInForce(now)
      ? 'posts:count'
      : 'posts:count:before-in-force';
    const count =
      kind === 'profiles'
        ? await this.cached('count', async () =>
            String(
              await this.prisma.profile.count({
                where: previewProfileWhere(now),
              }),
            ),
          )
        : await this.cached(postsKey, async () => {
            const [row] = await this.prisma.$queryRaw<{ n: bigint }[]>`
              SELECT count(*) AS n ${indexablePostsSql(now)}`;
            return String(row?.n ?? 0);
          });
    return Number(count) || 0;
  }

  // Whether search engines may list this one post: the same rule the site
  // map is read with (indexablePostsSql).
  private async isIndexablePost(postId: string, now: Date): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT p.id ${indexablePostsSql(now)} AND p.id = ${postId}`;
    return rows.length > 0;
  }

  // The site map index: the part of CircleSfera's own pages, then as many
  // parts of listable Profiles, and of listable posts, as they fill.
  async generateSitemapIndex(): Promise<string> {
    const profiles = await this.listed('profiles');
    const posts = await this.listed('posts');
    const partsOf = (kind: SitemapKind, count: number) =>
      Array.from({ length: Math.ceil(count / SITEMAP_PART_SIZE) }, (_, i) =>
        sitemapPartUrl(kind, i + 1),
      );
    return this.cached(`index:${profiles}:${posts}`, async () => {
      const parts = [
        sitemapPartUrl('pages', 1),
        ...partsOf('profiles', profiles),
        ...partsOf('posts', posts),
      ];
      return `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${parts.map((loc) => `  <sitemap>\n    <loc>${loc}</loc>\n  </sitemap>\n`).join('')}</sitemapindex>`;
    });
  }

  // One part of the site map, or null when there is no such part. Profiles
  // and posts are read in a fixed order (oldest first): a new one goes to
  // the last part, but one that leaves (made private, deleted, sanctioned,
  // turned off) moves the later ones back a place, so one may change parts.
  // A Profile named like an address of the site is left out (its page is
  // that address).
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
    if (kind !== 'profiles' && kind !== 'posts') return null;

    // A part past the end is not a part: nothing is read or kept for it, so
    // asking for any page number cannot fill the cache.
    const count = await this.listed(kind);
    if (page > Math.ceil(count / SITEMAP_PART_SIZE)) return null;

    if (kind === 'posts') {
      const part = await this.cached(`posts:${page}`, async () => {
        const rows = await this.prisma.$queryRaw<
          { id: string; updatedAt: Date }[]
        >`
          SELECT p.id, p."updatedAt" ${indexablePostsSql(new Date())}
          ORDER BY p."createdAt" ASC, p.id ASC
          OFFSET ${(page - 1) * SITEMAP_PART_SIZE}
          LIMIT ${SITEMAP_PART_SIZE}`;
        // Not kept when empty (see cached): this part may fill again.
        if (rows.length === 0) return '';
        return urlset(
          rows.map((r) =>
            urlEntry(
              `${SITE}/p/${encodeURIComponent(r.id)}`,
              'weekly',
              '0.6',
              r.updatedAt,
            ),
          ),
        );
      });
      return part || null;
    }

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
    const profile = withUsername(
      await this.prisma.profile.findFirst({
        where: { ...usernameEquals(username), ...previewProfileWhere(now) },
      }),
      username,
    );
    return profile && !isReservedUsername(profile.username) ? profile : null;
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
  // and whether search engines may list it. A public post or Profile of
  // someone 18 or older shows its card (image, author and the start of the caption or
  // bio, and no count); anything else shows the plain CircleSfera card
  // (PD-095). Listed: CircleSfera's own pages, such a Profile, and such a
  // post of a Creator or Business Profile that allows it; every other
  // address carries "noindex".
  async generateOpenGraphPage(
    requestedPath: string,
  ): Promise<{ html: string; indexable: boolean }> {
    const baseUrl = 'https://circlesfera.com';
    const path = sanitizeSitePath(requestedPath);
    let indexable = isIndexablePath(path);
    let canonicalUrl: string | undefined;
    const now = new Date();

    // Default meta tags
    let title = 'CircleSfera - The Next-Gen Social Network';
    let description = 'Connect and share your content on CircleSfera.';
    let imageUrl = PLAIN_CARD_URL;

    try {
      const helpSlug = helpArticleSlug(path);
      // An article of the help centre: listed when it is published. A
      // draft, or an address that names nothing, is not.
      if (helpSlug) {
        indexable = await this.isPublishedHelpArticle(helpSlug);
      }
      // 1. Post Route Match: /p/:id
      else if (path.startsWith('/p/')) {
        // The id is the segment after /p/: /p/<id>/ and /p/<id>?x name the
        // same post, at a second address that points to its own.
        const postId = path.split('/p/')[1]?.split('?')[0]?.split('/')[0];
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

            // Listed when the rule of the site map admits it
            // (indexablePostsSql), and only at its own address: /p/<id>,
            // with no query. Read on every request: turned off, edited or
            // hidden, the page says noindex at once. A post whose Profile
            // could not have it listed is not asked about.
            if (
              SEARCH_ENGINE_POST_ACCOUNT_TYPES.includes(
                post.profile.accountType,
              ) &&
              post.profile.postsInSearchEngines &&
              (await this.isIndexablePost(post.id, now))
            ) {
              canonicalUrl = `${baseUrl}/p/${encodeURIComponent(post.id)}`;
              indexable = path === `/p/${post.id}`;
            }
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
    // The card of a post or a Profile is a JPEG of its picture, or the plain
    // card (a PNG) when the picture cannot be read: which one is known only
    // when the image is asked for, so its type is said only for the plain
    // card, where it is certain.
    const imageType =
      imageUrl === PLAIN_CARD_URL
        ? `    <meta property="og:image:type" content="${PLAIN_CARD.contentType}">\n`
        : '';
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
    <meta property="og:image:width" content="${OG_IMAGE_WIDTH}">
    <meta property="og:image:height" content="${OG_IMAGE_HEIGHT}">
${imageType}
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

  // The card image of a post (PD-095): its own picture, the first of the
  // post, filling the card, as a JPEG; no name, no caption, no count. The
  // plain card for a post that may not be previewed or has no picture that
  // can be read. Never an error: a link preview shows what it is given.
  async generatePostOgImage(postId: string): Promise<OgImage> {
    try {
      const post = await this.prisma.post.findFirst({
        where: { id: postId, ...previewPostWhere(new Date()) },
        select: {
          media: {
            orderBy: { order: 'asc' },
            take: 1,
            select: {
              type: true,
              url: true,
              standardUrl: true,
              thumbnailUrl: true,
              coverImageUrl: true,
            },
          },
        },
      });
      const first = post?.media[0];
      return await this.cardFrom(first ? pictureOf(first) : null, 'post');
    } catch (error) {
      this.notDrawn('post', error);
      return PLAIN_CARD;
    }
  }

  // The card image of a Profile: its photo, whole and centred on the dark
  // background, as a JPEG; the plain card for a Profile that may not be
  // previewed or has no photo that can be read.
  async generateProfileOgImage(username: string): Promise<OgImage> {
    try {
      const profile = USERNAME_PATTERN.test(username)
        ? await this.findPreviewProfile(username, new Date())
        : null;
      return await this.cardFrom(profile?.avatar, 'profile');
    } catch (error) {
      this.notDrawn('profile', error);
      return PLAIN_CARD;
    }
  }

  // The plain CircleSfera card, for any page.
  plainCardImage(): OgImage {
    return PLAIN_CARD;
  }

  // Whether the server may read this address to draw a card: a file of its
  // own storage, or the cover it made for a video it keeps. Never any other
  // address: these routes are public, and fetch nothing anyone could name.
  private readable(address: string): boolean {
    const videoCover = LOCAL_VIDEO_COVER.exec(address);
    return videoCover
      ? this.uploads.ownsUrl(`/uploads/${videoCover[1]}.mp4`)
      : this.uploads.ownsUrl(address);
  }

  // The card drawn from the picture at `address`, kept for ten minutes; the
  // plain card when there is no picture or it cannot be read or drawn.
  private async cardFrom(
    address: string | null | undefined,
    variant: OgVariant,
  ): Promise<OgImage> {
    if (!address || !this.readable(address)) return PLAIN_CARD;
    const key = `${variant}:${address}`;
    const kept = this.cards.get(key);
    if (kept === null) return PLAIN_CARD;
    if (kept) return { body: kept, contentType: 'image/jpeg' };

    // Too many waiting already: the plain card now, and nothing kept, so
    // that the card is drawn when there is room.
    const release = await this.turn();
    if (!release) return PLAIN_CARD;
    let body: Buffer | null = null;
    try {
      body = await this.draw(address, variant);
    } catch (error) {
      this.notDrawn(variant, error);
    } finally {
      release();
    }
    this.cards.set(key, body);
    return body ? { body, contentType: 'image/jpeg' } : PLAIN_CARD;
  }

  // A turn to draw a card, or null when OG_RENDER_MAX_WAITING requests
  // already wait or none came within OG_RENDER_MAX_WAIT_MS. A request that
  // stops waiting leaves the queue at once, so only those still waiting
  // count against the limit.
  private turn(): Promise<(() => void) | null> {
    if (this.renders.waiting >= OG_RENDER_MAX_WAITING) {
      return Promise.resolve(null);
    }
    return this.renders.acquireWithin(OG_RENDER_MAX_WAIT_MS);
  }

  // Reads the picture and draws it at the card's size: a post's picture
  // fills the card (cropped from the centre), a Profile's photo is shown
  // whole in its middle.
  private async draw(address: string, variant: OgVariant): Promise<Buffer> {
    const source = await safeFetchMedia(address, {
      maxBytes: OG_SOURCE_MAX_BYTES,
      timeoutMs: OG_SOURCE_TIMEOUT_MS,
      allowedMimeTypes: OG_SOURCE_MIME_TYPES,
    });
    return sharp(source.buffer, { limitInputPixels: OG_SOURCE_MAX_PIXELS })
      .rotate()
      .resize(OG_IMAGE_WIDTH, OG_IMAGE_HEIGHT, {
        fit: variant === 'post' ? 'cover' : 'contain',
        background: BRAND_DARK,
      })
      .flatten({ background: BRAND_DARK })
      .jpeg({ quality: 82, mozjpeg: true })
      .toBuffer();
  }

  // Says that a card was not drawn, by its kind and the kind of the error
  // only: never whose it is nor the address of its file.
  private notDrawn(variant: OgVariant, error: unknown): void {
    this.logger.warn(
      `Preview card image of a ${variant} not drawn: ${error instanceof Error ? error.name : 'unknown error'}`,
    );
  }
}
