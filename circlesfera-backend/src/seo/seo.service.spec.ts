import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  ageOn,
  FEATURE_SLUGS,
  LEGAL_TEXTS_IN_FORCE_FROM,
} from '@circlesfera/shared';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Test, type TestingModule } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import sharp from 'sharp';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { LOCAL_UPLOAD_URL } from '../common/constants/local-upload.constants.js';
import { safeFetchMedia } from '../common/utils/safe-media-fetcher.js';
import type { Semaphore } from '../common/utils/semaphore.js';
import { CIRCLESFERA_HELPDESK_ORGANIZATION_ID } from '../helpdesk-host/circlesfera-helpdesk-host.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { forgetCachedProfiles } from '../profiles/profile-cache.js';
import { UploadsService } from '../uploads/uploads.service.js';
import { POSTS_IN_SEARCH_ENGINES_FROM } from './search-engine-posts.js';
import {
  helpArticleSlug,
  isIndexablePath,
  latestBirthDateOfAge,
  OG_IMAGE_CACHE_MAX_BYTES,
  OG_IMAGE_CACHE_TTL_MS,
  OG_RENDER_MAX_WAIT_MS,
  OG_RENDER_MAX_WAITING,
  type OgImage,
  PLAIN_CARD,
  PLAIN_CARD_URL,
  profileSegment,
  SeoService,
  SITEMAP_CACHE_TTL_MS,
  SITEMAP_GENERATION_KEY,
  SITEMAP_KINDS,
  SITEMAP_PART_SIZE,
  type SitemapKind,
} from './seo.service.js';

// Every picture the service reads and every image it draws is counted, the
// real ones still read and drawn.
const drawn = vi.hoisted(() => ({ count: 0 }));
vi.mock('sharp', async (importOriginal) => {
  const actual = (await importOriginal<{ default: typeof sharp }>()).default;
  const counted = (...args: Parameters<typeof sharp>) => {
    drawn.count++;
    return actual(...args);
  };
  return { default: Object.assign(counted, actual) };
});
vi.mock('../common/utils/safe-media-fetcher.js', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../common/utils/safe-media-fetcher.js')
    >();
  return { ...actual, safeFetchMedia: vi.fn(actual.safeFetchMedia) };
});

