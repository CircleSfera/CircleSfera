import { ageOn } from '@circlesfera/shared';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  isIndexablePath,
  latestBirthDateOfAge,
  PLAIN_CARD_SVG,
  SeoService,
  SITEMAP_KINDS,
  type SitemapKind,
} from './seo.service.js';

describe('SeoService', () => {
  let service: SeoService;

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
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SeoService,
        { provide: PrismaService, useValue: mockPrismaService },
      ],
    }).compile();

    service = module.get<SeoService>(SeoService);
    vi.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  // PD-095: search engines list only CircleSfera's own pages.
  describe('the site map', () => {
    const locs = (xml: string | null) =>
      [...(xml ?? '').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

    it('the index lists the one part of CircleSfera’s own pages, and no Profile or post', () => {
      const xml = service.generateSitemapIndex();

      expect(xml).toContain('<sitemapindex');
      expect(locs(xml)).toEqual([
        'https://circlesfera.com/sitemap-pages-1.xml',
      ]);
      expect(SITEMAP_KINDS).toEqual(['pages']);
    });

    it('the pages part lists CircleSfera’s own pages only, and has no second page', () => {
      const xml = service.generateSitemapPart('pages', 1);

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
      expect(service.generateSitemapPart('pages', 2)).toBeNull();
      expect(service.generateSitemapPart('pages', 0)).toBeNull();
    });

    it('has no part of Profiles or posts, and reads nothing to say so', () => {
      for (const kind of ['profiles', 'posts']) {
        expect(service.generateSitemapPart(kind as SitemapKind, 1)).toBeNull();
      }
      expect(mockPrismaService.profile.findMany).not.toHaveBeenCalled();
      expect(mockPrismaService.post.findMany).not.toHaveBeenCalled();
      expect(mockPrismaService.profile.count).not.toHaveBeenCalled();
      expect(mockPrismaService.post.count).not.toHaveBeenCalled();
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
  });

  describe('which pages search engines may list (PD-095)', () => {
    it.each([
      '/',
      '/pricing',
      '/features',
      '/features/stories',
      '/principles',
      '/help',
      '/help/reset-password',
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

    it.each([
      '/ana',
      '/ana/',
      '/p/post-1',
      '/post/post-1',
      '/frames',
      '/explore',
      '/explore/tags/sfera',
      '/explore/places/1',
      '/audio/1',
      '/stories/highlights/1',
      '/live/1',
      '/features/a/b',
    ])('marks %s not to be listed', (path) => {
      expect(isIndexablePath(path)).toBe(false);
    });
  });

  describe('latestBirthDateOfAge', () => {
    it.each([
      ['2026-11-29', '2008-11-29'],
      ['2026-03-01', '2008-03-01'],
      // A leap day: the year of birth has no 29 February.
      ['2028-02-29', '2010-02-28'],
    ])('on %s, the latest date of birth of an adult is %s', (day, latest) => {
      expect(
        latestBirthDateOfAge(18, new Date(`${day}T15:00:00.000Z`)),
      ).toEqual(new Date(`${latest}T00:00:00.000Z`));
    });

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
  });

  describe('generateOpenGraphHtml', () => {
    it('should generate fallback meta tags for home route', async () => {
      const html = await service.generateOpenGraphHtml('/');
      expect(html).toContain(
        '<title>CircleSfera - The Next-Gen Social Network</title>',
      );
      expect(html).toContain('og:image');
    });

    it('should generate meta tags for post route', async () => {
      mockPrismaService.post.findFirst.mockResolvedValueOnce({
        id: 'p-1',
        caption: 'Amazing post description',
        profile: { fullName: 'Alice', username: 'alice' },
      });

      const html = await service.generateOpenGraphHtml('/p/p-1');
      expect(html).toContain(
        'Alice on CircleSfera: &quot;Amazing post description...&quot;',
      );
      expect(html).toContain('/api/v1/og-image/post/p-1');
    });

    it('should generate meta tags for post route without caption or when post missing', async () => {
      mockPrismaService.post.findFirst.mockResolvedValueOnce({
        id: 'p-2',
        caption: null,
        profile: { fullName: null, username: 'bob' },
      });

      const htmlWithNullCaption = await service.generateOpenGraphHtml('/p/p-2');
      expect(htmlWithNullCaption).toContain('Post by bob');

      mockPrismaService.post.findFirst.mockResolvedValueOnce(null);
      const htmlNullPost = await service.generateOpenGraphHtml('/p/p-missing');
      expect(htmlNullPost).toContain(
        '<title>CircleSfera - The Next-Gen Social Network</title>',
      );
    });

    it('should generate meta tags for profile route', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        username: 'bob',
        fullName: 'Bob Smith',
        bio: 'Tech enthusiast',
        _count: { followers: 50, following: 10 },
      });

      const html = await service.generateOpenGraphHtml('/bob');
      expect(html).toContain('Bob Smith (@bob) | CircleSfera');
      expect(html).toContain('Tech enthusiast');
      expect(html).toContain('/api/v1/og-image/profile/bob');
    });

    it('should generate meta tags for profile route without bio or when profile missing', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        username: 'charlie',
        fullName: 'Charlie',
        bio: null,
        _count: { followers: 10, following: 5 },
      });

      const htmlNoBio = await service.generateOpenGraphHtml('/charlie');
      expect(htmlNoBio).toContain(
        'Follow @charlie on CircleSfera. 10 Followers.',
      );

      mockPrismaService.profile.findFirst.mockResolvedValueOnce(null);
      const htmlNullProfile = await service.generateOpenGraphHtml('/notfound');
      expect(htmlNullProfile).toContain(
        '<title>CircleSfera - The Next-Gen Social Network</title>',
      );
    });

    // PD-095: a preview shows the content of a public Profile of an adult,
    // and of its public posts; a private Profile, a minor, a removed or
    // restricted item gets the plain card.
    describe('which Profiles and posts a preview may show', () => {
      const now = new Date('2026-11-29T10:00:00.000Z');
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
          // Born on 29 November 2008 or before: 18 or older that day.
          dateOfBirth: { lte: new Date('2008-11-29T00:00:00.000Z') },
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

      beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(now);
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it('reads a post page only from a public post of such a Profile', async () => {
        mockPrismaService.post.findFirst.mockResolvedValueOnce(null);
        await service.generateOpenGraphHtml('/p/p-1');
        expect(mockPrismaService.post.findFirst.mock.calls[0][0].where).toEqual(
          { id: 'p-1', ...previewPost },
        );
      });

      it('reads a Profile page only from a public Profile of an adult', async () => {
        mockPrismaService.profile.findFirst.mockResolvedValueOnce(null);
        await service.generateOpenGraphHtml('/ana');
        expect(
          mockPrismaService.profile.findFirst.mock.calls[0][0].where,
        ).toEqual({
          username: { equals: 'ana', mode: 'insensitive' },
          ...previewProfile,
        });
      });

      it('draws a card image from the same rule', async () => {
        mockPrismaService.post.findFirst.mockResolvedValueOnce(null);
        mockPrismaService.profile.findFirst.mockResolvedValueOnce(null);

        await service.generatePostOgImage('p-1');
        await service.generateProfileOgImage('ana');

        expect(mockPrismaService.post.findFirst.mock.calls[0][0].where).toEqual(
          { id: 'p-1', ...previewPost },
        );
        expect(
          mockPrismaService.profile.findFirst.mock.calls[0][0].where,
        ).toEqual({
          username: { equals: 'ana', mode: 'insensitive' },
          ...previewProfile,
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
        '/private-profile',
        '/minor-profile',
      ])(
        'shows the plain card for %s when it may not be previewed',
        async (path) => {
          const read = path.startsWith('/p/')
            ? mockPrismaService.post.findFirst
            : mockPrismaService.profile.findFirst;
          read.mockResolvedValueOnce(null);

          const html = await service.generateOpenGraphHtml(path);

          expect(html).toContain(
            '<title>CircleSfera - The Next-Gen Social Network</title>',
          );
          expect(html).toContain(
            '<meta property="og:image" content="https://circlesfera.com/assets/og-default.jpg">',
          );
          expect(html).not.toContain('/api/v1/og-image/');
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
      const post = await service.generateOpenGraphHtml('/p/p-long');
      expect(post).toContain(`content="${'a'.repeat(100)}..."`);
      expect(post).not.toContain('SECRET-END');

      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        username: 'ana',
        fullName: 'Ana',
        bio: `${'b'.repeat(100)}SECRET-END`,
        _count: { followers: 1, following: 1 },
      });
      const profile = await service.generateOpenGraphHtml('/ana');
      expect(profile).not.toContain('SECRET-END');
    });

    it('marks a Profile or post page not to be listed, and leaves CircleSfera’s own pages listable', async () => {
      mockPrismaService.post.findFirst.mockResolvedValueOnce({
        id: 'p-1',
        caption: 'Hello',
        profile: { fullName: 'Ana', username: 'ana' },
      });
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        username: 'ana',
        fullName: 'Ana',
        bio: null,
        _count: { followers: 1, following: 1 },
      });
      const noindex = '<meta name="robots" content="noindex">';

      expect(await service.generateOpenGraphHtml('/p/p-1')).toContain(noindex);
      expect(await service.generateOpenGraphHtml('/ana')).toContain(noindex);
      expect(await service.generateOpenGraphHtml('/explore')).toContain(
        noindex,
      );
      expect(await service.generateOpenGraphHtml('/')).not.toContain(noindex);
      expect(await service.generateOpenGraphHtml('/pricing')).not.toContain(
        noindex,
      );
    });

    it('looks up no Profile for one of CircleSfera’s own pages', async () => {
      await service.generateOpenGraphHtml('/pricing');
      await service.generateOpenGraphHtml('/help/plans');
      expect(mockPrismaService.profile.findFirst).not.toHaveBeenCalled();
    });

    it('escapes user-controlled values in meta tags', async () => {
      mockPrismaService.post.findFirst.mockResolvedValueOnce({
        id: 'p-xss',
        caption: '"><script>alert(1)</script> & more',
        profile: { fullName: '<b>Eve</b>', username: 'eve' },
      });

      const html = await service.generateOpenGraphHtml('/p/p-xss');
      expect(html).not.toContain('<script>alert(1)</script>');
      expect(html).not.toContain('<b>Eve</b>');
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(html).toContain('&quot;&gt;');
      expect(html).toContain('&amp; more');
    });

    it('does not reflect a hostile path into markup or the redirect script', async () => {
      const html = await service.generateOpenGraphHtml(
        '/p/"</script><script>alert(1)</script>',
      );
      expect(html).not.toContain('</script><script>alert(1)');
      expect(html).toContain('\\u003c/script>');
    });

    it.each([
      '//evil.example',
      '@evil.example',
      'evil.example/path',
      'https://evil.example',
      '/a\\b',
      '/a\nb',
    ])('falls back to the home page for unsafe path %j', async (path) => {
      const html = await service.generateOpenGraphHtml(path);
      expect(html).toContain(
        'window.location.replace("https://circlesfera.com/")',
      );
      expect(html).not.toContain('evil.example');
    });

    it('should fall back gracefully on database error', async () => {
      mockPrismaService.post.findFirst.mockRejectedValueOnce(
        new Error('DB failure'),
      );

      const html = await service.generateOpenGraphHtml('/p/p-fail');
      expect(html).toContain(
        '<title>CircleSfera - The Next-Gen Social Network</title>',
      );
    });
  });

  describe('generatePostOgImage & generateProfileOgImage', () => {
    it('should generate SVG card for post with long caption', async () => {
      mockPrismaService.post.findFirst.mockResolvedValueOnce({
        id: 'post-1',
        caption:
          'This is an extremely long post caption designed to test the truncation logic when the text exceeds ninety characters in length!',
        profile: {
          username: 'creator',
          fullName: 'Creator User',
          verificationLevel: 'VERIFIED',
          user: {},
        },
        _count: { likes: 10, comments: 2 },
      });

      const svg = await service.generatePostOgImage('post-1');
      expect(svg).toContain('<svg');
      expect(svg).toContain('Creator User');
      expect(svg).toContain('10 Likes');
      expect(svg).toContain('CircleSfera');
    });

    it('draws the plain CircleSfera card for a post that may not be previewed', async () => {
      mockPrismaService.post.findFirst.mockResolvedValueOnce(null);

      const svg = await service.generatePostOgImage('post-none');
      expect(svg).toBe(PLAIN_CARD_SVG);
      expect(svg).toContain('<svg');
      expect(svg).not.toContain('Likes');
      expect(svg).not.toContain('@');
    });

    it('should generate SVG card for post with short caption and BASIC verification', async () => {
      mockPrismaService.post.findFirst.mockResolvedValueOnce({
        id: 'post-short',
        caption: 'Short caption',
        profile: {
          username: 'basicuser',
          fullName: null,
          verificationLevel: 'BASIC',
          user: {},
        },
        _count: { likes: 0, comments: 0 },
      });

      const svg = await service.generatePostOgImage('post-short');
      expect(svg).toContain('<svg');
      expect(svg).toContain('basicuser');
      expect(svg).toContain('Short caption');
    });

    it('should generate SVG card for post with no caption', async () => {
      mockPrismaService.post.findFirst.mockResolvedValueOnce({
        id: 'post-nocap',
        caption: null,
        profile: {
          username: 'nocap',
          fullName: 'No Cap User',
          verificationLevel: 'VERIFIED',
          user: {},
        },
        _count: null,
      });

      const svg = await service.generatePostOgImage('post-nocap');
      expect(svg).toContain('Visual content on CircleSfera');
      expect(svg).toContain('0 Likes');
    });

    it('should generate SVG card for profile with short bio and null bio', async () => {
      mockPrismaService.profile.findFirst = vi.fn().mockResolvedValueOnce({
        username: 'shortbio',
        fullName: null,
        bio: 'Just a short bio',
        _count: null,
        user: {},
      });

      const svgShort = await service.generateProfileOgImage('shortbio');
      expect(svgShort).toContain('Just a short bio');
      expect(svgShort).toContain('0 Followers');

      mockPrismaService.profile.findFirst = vi.fn().mockResolvedValueOnce({
        username: 'nobio',
        fullName: 'No Bio User',
        bio: null,
        _count: { followers: 5, following: 3, posts: 1 },
        user: {},
      });

      const svgNoBio = await service.generateProfileOgImage('nobio');
      expect(svgNoBio).toContain('Explore @nobio profile on CircleSfera.');
    });

    it('should generate SVG card for profile with long bio', async () => {
      mockPrismaService.profile.findFirst = vi.fn().mockResolvedValueOnce({
        username: 'procreator',
        fullName: 'Pro Creator',
        bio: 'This is an extremely long user biography specifically crafted to test truncation beyond one hundred characters in length for SVG rendering.',
        _count: { followers: 1250, following: 100, posts: 45 },
        user: { verificationLevel: 'BASIC' },
      });

      const svg = await service.generateProfileOgImage('procreator');
      expect(svg).toContain('<svg');
      expect(svg).toContain('Pro Creator');
      expect(svg).toContain('1250 Followers');
      expect(svg).toContain('CircleSfera');
    });

    it('escapes markup in SVG cards', async () => {
      mockPrismaService.post.findFirst.mockResolvedValueOnce({
        id: 'post-xss',
        caption: '<script>alert(1)</script>',
        profile: {
          username: 'eve',
          fullName: 'Eve <img>',
          verificationLevel: 'BASIC',
        },
        _count: { likes: 1, comments: 1 },
      });
      const postSvg = await service.generatePostOgImage('post-xss');
      expect(postSvg).not.toContain('<script>');
      expect(postSvg).not.toContain('<img>');
      expect(postSvg).toContain('&lt;script&gt;');

      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        username: 'eve',
        fullName: '"><x>',
        bio: "'</text><script>",
        _count: { followers: 0, following: 0, posts: 0 },
      });
      const profileSvg = await service.generateProfileOgImage('eve');
      expect(profileSvg).not.toContain('<script>');
      expect(profileSvg).not.toContain('<x>');
    });

    it('does not reflect the requested username when the profile is ineligible', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce(null);
      const svg = await service.generateProfileOgImage('<script>hostile');
      expect(svg).not.toContain('hostile');
      expect(svg).toBe(PLAIN_CARD_SVG);
    });

    it('draws the plain CircleSfera card for a Profile that may not be previewed', async () => {
      mockPrismaService.profile.findFirst = vi.fn().mockResolvedValueOnce(null);

      const svg = await service.generateProfileOgImage('unknownuser');
      expect(svg).toBe(PLAIN_CARD_SVG);
      expect(svg).not.toContain('unknownuser');
      expect(svg).not.toContain('Followers');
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
      mockPrismaService.post.findFirst.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue(null);

      await service.generateOpenGraphHtml(path);

      expect(reads()).toBeLessThanOrEqual(most);
    });

    it('reads nothing for the site map, its index or its part', () => {
      service.generateSitemapIndex();
      service.generateSitemapPart('pages', 1);

      expect(reads()).toBe(0);
      expect(mockPrismaService.profile.count).not.toHaveBeenCalled();
      expect(mockPrismaService.post.count).not.toHaveBeenCalled();
    });
  });
});