describe('SeoService', () => {
  let service: SeoService;

  // The rule of posts in search engines is SQL (indexablePostsSql), asked
  // three things: how many posts (the site map's count), a window of them
  // (a part), and whether one post is in it (its page). Each is answered by
  // its own mock, which is given the query as Prisma.Sql.
  const postsSql = {
    count: vi.fn(async (_query: Prisma.Sql): Promise<number> => 0),
    window: vi.fn(
      async (
        _query: Prisma.Sql,
      ): Promise<{ id: string; updatedAt: Date }[]> => [],
    ),
    one: vi.fn(async (_query: Prisma.Sql): Promise<{ id: string }[]> => []),
  };
  const mockPrismaService = {
    user: { findMany: vi.fn().mockResolvedValue([]) },
    profile: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      count: vi.fn(),
    },
    post: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      count: vi.fn(),
    },
    helpdeskArticle: { count: vi.fn() },
    $queryRaw: vi.fn(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const query = Prisma.sql(strings, ...values);
        // A rule that holds for no row (before posts may be listed): the
        // database answers none, whatever the mocks hold.
        if (/\bAND FALSE\b/.test(query.sql)) {
          return query.sql.includes('count(*)') ? [{ n: 0n }] : [];
        }
        if (query.sql.includes('count(*)')) {
          return [{ n: BigInt(await postsSql.count(query)) }];
        }
        if (query.sql.includes('ORDER BY')) return postsSql.window(query);
        return postsSql.one(query);
      },
    ),
  };
  // The last query sent with $queryRaw, whatever it was answered.
  const lastRaw = () => {
    const [strings, ...values] = mockPrismaService.$queryRaw.mock.calls.at(
      -1,
    ) as [TemplateStringsArray, ...unknown[]];
    return Prisma.sql(strings, ...values);
  };
  // The query a mock of postsSql was given in its nth call (from 0).
  const asked = (mock: (typeof postsSql)[keyof typeof postsSql], nth = 0) =>
    mock.mock.calls[nth][0] as Prisma.Sql;
  // The rule itself, with its values, whatever is asked of it.
  const ruleOf = (query: Prisma.Sql) => ({
    // As PostgreSQL is sent it, with $1, $2... (`sql` has `?`).
    sql: query.text.slice(query.text.indexOf('FROM "posts" p')),
    values: query.values,
  });
  // The rule's SQL on one line, its placeholders as $N.
  const flat = (query: Prisma.Sql) =>
    ruleOf(query)
      .sql.replace(/\s+/g, ' ')
      .replace(/\$\d+/g, '$N')
      .replace(/, \$N::/g, ',$N::')
      .trim();

  const page = (path: string) => service.generateOpenGraphPage(path);
  const html = async (path: string) => (await page(path)).html;

  // PD-095: who may be shown, and listed. Fixed at one day: the first on
  // which posts may be listed (LEGAL_TEXTS_IN_FORCE_FROM, 27 December 2026).
  const now = new Date('2026-12-27T10:00:00.000Z');
  // The last moment before it, when no post is listed.
  const beforeInForce = new Date('2026-12-26T23:59:59.999Z');
  const previewProfile = {
    privacyLevel: 'PUBLIC',
    isAccountBanned: false,
    OR: [{ suspendedUntil: null }, { suspendedUntil: { lte: now } }],
    user: {
      isActive: true,
      deletedAt: null,
      deactivatedAt: null,
      isRootBanned: false,
      isTestAccount: false,
      // Born on 27 December 2008 or before, at any time of that day: 18 or
      // older that day.
      dateOfBirth: { lt: new Date('2008-12-28T00:00:00.000Z') },
    },
  };
  const previewPost = {
    visibility: 'PUBLIC',
    moderationStatus: 'VISIBLE',
    contentRating: 'GENERAL',
    deletedAt: null,
    archivedAt: null,
    scheduledStatus: 'PUBLISHED',
    profile: previewProfile,
  };

  // A cache that keeps what it is given, emptied before each test.
  const store = new Map<string, unknown>();
  const mockCache = {
    get: vi.fn(async (key: string) => store.get(key)),
    set: vi.fn(async (key: string, value: unknown) => {
      store.set(key, value);
    }),
    del: vi.fn(async (key: string) => store.delete(key)),
  };

  beforeEach(async () => {
    store.clear();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SeoService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: CACHE_MANAGER, useValue: mockCache },
        // The local storage of production: its own files only.
        {
          provide: UploadsService,
          useValue: { ownsUrl: (url: string) => LOCAL_UPLOAD_URL.test(url) },
        },
      ],
    }).compile();

    service = module.get<SeoService>(SeoService);
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  // PD-095: search engines list CircleSfera's own pages, every public
  // Profile of someone 18 or older, and (as amended) the public posts of a Creator or
  // Business Profile that allows it.
  describe('the site map', () => {
    const locs = (xml: string | null) =>
      [...(xml ?? '').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

    it('the index lists the pages, then as many parts of listable Profiles as they fill, with no post part when no post may be listed', async () => {
      mockPrismaService.profile.count.mockResolvedValueOnce(
        SITEMAP_PART_SIZE * 2 + 1,
      );
      postsSql.count.mockResolvedValueOnce(0);

      const xml = await service.generateSitemapIndex();

      expect(xml).toContain('<sitemapindex');
      expect(locs(xml)).toEqual([
        'https://circlesfera.com/sitemap-pages-1.xml',
        'https://circlesfera.com/sitemap-profiles-1.xml',
        'https://circlesfera.com/sitemap-profiles-2.xml',
        'https://circlesfera.com/sitemap-profiles-3.xml',
      ]);
      expect(SITEMAP_KINDS).toEqual(['pages', 'profiles', 'posts']);
      expect(mockPrismaService.profile.count).toHaveBeenCalledWith({
        where: previewProfile,
      });
    });

    it('the index lists as many parts of listable posts as they fill, after the Profiles', async () => {
      mockPrismaService.profile.count.mockResolvedValueOnce(1);
      postsSql.count.mockResolvedValueOnce(SITEMAP_PART_SIZE + 1);

      const xml = await service.generateSitemapIndex();

      expect(locs(xml)).toEqual([
        'https://circlesfera.com/sitemap-pages-1.xml',
        'https://circlesfera.com/sitemap-profiles-1.xml',
        'https://circlesfera.com/sitemap-posts-1.xml',
        'https://circlesfera.com/sitemap-posts-2.xml',
      ]);
      // Counted by the one rule of posts in search engines.
      expect(asked(postsSql.count).text).toMatch(
        /^\s*SELECT count\(\*\) AS n FROM "posts" p/,
      );
    });

    it('with no listable Profile nor post, the index lists only the pages', async () => {
      mockPrismaService.profile.count.mockResolvedValueOnce(0);
      postsSql.count.mockResolvedValueOnce(0);
      const xml = await service.generateSitemapIndex();
      expect(locs(xml)).toEqual([
        'https://circlesfera.com/sitemap-pages-1.xml',
      ]);
    });

    it('the pages part lists CircleSfera’s own pages, and has no second page', async () => {
      const xml = await service.generateSitemapPart('pages', 1);

      expect(locs(xml)).toEqual([
        'https://circlesfera.com/',
        'https://circlesfera.com/pricing',
        'https://circlesfera.com/features',
        'https://circlesfera.com/principles',
        'https://circlesfera.com/help',
        'https://circlesfera.com/terms',
        'https://circlesfera.com/privacy',
        'https://circlesfera.com/guidelines',
        'https://circlesfera.com/accounts/login',
        'https://circlesfera.com/accounts/signup',
      ]);
      await expect(service.generateSitemapPart('pages', 2)).resolves.toBeNull();
      await expect(service.generateSitemapPart('pages', 0)).resolves.toBeNull();
    });

    it('a Profiles part reads its own window, oldest first, of the Profiles the preview may show', async () => {
      mockPrismaService.profile.count.mockResolvedValueOnce(
        SITEMAP_PART_SIZE * 2 + 2,
      );
      mockPrismaService.profile.findMany.mockResolvedValueOnce([
        { username: 'ana', updatedAt: new Date('2026-01-01') },
        { username: 'a&b', updatedAt: new Date('2026-01-02') },
      ]);

      const xml = await service.generateSitemapPart('profiles', 3);

      expect(locs(xml)).toEqual([
        'https://circlesfera.com/ana',
        'https://circlesfera.com/a&amp;b',
      ]);
      expect(xml).toContain('<lastmod>2026-01-01</lastmod>');
      expect(mockPrismaService.profile.findMany).toHaveBeenCalledWith({
        where: previewProfile,
        select: { username: true, updatedAt: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip: SITEMAP_PART_SIZE * 2,
        take: SITEMAP_PART_SIZE,
      });
    });

    it('a Profiles part past the end is not there, nor a kind that is not listed', async () => {
      mockPrismaService.profile.count.mockResolvedValueOnce(1);
      await expect(
        service.generateSitemapPart('profiles', 9),
      ).resolves.toBeNull();
      await expect(
        service.generateSitemapPart('profiles', 0),
      ).resolves.toBeNull();
      await expect(
        service.generateSitemapPart('comments' as SitemapKind, 1),
      ).resolves.toBeNull();
      expect(mockPrismaService.$queryRaw).not.toHaveBeenCalled();
    });

    it('a posts part reads its own window, oldest first, of the posts search engines may list, at their own address', async () => {
      postsSql.count.mockResolvedValueOnce(SITEMAP_PART_SIZE + 2);
      postsSql.window.mockResolvedValueOnce([
        { id: 'post-a', updatedAt: new Date('2026-02-01') },
        { id: 'post-b', updatedAt: new Date('2026-02-02') },
      ]);

      const xml = await service.generateSitemapPart('posts', 2);

      expect(locs(xml)).toEqual([
        'https://circlesfera.com/p/post-a',
        'https://circlesfera.com/p/post-b',
      ]);
      expect(xml).toContain('<lastmod>2026-02-01</lastmod>');
      const window = asked(postsSql.window);
      expect(window.text).toMatch(
        /^\s*SELECT p\.id, p\."updatedAt" FROM "posts" p/,
      );
      expect(window.text).toMatch(
        /ORDER BY p\."createdAt" ASC, p\.id ASC\s+OFFSET \$\d+\s+LIMIT \$\d+$/,
      );
      expect(window.values.slice(-2)).toEqual([
        SITEMAP_PART_SIZE,
        SITEMAP_PART_SIZE,
      ]);
      // The window and the count read the same rule, with the same values.
      expect(ruleOf(window).sql.split('ORDER BY')[0].trim()).toBe(
        ruleOf(asked(postsSql.count)).sql.trim(),
      );
    });

    // A posts part with no post left is not kept: a post turned on again
    // is listed at the next request.
    it('does not keep an empty posts part', async () => {
      postsSql.count.mockResolvedValueOnce(1);
      postsSql.window
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          { id: 'post-a', updatedAt: new Date('2026-01-01') },
        ]);

      await expect(service.generateSitemapPart('posts', 1)).resolves.toBeNull();
      expect(locs(await service.generateSitemapPart('posts', 1))).toEqual([
        'https://circlesfera.com/p/post-a',
      ]);
    });

    it('a posts part past the end is not there, and nothing is read for it', async () => {
      postsSql.count.mockResolvedValueOnce(0);
      await expect(service.generateSitemapPart('posts', 1)).resolves.toBeNull();
      await expect(service.generateSitemapPart('posts', 0)).resolves.toBeNull();
      expect(postsSql.window).not.toHaveBeenCalled();
    });

    // Every case PD-095 keeps out of search engines is a condition of the
    // one rule the posts parts are read with; the database applies it
    // (test/link-preview.e2e-spec.ts reads it against PostgreSQL).
    // The Profile part of the rule, for the author (pr, u) or a
    // collaborator (cp, cu): true or false, never NULL, so that it can be
    // negated for a collaborator without a date of birth.
    const listedProfile = (p: string, u: string) =>
      `COALESCE(( ${p}."privacyLevel" = 'PUBLIC' AND ${p}."isAccountBanned" = false AND (${p}."suspendedUntil" IS NULL OR ${p}."suspendedUntil" <= $N) AND ${u}."isActive" = true AND ${u}."deletedAt" IS NULL AND ${u}."deactivatedAt" IS NULL AND ${u}."isRootBanned" = false AND ${u}."isTestAccount" = false AND ${u}."dateOfBirth" < $N AND ${p}."accountType" IN ($N::"AccountType",$N::"AccountType") AND ${p}."postsInSearchEngines" = true ), false)`;

    it.each([
      [
        'a Personal Profile’s post, or one of a Profile that turned it off',
        `AND ${listedProfile('pr', 'u')}`,
      ],
      [
        'a private, banned, suspended, deactivated, deleted or Test Account’s post, a minor’s, or one of an account without a date of birth',
        listedProfile('pr', 'u'),
      ],
      [
        'a post that is not public, visible and for every age',
        `WHERE p."visibility" = 'PUBLIC' AND p."moderationStatus" = 'VISIBLE' AND p."contentRating" = 'GENERAL'`,
      ],
      [
        'an archived, deleted or scheduled post',
        `AND p."deletedAt" IS NULL AND p."archivedAt" IS NULL AND p."scheduledStatus" = 'PUBLISHED'`,
      ],
      // PD-095: only once automatic moderation has passed it; an edited
      // caption or cover clears it until it passes again.
      [
        'a post automatic moderation has not passed',
        `AND p."moderationPassedAt" IS NOT NULL`,
      ],
      // PD-095: never a post made before its author turned 18. The day and
      // month 18 years on, from the first of the month: 29 February 2008
      // gives 1 March 2026, as latestBirthDateOfAge counts it.
      [
        'a post made before its author’s 18th birthday',
        `AND p."createdAt" >= ((date_trunc('month', u."dateOfBirth"::date) + interval '18 years')::date + (extract(day from u."dateOfBirth"::date)::int - 1))`,
      ],
      // PD-095: never with an accepted collaborator who would not be listed,
      // nor with one who was under 18 on the day the post was made (the
      // author's birthday arithmetic, on the collaborator's date of birth).
      [
        'a post with an accepted collaborator whose own posts would not be listed, or who was under 18 when it was made',
        `AND NOT EXISTS ( SELECT 1 FROM "post_collaborators" c JOIN "profiles" cp ON cp.id = c."profileId" JOIN "users" cu ON cu.id = cp."userId" WHERE c."postId" = p.id AND c."status" = 'ACCEPTED' AND NOT COALESCE(( ${listedProfile('cp', 'cu')} AND p."createdAt" >= ((date_trunc('month', cu."dateOfBirth"::date) + interval '18 years')::date + (extract(day from cu."dateOfBirth"::date)::int - 1)) ), false) )`,
      ],
    ])('keeps out %s', async (_case, clause) => {
      postsSql.count.mockResolvedValueOnce(1);
      postsSql.window.mockResolvedValueOnce([
        { id: 'post-a', updatedAt: new Date('2026-02-01') },
      ]);

      await service.generateSitemapPart('posts', 1);

      for (const query of [asked(postsSql.count), asked(postsSql.window)]) {
        expect(flat(query)).toContain(clause);
      }
    });

    it('reads the rule with the day it is asked: suspensions ended by then, people 18 or older on its day, Creator and Business Profiles', async () => {
      postsSql.count.mockResolvedValueOnce(0);

      await service.generateSitemapIndex();

      const { values } = asked(postsSql.count);
      // Born on 27 December 2008 or before, at any time of that day.
      expect(values).toEqual([
        now,
        new Date('2008-12-28T00:00:00.000Z'),
        'CREATOR',
        'BUSINESS',
        now,
        new Date('2008-12-28T00:00:00.000Z'),
        'CREATOR',
        'BUSINESS',
      ]);
    });

    // PD-095, owner's decision of 15 December 2026: no post is listed before
    // the Privacy Policy that says so is in force (LEGAL_TEXTS_IN_FORCE_FROM,
    // a UTC day). The day is part of the one rule, so the count, the parts
    // and a post's page all follow it.
    describe('before the Privacy Policy that announces it is in force', () => {
      it('takes the day from the shared constant, at midnight UTC', () => {
        expect(POSTS_IN_SEARCH_ENGINES_FROM).toEqual(
          new Date(`${LEGAL_TEXTS_IN_FORCE_FROM}T00:00:00.000Z`),
        );
        expect(LEGAL_TEXTS_IN_FORCE_FROM).toBe('2026-12-27');
      });

      it('lists no post the moment before the day, and lists them from midnight UTC of it', async () => {
        vi.setSystemTime(beforeInForce);
        mockPrismaService.profile.count.mockResolvedValue(1);
        // The database would have posts, but the rule says FALSE.
        postsSql.count.mockResolvedValue(3);
        postsSql.window.mockResolvedValue([
          { id: 'post-a', updatedAt: new Date('2026-12-01') },
        ]);

        const before = await service.generateSitemapIndex();
        expect(locs(before)).not.toContain(
          'https://circlesfera.com/sitemap-posts-1.xml',
        );
        await expect(
          service.generateSitemapPart('posts', 1),
        ).resolves.toBeNull();
        expect(flat(lastRaw())).toMatch(/AND FALSE$/);
        expect(postsSql.count).not.toHaveBeenCalled();

        // Midnight UTC: the count of none kept a moment ago is not read,
        // with no drop of the cache in between.
        vi.setSystemTime(new Date('2026-12-27T00:00:00.000Z'));
        const after = await service.generateSitemapIndex();
        expect(locs(after)).toContain(
          'https://circlesfera.com/sitemap-posts-1.xml',
        );
        expect(locs(await service.generateSitemapPart('posts', 1))).toEqual([
          'https://circlesfera.com/p/post-a',
        ]);
        expect(postsSql.count).toHaveBeenCalledTimes(1);
        mockPrismaService.profile.count.mockReset();
        postsSql.count.mockReset();
        postsSql.window.mockReset();
      });
    });

    it('leaves out a Profile named like an address of the site', async () => {
      mockPrismaService.profile.count.mockResolvedValueOnce(3);
      mockPrismaService.profile.findMany.mockResolvedValueOnce([
        { username: 'Explore', updatedAt: new Date('2026-01-01') },
        { username: 'api', updatedAt: new Date('2026-01-01') },
        { username: 'explorer.mike', updatedAt: new Date('2026-01-01') },
      ]);

      const xml = await service.generateSitemapPart('profiles', 1);

      expect(locs(xml)).toEqual(['https://circlesfera.com/explorer.mike']);
    });

    // Search engines fetch the site map often: what it reads is kept for an
    // hour. The index and the parts read one cached count, so they agree.
    it('reads the counts, the index and each part once an hour', async () => {
      mockPrismaService.profile.count.mockResolvedValueOnce(1);
      postsSql.count.mockResolvedValueOnce(2);
      mockPrismaService.profile.findMany.mockResolvedValueOnce([
        { username: 'ana', updatedAt: new Date('2026-01-01') },
      ]);
      postsSql.window.mockResolvedValueOnce([
        { id: 'post-a', updatedAt: new Date('2026-01-01') },
      ]);

      const index = await service.generateSitemapIndex();
      expect(await service.generateSitemapIndex()).toBe(index);
      const part = await service.generateSitemapPart('profiles', 1);
      expect(await service.generateSitemapPart('profiles', 1)).toBe(part);
      const posts = await service.generateSitemapPart('posts', 1);
      expect(await service.generateSitemapPart('posts', 1)).toBe(posts);

      expect(mockPrismaService.profile.count).toHaveBeenCalledTimes(1);
      expect(postsSql.count).toHaveBeenCalledTimes(1);
      expect(mockPrismaService.profile.findMany).toHaveBeenCalledTimes(1);
      expect(postsSql.window).toHaveBeenCalledTimes(1);
      const generation = store.get(SITEMAP_GENERATION_KEY);
      expect(typeof generation).toBe('string');
      expect(mockCache.set).toHaveBeenCalledWith(
        `seo:sitemap:${generation}:count`,
        '1',
        SITEMAP_CACHE_TTL_MS,
      );
      expect(mockCache.set).toHaveBeenCalledWith(
        `seo:sitemap:${generation}:posts:count`,
        '2',
        SITEMAP_CACHE_TTL_MS,
      );
      expect(mockCache.set).toHaveBeenCalledWith(
        `seo:sitemap:${generation}:index:1:2`,
        index,
        SITEMAP_CACHE_TTL_MS,
      );
      expect(mockCache.set).toHaveBeenCalledWith(
        `seo:sitemap:${generation}:posts:1`,
        posts,
        SITEMAP_CACHE_TTL_MS,
      );
      expect(SITEMAP_CACHE_TTL_MS).toBe(3_600_000);
    });

    // A Profile that turns its posts off drops the generation (the
    // settings call forgetCachedProfilesOf): its posts leave the site map at
    // the next request, not an hour later.
    it('reads the posts again once the generation is dropped', async () => {
      postsSql.count.mockResolvedValueOnce(2).mockResolvedValueOnce(1);
      postsSql.window
        .mockResolvedValueOnce([
          { id: 'post-a', updatedAt: new Date('2026-01-01') },
          { id: 'post-b', updatedAt: new Date('2026-01-01') },
        ])
        .mockResolvedValueOnce([
          { id: 'post-b', updatedAt: new Date('2026-01-01') },
        ]);

      expect(locs(await service.generateSitemapPart('posts', 1))).toEqual([
        'https://circlesfera.com/p/post-a',
        'https://circlesfera.com/p/post-b',
      ]);
      await forgetCachedProfiles(mockCache, ['ana']);
      expect(locs(await service.generateSitemapPart('posts', 1))).toEqual([
        'https://circlesfera.com/p/post-b',
      ]);
      expect(postsSql.count).toHaveBeenCalledTimes(2);
      expect(postsSql.window).toHaveBeenCalledTimes(2);
    });

    // A Profile made private, banned or deleted drops the generation
    // (forgetCachedProfiles): the next request reads the database again.
    it('reads the database again once the generation is dropped', async () => {
      mockPrismaService.profile.count.mockResolvedValue(1);
      mockPrismaService.profile.findMany
        .mockResolvedValueOnce([
          { username: 'ana', updatedAt: new Date('2026-01-01') },
        ])
        .mockResolvedValueOnce([
          { username: 'bea', updatedAt: new Date('2026-01-01') },
        ]);

      expect(locs(await service.generateSitemapPart('profiles', 1))).toEqual([
        'https://circlesfera.com/ana',
      ]);
      await forgetCachedProfiles(mockCache, ['ana']);
      expect(locs(await service.generateSitemapPart('profiles', 1))).toEqual([
        'https://circlesfera.com/bea',
      ]);
      expect(mockPrismaService.profile.findMany).toHaveBeenCalledTimes(2);
      mockPrismaService.profile.count.mockReset();
    });

    // A part with no Profile left is not kept: one made public again is
    // listed at the next request.
    it('does not keep an empty part', async () => {
      mockPrismaService.profile.count.mockResolvedValue(1);
      mockPrismaService.profile.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          { username: 'ana', updatedAt: new Date('2026-01-01') },
        ]);

      await expect(
        service.generateSitemapPart('profiles', 1),
      ).resolves.toBeNull();
      expect(locs(await service.generateSitemapPart('profiles', 1))).toEqual([
        'https://circlesfera.com/ana',
      ]);
      mockPrismaService.profile.count.mockReset();
    });

    // Any page number can be asked for: past the end nothing is read and
    // nothing is kept, so the cache cannot be filled from outside.
    it('reads and keeps nothing for a part past the end', async () => {
      mockPrismaService.profile.count.mockResolvedValueOnce(1);

      for (const page of [2, 3, 10_000_000]) {
        await expect(
          service.generateSitemapPart('profiles', page),
        ).resolves.toBeNull();
      }

      expect(mockPrismaService.profile.findMany).not.toHaveBeenCalled();
      const keys = mockCache.set.mock.calls.map((call) => call[0]);
      expect(keys).toEqual([
        SITEMAP_GENERATION_KEY,
        `seo:sitemap:${store.get(SITEMAP_GENERATION_KEY)}:count`,
      ]);
    });

    it('still answers from the database when the cache fails', async () => {
      mockCache.get.mockRejectedValueOnce(new Error('cache down'));
      mockCache.set.mockRejectedValueOnce(new Error('cache down'));
      mockPrismaService.profile.count.mockResolvedValueOnce(0);
      postsSql.count.mockResolvedValueOnce(0);

      await expect(service.generateSitemapIndex()).resolves.toContain(
        'sitemap-pages-1.xml',
      );
    });
  });

  describe('the username a Profile page names', () => {
    it.each([
      ['/ana', 'ana'],
      ['/Ana', 'Ana'],
      ['/ana/', 'ana'],
      ['/ana?tab=x', 'ana'],
      ['/explorer.mike', 'explorer.mike'],
      ['/apiary', 'apiary'],
      ['/accounts_x', 'accounts_x'],
      ['/john_doe', 'john_doe'],
    ])('%s names %s', (path, username) => {
      expect(profileSegment(path)).toBe(username);
    });

    it.each([
      '/',
      '/explore',
      '/EXPLORE',
      '/api',
      '/accounts',
      '/robots.txt',
      '/ana/tagged',
      '/p/1',
      '/ab',
      '/a-b-c',
      '/%5F%5F%5F',
    ])('%s names no Profile', (path) => {
      expect(profileSegment(path)).toBeNull();
    });
  });

  describe('generateRobotsTxt', () => {
    it('should generate valid robots.txt string', () => {
      const robots = service.generateRobotsTxt();
      expect(robots).toContain('User-agent: *');
      expect(robots).toContain('Sitemap: https://circlesfera.com/sitemap.xml');
    });

    it('no longer invites crawlers to posts, and lets previews read their image', () => {
      const robots = service.generateRobotsTxt();
      expect(robots).not.toContain('Allow: /p/');
      expect(robots).not.toContain('Allow: /explore');
      expect(robots).toContain('Allow: /api/v1/og-image/');
    });

    // As crawlers read it (RFC 9309, with Google's `$`): the longest rule
    // that matches wins, and Allow wins a tie.
    const allowedBy = (robots: string, path: string) => {
      let best = { length: -1, allow: true };
      for (const line of robots.split('\n')) {
        const rule = /^(Allow|Disallow): (\S+)$/.exec(line);
        if (!rule) continue;
        const exact = rule[2].endsWith('$');
        const pattern = exact ? rule[2].slice(0, -1) : rule[2];
        const matches = exact ? path === pattern : path.startsWith(pattern);
        const allow = rule[1] === 'Allow';
        if (
          matches &&
          (pattern.length > best.length ||
            (pattern.length === best.length && allow))
        ) {
          best = { length: pattern.length, allow };
        }
      }
      return best.allow;
    };

    it('closes only the closed pages and what is under them, never a Profile that starts like one', () => {
      const robots = service.generateRobotsTxt();
      for (const path of [
        '/settings',
        '/settings/privacy',
        '/wallet',
        '/admin/users',
        '/messages',
        '/api/v1/posts',
      ]) {
        expect(allowedBy(robots, path), path).toBe(false);
      }
      for (const path of [
        '/settingsfan',
        '/walletwatcher',
        '/administrator.ana',
        '/messagesfrommars',
        '/ana',
        '/api/v1/og-image/profile/ana',
      ]) {
        expect(allowedBy(robots, path), path).toBe(true);
      }
    });
  });

  describe('which of CircleSfera’s own pages search engines may list', () => {
    it.each([
      '/',
      '/pricing',
      '/features',
      '/features/frames',
      '/features/creator/',
      '/principles',
      '/help',
      '/terms',
      '/privacy',
      '/guidelines',
      '/accounts/login',
      '/accounts/signup',
      '/pricing/',
      '/help?q=plans',
    ])('lists %s', (path) => {
      expect(isIndexablePath(path)).toBe(true);
    });

    // A Profile's page is decided from the database (below).
    it.each([
      '/ana',
      '/p/post-1',
      '/post/post-1',
      '/frames',
      '/explore',
      '/explore/tags/sfera',
      '/audio/1',
      '/stories/highlights/1',
      '/live/1',
      '/features/a/b',
      // Not a feature with a page: the app sends it back to /features.
      '/features/stories',
      '/features/FEED',
      // An article is listed only when it is published (below).
      '/help/reset-password',
    ])('does not list %s by its address alone', (path) => {
      expect(isIndexablePath(path)).toBe(false);
    });

    it('lists the page of every feature that has one, and only those', () => {
      for (const slug of FEATURE_SLUGS) {
        expect(isIndexablePath(`/features/${slug}`), slug).toBe(true);
      }
    });

    it('names a help article only by a slug the help desk could write', () => {
      expect(helpArticleSlug('/help/reset-password')).toBe('reset-password');
      expect(helpArticleSlug('/help/reset-password/?x=1')).toBe(
        'reset-password',
      );
      for (const path of [
        '/help',
        '/help/a/b',
        '/help/Reset',
        '/help/-x',
        `/help/${'a'.repeat(121)}`,
      ]) {
        expect(helpArticleSlug(path), path).toBeNull();
      }
    });

    it('cuts any run of trailing slashes at once, however long', () => {
      expect(isIndexablePath(`/pricing${'/'.repeat(5)}`)).toBe(true);
      // The suite fakes Date; performance.now() keeps the real clock.
      const started = performance.now();
      expect(isIndexablePath(`/a${'/'.repeat(100_000)}b`)).toBe(false);
      expect(isIndexablePath('/'.repeat(100_000))).toBe(true);
      expect(performance.now() - started).toBeLessThan(500);
    });
  });

  describe('latestBirthDateOfAge', () => {
    it.each([
      ['2026-11-29', '2008-11-29'],
      ['2026-03-01', '2008-03-01'],
      // A leap day: the year of birth has no 29 February.
      ['2028-02-29', '2010-02-28'],
    ])(
      'on %s, the latest date of birth of someone 18 or older is %s',
      (day, latest) => {
        expect(
          latestBirthDateOfAge(18, new Date(`${day}T15:00:00.000Z`)),
        ).toEqual(new Date(`${latest}T00:00:00.000Z`));
      },
    );

    it('agrees with ageOn on the days around the birthday', () => {
      const born = new Date('2008-02-29T00:00:00.000Z');
      for (const day of [
        '2026-02-28',
        '2026-03-01',
        '2028-02-28',
        '2028-02-29',
      ]) {
        const on = new Date(`${day}T00:00:00.000Z`);
        expect(born <= latestBirthDateOfAge(18, on), day).toBe(
          ageOn(born, on) >= 18,
        );
      }
    });

    // Dates of birth written before they were kept as a day carry a time:
    // the filter the previews and the site map use admits the whole of the
    // eighteenth birthday, and agrees with ageOn on such dates.
    it('the Profiles filter admits a date of birth with a time on the eighteenth birthday', async () => {
      mockPrismaService.profile.count.mockResolvedValueOnce(0);
      postsSql.count.mockResolvedValueOnce(0);
      await service.generateSitemapIndex();
      const bound = mockPrismaService.profile.count.mock.calls[0][0].where.user
        .dateOfBirth as { lt?: Date; lte?: Date };
      const admitted = (born: Date) =>
        bound.lt ? born < bound.lt : born <= (bound.lte as Date);

      for (const stored of [
        '2008-12-27T00:00:00.000Z',
        '2008-12-27T12:00:00.000Z',
        '2008-12-27T23:59:59.999Z',
        '2008-12-28T00:00:00.000Z',
        '2008-12-28T08:00:00.000Z',
        '2008-12-26T18:00:00.000Z',
      ]) {
        const born = new Date(stored);
        expect(admitted(born), stored).toBe(ageOn(born, now) >= 18);
      }
    });
  });

  describe('generateOpenGraphPage', () => {
    const noindex = '<meta name="robots" content="noindex">';

    it('should generate fallback meta tags for home route', async () => {
      const home = await page('/');
      expect(home.html).toContain(
        '<title>CircleSfera - The Next-Gen Social Network</title>',
      );
      expect(home.html).toContain('og:image');
      expect(home.indexable).toBe(true);
      expect(home.html).not.toContain(noindex);
    });

    // The image every other page shows is the plain card, which exists and
    // is a PNG of 1200×630 (the former og-default.jpg did not exist).
    it('shows the plain card on every other page, with its size and type', async () => {
      const home = await html('/');
      expect(PLAIN_CARD_URL).toBe(
        'https://circlesfera.com/api/v1/og-image/plain',
      );
      expect(home).toContain(
        `<meta property="og:image" content="${PLAIN_CARD_URL}">`,
      );
      expect(home).toContain(
        `<meta property="twitter:image" content="${PLAIN_CARD_URL}">`,
      );
      expect(home).not.toContain('og-default.jpg');
      expect(home).toContain('<meta property="og:image:width" content="1200">');
      expect(home).toContain('<meta property="og:image:height" content="630">');
      expect(home).toContain(
        '<meta property="og:image:type" content="image/png">',
      );
    });

    // The card of a post or a Profile may still be the plain PNG when its
    // picture cannot be read: its type is not said, its size is.
    it('gives the size of a post’s or a Profile’s card, and not a type it may not have', async () => {
      mockPrismaService.post.findFirst.mockResolvedValueOnce({
        id: 'p-1',
        caption: null,
        profile: { fullName: 'Alice', username: 'alice' },
      });
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        username: 'bob',
        fullName: 'Bob',
        bio: null,
      });

      for (const card of [await html('/p/p-1'), await html('/bob')]) {
        expect(card).toContain(
          '<meta property="og:image:width" content="1200">',
        );
        expect(card).toContain(
          '<meta property="og:image:height" content="630">',
        );
        expect(card).not.toContain('og:image:type');
        expect(card).not.toContain(PLAIN_CARD_URL);
      }
    });

    it('lists a help article only when the help centre publishes it', async () => {
      mockPrismaService.helpdeskArticle.count.mockResolvedValueOnce(1);
      const published = await page('/help/reset-password');
      expect(published.indexable).toBe(true);
      expect(published.html).not.toContain(noindex);
      expect(mockPrismaService.helpdeskArticle.count).toHaveBeenCalledWith({
        where: {
          organizationId: CIRCLESFERA_HELPDESK_ORGANIZATION_ID,
          slug: 'reset-password',
          status: 'PUBLISHED',
          texts: { some: {} },
        },
      });

      // A draft or a slug that names nothing.
      mockPrismaService.helpdeskArticle.count.mockResolvedValueOnce(0);
      const missing = await page('/help/not-there');
      expect(missing.indexable).toBe(false);
      expect(missing.html).toContain(noindex);

      // Not asked of the database: not a slug the help desk writes.
      mockPrismaService.helpdeskArticle.count.mockClear();
      expect((await page('/help/Not_A_Slug')).indexable).toBe(false);
      expect(mockPrismaService.helpdeskArticle.count).not.toHaveBeenCalled();
    });

    it('does not list a help article when the database cannot say', async () => {
      mockPrismaService.helpdeskArticle.count.mockRejectedValueOnce(
        new Error('db down'),
      );
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      expect((await page('/help/reset-password')).indexable).toBe(false);
      errorSpy.mockRestore();
    });

    it('should generate meta tags for the post route of a Personal Profile, not to be listed', async () => {
      mockPrismaService.post.findFirst.mockResolvedValueOnce({
        id: 'p-1',
        caption: 'Amazing post description',
        profile: {
          fullName: 'Alice',
          username: 'alice',
          accountType: 'PERSONAL',
          postsInSearchEngines: true,
        },
      });

      const post = await page('/p/p-1');
      expect(post.html).toContain(
        'Alice on CircleSfera: &quot;Amazing post description...&quot;',
      );
      expect(post.html).toContain('/api/v1/og-image/post/p-1');
      expect(post.indexable).toBe(false);
      expect(post.html).toContain(noindex);
      expect(post.html).not.toContain('canonical');
      expect(postsSql.one).not.toHaveBeenCalled();
    });

    // PD-095 as amended: the post of a Creator or Business Profile that
    // allows it is listed, at its own address.
    it.each(['CREATOR', 'BUSINESS'])(
      'lists the post page of a %s Profile that allows it, with its own address',
      async (accountType) => {
        mockPrismaService.post.findFirst.mockResolvedValueOnce({
          id: 'p-1',
          caption: 'Listed',
          profile: {
            fullName: 'Alice',
            username: 'alice',
            accountType,
            postsInSearchEngines: true,
          },
        });
        postsSql.one.mockResolvedValueOnce([{ id: 'p-1' }]);

        const post = await page('/p/p-1');

        expect(post.indexable).toBe(true);
        expect(post.html).not.toContain(noindex);
        expect(post.html).toContain(
          '<link rel="canonical" href="https://circlesfera.com/p/p-1">',
        );
        expect(post.html).toContain(
          '<meta property="og:url" content="https://circlesfera.com/p/p-1">',
        );
        // Read with the preview rule, then asked of the site map's rule.
        expect(mockPrismaService.post.findFirst).toHaveBeenCalledWith({
          where: { id: 'p-1', ...previewPost },
          include: { profile: true },
        });
        const one = asked(postsSql.one);
        expect(one.text).toMatch(/AND p\.id = \$\d+$/);
        expect(one.values.at(-1)).toBe('p-1');
      },
    );

    // The rest of the rule is the database's: not passed by automatic
    // moderation (or edited since), made before its author turned 18, or
    // with an accepted collaborator who would not be listed. The page then
    // says noindex, with no canonical address, and still shows its card.
    it('does not list the post page of a Creator Profile that the rule of the site map leaves out', async () => {
      mockPrismaService.post.findFirst.mockResolvedValueOnce({
        id: 'p-1',
        caption: 'Not passed',
        profile: {
          fullName: 'Alice',
          username: 'alice',
          accountType: 'CREATOR',
          postsInSearchEngines: true,
        },
      });
      postsSql.one.mockResolvedValueOnce([]);

      const post = await page('/p/p-1');

      expect(postsSql.one).toHaveBeenCalledTimes(1);
      expect(post.indexable).toBe(false);
      expect(post.html).toContain(noindex);
      expect(post.html).not.toContain('canonical');
      expect(post.html).toContain('/api/v1/og-image/post/p-1');
    });

    // One rule: the page asks of its post exactly what the site map counts
    // and reads its parts with, on the same day.
    it('decides a post page with the very rule the site map is read with', async () => {
      mockPrismaService.post.findFirst.mockResolvedValueOnce({
        id: 'p-1',
        caption: null,
        profile: {
          fullName: 'Alice',
          username: 'alice',
          accountType: 'BUSINESS',
          postsInSearchEngines: true,
        },
      });
      postsSql.one.mockResolvedValueOnce([{ id: 'p-1' }]);
      await page('/p/p-1');
      postsSql.count.mockResolvedValueOnce(1);
      postsSql.window.mockResolvedValueOnce([
        { id: 'p-1', updatedAt: new Date('2026-01-01') },
      ]);
      await service.generateSitemapPart('posts', 1);

      const one = ruleOf(asked(postsSql.one));
      const count = ruleOf(asked(postsSql.count));
      const window = ruleOf(asked(postsSql.window));
      expect(one.sql.replace(/\s+AND p\.id = \$\d+$/, '')).toBe(count.sql);
      expect(window.sql.split(/\s+ORDER BY/)[0]).toBe(count.sql);
      expect(one.values.slice(0, -1)).toEqual(count.values);
      expect(window.values.slice(0, -2)).toEqual(count.values);
    });

    // Before the Privacy Policy that announces it is in force, a post's page
    // is not listed and names no canonical address; from midnight UTC of
    // that day it is.
    it('does not list a post page before the day posts may be listed, and lists it from that day', async () => {
      const creatorPost = {
        id: 'p-1',
        caption: null,
        profile: {
          fullName: 'Alice',
          username: 'alice',
          accountType: 'CREATOR',
          postsInSearchEngines: true,
        },
      };
      postsSql.one.mockResolvedValue([{ id: 'p-1' }]);

      vi.setSystemTime(beforeInForce);
      mockPrismaService.post.findFirst.mockResolvedValueOnce(creatorPost);
      const before = await page('/p/p-1');
      expect(before.indexable).toBe(false);
      expect(before.html).toContain(noindex);
      expect(before.html).not.toContain('canonical');
      expect(flat(lastRaw())).toMatch(/AND FALSE AND p\.id = \$N$/);

      vi.setSystemTime(new Date('2026-12-27T00:00:00.000Z'));
      mockPrismaService.post.findFirst.mockResolvedValueOnce(creatorPost);
      const after = await page('/p/p-1');
      expect(after.indexable).toBe(true);
      expect(after.html).toContain(
        '<link rel="canonical" href="https://circlesfera.com/p/p-1">',
      );
      postsSql.one.mockReset();
    });

    it.each(['CREATOR', 'BUSINESS'])(
      'does not list the post page of a %s Profile that turned it off',
      async (accountType) => {
        mockPrismaService.post.findFirst.mockResolvedValueOnce({
          id: 'p-1',
          caption: 'Not listed',
          profile: {
            fullName: 'Alice',
            username: 'alice',
            accountType,
            postsInSearchEngines: false,
          },
        });

        const post = await page('/p/p-1');

        expect(post.indexable).toBe(false);
        expect(post.html).toContain(noindex);
        expect(post.html).not.toContain('canonical');
        // The card still shows: turning it off is about search engines.
        expect(post.html).toContain('/api/v1/og-image/post/p-1');
        // Not asked of the database: its Profile could not have it listed.
        expect(postsSql.one).not.toHaveBeenCalled();
      },
    );

    it.each(['/p/p-1?x=1', '/p/p-1/'])(
      'does not list %s, a second address of a listed post, and points to its own',
      async (path) => {
        mockPrismaService.post.findFirst.mockResolvedValueOnce({
          id: 'p-1',
          caption: null,
          profile: {
            fullName: 'Alice',
            username: 'alice',
            accountType: 'CREATOR',
            postsInSearchEngines: true,
          },
        });
        postsSql.one.mockResolvedValueOnce([{ id: 'p-1' }]);

        const post = await page(path);

        // The post is looked up by its id alone, whatever follows it.
        expect(mockPrismaService.post.findFirst).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({ id: 'p-1' }),
          }),
        );
        expect(post.indexable).toBe(false);
        expect(post.html).toContain(noindex);
        expect(post.html).toContain(
          '<link rel="canonical" href="https://circlesfera.com/p/p-1">',
        );
      },
    );

    it('should generate meta tags for post route without caption or when post missing', async () => {
      mockPrismaService.post.findFirst.mockResolvedValueOnce({
        id: 'p-2',
        caption: null,
        profile: { fullName: null, username: 'bob' },
      });
      expect(await html('/p/p-2')).toContain('Post by bob');

      mockPrismaService.post.findFirst.mockResolvedValueOnce(null);
      expect(await html('/p/p-missing')).toContain(
        '<title>CircleSfera - The Next-Gen Social Network</title>',
      );
    });

    // PD-095 as amended: every public Profile of someone 18 or older is listed, with
    // its name, username and bio.
    it('lists the page of a Profile the preview may show, with its name, username and bio', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        username: 'bob',
        fullName: 'Bob Smith',
        bio: 'Tech enthusiast',
      });

      const profile = await page('/bob');
      expect(profile.html).toContain('Bob Smith (@bob) | CircleSfera');
      expect(profile.html).toContain('Tech enthusiast');
      expect(profile.html).toContain('/api/v1/og-image/profile/bob');
      expect(profile.html).toContain(
        '<link rel="canonical" href="https://circlesfera.com/bob">',
      );
      expect(profile.html).toContain(
        '<meta property="og:url" content="https://circlesfera.com/bob">',
      );
      expect(profile.indexable).toBe(true);
      expect(profile.html).not.toContain(noindex);
    });

    // Another spelling of a Profile's address shows its card and points to
    // its own address, and is not listed as a second page.
    it.each(['/BOB', '/bob/', '/bob?x=1'])(
      'does not list %s, a second address of the Profile',
      async (path) => {
        mockPrismaService.profile.findFirst.mockResolvedValueOnce({
          username: 'bob',
          fullName: 'Bob Smith',
          bio: null,
        });

        const profile = await page(path);
        expect(profile.indexable).toBe(false);
        expect(profile.html).toContain(noindex);
        expect(profile.html).toContain(
          '<link rel="canonical" href="https://circlesfera.com/bob">',
        );
        expect(profile.html).toContain(
          '<meta property="og:url" content="https://circlesfera.com/bob">',
        );
      },
    );

    // The lookup is by value, never a LIKE, where `_` would match any
    // character: the minor's private `john_doe` must never show, nor list,
    // the public `john.doe` of someone 18 or older.
    it('looks the name up by value, and shows nothing for another name the database returns', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        username: 'john.doe',
        fullName: 'John Doe',
        bio: 'Not the one asked for',
      });

      const profile = await page('/john_doe');

      expect(mockPrismaService.profile.findFirst).toHaveBeenCalledWith({
        where: {
          username: { in: ['john_doe'], mode: 'insensitive' },
          ...previewProfile,
        },
      });
      expect(profile.indexable).toBe(false);
      expect(profile.html).toContain(noindex);
      expect(profile.html).not.toContain('John Doe');
      expect(profile.html).not.toContain('canonical');
      expect(profile.html).toContain(
        '<title>CircleSfera - The Next-Gen Social Network</title>',
      );
    });

    it('looks up no Profile for an address of the site, however it is written', async () => {
      for (const path of ['/explore', '/EXPLORE', '/api', '/accounts']) {
        const other = await page(path);
        expect(other.indexable, path).toBe(false);
      }
      expect(mockPrismaService.profile.findFirst).not.toHaveBeenCalled();
    });

    it('does not list a Profile page the preview may not show', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce(null);

      const profile = await page('/minor_profile');
      expect(profile.indexable).toBe(false);
      expect(profile.html).toContain(noindex);
      expect(profile.html).toContain(
        '<title>CircleSfera - The Next-Gen Social Network</title>',
      );
    });

    it('names a Profile without a bio by its username, with no count', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        username: 'charlie',
        fullName: null,
        bio: null,
      });

      const profile = await html('/charlie');
      expect(profile).toContain('charlie (@charlie) | CircleSfera');
      expect(profile).toContain('@charlie on CircleSfera.');
      expect(profile).not.toMatch(/Followers|Following|Posts|Likes/);
    });

    it('marks every other page of the app not to be listed', async () => {
      for (const path of ['/explore', '/frames', '/explore/tags/sfera']) {
        const other = await page(path);
        expect(other.indexable, path).toBe(false);
        expect(other.html, path).toContain(noindex);
      }
    });

    describe('which Profiles and posts a preview may show', () => {
      it('reads a post page only from a public post of such a Profile', async () => {
        mockPrismaService.post.findFirst.mockResolvedValueOnce(null);
        await page('/p/p-1');
        expect(mockPrismaService.post.findFirst).toHaveBeenCalledWith({
          where: { id: 'p-1', ...previewPost },
          include: { profile: true },
        });
      });

      it('reads a Profile page only from a public Profile of someone 18 or older', async () => {
        mockPrismaService.profile.findFirst.mockResolvedValueOnce(null);
        await page('/ana');
        expect(mockPrismaService.profile.findFirst).toHaveBeenCalledWith({
          where: {
            username: { in: ['ana'], mode: 'insensitive' },
            ...previewProfile,
          },
        });
      });

      it('draws a card image from the same rule, reading no count', async () => {
        mockPrismaService.post.findFirst.mockResolvedValueOnce(null);
        mockPrismaService.profile.findFirst.mockResolvedValueOnce(null);

        await service.generatePostOgImage('p-1');
        await service.generateProfileOgImage('ana');

        // Its first picture only: never the author, the caption or a count.
        expect(mockPrismaService.post.findFirst).toHaveBeenCalledWith({
          where: { id: 'p-1', ...previewPost },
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
        expect(mockPrismaService.profile.findFirst).toHaveBeenCalledWith({
          where: {
            username: { in: ['ana'], mode: 'insensitive' },
            ...previewProfile,
          },
        });
      });

      // The database applies the rule; what it does not return gets the
      // plain card: a private Profile, a minor (or an account without a date
      // of birth), a removed, hidden or mature post, a suspended Profile.
      it.each([
        '/p/private-post',
        '/p/minor-post',
        '/p/removed-post',
        '/p/restricted-post',
        '/private_profile',
        '/minor_profile',
      ])(
        'shows the plain card for %s when it may not be previewed',
        async (path) => {
          const read = path.startsWith('/p/')
            ? mockPrismaService.post.findFirst
            : mockPrismaService.profile.findFirst;
          read.mockResolvedValueOnce(null);

          const plain = await html(path);

          expect(plain).toContain(
            '<title>CircleSfera - The Next-Gen Social Network</title>',
          );
          expect(plain).toContain(
            '<meta property="og:image" content="https://circlesfera.com/api/v1/og-image/plain">',
          );
          expect(plain).not.toContain('/api/v1/og-image/post');
          expect(plain).not.toContain('/api/v1/og-image/profile');
        },
      );
    });

    it('shows only the start of a long caption or bio', async () => {
      const caption = `${'a'.repeat(100)}SECRET-END`;
      mockPrismaService.post.findFirst.mockResolvedValueOnce({
        id: 'p-long',
        caption,
        profile: { fullName: 'Ana', username: 'ana' },
      });
      const post = await html('/p/p-long');
      expect(post).toContain(`content="${'a'.repeat(100)}..."`);
      expect(post).not.toContain('SECRET-END');

      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        username: 'ana',
        fullName: 'Ana',
        bio: `${'b'.repeat(100)}SECRET-END`,
      });
      expect(await html('/ana')).not.toContain('SECRET-END');
    });

    it('looks up no Profile for one of CircleSfera’s own pages', async () => {
      await page('/pricing');
      await page('/help/plans');
      expect(mockPrismaService.profile.findFirst).not.toHaveBeenCalled();
    });

    it('escapes user-controlled values in meta tags', async () => {
      mockPrismaService.post.findFirst.mockResolvedValueOnce({
        id: 'p-xss',
        caption: '"><script>alert(1)</script> & more',
        profile: { fullName: '<b>Eve</b>', username: 'eve' },
      });

      const escaped = await html('/p/p-xss');
      expect(escaped).not.toContain('<script>alert(1)</script>');
      expect(escaped).not.toContain('<b>Eve</b>');
      expect(escaped).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(escaped).toContain('&quot;&gt;');
      expect(escaped).toContain('&amp; more');
    });

    it('does not reflect a hostile path into markup or the redirect script', async () => {
      const hostile = await html('/p/"</script><script>alert(1)</script>');
      expect(hostile).not.toContain('</script><script>alert(1)');
      expect(hostile).toContain('\\u003c/script>');
    });

    it.each([
      '//evil.example',
      '@evil.example',
      'evil.example/path',
      'https://evil.example',
      '/a\\b',
      '/a\nb',
    ])('falls back to the home page for unsafe path %j', async (path) => {
      const unsafe = await html(path);
      expect(unsafe).toContain(
        'window.location.replace("https://circlesfera.com/")',
      );
      expect(unsafe).not.toContain('evil.example');
    });

    it('should fall back gracefully on database error', async () => {
      mockPrismaService.post.findFirst.mockRejectedValueOnce(
        new Error('DB failure'),
      );

      expect(await html('/p/p-fail')).toContain(
        '<title>CircleSfera - The Next-Gen Social Network</title>',
      );
    });
  });

  // The card images (PD-095): a JPEG of 1200×630 drawn from the post's own
  // picture or the Profile's photo, read from the server's own storage only;
  // the plain card (a PNG naming no one) in every other case.
  describe('the card images', () => {
    const uploadsDir = path.resolve(process.cwd(), 'uploads');
    const written: string[] = [];
    const RED = { r: 230, g: 20, b: 20 };
    const BLUE = { r: 20, g: 40, b: 230 };
    const YELLOW = { r: 240, g: 220, b: 20 };
    const GREEN = { r: 20, g: 200, b: 60 };

    // A picture kept by the local storage, at an address it gives.
    const stored = async (
      colour: { r: number; g: number; b: number },
      format: 'png' | 'jpeg' | 'webp',
      size: { width: number; height: number },
      address = `/uploads/${randomUUID()}.${format === 'jpeg' ? 'jpg' : format}`,
    ) => {
      const file = path.join(process.cwd(), address);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      await sharp({
        create: { ...size, channels: 3, background: colour },
      })
        .toFormat(format)
        .toFile(file);
      written.push(file);
      return address;
    };

    let picture: string;
    let videoCover: string;
    let videoStreamCover: string;
    let photo: string;
    let notAnImage: string;

    beforeAll(async () => {
      fs.mkdirSync(uploadsDir, { recursive: true });
      picture = await stored(RED, 'png', { width: 300, height: 200 });
      videoCover = await stored(BLUE, 'jpeg', { width: 180, height: 320 });
      videoStreamCover = await stored(
        YELLOW,
        'jpeg',
        { width: 320, height: 180 },
        `/uploads/${randomUUID()}/thumb.jpg`,
      );
      photo = await stored(GREEN, 'webp', { width: 200, height: 200 });
      notAnImage = `/uploads/${randomUUID()}.png`;
      fs.writeFileSync(path.join(process.cwd(), notAnImage), 'not a picture');
      written.push(path.join(process.cwd(), notAnImage));
    });

    afterAll(() => {
      for (const file of written) fs.rmSync(file, { force: true });
      fs.rmSync(path.dirname(path.join(process.cwd(), videoStreamCover)), {
        recursive: true,
        force: true,
      });
    });

    beforeEach(() => {
      drawn.count = 0;
    });

    // What the image is, read back with sharp, and its colour at a point.
    const decoded = async (image: OgImage) => {
      const meta = await sharp(image.body).metadata();
      const { data, info } = await sharp(image.body)
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const at = (x: number, y: number) => {
        const i = (y * info.width + x) * info.channels;
        return { r: data[i], g: data[i + 1], b: data[i + 2] };
      };
      return {
        format: meta.format,
        width: meta.width,
        height: meta.height,
        at,
      };
    };
    const near = (
      seen: { r: number; g: number; b: number },
      colour: { r: number; g: number; b: number },
    ) =>
      Math.abs(seen.r - colour.r) < 40 &&
      Math.abs(seen.g - colour.g) < 40 &&
      Math.abs(seen.b - colour.b) < 40;
    // The app's background, #030303 (--surface-base), within what a JPEG
    // or a palette changes.
    const isAppBackground = (seen: { r: number; g: number; b: number }) =>
      [seen.r, seen.g, seen.b].every((value) => Math.abs(value - 3) <= 4);

    const postWith = (
      media: Array<{
        type: string;
        url: string;
        standardUrl?: string | null;
        thumbnailUrl?: string | null;
        coverImageUrl?: string | null;
      }>,
    ) =>
      mockPrismaService.post.findFirst.mockResolvedValueOnce({
        media: media.map((m) => ({
          standardUrl: null,
          thumbnailUrl: null,
          coverImageUrl: null,
          ...m,
        })),
      });

    const expectPlain = (image: OgImage) => {
      expect(image.contentType).toBe('image/png');
      expect(image.body.equals(PLAIN_CARD.body)).toBe(true);
    };

    it('the plain card is a PNG of 1200×630', async () => {
      const plain = service.plainCardImage();
      expect(plain.contentType).toBe('image/png');
      const image = await decoded(plain);
      expect(image).toMatchObject({ format: 'png', width: 1200, height: 630 });
      // The app's background, in a corner away from the logo and wordmark.
      expect(isAppBackground(image.at(20, 600))).toBe(true);
    });

    it('draws a post’s card from its picture: a JPEG of 1200×630 filled with it', async () => {
      // The picture made for showing (standardUrl), not the original.
      postWith([
        {
          type: 'image',
          url: `/uploads/${randomUUID()}.png`,
          standardUrl: picture,
        },
      ]);

      const card = await service.generatePostOgImage('p-1');

      expect(card.contentType).toBe('image/jpeg');
      const image = await decoded(card);
      expect(image).toMatchObject({ format: 'jpeg', width: 1200, height: 630 });
      // Cropped to fill: its colour reaches the corners.
      for (const [x, y] of [
        [600, 315],
        [2, 2],
        [1197, 627],
      ]) {
        expect(near(image.at(x, y), RED), `${x},${y}`).toBe(true);
      }
    });

    it('draws a post’s card from the original picture when there is no picture made for showing', async () => {
      postWith([{ type: 'image', url: picture }]);

      const image = await decoded(await service.generatePostOgImage('p-1'));

      expect(image.format).toBe('jpeg');
      expect(near(image.at(600, 315), RED)).toBe(true);
    });

    it('draws a video post’s card from the cover chosen for it', async () => {
      postWith([
        {
          type: 'video',
          url: `/uploads/${randomUUID()}.mp4`,
          coverImageUrl: videoCover,
          thumbnailUrl: videoStreamCover,
        },
      ]);

      const image = await decoded(await service.generatePostOgImage('p-1'));

      expect(image).toMatchObject({ format: 'jpeg', width: 1200, height: 630 });
      expect(near(image.at(600, 315), BLUE)).toBe(true);
    });

    it('draws a video post’s card from the cover the server made with its stream, without a chosen one', async () => {
      postWith([
        {
          type: 'video',
          url: `/uploads/${randomUUID()}.mp4`,
          thumbnailUrl: videoStreamCover,
        },
      ]);

      const image = await decoded(await service.generatePostOgImage('p-1'));

      expect(image).toMatchObject({ format: 'jpeg', width: 1200, height: 630 });
      expect(near(image.at(600, 315), YELLOW)).toBe(true);
    });

    it('draws a Profile’s card from its photo, whole and centred on the dark background', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        username: 'ana',
        avatar: photo,
      });

      const card = await service.generateProfileOgImage('ana');

      expect(card.contentType).toBe('image/jpeg');
      const image = await decoded(card);
      expect(image).toMatchObject({ format: 'jpeg', width: 1200, height: 630 });
      expect(near(image.at(600, 315), GREEN)).toBe(true);
      // The square photo fills the height only: dark on each side.
      for (const x of [20, 1180]) {
        expect(isAppBackground(image.at(x, 315)), `${x}`).toBe(true);
      }
    });

    it('answers the plain card for a post or a Profile that may not be previewed, and reads no picture', async () => {
      mockPrismaService.post.findFirst.mockResolvedValueOnce(null);
      mockPrismaService.profile.findFirst.mockResolvedValueOnce(null);

      expectPlain(await service.generatePostOgImage('p-none'));
      expectPlain(await service.generateProfileOgImage('ana'));
      // Not a username: the database is not asked.
      expectPlain(await service.generateProfileOgImage('<script>hostile'));

      expect(mockPrismaService.profile.findFirst).toHaveBeenCalledTimes(1);
      expect(safeFetchMedia).not.toHaveBeenCalled();
      expect(drawn.count).toBe(0);
    });

    it('answers the plain card for a post without a picture, or with another kind of media first', async () => {
      postWith([]);
      expectPlain(await service.generatePostOgImage('p-text'));
      postWith([{ type: 'audio', url: picture }]);
      expectPlain(await service.generatePostOgImage('p-audio'));
      postWith([{ type: 'video', url: `/uploads/${randomUUID()}.mp4` }]);
      expectPlain(await service.generatePostOgImage('p-video'));

      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        username: 'ana',
        avatar: null,
      });
      expectPlain(await service.generateProfileOgImage('ana'));
      expect(safeFetchMedia).not.toHaveBeenCalled();
    });

    // A public route: it reads only the server's own files, never an
    // address anyone could have written into a row.
    it.each([
      'https://evil.example/a.png',
      'http://169.254.169.254/latest/meta-data',
      '/uploads/../.env',
      '/uploads/not-a-file-of-the-storage.png',
      `/uploads/${randomUUID()}/master.m3u8`,
      `/uploads/x/${randomUUID()}/thumb.jpg`,
    ])('answers the plain card, reading nothing, for %s', async (address) => {
      postWith([{ type: 'image', url: address }]);
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        username: 'ana',
        avatar: address,
      });

      expectPlain(await service.generatePostOgImage('p-1'));
      expectPlain(await service.generateProfileOgImage('ana'));

      expect(safeFetchMedia).not.toHaveBeenCalled();
    });

    it('answers the plain card for a file that is missing or not a picture, and says so without whose it is', async () => {
      const warn = vi
        .spyOn(
          (service as unknown as { logger: { warn: () => void } }).logger,
          'warn',
        )
        .mockImplementation(() => {});
      const missing = `/uploads/${randomUUID()}.jpg`;
      postWith([{ type: 'image', url: missing }]);
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        username: 'ana_private_name',
        avatar: notAnImage,
      });

      expectPlain(await service.generatePostOgImage('p-1'));
      expectPlain(await service.generateProfileOgImage('ana_private_name'));

      expect(warn).toHaveBeenCalledTimes(2);
      for (const [message] of warn.mock.calls as unknown as string[][]) {
        expect(message).not.toContain('/uploads/');
        expect(message).not.toContain('ana_private_name');
      }
      warn.mockRestore();
    });

    it('answers the plain card when the database fails', async () => {
      const warn = vi
        .spyOn(
          (service as unknown as { logger: { warn: () => void } }).logger,
          'warn',
        )
        .mockImplementation(() => {});
      mockPrismaService.post.findFirst.mockRejectedValueOnce(
        new Error('db down'),
      );
      mockPrismaService.profile.findFirst.mockRejectedValueOnce(
        new Error('db down'),
      );

      expectPlain(await service.generatePostOgImage('p-1'));
      expectPlain(await service.generateProfileOgImage('ana'));
      expect(warn).toHaveBeenCalledTimes(2);
      warn.mockRestore();
    });

    // The rule is read on every request; the picture is drawn once in ten
    // minutes.
    // Kept in this server's memory, never in the shared Redis: anyone asking
    // for many cards could fill it, and the queues need it.
    it('keeps a drawn card in memory, not in the shared cache: the second request asks the database again, and reads and draws nothing', async () => {
      postWith([{ type: 'image', url: picture }]);
      const first = await service.generatePostOgImage('p-1');
      expect(drawn.count).toBe(1);
      expect(safeFetchMedia).toHaveBeenCalledTimes(1);

      postWith([{ type: 'image', url: picture }]);
      const second = await service.generatePostOgImage('p-1');

      expect(mockPrismaService.post.findFirst).toHaveBeenCalledTimes(2);
      expect(drawn.count).toBe(1);
      expect(safeFetchMedia).toHaveBeenCalledTimes(1);
      expect(second.contentType).toBe('image/jpeg');
      expect(second.body.equals(first.body)).toBe(true);
      expect(mockCache.get).not.toHaveBeenCalled();
      expect(mockCache.set).not.toHaveBeenCalled();
      expect(OG_IMAGE_CACHE_MAX_BYTES).toBe(32 * 1024 * 1024);
    });

    it('draws the card again once it has been kept ten minutes', async () => {
      postWith([{ type: 'image', url: picture }]);
      await service.generatePostOgImage('p-1');
      vi.setSystemTime(now.getTime() + OG_IMAGE_CACHE_TTL_MS - 1);
      postWith([{ type: 'image', url: picture }]);
      await service.generatePostOgImage('p-1');
      expect(drawn.count).toBe(1);

      vi.setSystemTime(now.getTime() + OG_IMAGE_CACHE_TTL_MS);
      postWith([{ type: 'image', url: picture }]);
      await service.generatePostOgImage('p-1');
      expect(drawn.count).toBe(2);
      expect(OG_IMAGE_CACHE_TTL_MS).toBe(600_000);
    });

    it('keeps a post’s card and a Profile’s card of the same picture apart', async () => {
      postWith([{ type: 'image', url: picture }]);
      await service.generatePostOgImage('p-1');
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        username: 'ana',
        avatar: picture,
      });
      const profileCard = await service.generateProfileOgImage('ana');

      expect(drawn.count).toBe(2);
      // Drawn whole, not the post's crop: dark on the sides.
      expect(near((await decoded(profileCard)).at(20, 315), RED)).toBe(false);
    });

    it('keeps a picture that could not be drawn, and does not read it again', async () => {
      const warn = vi
        .spyOn(
          (service as unknown as { logger: { warn: () => void } }).logger,
          'warn',
        )
        .mockImplementation(() => {});
      for (let i = 0; i < 2; i++) {
        postWith([{ type: 'image', url: notAnImage }]);
        expectPlain(await service.generatePostOgImage('p-1'));
      }
      expect(safeFetchMedia).toHaveBeenCalledTimes(1);
      // The turn of the failed drawing was given back.
      expect(
        (service as unknown as { renders: Semaphore }).renders.available,
      ).toBe(2);
      warn.mockRestore();
    });

    // Two cards are drawn at a time; requests do not pile up behind them.
    describe('when every turn to draw is taken', () => {
      const renders = () =>
        (service as unknown as { renders: Semaphore }).renders;
      // Both turns taken, as by two cards being drawn.
      const takeBothTurns = async () => [
        await renders().acquire(),
        await renders().acquire(),
      ];

      it('answers the plain card at once when 20 requests already wait, and keeps nothing', async () => {
        const held = await takeBothTurns();
        const waiting = Array.from({ length: OG_RENDER_MAX_WAITING }, () =>
          renders().acquire(),
        );

        postWith([{ type: 'image', url: picture }]);
        expectPlain(await service.generatePostOgImage('p-1'));
        expect(safeFetchMedia).not.toHaveBeenCalled();

        for (const release of held) release();
        for (const turn of waiting) (await turn)();

        // Not kept as a picture that could not be drawn: drawn now.
        postWith([{ type: 'image', url: picture }]);
        const card = await service.generatePostOgImage('p-1');
        expect(card.contentType).toBe('image/jpeg');
      });

      it('answers the plain card after 3 seconds of waiting, leaves the queue at once, and keeps nothing', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        const held = await takeBothTurns();

        postWith([{ type: 'image', url: picture }]);
        const answer = service.generatePostOgImage('p-1');
        // The request reaches its wait.
        await new Promise((resolve) => setImmediate(resolve));
        expect(renders().waiting).toBe(1);
        await vi.advanceTimersByTimeAsync(OG_RENDER_MAX_WAIT_MS);

        expectPlain(await answer);
        expect(safeFetchMedia).not.toHaveBeenCalled();
        // It no longer counts as waiting, though both turns are still taken.
        expect(renders().waiting).toBe(0);

        for (const release of held) release();
        await new Promise((resolve) => setImmediate(resolve));
        expect(renders().available).toBe(2);
        expect(renders().waiting).toBe(0);
        vi.useRealTimers();

        postWith([{ type: 'image', url: picture }]);
        const card = await service.generatePostOgImage('p-1');
        expect(card.contentType).toBe('image/jpeg');
      });
    });
  });

  // Public routes nobody signs in to: the number of database reads of each
  // is fixed here, so that a read inside a loop cannot come back unnoticed.
  describe('how much each public page reads', () => {
    const reads = () =>
      [
        mockPrismaService.user.findMany,
        mockPrismaService.profile.findMany,
        mockPrismaService.profile.findFirst,
        mockPrismaService.post.findMany,
        mockPrismaService.post.findFirst,
      ].reduce((total, read) => total + read.mock.calls.length, 0);

    it('reads nothing for robots.txt', () => {
      service.generateRobotsTxt();

      expect(reads()).toBe(0);
    });

    it.each([
      ['a post page', '/p/post-1', 1],
      ['a profile page', '/ana', 1],
      ['the home page', '/', 0],
      ['a page of the app', '/explore', 0],
      ['a path that is not of this site', '//evil.example/p/1', 0],
    ])('reads at most once for %s', async (_what, path, most) => {
      mockPrismaService.post.findFirst.mockResolvedValueOnce(null);
      mockPrismaService.profile.findFirst.mockResolvedValueOnce(null);

      await page(path);

      expect(reads()).toBeLessThanOrEqual(most);
      mockPrismaService.post.findFirst.mockReset();
      mockPrismaService.profile.findFirst.mockReset();
    });

    // A post whose Profile could have it listed is asked of the site map's
    // rule too: two reads, never more.
    it('reads twice at most for the page of a post that may be listed', async () => {
      mockPrismaService.post.findFirst.mockResolvedValueOnce({
        id: 'post-1',
        caption: null,
        profile: {
          fullName: null,
          username: 'ana',
          accountType: 'CREATOR',
          postsInSearchEngines: true,
        },
      });

      await page('/p/post-1');

      expect(reads()).toBe(1);
      expect(mockPrismaService.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it('reads the site map index in two counts, whatever it holds', async () => {
      mockPrismaService.profile.count.mockResolvedValueOnce(10 ** 7);
      postsSql.count.mockResolvedValueOnce(10 ** 8);

      await service.generateSitemapIndex();

      expect(reads()).toBe(0);
      expect(mockPrismaService.profile.count).toHaveBeenCalledTimes(1);
      expect(mockPrismaService.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it('reads one bounded window for a part of posts', async () => {
      postsSql.count.mockResolvedValueOnce(1);

      await service.generateSitemapPart('posts', 1);

      // The count, then one window of at most SITEMAP_PART_SIZE.
      expect(mockPrismaService.$queryRaw).toHaveBeenCalledTimes(2);
      expect(asked(postsSql.window).values.at(-1)).toBeLessThanOrEqual(50_000);
    });

    it('reads one bounded window for a part of the site map, and nothing for the pages', async () => {
      mockPrismaService.profile.count.mockResolvedValueOnce(1);
      mockPrismaService.profile.findMany.mockResolvedValueOnce([]);

      await service.generateSitemapPart('pages', 1);
      expect(reads()).toBe(0);
      await service.generateSitemapPart('profiles', 1);

      // One window (the count is read once an hour, not per part).
      expect(reads()).toBe(1);
      expect(
        mockPrismaService.profile.findMany.mock.calls[0][0].take,
      ).toBeLessThanOrEqual(50_000);
    });
  });
});
