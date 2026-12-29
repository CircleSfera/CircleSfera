import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Logger } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Prisma } from '@prisma/client';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { AdDeliveryService } from '../ad-delivery/ad-delivery.service.js';
import { AdRetentionService } from '../ad-delivery/ad-retention.service.js';
import { AIService } from '../ai/ai.service.js';
import { LISTED_POST } from '../common/policies/removed-content.policy.js';
import { setAsideMark } from '../common/policies/set-aside.policy.js';
import { paidAuthorFor } from '../common/promotions/paid-author.js';
import { ExperimentsService } from '../experiments/experiments.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StoriesService } from '../stories/stories.service.js';
import { FeedService } from './feed.service.js';
import { FEED_HOME_FOLLOWING_FIRST } from './feed-experiments.js';
import { FeedInboxService } from './feed-inbox.service.js';
import { FeedPreferencesService } from './feed-preferences.service.js';
import { PaidPostsService } from './paid-posts.service.js';

// A viewer who turned 18 today (UTC), and one a day short of it. On 29
// February of a leap year, someone born on 28 February 18 years ago.
// "Today" is fixed and the clock is held on it (only Date is faked), so a run
// that crosses midnight cannot turn the minor 18.
const TODAY = new Date('2026-06-15T12:00:00.000Z');
const OF_AGE = (() => {
  const [y, m, d] = [
    TODAY.getUTCFullYear() - 18,
    TODAY.getUTCMonth(),
    TODAY.getUTCDate(),
  ];
  const born = new Date(Date.UTC(y, m, d));
  return born.getUTCMonth() === m ? born : new Date(Date.UTC(y, m + 1, 0));
})();
const MINOR = new Date(OF_AGE.getTime() + 24 * 60 * 60 * 1000);

// Nothing set aside, unless a test says otherwise.
vi.mock('../common/policies/set-aside.policy.js', async (original) => ({
  ...(await original<
    typeof import('../common/policies/set-aside.policy.js')
  >()),
  setAsideMark: vi.fn().mockResolvedValue('nothing'),
}));

describe('FeedService', () => {
  let service: FeedService;
  let paidPosts: PaidPostsService;
  // A page of the feed with what is paid for in its places.
  const withPaidPosts = async (page: { id: string }[], viewer: string) =>
    (await (service as any).withPaidPosts({ data: page }, viewer, true)).data;

  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: TODAY });
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  const mockPrismaService = {
    // The plans of the viewing Profile: none unless a test gives one.
    platformSubscription: { findMany: vi.fn().mockResolvedValue([]) },
    user: { findMany: vi.fn().mockResolvedValue([]) },
    block: { findMany: vi.fn().mockResolvedValue([]) },
    like: {
      findMany: vi.fn(),
    },
    post: {
      findMany: vi.fn(),
      count: vi.fn(),
    },
    follow: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    favoriteProfile: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    feedMutedKeyword: { findMany: vi.fn().mockResolvedValue([]) },
    mute: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    creatorSubscription: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    promotion: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    promotionView: {
      findMany: vi.fn().mockResolvedValue([]),
      createMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    userSettings: {
      findUnique: vi.fn().mockResolvedValue(null),
    },
    profile: {
      findUnique: vi.fn().mockResolvedValue({ userId: 'account-1' }),
    },
    $queryRaw: vi.fn(),
  };

  const mockAIService = {};
  const mockCache = {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined),
  };

  const mockFeedInboxService = {
    getInbox: vi.fn().mockResolvedValue([]),
    getInboxCount: vi.fn().mockResolvedValue(0),
    rebuildInbox: vi.fn().mockResolvedValue(0),
    isOfThoseFollowed: vi.fn().mockResolvedValue(true),
  };

  const mockFeedPreferences = {
    getFilterSets: vi.fn().mockResolvedValue({
      hiddenPostIds: [],
      hiddenAuthorIds: [],
      mutedKeywords: [],
    }),
  };

  const mockAdDelivery = {
    candidates: vi.fn().mockResolvedValue([]),
    keepGiven: vi.fn().mockResolvedValue(undefined),
  };
  const mockStories = { listFor: vi.fn() };
  const mockRetention = { withholdsFrom: vi.fn().mockResolvedValue(false) };
  const mockExperiments = {
    isFeatureEnabled: vi.fn().mockResolvedValue(false),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FeedService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: AIService, useValue: mockAIService },
        { provide: CACHE_MANAGER, useValue: mockCache },
        { provide: FeedInboxService, useValue: mockFeedInboxService },
        { provide: FeedPreferencesService, useValue: mockFeedPreferences },
        { provide: ExperimentsService, useValue: mockExperiments },
        PaidPostsService,
        { provide: AdDeliveryService, useValue: mockAdDelivery },
        { provide: AdRetentionService, useValue: mockRetention },
        { provide: StoriesService, useValue: mockStories },
      ],
    }).compile();

    service = module.get<FeedService>(FeedService);
    paidPosts = module.get<PaidPostsService>(PaidPostsService);
    vi.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getHybridFeed', () => {
    it('uses following feed when feed_home_following_first is on', async () => {
      mockExperiments.isFeatureEnabled.mockResolvedValueOnce(true);
      mockFeedInboxService.getInbox.mockResolvedValueOnce(['p1']);
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        { id: 'p1', likes: [], contentRating: 'GENERAL' },
      ]);
      mockFeedInboxService.getInboxCount.mockResolvedValueOnce(1);

      const result = (await service.getHybridFeed(
        'profile-1',
        { page: 1, limit: 10 },
        'account-1',
      )) as any;

      expect(mockExperiments.isFeatureEnabled).toHaveBeenCalledWith(
        FEED_HOME_FOLLOWING_FIRST,
        'account-1',
      );
      expect(mockPrismaService.$queryRaw).not.toHaveBeenCalled();
      expect(result.data[0].id).toBe('p1');
    });

    it('should query hybrid SQL if user has likes', async () => {
      // User has 1 like
      mockPrismaService.like.findMany.mockResolvedValue([{ postId: '1' }]);
      // Embedding lookup + hybrid ranking via $queryRaw
      mockPrismaService.$queryRaw
        .mockResolvedValueOnce([{ taste: '[0.1, 0.2]' }])
        .mockResolvedValueOnce([{ id: '2', final_score: 5.5 }]);
      // Hydrating returns the full post
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        { id: '2', likes: [] },
      ]);

      const result = (await service.getHybridFeed('user-1', {
        page: 1,
        limit: 10,
      })) as any;

      expect(mockPrismaService.$queryRaw).toHaveBeenCalled();
      expect(result.data).toHaveLength(1);
      expect(result.data[0].id).toBe('2');
      expect((result.data[0] as any).algScore).toBe(5.5);
    });

    it('leaves out a ranked post deleted, archived or removed before it is loaded', async () => {
      mockPrismaService.like.findMany.mockResolvedValue([{ postId: '1' }]);
      mockPrismaService.$queryRaw
        .mockResolvedValueOnce([{ taste: '[0.1, 0.2]' }])
        .mockResolvedValueOnce([{ id: '2', final_score: 5.5 }]);
      mockPrismaService.post.findMany.mockResolvedValueOnce([]);

      await service.getHybridFeed('user-1', { page: 1, limit: 10 });

      expect(mockPrismaService.post.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: { in: ['2'] }, ...LISTED_POST },
        }),
      );
    });

    it('generates and returns an asOf snapshot when the client sends none', async () => {
      vi.useFakeTimers();
      const fixedNow = new Date('2026-03-01T12:00:00.000Z');
      vi.setSystemTime(fixedNow);
      try {
        mockPrismaService.like.findMany.mockResolvedValue([]);
        mockPrismaService.$queryRaw.mockResolvedValueOnce([
          { id: '3', final_score: 1 },
        ]);
        mockPrismaService.post.findMany.mockResolvedValueOnce([
          { id: '3', likes: [] },
        ]);

        const result = (await service.getHybridFeed('user-1', {
          page: 1,
          limit: 10,
        })) as any;

        expect(result.asOf).toBe(fixedNow.toISOString());
      } finally {
        // Back to the file's held clock, not the real one.
        vi.useRealTimers();
        vi.useFakeTimers({ toFake: ['Date'], now: TODAY });
      }
    });

    it('filters out posts created after asOf in both the vector and non-vector SQL branches', async () => {
      const fixedAsOf = '2026-01-01T00:00:00.000Z';

      mockPrismaService.like.findMany.mockResolvedValueOnce([]);
      mockPrismaService.$queryRaw.mockResolvedValueOnce([
        { id: 'non-vector', final_score: 1 },
      ]);
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        { id: 'non-vector', likes: [] },
      ]);

      await service.getHybridFeed('user-1', {
        page: 1,
        limit: 10,
        asOf: fixedAsOf,
      });

      const nonVectorStrings: TemplateStringsArray =
        mockPrismaService.$queryRaw.mock.calls[0][0];
      expect(nonVectorStrings.join('')).toContain('AND p."createdAt" <= ');

      mockPrismaService.like.findMany.mockResolvedValueOnce([
        { postId: 'liked-1' },
      ]);
      mockPrismaService.$queryRaw
        .mockResolvedValueOnce([{ taste: '[0.1, 0.2]' }])
        .mockResolvedValueOnce([{ id: 'vector', final_score: 1 }]);
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        { id: 'vector', likes: [] },
      ]);

      await service.getHybridFeed('user-1', {
        page: 1,
        limit: 10,
        asOf: fixedAsOf,
      });

      const vectorStrings: TemplateStringsArray =
        mockPrismaService.$queryRaw.mock.calls[2][0];
      expect(vectorStrings.join('')).toContain('AND p."createdAt" <= ');
    });

    it('ranks only published posts the viewer may open, with and without a liked post', async () => {
      const rule = (call: unknown[]) =>
        call
          .slice(1)
          .filter(
            (v): v is Prisma.Sql => typeof (v as Prisma.Sql)?.sql === 'string',
          )
          .map((v) => ({ sql: v.sql.replace(/\s+/g, ' '), values: v.values }));

      mockPrismaService.like.findMany.mockResolvedValueOnce([]);
      mockPrismaService.$queryRaw.mockResolvedValueOnce([
        { id: 'plain', final_score: 1 },
      ]);
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        { id: 'plain', likes: [] },
      ]);
      await service.getHybridFeed('user-1', { page: 1, limit: 10 });

      mockPrismaService.like.findMany.mockResolvedValueOnce([
        { postId: 'liked-1' },
      ]);
      mockPrismaService.$queryRaw
        .mockResolvedValueOnce([{ taste: '[0.1, 0.2]' }])
        .mockResolvedValueOnce([{ id: 'alike', final_score: 1 }]);
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        { id: 'alike', likes: [] },
      ]);
      await service.getHybridFeed('user-1', { page: 1, limit: 10 });

      for (const call of [0, 2]) {
        const fragments = rule(mockPrismaService.$queryRaw.mock.calls[call]);
        const seen = fragments.find(({ sql }) => sql.includes('visibility'));
        // No exponent past what the database can hold.
        const powers = fragments.filter(({ sql }) => sql.includes('EXP('));
        expect(powers).toHaveLength(3);
        for (const { sql, values } of powers) {
          expect(sql).toContain('EXP(-LEAST(');
          expect(values.at(-1)).toBe(600);
        }
        expect(seen?.sql).toContain(`p."scheduledStatus" = 'PUBLISHED'`);
        expect(seen?.sql).toContain(`author."privacyLevel" = 'PUBLIC'`);
        expect(seen?.sql).toContain(`f."status" = 'ACCEPTED'`);
        expect(seen?.values).toEqual(['user-1']);
      }
    });

    it('freezes the ranking snapshot to the client-supplied asOf instead of NOW()', async () => {
      mockPrismaService.like.findMany.mockResolvedValue([]);
      mockPrismaService.$queryRaw.mockResolvedValueOnce([
        { id: '4', final_score: 1 },
      ]);
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        { id: '4', likes: [] },
      ]);

      const fixedAsOf = '2026-01-01T00:00:00.000Z';
      const result = (await service.getHybridFeed('user-1', {
        page: 2,
        limit: 10,
        asOf: fixedAsOf,
      })) as any;

      expect(result.asOf).toBe(fixedAsOf);
      // The tagged-template SQL call's interpolated values include the
      // resolved asOf Date, not a fresh NOW()-equivalent.
      const call = mockPrismaService.$queryRaw.mock.calls[0];
      const interpolatedValues = call.slice(1);
      expect(
        interpolatedValues.some(
          (v: unknown) => v instanceof Date && v.toISOString() === fixedAsOf,
        ),
      ).toBe(true);
    });
  });

  describe('getFavoritesFeed', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      mockFeedPreferences.getFilterSets.mockResolvedValue({
        hiddenPostIds: [],
        hiddenAuthorIds: [],
        mutedKeywords: [],
      });
      mockPrismaService.mute.findMany.mockResolvedValue([]);
      mockPrismaService.userSettings.findUnique.mockResolvedValue({
        contentPreference: 'GENERAL',
        blurSensitiveContent: true,
      });
    });

    it('lists only the Favorites one still follows, newest first, marked as such', async () => {
      mockPrismaService.favoriteProfile.findMany.mockResolvedValue([
        { favoriteId: 'fav-1' },
        { favoriteId: 'fav-2' },
      ]);
      mockPrismaService.post.findMany.mockResolvedValue([
        { id: 'p1', profileId: 'fav-1', likes: [] },
      ]);
      mockPrismaService.post.count.mockResolvedValue(1);

      const result = await service.getFavoritesFeed('viewer', {
        page: 1,
        limit: 10,
      });

      expect(mockPrismaService.favoriteProfile.findMany).toHaveBeenCalledWith({
        where: {
          profileId: 'viewer',
          favorite: {
            followers: { some: { followerId: 'viewer', status: 'ACCEPTED' } },
          },
        },
        select: { favoriteId: true },
      });
      const query = mockPrismaService.post.findMany.mock.calls[0][0];
      expect(query.where.OR).toEqual([
        { profileId: { in: ['fav-1', 'fav-2'] } },
        {
          collaborator: {
            status: 'ACCEPTED',
            profileId: { in: ['fav-1', 'fav-2'] },
          },
        },
      ]);
      expect(query.where.visibility).toEqual({ in: ['PUBLIC', 'FOLLOWERS'] });
      expect(query.where.deletedAt).toBeNull();
      expect(query.where.archivedAt).toBeNull();
      expect(query.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
      expect(result.data).toHaveLength(1);
      expect(result.data[0].recommendationReason).toBe('favorite');
      // Only their posts: no promotion is mixed in.
      expect(mockPrismaService.promotion.findMany).not.toHaveBeenCalled();
    });

    it('leaves out muted and hidden authors, and is empty without Favorites', async () => {
      mockPrismaService.favoriteProfile.findMany.mockResolvedValue([
        { favoriteId: 'muted' },
        { favoriteId: 'hidden' },
      ]);
      mockPrismaService.mute.findMany.mockResolvedValue([{ mutedId: 'muted' }]);
      mockFeedPreferences.getFilterSets.mockResolvedValue({
        hiddenPostIds: [],
        hiddenAuthorIds: ['hidden'],
        mutedKeywords: [],
      });

      const result = await service.getFavoritesFeed('viewer', {
        page: 1,
        limit: 10,
      });

      expect(result.data).toEqual([]);
      expect(result.meta.total).toBe(0);
      expect(mockPrismaService.post.findMany).not.toHaveBeenCalled();
    });

    it('includes a post a Favorite co-authors, but not one whose author the viewer muted or hid', async () => {
      mockPrismaService.favoriteProfile.findMany.mockResolvedValue([
        { favoriteId: 'fav-1' },
      ]);
      mockPrismaService.mute.findMany.mockResolvedValue([
        { mutedId: 'muted-author' },
      ]);
      mockFeedPreferences.getFilterSets.mockResolvedValue({
        hiddenPostIds: [],
        hiddenAuthorIds: ['hidden-author'],
        mutedKeywords: [],
      });
      mockPrismaService.post.findMany.mockResolvedValue([]);
      mockPrismaService.post.count.mockResolvedValue(0);

      await service.getFavoritesFeed('viewer', { page: 1, limit: 10 });

      const query = mockPrismaService.post.findMany.mock.calls[0][0];
      expect(query.where.OR[1]).toEqual({
        collaborator: { status: 'ACCEPTED', profileId: { in: ['fav-1'] } },
        profileId: { notIn: ['muted-author', 'hidden-author'] },
      });
      // Only the Favorite's accepted collaborations count.
      expect(query.where.OR[1].collaborator.status).toBe('ACCEPTED');
    });

    it('leaves out hidden posts and posts with a muted word', async () => {
      mockPrismaService.favoriteProfile.findMany.mockResolvedValue([
        { favoriteId: 'fav-1' },
      ]);
      mockFeedPreferences.getFilterSets.mockResolvedValue({
        hiddenPostIds: ['gone'],
        hiddenAuthorIds: [],
        mutedKeywords: ['spoiler'],
      });
      mockPrismaService.post.findMany.mockResolvedValue([
        { id: 'p1', caption: 'A SPOILER here', likes: [] },
        { id: 'p2', caption: 'fine', likes: [] },
      ]);
      mockPrismaService.post.count.mockResolvedValue(2);

      const result = await service.getFavoritesFeed('viewer', {
        page: 1,
        limit: 10,
      });

      const query = mockPrismaService.post.findMany.mock.calls[0][0];
      expect(query.where.id).toEqual({ notIn: ['gone'] });
      expect(result.data.map((p: { id: string }) => p.id)).toEqual(['p2']);
    });
  });

  describe('getFollowingFeed', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      mockCache.get.mockResolvedValue(null);
      mockFeedInboxService.getInbox.mockResolvedValue([]);
      mockFeedInboxService.getInboxCount.mockResolvedValue(0);
      mockFeedPreferences.getFilterSets.mockResolvedValue({
        hiddenPostIds: [],
        hiddenAuthorIds: [],
        mutedKeywords: [],
      });
      mockPrismaService.mute.findMany.mockResolvedValue([]);
      mockPrismaService.userSettings.findUnique.mockResolvedValue({
        contentPreference: 'GENERAL',
        blurSensitiveContent: true,
      });
    });

    it('reads from the inbox only what the viewer may open, by those it still follows', async () => {
      // Made again without it, the inbox is empty.
      mockFeedInboxService.getInbox
        .mockResolvedValueOnce(['closed-since'])
        .mockResolvedValue([]);
      mockPrismaService.post.count.mockResolvedValue(0);
      mockPrismaService.follow.findMany.mockResolvedValue([
        { followingId: 'friend' },
      ]);
      mockPrismaService.post.findMany.mockResolvedValue([]);

      const result = await service.getFollowingFeed('user-1', {
        page: 1,
        limit: 10,
      });

      expect(result.data).toEqual([]);
      const { where } = mockPrismaService.post.findMany.mock.calls[0][0];
      const [, open, by] = where.AND;
      expect(open.OR[0]).toEqual({ profileId: 'user-1' });
      expect(open.OR[1]).toMatchObject({
        scheduledStatus: 'PUBLISHED',
        profile: {
          AND: [{ blockedBy: { none: { blockerId: 'user-1' } } }, {}],
        },
      });
      const follows = {
        followers: { some: { followerId: 'user-1', status: 'ACCEPTED' } },
      };
      expect(by.OR).toEqual([
        { profileId: 'user-1' },
        { profile: follows },
        {
          collaborator: {
            status: 'ACCEPTED',
            OR: [{ profileId: 'user-1' }, { profile: follows }],
          },
        },
      ]);
      const rebuilt =
        await mockFeedInboxService.rebuildInbox.mock.calls[0][1]();
      expect(rebuilt).toMatchObject({
        scheduledStatus: 'PUBLISHED',
        deletedAt: null,
        archivedAt: null,
        moderationStatus: { in: ['VISIBLE', 'FLAGGED'] },
      });
      expect(rebuilt.AND).toHaveLength(3);
      expect(rebuilt.AND.at(-1).OR[0]).toEqual({
        profileId: { in: ['friend', 'user-1'] },
      });
    });

    it("applies the viewer's mutes, hidden authors and posts, and muted words to the inbox, keeping them in it", async () => {
      mockFeedInboxService.getInbox.mockResolvedValue([
        'shown',
        'by-muted',
        'by-hidden',
        'not-interested',
        'with-word',
        'own',
      ]);
      mockFeedInboxService.getInboxCount.mockResolvedValue(6);
      mockPrismaService.mute.findMany.mockResolvedValue([
        { mutedId: 'muted' },
        // A mute of oneself never hides one's own posts.
        { mutedId: 'user-1' },
      ]);
      mockFeedPreferences.getFilterSets.mockResolvedValue({
        hiddenPostIds: ['not-interested'],
        hiddenAuthorIds: ['hidden'],
        mutedKeywords: ['spoiler'],
      });
      mockPrismaService.post.findMany.mockResolvedValue([
        { id: 'shown', profileId: 'friend', likes: [] },
        { id: 'by-muted', profileId: 'muted', likes: [] },
        { id: 'by-hidden', profileId: 'hidden', likes: [] },
        { id: 'not-interested', profileId: 'friend', likes: [] },
        {
          id: 'with-word',
          profileId: 'friend',
          caption: 'A SPOILER',
          likes: [],
        },
        { id: 'own', profileId: 'user-1', likes: [] },
      ]);

      const result = await service.getFollowingFeed('user-1', {
        page: 1,
        limit: 10,
      });

      expect(result.data.map((p: { id: string }) => p.id)).toEqual([
        'shown',
        'own',
      ]);
      // Kept out, not removed: they come back when the filter ends.
      expect(mockFeedInboxService.rebuildInbox).not.toHaveBeenCalled();
    });

    it('keeps the own posts of the viewer that say a word they muted', async () => {
      mockFeedInboxService.getInbox.mockResolvedValueOnce(['own', 'theirs']);
      mockFeedPreferences.getFilterSets.mockResolvedValueOnce({
        hiddenPostIds: [],
        hiddenAuthorIds: [],
        mutedKeywords: ['spoiler'],
      });
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        { id: 'own', profileId: 'user-1', caption: 'A spoiler', likes: [] },
        { id: 'theirs', profileId: 'a', caption: 'A spoiler', likes: [] },
      ]);

      const { data } = await service.getFollowingFeed('user-1', {
        page: 1,
        limit: 10,
      });

      expect(data.map((p: { id: string }) => p.id)).toEqual(['own']);
    });

    it('leaves out a post a followed Profile co-authors when the viewer muted its author', async () => {
      mockPrismaService.follow.findMany.mockResolvedValue([
        { followingId: 'friend' },
      ]);
      mockPrismaService.mute.findMany.mockResolvedValue([{ mutedId: 'muted' }]);
      mockPrismaService.post.findMany.mockResolvedValue([]);
      mockPrismaService.post.count.mockResolvedValue(0);

      await service.getFollowingFeed('user-1', { page: 1, limit: 10 });

      const where = mockPrismaService.post.findMany.mock.calls[0][0].where;
      expect(where.AND[2].OR[1]).toEqual({
        collaborator: {
          status: 'ACCEPTED',
          profileId: { in: ['friend', 'user-1'] },
        },
        profileId: { notIn: ['muted'] },
      });
    });

    // In the Following feed: promoted posts for people 18 or older only.
    it.each([
      ['someone 18 or older', OF_AGE, true],
      ['someone under 18', MINOR, false],
      ['an account without a date of birth', null, false],
    ])(
      'the following feed of %s: promoted posts for people 18 or older only',
      async (_who, dateOfBirth, shown) => {
        const followed = Array.from({ length: 5 }, (_, i) => ({
          id: `post-${i + 1}`,
          likes: [],
          media: [],
        }));
        mockPrismaService.follow.findMany.mockResolvedValue([
          { followingId: 'user-2' },
        ]);
        mockPrismaService.post.findMany.mockImplementation(async (args: any) =>
          args.where.id?.in?.includes('promoted-f')
            ? [{ id: 'promoted-f', likes: [], media: [] }]
            : followed,
        );
        mockPrismaService.post.count.mockResolvedValue(5);
        mockPrismaService.profile.findUnique.mockResolvedValue({
          userId: 'viewer-user',
          user: { dateOfBirth, signupCountry: null, settings: null },
        });
        mockPrismaService.promotion.findMany.mockResolvedValue([
          {
            id: 'promo-f',
            targetId: 'promoted-f',
            countries: null,
            languages: [],
          },
        ]);
        try {
          const result = await service.getFollowingFeed('user-1', {
            page: 1,
            limit: 10,
          });

          const promoted = result.data.filter((p: any) => p.isPromoted);
          expect(promoted.map((p: any) => p.promotionId)).toEqual(
            shown ? ['promo-f'] : [],
          );
          if (!shown) {
            expect(mockPrismaService.promotion.findMany).not.toHaveBeenCalled();
          }
        } finally {
          mockPrismaService.profile.findUnique.mockResolvedValue({
            userId: 'account-1',
          });
          mockPrismaService.promotion.findMany.mockResolvedValue([]);
        }
      },
    );

    it('should return chronological feed of following', async () => {
      mockPrismaService.follow.findMany.mockResolvedValue([
        { followingId: 'user-2' },
      ]);
      mockPrismaService.post.findMany.mockResolvedValue([
        { id: '1', likes: [] },
      ]);
      mockPrismaService.post.count.mockResolvedValue(1);

      const result = await service.getFollowingFeed('user-1', {
        page: 1,
        limit: 10,
      });

      expect(mockPrismaService.post.findMany).toHaveBeenCalled();
      expect(result.data).toHaveLength(1);
    });

    it('hides MATURE posts of others when the viewer prefers GENERAL', async () => {
      mockPrismaService.follow.findMany.mockResolvedValue([
        { followingId: 'user-2' },
      ]);
      mockPrismaService.post.findMany.mockResolvedValue([]);
      mockPrismaService.post.count.mockResolvedValue(0);

      await service.getFollowingFeed('user-1', { page: 1, limit: 10 });

      const where = mockPrismaService.post.findMany.mock.calls[0][0].where;
      expect(where.AND).toContainEqual({
        OR: [{ contentRating: 'GENERAL' }, { profileId: 'user-1' }],
      });
    });

    it('shows MATURE posts in following when the viewer allows them', async () => {
      mockPrismaService.userSettings.findUnique.mockResolvedValue({
        contentPreference: 'MATURE',
        blurSensitiveContent: false,
      });
      mockPrismaService.follow.findMany.mockResolvedValue([
        { followingId: 'user-2' },
      ]);
      mockPrismaService.post.findMany.mockResolvedValue([
        { id: '1', likes: [], contentRating: 'MATURE', profileId: 'user-2' },
      ]);
      mockPrismaService.post.count.mockResolvedValue(1);

      const result = await service.getFollowingFeed('user-1', {
        page: 1,
        limit: 10,
      });

      const where = mockPrismaService.post.findMany.mock.calls[0][0].where;
      expect(where.AND).toContainEqual({ OR: [{}, { profileId: 'user-1' }] });
      expect(result.data[0].shouldBlurSensitive).toBe(false);
    });

    it('blurs MATURE posts in following when blur is enabled', async () => {
      mockPrismaService.follow.findMany.mockResolvedValue([
        { followingId: 'user-2' },
      ]);
      mockPrismaService.post.findMany.mockResolvedValue([
        { id: '1', likes: [], contentRating: 'MATURE' },
      ]);
      mockPrismaService.post.count.mockResolvedValue(1);

      const result = await service.getFollowingFeed('user-1', {
        page: 1,
        limit: 10,
      });

      expect(result.data[0].shouldBlurSensitive).toBe(true);
    });

    it('fills the page again when the inbox holds posts that may no longer be shown', async () => {
      mockFeedInboxService.getInbox
        .mockResolvedValueOnce(['post-deleted', 'post-closed'])
        .mockResolvedValueOnce(['post-active']);
      mockFeedInboxService.getInboxCount.mockResolvedValueOnce(2);

      mockPrismaService.post.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 'post-active', likes: [] }]);

      const result = await service.getFollowingFeed('user-1', {
        page: 1,
        limit: 10,
      });

      expect(result.data).toHaveLength(1);
      expect(result.data[0].id).toBe('post-active');
      expect(mockFeedInboxService.rebuildInbox).toHaveBeenCalledTimes(1);
    });

    it('does not make the inbox again on a later page, which would skip posts', async () => {
      mockFeedInboxService.getInbox.mockResolvedValue(['kept', 'deleted']);
      mockFeedInboxService.getInboxCount.mockResolvedValue(6);
      mockPrismaService.post.findMany.mockResolvedValue([
        { id: 'kept', likes: [] },
      ]);

      const result = await service.getFollowingFeed('user-1', {
        page: 2,
        limit: 2,
      });

      expect(result.data.map((p: { id: string }) => p.id)).toEqual(['kept']);
      expect(mockFeedInboxService.rebuildInbox).not.toHaveBeenCalled();
    });

    it('keeps out of the inbox page what is there only for a muted co-author', async () => {
      mockFeedInboxService.getInbox.mockResolvedValue([
        'by-stranger',
        'by-friend',
        'own',
        'invited-only',
      ]);
      mockFeedInboxService.getInboxCount.mockResolvedValue(4);
      mockPrismaService.mute.findMany.mockResolvedValue([{ mutedId: 'muted' }]);
      mockPrismaService.follow.findMany.mockResolvedValue([
        { followingId: 'friend' },
      ]);
      const collaborator = { status: 'ACCEPTED', profile: { id: 'muted' } };
      mockPrismaService.post.findMany.mockResolvedValue([
        { id: 'by-stranger', profileId: 'stranger', likes: [], collaborator },
        { id: 'by-friend', profileId: 'friend', likes: [], collaborator },
        { id: 'own', profileId: 'user-1', likes: [], collaborator },
        {
          id: 'invited-only',
          profileId: 'other-friend',
          likes: [],
          collaborator: { ...collaborator, status: 'PENDING' },
        },
      ]);

      const result = await service.getFollowingFeed('user-1', {
        page: 1,
        limit: 10,
      });

      expect(result.data.map((p: { id: string }) => p.id)).toEqual([
        'by-friend',
        'own',
        'invited-only',
      ]);
      expect(mockFeedInboxService.rebuildInbox).not.toHaveBeenCalled();
    });

    it('triggers background rebuild of inbox when empty on page 1', async () => {
      mockFeedInboxService.getInbox.mockResolvedValueOnce([]);
      mockPrismaService.follow.findMany.mockResolvedValue([
        { followingId: 'user-2' },
      ]);
      mockPrismaService.post.findMany.mockResolvedValue([]);
      mockPrismaService.post.count.mockResolvedValue(0);

      await service.getFollowingFeed('user-1', { page: 1, limit: 10 });

      expect(mockFeedInboxService.rebuildInbox).toHaveBeenCalledWith(
        'user-1',
        expect.any(Function),
      );
    });

    it.each([
      [1, 1],
      [2, 0],
    ])(
      'makes the inbox again when it is not of those followed now, never in the middle of a scroll (page %i)',
      async (page, times) => {
        mockFeedInboxService.isOfThoseFollowed.mockResolvedValueOnce(false);
        mockFeedInboxService.getInbox
          .mockResolvedValueOnce(['since-followed'])
          .mockResolvedValueOnce(['since-followed', 'earlier']);
        mockPrismaService.post.findMany
          .mockResolvedValueOnce([{ id: 'since-followed', likes: [] }])
          .mockResolvedValueOnce([
            { id: 'earlier', likes: [] },
            { id: 'since-followed', likes: [] },
          ]);

        const { data } = await service.getFollowingFeed('user-1', {
          page,
          limit: 10,
        });

        expect(mockFeedInboxService.rebuildInbox).toHaveBeenCalledTimes(times);
        expect(data.map((p: { id: string }) => p.id)).toEqual(
          times ? ['since-followed', 'earlier'] : ['since-followed'],
        );
        mockFeedInboxService.isOfThoseFollowed
          .mockReset()
          .mockResolvedValue(true);
        mockFeedInboxService.getInbox.mockReset().mockResolvedValue([]);
        mockPrismaService.post.findMany.mockReset();
      },
    );

    it('handles Redis failure (null) safely by falling back to SQL without triggering rebuild (REDIS-002)', async () => {
      // Redis unavailable returns null
      mockFeedInboxService.getInbox.mockResolvedValueOnce(null);

      mockPrismaService.follow.findMany.mockResolvedValue([
        { followingId: 'user-2' },
      ]);
      mockPrismaService.post.findMany.mockResolvedValue([
        { id: 'sql-post-1', likes: [] },
      ]);
      mockPrismaService.post.count.mockResolvedValue(1);

      const result = await service.getFollowingFeed('user-1', {
        page: 1,
        limit: 10,
      });

      // Safely returned SQL results
      expect(result.data).toHaveLength(1);
      expect(result.data[0].id).toBe('sql-post-1');

      // Crucial: Must NOT attempt rebuild into a failing/unavailable Redis instance
      expect(mockFeedInboxService.rebuildInbox).not.toHaveBeenCalled();
    });

    it('falls back to posts length when getInboxCount returns null during Redis failure (REDIS-002)', async () => {
      mockFeedInboxService.getInbox.mockResolvedValueOnce(['post-1']);
      // getInboxCount returns null due to Redis failure
      mockFeedInboxService.getInboxCount.mockResolvedValueOnce(null);

      mockPrismaService.post.findMany.mockResolvedValueOnce([
        { id: 'post-1', likes: [] },
      ]);

      const result = await service.getFollowingFeed('user-1', {
        page: 1,
        limit: 10,
      });

      expect(result.data).toHaveLength(1);
      expect(result.meta.total).toBe(1);
    });

    it('catches and logs warning when background rebuild fails', async () => {
      mockFeedInboxService.getInbox.mockResolvedValueOnce([]);
      mockFeedInboxService.rebuildInbox.mockRejectedValueOnce(
        new Error('Rebuild fail'),
      );
      mockPrismaService.follow.findMany.mockResolvedValueOnce([
        { followingId: 'u2' },
      ]);
      mockPrismaService.post.findMany.mockResolvedValueOnce([]);
      mockPrismaService.post.count.mockResolvedValueOnce(0);

      await service.getFollowingFeed('user-1', { page: 1, limit: 10 });
      expect(mockFeedInboxService.rebuildInbox).toHaveBeenCalledWith(
        'user-1',
        expect.any(Function),
      );
    });

    it('filters hidden posts, authors, and muted keywords in SQL fallback', async () => {
      mockFeedInboxService.getInbox.mockResolvedValueOnce(null);
      mockFeedPreferences.getFilterSets.mockResolvedValueOnce({
        hiddenPostIds: ['hid-post'],
        hiddenAuthorIds: ['hid-author'],
        mutedKeywords: ['spam'],
      });
      mockPrismaService.follow.findMany.mockResolvedValueOnce([
        { followingId: 'hid-author' },
        { followingId: 'good-author' },
      ]);
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        { id: 'p1', caption: 'Clean post', likes: [] },
        { id: 'p2', caption: 'Contains SPAM here', likes: [] },
      ]);
      mockPrismaService.post.count.mockResolvedValueOnce(2);

      const res = await service.getFollowingFeed('user-1', {
        page: 1,
        limit: 10,
      });

      // p2 contains 'spam' so it should be filtered out
      expect(res.data).toHaveLength(1);
      expect(res.data[0].id).toBe('p1');
    });

    it('shows a post that was once priced whole in the following feed', async () => {
      mockFeedInboxService.getInbox.mockResolvedValueOnce(['prem-1']);
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        {
          id: 'prem-1',
          profileId: 'creator-x',
          media: [{ url: 'secret.mp4', standardUrl: 'std.mp4' }],
          likes: [],
        },
      ]);

      const res = await service.getFollowingFeed('viewer-1', {
        page: 1,
        limit: 10,
      });

      expect(res.data[0]).not.toHaveProperty('isLocked');
      expect(res.data[0].media[0].url).toBe('secret.mp4');
    });
  });

  describe('getHybridFeed additional edge cases', () => {
    it('returns cached hybrid feed when cache hit occurs', async () => {
      mockCache.get.mockResolvedValueOnce({ data: [{ id: 'cached-hybrid' }] });

      const res = (await service.getHybridFeed('user-1', {
        page: 1,
        limit: 10,
      })) as any;
      expect(res.data[0].id).toBe('cached-hybrid');
    });

    it('handles user with zero likes by running non-AI vector query', async () => {
      mockCache.get.mockResolvedValue(null);
      mockPrismaService.like.findMany.mockResolvedValueOnce([]);
      mockPrismaService.$queryRaw.mockResolvedValueOnce([
        {
          id: 'post-no-ai',
          social_weight: 2.0,
          ai_score: 0.9,
          final_score: 8.8,
        },
      ]);
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        {
          id: 'post-no-ai',
          performanceScore: 50,
          likes: [{ profileId: 'user-1' }],
        },
      ]);
      mockPrismaService.profile.findUnique.mockResolvedValueOnce({
        userId: 'acc-1',
      });

      const res = (await service.getHybridFeed('user-1', {
        page: 1,
        limit: 10,
      })) as any;
      expect(res.data[0].id).toBe('post-no-ai');
      expect(res.data[0].recommendationReason).toBe('close_friend');
      expect(res.data[0].recommendationSignals).toContain('close_friend');
      expect(res.data[0].recommendationSignals).toContain('interest_match');
      expect(res.data[0].recommendationSignals).toContain('high_engagement');
    });

    it('falls back to trending when hybrid query returns 0 posts, carrying asOf forward', async () => {
      mockCache.get.mockResolvedValue(null);
      mockPrismaService.like.findMany.mockResolvedValueOnce([]);
      mockPrismaService.$queryRaw.mockResolvedValueOnce([]); // 0 posts
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        { id: 'trending-fallback', likes: [] },
      ]);
      mockPrismaService.post.count.mockResolvedValueOnce(1);

      const fixedAsOf = '2026-01-01T00:00:00.000Z';
      const res = (await service.getHybridFeed('user-1', {
        page: 1,
        limit: 10,
        asOf: fixedAsOf,
      })) as any;
      expect(res.data[0].id).toBe('trending-fallback');
      expect(res.asOf).toBe(fixedAsOf);
      expect(mockPrismaService.post.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            createdAt: { lte: new Date(fixedAsOf) },
          }),
        }),
      );
    });

    it('catches hybrid query errors and falls back to trending, carrying asOf forward', async () => {
      mockCache.get.mockResolvedValue(null);
      mockPrismaService.like.findMany.mockRejectedValueOnce(
        new Error('SQL crash'),
      );
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        { id: 'trending-after-error', likes: [] },
      ]);
      mockPrismaService.post.count.mockResolvedValueOnce(1);

      const fixedAsOf = '2026-01-01T00:00:00.000Z';
      const res = (await service.getHybridFeed('user-1', {
        page: 1,
        limit: 10,
        asOf: fixedAsOf,
      })) as any;
      expect(res.data[0].id).toBe('trending-after-error');
      expect(res.asOf).toBe(fixedAsOf);
      expect(mockPrismaService.post.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            createdAt: { lte: new Date(fixedAsOf) },
          }),
        }),
      );
    });

    it('locks premium posts in hybrid feed and handles recommendation signals', async () => {
      mockCache.get.mockResolvedValue(null);
      mockPrismaService.like.findMany.mockResolvedValueOnce([
        { postId: 'p-liked' },
      ]);
      mockPrismaService.$queryRaw
        .mockResolvedValueOnce([{ taste: '[0.1]' }])
        .mockResolvedValueOnce([
          {
            id: 'prem-hybrid',
            social_weight: 1.5,
            ai_score: 0.2,
            final_score: 3.0,
          },
        ]);
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        {
          id: 'prem-hybrid',
          profileId: 'author-y',
          media: [{ url: 'locked.mp4' }],
          likes: [],
        },
      ]);

      const res = (await service.getHybridFeed('viewer-prof', {
        page: 1,
        limit: 10,
      })) as any;
      expect(res.data[0]).not.toHaveProperty('isLocked');
      expect(res.data[0].media[0].url).toBe('locked.mp4');
      expect(res.data[0].recommendationReason).toBe('following');
    });
  });

  describe('getTrendingFeed and what is paid for', () => {
    it('returns cached trending feed if present', async () => {
      // Nothing ranked for the viewer: the trending feed, cached for them.
      mockCache.get
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ data: [{ id: 'trending-cached' }] });
      mockPrismaService.like.findMany.mockResolvedValueOnce([]);
      mockPrismaService.$queryRaw.mockResolvedValueOnce([]);

      const res = (await service.getHybridFeed('viewer-prof', {
        page: 1,
        limit: 10,
      })) as any;
      expect(res.data[0].id).toBe('trending-cached');
      expect(mockCache.get).toHaveBeenLastCalledWith(
        expect.stringMatching(/^feed:trending:v5:user_viewer-prof:/),
      );
      expect(mockPrismaService.post.findMany).not.toHaveBeenCalled();
    });

    it('leaves out of the popular posts what the viewer set aside', async () => {
      mockPrismaService.$queryRaw.mockResolvedValueOnce([]);
      mockPrismaService.like.findMany.mockResolvedValueOnce([]);
      mockPrismaService.feedMutedKeyword.findMany.mockResolvedValueOnce([
        { keyword: 'spoiler' },
      ]);
      mockPrismaService.post.findMany.mockResolvedValueOnce([]);
      mockPrismaService.post.count.mockResolvedValueOnce(0);

      await service.getHybridFeed('viewer-prof', { page: 1, limit: 10 });

      const setAside = {
        AND: [
          {
            OR: [
              { profileId: 'viewer-prof' },
              expect.objectContaining({
                hiddenByUsers: { none: { profileId: 'viewer-prof' } },
                AND: [expect.any(Object)],
              }),
            ],
          },
        ],
      };
      const [listed] = mockPrismaService.post.findMany.mock.calls.at(-1) ?? [];
      const [counted] = mockPrismaService.post.count.mock.calls.at(-1) ?? [];
      expect(listed.where).toMatchObject(setAside);
      expect(counted.where).toMatchObject(setAside);
    });

    it('keeps each page under what the viewer has set aside, so a change makes all again', async () => {
      const keysWith = async (mark: string) => {
        vi.mocked(setAsideMark).mockResolvedValue(mark);
        mockCache.get.mockClear();
        mockPrismaService.$queryRaw.mockResolvedValueOnce([]);
        mockPrismaService.like.findMany.mockResolvedValueOnce([]);
        mockPrismaService.post.findMany.mockResolvedValueOnce([]);
        mockPrismaService.post.count.mockResolvedValueOnce(0);
        await service.getHybridFeed('viewer-prof', { page: 1, limit: 2 });
        return mockCache.get.mock.calls.map(([key]) =>
          key.replace(/asOf_.*/, ''),
        );
      };

      const before = await keysWith('before');
      const after = await keysWith('after');
      vi.mocked(setAsideMark).mockResolvedValue('nothing');

      // The ranked feed and the popular posts.
      expect(before).toHaveLength(2);
      for (const key of before) expect(after).not.toContain(key);
      expect(setAsideMark).toHaveBeenCalledWith(
        mockPrismaService,
        'viewer-prof',
      );
    });

    it('chooses what is paid for each time a page is read, and never caches it', async () => {
      const posts = Array.from({ length: 5 }, (_, i) => ({ id: `post-${i}` }));
      const inject = vi
        .spyOn(paidPosts, 'among')
        .mockImplementation(async (page: any) => [...page, { id: 'paid' }]);
      const ids = async () =>
        (
          (await service.getHybridFeed('viewer-prof', {
            page: 1,
            limit: 10,
          })) as any
        ).data.map((post: any) => post.id);
      const all = [...posts.map((post) => post.id), 'paid'];

      // Nothing ranked: the trending feed, made and cached.
      mockCache.get.mockReset().mockResolvedValue(null);
      mockCache.set.mockClear();
      mockPrismaService.like.findMany.mockResolvedValueOnce([]);
      mockPrismaService.$queryRaw.mockResolvedValueOnce([]);
      mockPrismaService.post.findMany.mockResolvedValueOnce(
        posts.map((post) => ({ ...post, likes: [], media: [] })),
      );
      mockPrismaService.post.count.mockResolvedValueOnce(5);
      expect(await ids()).toEqual(all);
      expect(mockCache.set.mock.calls[0][1].data).toHaveLength(5);

      // Both feeds, read from what was cached.
      mockCache.get.mockResolvedValueOnce({ data: posts });
      expect(await ids()).toEqual(all);
      mockCache.get
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ data: posts });
      mockPrismaService.like.findMany.mockResolvedValueOnce([]);
      mockPrismaService.$queryRaw.mockResolvedValueOnce([]);
      expect(await ids()).toEqual(all);

      // And the posts alone when it fails.
      inject.mockRestore();
      const log = vi
        .spyOn((paidPosts as any).logger, 'error')
        .mockImplementation(() => undefined);
      vi.spyOn(paidPosts as any, 'viewerOf').mockRejectedValueOnce(
        new Error('down'),
      );
      mockCache.get.mockResolvedValueOnce({ data: posts });
      expect(await ids()).toEqual(all.slice(0, 5));
      expect(log).toHaveBeenCalled();
      log.mockRestore();
    });

    // A feed of five posts, seen by a Profile on the given plan level.
    // Answers are queued only for the queries that level makes, so nothing
    // is left over for the next test.
    async function feedSeenBy(
      verificationLevel: string,
      promoted: boolean,
      promotedPost: Record<string, unknown> = {},
      planFeatures: string[] = [],
      dateOfBirth: Date | null = OF_AGE,
      limit = 10,
      botLabeledAt: Date | null = null,
    ) {
      mockCache.get.mockResolvedValue(null);
      // The plans are read only for someone who may be shown ads at all.
      if (dateOfBirth === OF_AGE && !botLabeledAt) {
        mockPrismaService.platformSubscription.findMany.mockResolvedValueOnce(
          planFeatures.length > 0 ? [{ plan: { features: planFeatures } }] : [],
        );
      }
      mockPrismaService.like.findMany.mockResolvedValueOnce([]);
      mockPrismaService.$queryRaw.mockResolvedValueOnce(
        Array.from({ length: 5 }, (_, i) => ({ id: `post-${i + 1}` })),
      );
      mockPrismaService.post.findMany.mockResolvedValueOnce(
        Array.from({ length: 5 }, (_, i) => ({
          id: `post-${i + 1}`,
          type: 'POST',
          likes: [],
          media: [],
          contentRating: 'GENERAL',
        })),
      );
      mockPrismaService.post.count.mockResolvedValueOnce(5);
      mockPrismaService.profile.findUnique
        .mockResolvedValueOnce({ userId: 'viewer-user' })
        .mockResolvedValueOnce({
          userId: 'viewer-user',
          verificationLevel,
          user: {
            dateOfBirth,
            botLabeledAt,
            signupCountry: null,
            settings: null,
          },
        });
      mockPrismaService.promotion.findMany.mockClear();
      if (promoted) {
        mockPrismaService.post.findMany.mockResolvedValueOnce([
          {
            id: 'promoted-p1',
            caption: 'Buy now',
            likes: [],
            media: [],
            ...promotedPost,
          },
        ]);
        mockPrismaService.promotion.findMany.mockResolvedValueOnce([
          {
            id: 'promo-1',
            targetId: 'promoted-p1',
            countries: null,
            languages: [],
          },
        ]);
      }

      return (await service.getHybridFeed('viewer-prof', {
        page: 1,
        limit,
      })) as any;
    }

    it.each([
      ['Plus', 'VERIFIED'],
      ['Creator', 'ELITE'],
      ['Business', 'BUSINESS'],
    ])(
      'shows no promoted posts to a Profile on the %s plan, which includes it',
      async (_plan, level) => {
        const res = await feedSeenBy(level, false, {}, [
          'verified_badge',
          'no_promoted_content',
        ]);

        expect(res.data).toHaveLength(5);
        expect(res.data.some((p: any) => p.isPromoted)).toBe(false);
        expect(mockPrismaService.promotion.findMany).not.toHaveBeenCalled();
        // The plans read are those of the viewing Profile only.
        expect(
          mockPrismaService.platformSubscription.findMany,
        ).toHaveBeenLastCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({ profileId: 'viewer-prof' }),
          }),
        );
      },
    );

    it.each([
      ['no', 'BASIC', []],
      ['Verified', 'VERIFIED', ['verified_badge']],
      // The badge level alone never removes them: the plan's features do.
      ['no plan but the ELITE level', 'ELITE', []],
    ])(
      'still shows promoted posts to a Profile on %s plan',
      async (_plan, level, features) => {
        const res = await feedSeenBy(level, true, {}, features as string[]);

        expect(res.data.some((p: any) => p.isPromoted)).toBe(true);
      },
    );

    // No promoted post, nor any other ad, for anyone under 18 or
    // whose account has no date of birth, whatever their plan.
    it.each([
      ['under 18', MINOR],
      ['without a date of birth', null],
    ])(
      'shows no promoted post to an account %s, and looks for none',
      async (_who, dateOfBirth) => {
        const res = await feedSeenBy('BASIC', false, {}, [], dateOfBirth);

        expect(res.data).toHaveLength(5);
        expect(res.data.some((p: any) => p.isPromoted)).toBe(false);
        expect(mockPrismaService.promotion.findMany).not.toHaveBeenCalled();
        expect(mockPrismaService.promotionView.findMany).not.toHaveBeenCalled();
        // The date of birth is the person's (User), read with the Profile.
        expect(mockPrismaService.profile.findUnique).toHaveBeenLastCalledWith(
          expect.objectContaining({
            where: { id: 'viewer-prof' },
            include: {
              user: {
                select: expect.objectContaining({ dateOfBirth: true }),
              },
            },
          }),
        );
      },
    );

    it('shows no promoted post to an account labelled as automated', async () => {
      const res = await feedSeenBy(
        'BASIC',
        false,
        {},
        [],
        OF_AGE,
        10,
        new Date(),
      );

      expect(res.data.some((p: any) => p.isPromoted)).toBe(false);
      expect(mockPrismaService.promotion.findMany).not.toHaveBeenCalled();
      expect(mockPrismaService.profile.findUnique).toHaveBeenLastCalledWith(
        expect.objectContaining({
          include: {
            user: { select: expect.objectContaining({ botLabeledAt: true }) },
          },
        }),
      );
    });

    it('gives the place of a promotion whose post is not shown to the next one', async () => {
      mockPrismaService.promotion.findMany.mockReset();
      mockPrismaService.promotion.findMany.mockResolvedValueOnce([
        {
          id: 'promo-gone',
          targetId: 'post-gone',
          countries: null,
          languages: [],
        },
        {
          id: 'promo-next',
          targetId: 'promoted-p1',
          countries: null,
          languages: [],
        },
      ]);
      const res = await feedSeenBy('BASIC', true);
      mockPrismaService.promotion.findMany.mockReset();
      mockPrismaService.promotion.findMany.mockResolvedValue([]);

      const promoted = res.data.filter((p: any) => p.isPromoted);
      expect(promoted.map((p: any) => p.promotionId)).toEqual(['promo-next']);
    });

    it('keeps as shown to this person only the promotions of the page, not yet seen', async () => {
      mockPrismaService.promotionView.createMany.mockClear();
      await feedSeenBy('BASIC', true);

      expect(mockPrismaService.promotionView.createMany).toHaveBeenCalledTimes(
        1,
      );
      const { data, skipDuplicates } =
        mockPrismaService.promotionView.createMany.mock.calls[0][0];
      expect(skipDuplicates).toBe(true);
      expect(data).toEqual([
        {
          promotionId: 'promo-1',
          userId: 'viewer-user',
          day: new Date(
            `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`,
          ),
          views: 0,
        },
      ]);
    });

    it('still gives the feed when what was shown cannot be kept', async () => {
      mockPrismaService.promotionView.createMany.mockRejectedValueOnce(
        new Error('no connection'),
      );
      const res = await feedSeenBy('BASIC', true);

      expect(res.data).toHaveLength(6);
      expect(res.data.some((p: any) => p.isPromoted)).toBe(true);
    });

    it('shows nothing paid for to who is in the test without ads, asked only when there is something', async () => {
      mockRetention.withholdsFrom.mockResolvedValueOnce(true);
      const res = await feedSeenBy('BASIC', true);
      expect(res.data.some((p: any) => p.isPromoted)).toBe(false);
      expect(mockRetention.withholdsFrom).toHaveBeenCalledTimes(1);
      // Nor is it kept as given: it cannot be charged.
      expect(mockPrismaService.promotionView.createMany).not.toHaveBeenCalled();

      await feedSeenBy('BASIC', false);
      expect(mockRetention.withholdsFrom).toHaveBeenCalledTimes(1);
    });

    it('shows one post once, though it has two promotions, and none of a post already on the page', async () => {
      // Ten posts: room for two promoted ones.
      const page = Array.from({ length: 10 }, (_, i) => ({
        id: `post-${i + 1}`,
      }));
      mockPrismaService.profile.findUnique.mockResolvedValueOnce({
        userId: 'viewer-user',
        user: { dateOfBirth: OF_AGE, signupCountry: null, settings: null },
      });
      mockPrismaService.promotion.findMany.mockResolvedValueOnce([
        {
          id: 'promo-listed',
          targetId: 'post-1',
          countries: null,
          languages: [],
        },
        {
          id: 'promo-one',
          targetId: 'promoted-p1',
          countries: null,
          languages: [],
        },
        {
          id: 'promo-two',
          targetId: 'promoted-p1',
          countries: null,
          languages: [],
        },
      ]);
      mockPrismaService.post.findMany.mockResolvedValueOnce(
        ['post-1', 'promoted-p1'].map((id) => ({ id, likes: [], media: [] })),
      );

      const shown = await withPaidPosts(page, 'viewer-prof');

      const promoted = shown.filter((p: any) => p.isPromoted);
      expect(promoted).toHaveLength(1);
      expect(promoted[0].id).toBe('promoted-p1');
    });

    describe('with ads of campaigns', () => {
      const adOf = (id: string, postId = `post-of-${id}`, of = id) => ({
        postId,
        advertiserId: `shop-${of}`,
        ad: { id, advertiser: 'Acme SL' },
      });
      // A page of ten posts: two places, for what is given.
      async function pageWith(
        ads: ReturnType<typeof adOf>[],
        promotions: string[] = [],
        user: object = {},
        notShown: string[] = [],
      ) {
        mockAdDelivery.candidates.mockClear().mockResolvedValueOnce(ads);
        mockAdDelivery.keepGiven.mockClear();
        mockPrismaService.profile.findUnique.mockResolvedValueOnce({
          userId: 'viewer-user',
          user: {
            dateOfBirth: OF_AGE,
            signupCountry: 'ES',
            settings: null,
            ...user,
          },
        });
        mockPrismaService.promotion.findMany.mockResolvedValueOnce(
          promotions.map((id) => ({
            id,
            targetId: `post-of-${id}`,
            countries: null,
            languages: [],
          })),
        );
        mockPrismaService.post.findMany.mockImplementationOnce(
          async ({ where }: any) =>
            where.id.in
              .filter((id: string) => !notShown.includes(id))
              .map((id: string) => ({ id, likes: [], media: [] })),
        );
        const page = Array.from({ length: 10 }, (_, i) => ({
          id: `post-${i + 1}`,
        }));
        const shown = await withPaidPosts(page, 'viewer-prof');
        return shown.filter((post: any) => post.isPromoted);
      }

      it('shows each in a place of its own, marked as paid for, and keeps to whom', async () => {
        const [first, second, ...none] = await pageWith([
          adOf('a'),
          adOf('b'),
          adOf('c'),
        ]);
        expect(none).toEqual([]);
        expect(first).toMatchObject({
          id: 'post-of-a',
          isPromoted: true,
          ad: { id: 'a', advertiser: 'Acme SL' },
        });
        expect(first).not.toHaveProperty('promotionId');
        expect(second.ad.id).toBe('b');
        expect(mockAdDelivery.keepGiven).toHaveBeenCalledWith(
          ['a', 'b'],
          'viewer-user',
          'FEED',
        );
      });

      it('shares the places with the promotions, by turns', async () => {
        const shown = await pageWith([adOf('a'), adOf('b')], ['p', 'q']);
        expect(shown.map((post: any) => !!post.ad).sort()).toEqual([
          false,
          true,
        ]);
      });

      it('gives the place of one whose post is not shown to the next, and shows no post twice', async () => {
        const hidden = await pageWith([adOf('a'), adOf('b')], [], {}, [
          'post-of-a',
        ]);
        expect(hidden.map((post: any) => post.ad.id)).toEqual(['b']);
        const twice = await pageWith([adOf('a', 'post-of-p')], ['p']);
        expect(twice).toHaveLength(1);
      });

      it('shows one ad of each advertiser, another of theirs when the first is not shown', async () => {
        const [first, second] = [
          adOf('a', 'one', 'shop'),
          adOf('b', 'two', 'shop'),
        ];
        const once = await pageWith([first, second, adOf('c')]);
        expect(once.map((post: any) => post.ad.id)).toEqual(['a', 'c']);
        const next = await pageWith([first, second], [], {}, ['one']);
        expect(next.map((post: any) => post.ad.id)).toEqual(['b']);
      });

      it('chooses by the country and the interests of the person, unless they object', async () => {
        const adInterests = { topics: ['travel'] };
        await pageWith([adOf('a')], [], { adInterests });
        expect(mockAdDelivery.candidates).toHaveBeenCalledWith(
          {
            profileId: 'viewer-prof',
            userId: 'viewer-user',
            country: 'ES',
            interests: ['travel'],
            objects: false,
          },
          'FEED',
          expect.arrayContaining(['post-1', 'post-10']),
        );
        await pageWith([adOf('a')], [], {
          adInterests,
          adContextObjection: { userId: 'viewer-user' },
        });
        expect(mockAdDelivery.candidates.mock.calls[0][0]).toMatchObject({
          country: null,
          interests: [],
          objects: true,
        });
      });

      it('gives those between stories, never one that would show blurred', async () => {
        mockAdDelivery.candidates
          .mockClear()
          .mockResolvedValueOnce([adOf('a'), adOf('b'), adOf('c')]);
        mockAdDelivery.keepGiven.mockClear();
        mockPrismaService.promotion.findMany.mockClear();
        mockPrismaService.profile.findUnique.mockResolvedValueOnce({
          userId: 'viewer-user',
          user: { dateOfBirth: OF_AGE, signupCountry: 'ES', settings: null },
        });
        mockPrismaService.post.findMany.mockResolvedValueOnce(
          ['a', 'b', 'c'].map((id) => ({
            id: `post-of-${id}`,
            likes: [],
            media: [],
            profileId: 'shop',
            hideLikes: id === 'a',
            _count: { likes: 7 },
          })),
        );

        const between = await service.betweenStories('viewer-prof', 2);

        expect(between).toMatchObject([
          // The likes its author hides are hidden here too.
          {
            id: 'post-of-a',
            isPromoted: true,
            ad: { id: 'a' },
            _count: { likes: null },
          },
          { id: 'post-of-b', ad: { id: 'b' }, _count: { likes: 7 } },
        ]);
        expect(mockAdDelivery.candidates).toHaveBeenCalledWith(
          expect.objectContaining({ userId: 'viewer-user' }),
          'STORIES',
          [],
        );
        expect(mockAdDelivery.keepGiven).toHaveBeenCalledWith(
          ['a', 'b'],
          'viewer-user',
          'STORIES',
        );
        // Promotions of posts are of the feed only, and those of stories are
        // looked for only when the app says which are being watched.
        expect(mockPrismaService.promotion.findMany).not.toHaveBeenCalled();
        expect(mockStories.listFor).not.toHaveBeenCalled();
        const { AND } =
          mockPrismaService.post.findMany.mock.calls.at(-1)?.[0].where ?? {};
        expect(AND).toContainEqual({ contentRating: 'GENERAL' });
        expect(AND).toContainEqual({ media: { some: {} } });
      });

      it('looks for none for someone under 18 or on a plan without them', async () => {
        mockAdDelivery.candidates.mockClear();
        await feedSeenBy('BASIC', false, {}, [], null);
        await feedSeenBy('VERIFIED', false, {}, ['no_promoted_content']);
        expect(mockAdDelivery.candidates).not.toHaveBeenCalled();
      });

      describe('and promoted stories, between stories', () => {
        const promo = (id: string, over: object = {}) => ({
          id,
          targetType: 'STORY',
          targetId: `story-of-${id}`,
          countries: null,
          languages: [],
          ...over,
        });
        // A story in the shape of the tray, with nothing written on it.
        const trayStory = (id: string, over: object = {}) => ({
          id,
          url: `https://cdn.example/${id}.jpg`,
          stickers: [],
          isViewed: false,
          ...over,
        });
        // What is given for the places asked for, of what is on sale.
        async function between({
          promotions = [] as object[],
          ads = [] as ReturnType<typeof adOf>[],
          places = 10,
          watching = [] as string[],
          user = {} as object,
          stories = (ids: string[]): object[] => ids.map((id) => trayStory(id)),
          // The posts shared to stories that are open to anyone, and those that
          // may be shown for money with their caption.
          openPosts = [] as string[],
          allowedPosts = {} as Record<string, string | null>,
          // What cannot be read.
          failing = '' as
            | ''
            | 'promotions'
            | 'stories'
            | 'cards'
            | 'ads'
            | 'posts',
        }) {
          const read = async <V>(what: typeof failing, value: () => V) => {
            if (what === failing) throw new Error('no connection');
            return value();
          };
          mockAdDelivery.candidates
            .mockClear()
            .mockImplementationOnce(() => read('ads', () => ads));
          mockAdDelivery.keepGiven.mockClear();
          mockPrismaService.promotionView.createMany.mockClear();
          mockStories.listFor
            .mockClear()
            .mockImplementation(({ id }: any) =>
              read('stories', () => stories(id.in)),
            );
          mockPrismaService.profile.findUnique.mockResolvedValueOnce({
            userId: 'viewer-user',
            user: {
              dateOfBirth: OF_AGE,
              signupCountry: 'ES',
              locale: 'es',
              settings: null,
              ...user,
            },
          });
          mockPrismaService.promotion.findMany
            .mockClear()
            .mockImplementationOnce(() => read('promotions', () => promotions));
          mockPrismaService.post.findMany
            .mockClear()
            .mockImplementation(({ where: { AND, id, moderationStatus } }) =>
              AND
                ? read('posts', () =>
                    ads.map(({ postId }) => ({
                      id: postId,
                      likes: [],
                      media: [],
                    })),
                  )
                : read('cards', () =>
                    (moderationStatus.in
                      ? openPosts
                      : Object.keys(allowedPosts)
                    )
                      .filter((shared) => id.in.includes(shared))
                      .map((shared) => ({
                        id: shared,
                        caption: allowedPosts[shared],
                      })),
                  ),
            );
          return service.betweenStories('viewer-prof', places, watching);
        }
        // A sticker sharing a post, with no card: whoever its author blocked
        // is given none, and the post is looked at all the same.
        const sharing = (postId: string) => ({
          stickers: [{ kind: 'POST', settings: { postId, post: null } }],
        });
        // What is asked of the shared posts to be shown for money.
        const askedOfShared = () =>
          mockPrismaService.post.findMany.mock.calls
            .map(([{ where }]) => where)
            .find(({ moderationStatus }) => moderationStatus === 'VISIBLE');
        const idsOf = (given: any[]) =>
          given.map(({ promotionId, ad }) => promotionId ?? ad.id);

        it('gives one as the tray does, marked as a story and as paid for, and keeps to whom', async () => {
          const given = await between({
            promotions: [promo('p', { countries: 'ES,PT', languages: ['es'] })],
          });

          expect(given).toEqual([
            {
              ...trayStory('story-of-p'),
              isStory: true,
              isPromoted: true,
              promotionId: 'p',
              promotionCountries: ['ES', 'PT'],
              promotionLanguages: ['es'],
            },
          ]);
          expect(mockStories.listFor).toHaveBeenCalledExactlyOnceWith(
            expect.anything(),
            'viewer-prof',
          );
          expect(
            mockPrismaService.promotionView.createMany,
          ).toHaveBeenCalledWith({
            data: [
              {
                promotionId: 'p',
                userId: 'viewer-user',
                day: new Date('2026-06-15T00:00:00.000Z'),
                views: 0,
              },
            ],
            skipDuplicates: true,
          });
          // No ad: no post is looked for.
          expect(mockPrismaService.post.findMany).not.toHaveBeenCalled();
        });

        it('shares the places with the ads, by turns', async () => {
          const all = {
            promotions: [promo('p'), promo('q')],
            ads: [adOf('a'), adOf('b')],
          };
          const two = await between({ ...all, places: 2 });
          expect(two.map((one: any) => !!one.ad).sort()).toEqual([false, true]);
          const four = await between(all);
          expect(four).toHaveLength(4);
          expect(!!four[0].ad).toBe(!!four[2].ad);
          expect(!!four[0].ad).not.toBe(!!four[1].ad);
        });

        it('looks only at those paid for, running, and of someone else', async () => {
          await between({});
          expect(mockPrismaService.promotion.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
              where: {
                status: 'ACTIVE',
                chargedAt: { not: null },
                disputedAt: null,
                targetType: 'STORY',
                budgetCents: { gt: 0 },
                endDate: { gt: TODAY },
                userId: { not: 'viewer-user' },
              },
            }),
          );
        });

        it('leaves out those aimed elsewhere, seen enough today or whose day is spent', async () => {
          mockPrismaService.promotionView.findMany.mockResolvedValueOnce([
            { promotionId: 'seen' },
          ]);
          const given = await between({
            promotions: [
              promo('seen'),
              promo('elsewhere', { countries: 'PT' }),
              promo('in-english', { languages: ['en'] }),
              promo('spent', {
                dailyBudgetCents: 500,
                spendDay: '2026-06-15',
                spentTodayCents: 500,
              }),
              promo('fresh', { countries: 'ES', languages: ['es'] }),
            ],
          });
          expect(idsOf(given)).toEqual(['fresh']);
        });

        it('asks only for those this person may be shown, and never one of who they follow', async () => {
          mockFeedPreferences.getFilterSets.mockResolvedValueOnce({
            hiddenPostIds: ['hidden-post'],
            hiddenAuthorIds: ['hidden-author'],
            mutedKeywords: [],
          });
          await between({ promotions: [promo('p')] });

          expect(mockStories.listFor.mock.calls[0][0]).toEqual({
            id: { in: ['story-of-p'] },
            moderationStatus: 'VISIBLE',
            moderationPassedAt: { not: null },
            deletedAt: null,
            scheduledStatus: 'PUBLISHED',
            isCloseFriendsOnly: false,
            expiresAt: { gt: TODAY },
            profileId: { notIn: ['hidden-author'] },
            profile: {
              privacyLevel: 'PUBLIC',
              isAccountBanned: false,
              OR: [
                { suspendedUntil: null },
                { suspendedUntil: { lte: TODAY } },
              ],
              user: { isActive: true, isTestAccount: false },
              blockedBy: { none: { blockerId: 'viewer-prof' } },
              blocking: { none: { blockedId: 'viewer-prof' } },
              adsHiddenBy: { none: { userId: 'viewer-user' } },
              mutedBy: {
                none: {
                  muterId: 'viewer-prof',
                  OR: [{ expiresAt: null }, { expiresAt: { gt: TODAY } }],
                },
              },
              followers: {
                none: { followerId: 'viewer-prof', status: 'ACCEPTED' },
              },
            },
          });
        });

        it('gives the place of one this person is not shown to the next', async () => {
          const given = await between({
            promotions: [promo('gone'), promo('next')],
            places: 1,
            stories: (ids) =>
              ids
                .filter((id) => id !== 'story-of-gone')
                .map((id) => trayStory(id)),
          });
          expect(idsOf(given)).toEqual(['next']);
        });

        it('gives none of the stories being watched, and each once', async () => {
          const promotions = [
            promo('watched'),
            promo('one'),
            promo('two', { targetId: 'story-of-one' }),
          ];
          const watching = ['story-of-watched', 'another-story'];
          const given = await between({ promotions, watching });
          expect(given.map(({ id }: any) => id)).toEqual(['story-of-one']);
          expect(mockStories.listFor.mock.calls[0][0].id.in).toEqual([
            'story-of-one',
          ]);

          // Watching none that is on sale, all of them may be given.
          expect(await between({ promotions, watching: [] })).toHaveLength(2);
        });

        it('are only for an app that says which stories are being watched: any other keeps the ads', async () => {
          await between({ ads: [adOf('a'), adOf('b')] });
          mockAdDelivery.candidates.mockResolvedValueOnce([adOf('a')]);
          mockPrismaService.promotion.findMany.mockClear();
          mockStories.listFor.mockClear();
          mockPrismaService.profile.findUnique.mockResolvedValueOnce({
            userId: 'viewer-user',
            user: { dateOfBirth: OF_AGE, signupCountry: 'ES', settings: null },
          });

          const given = await service.betweenStories('viewer-prof', 1);

          expect(idsOf(given)).toEqual(['a']);
          expect(mockPrismaService.promotion.findMany).not.toHaveBeenCalled();
          expect(mockStories.listFor).not.toHaveBeenCalled();
        });

        it.each([
          ['promotions', ['a']],
          ['stories', ['a']],
          ['cards', ['a']],
          ['ads', ['p']],
          ['posts', ['p']],
        ] as const)(
          'gives what could be read when the %s could not, and says so in the log',
          async (failing, ids) => {
            const log = vi
              .spyOn(Logger.prototype, 'error')
              .mockImplementation(() => undefined);
            try {
              const given = await between({
                promotions: [promo('p')],
                ads: [adOf('a')],
                stories: ([id]) => [trayStory(id!, sharing('fine'))],
                openPosts: ['fine'],
                allowedPosts: { fine: null },
                failing,
              });
              expect(idsOf(given)).toEqual(ids);
              expect(log).toHaveBeenCalledExactlyOnceWith(
                expect.any(String),
                new Error('no connection'),
              );
            } finally {
              log.mockRestore();
            }
          },
        );

        it('gives none that shares a post not to be shown for money, and its place goes to the next', async () => {
          mockFeedPreferences.getFilterSets.mockResolvedValue({
            hiddenPostIds: ['hidden-post'],
            hiddenAuthorIds: ['hidden-author'],
            mutedKeywords: ['spoiler'],
          });
          const shared: Record<string, object> = {
            'story-of-not': sharing('not-allowed'),
            'story-of-muted': sharing('with-muted-word'),
            'story-of-fine': sharing('allowed'),
            // Open to nobody: the story says only that it is not available.
            'story-of-gone': sharing('gone'),
          };
          const asked = {
            promotions: ['not', 'muted', 'fine', 'gone'].map((id) => promo(id)),
            stories: (ids: string[]) =>
              ids.map((id) => trayStory(id, shared[id])),
            openPosts: ['not-allowed', 'with-muted-word', 'allowed'],
            allowedPosts: { 'with-muted-word': 'A Spoiler', allowed: null },
          };
          const given = await between(asked);
          expect(idsOf(given).sort()).toEqual(['fine', 'gone']);
          expect(await between({ ...asked, places: 2 })).toHaveLength(2);

          // All that is asked of a post promoted by itself.
          const where = askedOfShared();
          expect(where).toEqual({
            id: { in: expect.any(Array), notIn: ['hidden-post'] },
            contentRating: 'GENERAL',
            moderationStatus: 'VISIBLE',
            moderationPassedAt: { not: null },
            deletedAt: null,
            archivedAt: null,
            visibility: 'PUBLIC',
            profileId: { notIn: ['hidden-author'] },
            profile: {
              ...paidAuthorFor(
                { userId: 'viewer-user', profileId: 'viewer-prof' },
                TODAY,
              ),
              user: { isActive: true, isTestAccount: false },
            },
          });
          expect(where.id.in.sort()).toEqual([
            'allowed',
            'gone',
            'not-allowed',
            'with-muted-word',
          ]);
          mockFeedPreferences.getFilterSets.mockResolvedValue({
            hiddenPostIds: [],
            hiddenAuthorIds: [],
            mutedKeywords: [],
          });
        });

        it.each([
          ['allows it', 'MATURE', false, true],
          ['allows it blurred', 'MATURE', true, false],
          ['does not allow it', 'GENERAL', false, false],
        ])(
          'asks for a sensitive post in one only for who sees it whole: someone who %s',
          async (_who, contentPreference, blurSensitiveContent, isAllowed) => {
            mockPrismaService.userSettings.findUnique.mockResolvedValueOnce({
              contentPreference,
              blurSensitiveContent,
            });
            await between({
              promotions: [promo('p')],
              stories: ([id]) => [trayStory(id!, sharing('shared'))],
            });
            const where = askedOfShared();
            expect(where.id.in).toEqual(['shared']);
            expect(where.contentRating).toBe(isAllowed ? undefined : 'GENERAL');
          },
        );

        it('gives none with a word this person muted written on it', async () => {
          mockFeedPreferences.getFilterSets.mockResolvedValueOnce({
            hiddenPostIds: [],
            hiddenAuthorIds: [],
            mutedKeywords: ['spoiler'],
          });
          const asking = (question: string) => [
            { kind: 'POLL', settings: { question, options: ['a', 'b'] } },
          ];
          const given = await between({
            promotions: [promo('muted'), promo('fine')],
            stories: (ids) =>
              ids.map((id) =>
                trayStory(id, {
                  stickers: asking(
                    id === 'story-of-muted' ? 'A Spoiler?' : 'A beach?',
                  ),
                }),
              ),
          });
          expect(idsOf(given)).toEqual(['fine']);
        });

        it('gives none to who is in the test without ads, and keeps nothing as given', async () => {
          mockRetention.withholdsFrom.mockResolvedValueOnce(true);
          expect(await between({ promotions: [promo('p')] })).toEqual([]);
          expect(
            mockPrismaService.promotionView.createMany,
          ).not.toHaveBeenCalled();
        });

        it.each([
          ['under 18', { dateOfBirth: MINOR }],
          ['labelled as automated', { botLabeledAt: TODAY }],
        ])('looks for none for someone %s', async (_who, user) => {
          expect(await between({ promotions: [promo('p')], user })).toEqual([]);
          expect(mockPrismaService.promotion.findMany).not.toHaveBeenCalled();
          expect(mockStories.listFor).not.toHaveBeenCalled();
          mockPrismaService.promotion.findMany
            .mockReset()
            .mockResolvedValue([]);
          mockAdDelivery.candidates.mockReset().mockResolvedValue([]);
        });

        it('are never in the feed', async () => {
          mockStories.listFor.mockClear();
          mockPrismaService.promotion.findMany.mockClear();
          await feedSeenBy('BASIC', true);
          expect(
            mockPrismaService.promotion.findMany.mock.calls.map(
              ([{ where }]) => where.targetType,
            ),
          ).toEqual(['POST']);
          expect(mockStories.listFor).not.toHaveBeenCalled();
        });
      });
    });

    it('counts no promoted post among the posts there are', async () => {
      const res = await feedSeenBy('BASIC', true, {}, [], OF_AGE, 6);

      // Five posts and a promoted one fill a page of six: there is no more.
      expect(res.data).toHaveLength(6);
      expect(res.meta.total).toBe(5);
    });

    it('gives every promotion its turn, and the same one when a page is read again', async () => {
      const ids = ['promoted-p1', 'promoted-p2', 'promoted-p3'];
      const promotedOn = async (firstPost: string) => {
        mockPrismaService.profile.findUnique.mockResolvedValueOnce({
          userId: 'viewer-user',
          user: { dateOfBirth: OF_AGE, signupCountry: null, settings: null },
        });
        mockPrismaService.promotion.findMany.mockResolvedValueOnce(
          ids.map((targetId) => ({
            id: targetId,
            targetId,
            countries: null,
            languages: [],
          })),
        );
        mockPrismaService.post.findMany.mockResolvedValueOnce(
          ids.map((id) => ({ id, likes: [], media: [] })),
        );
        const page = [firstPost, 'b', 'c', 'd', 'e'].map((id) => ({ id }));
        const shown = await withPaidPosts(page, 'viewer-prof');
        return shown.find((p: any) => p.isPromoted).id;
      };

      const turns = new Set<string>();
      for (let at = 0; at < 40; at += 1) {
        turns.add(await promotedOn(`post-${at}`));
      }
      expect([...turns].sort()).toEqual(ids);
      expect(await promotedOn('post-1')).toBe(await promotedOn('post-1'));
    });

    it('promotes no post with a word this person muted', async () => {
      mockFeedPreferences.getFilterSets.mockResolvedValueOnce({
        hiddenPostIds: [],
        hiddenAuthorIds: [],
        mutedKeywords: ['buy'],
      });
      const res = await feedSeenBy('BASIC', true);

      expect(res.data.some((p: any) => p.isPromoted)).toBe(false);
    });

    it('keeps from the promoted posts what this person hid and does not allow', async () => {
      mockFeedPreferences.getFilterSets.mockResolvedValueOnce({
        hiddenPostIds: ['hidden-post'],
        hiddenAuthorIds: ['hidden-author'],
        mutedKeywords: [],
      });
      await feedSeenBy('BASIC', true);

      expect(mockPrismaService.post.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: { in: ['promoted-p1'], notIn: ['hidden-post'] },
            profileId: { notIn: ['hidden-author'] },
            contentRating: 'GENERAL',
            moderationStatus: 'VISIBLE',
            moderationPassedAt: { not: null },
            profile: expect.objectContaining({ privacyLevel: 'PUBLIC' }),
          }),
        }),
      );
    });

    it.each([
      [true, 'GENERAL'],
      [false, undefined],
    ])(
      'gives nothing paid for that would show blurred: blurring is %s',
      async (blurSensitiveContent, contentRating) => {
        mockPrismaService.userSettings.findUnique.mockResolvedValue({
          contentPreference: 'MATURE',
          blurSensitiveContent,
        });
        await feedSeenBy('BASIC', true);
        expect(
          mockPrismaService.post.findMany.mock.lastCall?.[0].where
            .contentRating,
        ).toBe(contentRating);
        mockPrismaService.userSettings.findUnique.mockReset();
      },
    );

    it('shows promoted posts to someone who turned 18 today', async () => {
      const res = await feedSeenBy('BASIC', true, {}, [], OF_AGE);

      expect(res.data.some((p: any) => p.isPromoted)).toBe(true);
    });

    it('leaves out a promotion seen enough today or whose day is spent', async () => {
      mockCache.get.mockResolvedValue(null);
      mockPrismaService.like.findMany.mockResolvedValueOnce([]);
      mockPrismaService.$queryRaw.mockResolvedValueOnce([
        { id: 'post-1' },
        { id: 'post-2' },
        { id: 'post-3' },
        { id: 'post-4' },
        { id: 'post-5' },
      ]);
      const posts = Array.from({ length: 5 }, (_, i) => ({
        id: `post-${i + 1}`,
        type: 'POST',
        likes: [],
        media: [],
        contentRating: 'GENERAL',
      }));
      mockPrismaService.post.findMany
        .mockResolvedValueOnce(posts) // Hybrid hydrated posts
        .mockResolvedValueOnce([
          { id: 'promoted-p3', caption: 'Fresh', likes: [], media: [] },
        ]); // Promoted post hydration
      mockPrismaService.post.count.mockResolvedValueOnce(5);

      mockPrismaService.profile.findUnique
        .mockResolvedValueOnce({ userId: 'viewer-user' }) // viewerContentSettings
        .mockResolvedValueOnce({
          userId: 'viewer-user',
          // Free text no longer aims anything: the country comes from the
          // network at sign-up when settings name none.
          location: 'Berlin, Germany',
          user: {
            dateOfBirth: OF_AGE,
            signupCountry: 'ES',
            settings: { country: null },
          },
        }); // who is looking

      const today = new Date().toISOString().slice(0, 10);
      mockPrismaService.promotion.findMany.mockResolvedValueOnce([
        {
          id: 'promo-seen',
          targetId: 'promoted-p1',
          countries: null,
          languages: [],
        },
        {
          id: 'promo-spent',
          targetId: 'promoted-p2',
          countries: null,
          languages: [],
          dailyBudgetCents: 500,
          spendDay: today,
          spentTodayCents: 500,
        },
        {
          id: 'promo-fresh',
          targetId: 'promoted-p3',
          countries: null,
          languages: [],
        },
      ]);
      mockPrismaService.promotionView.findMany.mockResolvedValueOnce([
        { promotionId: 'promo-seen' },
      ]);

      const res = (await service.getHybridFeed('viewer-prof', {
        page: 1,
        limit: 10,
      })) as any;

      expect(mockPrismaService.promotionView.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            userId: 'viewer-user',
            views: { gte: 3 },
          }),
        }),
      );
      const injected = res.data.filter((p: any) => p.isPromoted);
      expect(injected.map((p: any) => p.promotionId)).toEqual(['promo-fresh']);
    });

    it('shows whoever objects to ads chosen by context only what is aimed everywhere', async () => {
      mockCache.get.mockResolvedValue(null);
      mockPrismaService.like.findMany.mockResolvedValueOnce([]);
      const posts = Array.from({ length: 5 }, (_, i) => ({
        id: `post-${i + 1}`,
        type: 'POST',
        likes: [],
        media: [],
        contentRating: 'GENERAL',
      }));
      mockPrismaService.$queryRaw.mockResolvedValueOnce(
        posts.map(({ id }) => ({ id })),
      );
      mockPrismaService.post.findMany
        .mockResolvedValueOnce(posts)
        .mockResolvedValueOnce([
          { id: 'promoted-all', caption: 'All', likes: [], media: [] },
        ]);
      mockPrismaService.post.count.mockResolvedValueOnce(5);
      mockPrismaService.profile.findUnique
        .mockResolvedValueOnce({ userId: 'viewer-user' })
        .mockResolvedValueOnce({
          userId: 'viewer-user',
          user: {
            dateOfBirth: OF_AGE,
            signupCountry: 'ES',
            settings: { country: 'ES' },
            adContextObjection: { userId: 'viewer-user' },
          },
        });
      mockPrismaService.promotion.findMany.mockResolvedValueOnce([
        {
          id: 'promo-es',
          targetId: 'promoted-es',
          countries: 'ES',
          languages: [],
        },
        {
          id: 'promo-all',
          targetId: 'promoted-all',
          countries: null,
          languages: [],
        },
      ]);

      await service.getHybridFeed('viewer-prof', { page: 1, limit: 10 });

      const [query] = mockPrismaService.post.findMany.mock.calls[1];
      expect(query.where.id.in).toEqual(['promoted-all']);
      const [viewer] = mockPrismaService.profile.findUnique.mock.calls[1];
      expect(viewer.include.user.select).toHaveProperty('adContextObjection');
    });

    it('gives only promotions in the language the person uses the app in, and says which', async () => {
      const page = Array.from({ length: 5 }, (_, i) => ({
        id: `post-${i}`,
        likes: [],
        media: [],
      }));
      mockPrismaService.profile.findUnique.mockResolvedValueOnce({
        userId: 'viewer-user',
        user: {
          dateOfBirth: OF_AGE,
          locale: 'en',
          signupCountry: null,
          settings: null,
        },
      });
      mockPrismaService.promotion.findMany.mockResolvedValueOnce([
        { id: 'promo-es', targetId: 'in-es', languages: ['es'] },
        { id: 'promo-en', targetId: 'in-en', languages: ['en'] },
      ]);
      mockPrismaService.post.findMany.mockImplementationOnce(
        async ({ where }: { where: { id: { in: string[] } } }) =>
          where.id.in.map((id) => ({ id, likes: [], media: [] })),
      );

      const { data } = await (
        service as unknown as {
          withPaidPosts(
            feed: { data: object[] },
            profileId: string,
            hasPaid: boolean,
          ): Promise<{ data: Array<{ promotionLanguages?: string[] }> }>;
        }
      ).withPaidPosts({ data: page }, 'viewer-prof', true);

      expect(data.filter((post) => 'promotionId' in post)).toEqual([
        expect.objectContaining({
          id: 'in-en',
          promotionId: 'promo-en',
          promotionLanguages: ['en'],
        }),
      ]);
    });

    it('injects promotions matching viewer location into feed with >= 5 posts', async () => {
      mockCache.get.mockResolvedValue(null);
      mockPrismaService.like.findMany.mockResolvedValueOnce([]);
      mockPrismaService.$queryRaw.mockResolvedValueOnce([
        { id: 'post-1' },
        { id: 'post-2' },
        { id: 'post-3' },
        { id: 'post-4' },
        { id: 'post-5' },
      ]);
      const posts = Array.from({ length: 5 }, (_, i) => ({
        id: `post-${i + 1}`,
        type: 'POST',
        likes: [],
        media: [],
        contentRating: 'GENERAL',
      }));
      mockPrismaService.post.findMany
        .mockResolvedValueOnce(posts) // Hybrid hydrated posts
        .mockResolvedValueOnce([
          { id: 'promoted-p1', caption: 'Buy now', likes: [], media: [] },
        ]); // Promoted post hydration
      mockPrismaService.post.count.mockResolvedValueOnce(5);

      mockPrismaService.profile.findUnique
        .mockResolvedValueOnce({ userId: 'viewer-user' }) // viewerContentSettings
        .mockResolvedValueOnce({
          userId: 'viewer-user',
          // Free text no longer aims anything: the country comes from the
          // network at sign-up when settings name none.
          location: 'Berlin, Germany',
          user: {
            dateOfBirth: OF_AGE,
            signupCountry: 'ES',
            settings: { country: null },
          },
        }); // who is looking

      mockPrismaService.promotion.findMany.mockResolvedValueOnce([
        {
          id: 'promo-1',
          targetId: 'promoted-p1',
          countries: 'ES,FR',
          languages: [],
        },
        {
          id: 'promo-nomatch',
          targetId: 'promoted-p2',
          countries: 'DE',
          languages: [],
        },
      ]);

      const res = (await service.getHybridFeed('viewer-prof', {
        page: 1,
        limit: 10,
      })) as any;

      // The promoted post should be injected
      const injected = res.data.find((p: any) => p.isPromoted);
      expect(injected).toBeDefined();
      expect(injected.id).toBe('promoted-p1');
      expect(injected.promotionId).toBe('promo-1');

      expect(mockPrismaService.post.findMany).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          where: expect.objectContaining({
            deletedAt: null,
            visibility: 'PUBLIC',
            profile: expect.objectContaining({
              isAccountBanned: false,
              OR: [
                { suspendedUntil: null },
                { suspendedUntil: { lte: expect.any(Date) } },
              ],
              user: { isActive: true, isTestAccount: false },
              blockedBy: { none: { blockerId: 'viewer-prof' } },
              blocking: { none: { blockedId: 'viewer-prof' } },
              adsHiddenBy: { none: { userId: 'viewer-user' } },
              mutedBy: {
                none: {
                  muterId: 'viewer-prof',
                  OR: [
                    { expiresAt: null },
                    { expiresAt: { gt: expect.any(Date) } },
                  ],
                },
              },
            }),
          }),
        }),
      );
    });

    it('returns default content settings when viewer profile does not exist', async () => {
      mockFeedInboxService.getInbox.mockResolvedValueOnce(null);
      mockFeedPreferences.getFilterSets.mockResolvedValueOnce({
        hiddenPostIds: [],
        hiddenAuthorIds: [],
        mutedKeywords: [],
      });
      mockPrismaService.profile.findUnique.mockResolvedValue(null);
      mockCache.get.mockResolvedValue(null);
      mockPrismaService.follow.findMany.mockResolvedValueOnce([]);
      mockPrismaService.mute.findMany.mockResolvedValueOnce([]);
      mockPrismaService.post.findMany.mockResolvedValueOnce([]);
      mockPrismaService.post.count.mockResolvedValueOnce(0);

      const res = (await service.getFollowingFeed('missing-profile', {
        page: 1,
        limit: 10,
      })) as any;
      expect(res.data).toEqual([]);
    });

    it('filters active mutes in following feed fallback', async () => {
      mockFeedInboxService.getInbox.mockResolvedValueOnce(null);
      mockFeedPreferences.getFilterSets.mockResolvedValueOnce({
        hiddenPostIds: [],
        hiddenAuthorIds: [],
        mutedKeywords: [],
      });
      mockPrismaService.profile.findUnique.mockResolvedValueOnce({
        userId: 'u1',
      });
      mockCache.get.mockResolvedValue(null);
      mockPrismaService.follow.findMany.mockResolvedValueOnce([
        { followingId: 'muted-1' },
      ]);
      mockPrismaService.mute.findMany.mockResolvedValueOnce([
        { mutedId: 'muted-1' },
      ]);
      mockPrismaService.post.findMany.mockResolvedValueOnce([]);
      mockPrismaService.post.count.mockResolvedValueOnce(0);

      const res = await service.getFollowingFeed('user-1', {
        page: 1,
        limit: 10,
      });
      expect(res.data).toEqual([]);
    });

    it('shows a once-priced post whole and tests mutes in trending feed for authenticated viewer', async () => {
      mockCache.get.mockResolvedValue(null);
      mockPrismaService.like.findMany.mockResolvedValueOnce([]);
      mockPrismaService.$queryRaw.mockResolvedValueOnce([]); // 0 posts triggers getTrendingFeed(page, limit, skip, profileId)
      mockPrismaService.profile.findUnique
        .mockResolvedValueOnce({ userId: 'u-viewer' }) // getViewerContentSettings in hybrid
        .mockResolvedValueOnce({ userId: 'u-viewer' }); // getViewerContentSettings in trending
      mockPrismaService.mute.findMany.mockResolvedValueOnce([
        { mutedId: 'muted-creator' },
      ]);
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        {
          id: 'prem-trend',
          profileId: 'creator-z',
          media: [{ url: 'secret.mp4', standardUrl: 'std.mp4' }],
          likes: [],
        },
      ]);
      mockPrismaService.post.count.mockResolvedValueOnce(1);

      const res = (await service.getHybridFeed('viewer-auth', {
        page: 1,
        limit: 10,
      })) as any;
      expect(res.data).toHaveLength(1);
      expect(res.data[0]).not.toHaveProperty('isLocked');
      expect(res.data[0].media[0].url).toBe('secret.mp4');
    });

    it('calls a post new only while it is, and says nothing of an older one', async () => {
      const posts = [
        { id: 'p-new', createdAt: new Date(), likes: [] },
        { id: 'p-old', createdAt: new Date('2020-01-01'), likes: [] },
      ];
      // Ranked for them, and then from the list that stands in.
      mockCache.get.mockResolvedValue(null);
      mockPrismaService.like.findMany.mockResolvedValue([]);
      mockPrismaService.$queryRaw
        .mockResolvedValueOnce(posts.map(({ id }) => ({ id, final_score: 1 })))
        .mockResolvedValueOnce([]);
      mockPrismaService.post.findMany
        .mockResolvedValueOnce(posts)
        .mockResolvedValueOnce(posts);
      mockPrismaService.post.count.mockResolvedValueOnce(2);

      for (const signals of [['ranked_for_you'], []]) {
        const { data } = (await service.getHybridFeed('viewer-1', {
          page: 1,
          limit: 10,
        })) as any;
        expect(data[0].recommendationReason).toBe('new');
        expect(data[1].recommendationReason).toBeUndefined();
        expect(data[1].recommendationSignals).toEqual(signals);
      }
    });

    it('sets recommendationReason to interest and popular when social_weight is neutral', async () => {
      mockCache.get.mockResolvedValue(null);
      mockPrismaService.like.findMany.mockResolvedValueOnce([]);
      mockPrismaService.$queryRaw.mockResolvedValueOnce([
        { id: 'p-interest', social_weight: 1.0, ai_score: 0.9, final_score: 5 },
        { id: 'p-popular', social_weight: 1.0, ai_score: 0.1, final_score: 4 },
      ]);
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        { id: 'p-interest', performanceScore: 5, likes: [] },
        { id: 'p-popular', performanceScore: 50, likes: [] },
      ]);
      mockPrismaService.profile.findUnique.mockResolvedValueOnce({
        userId: 'u1',
      });

      const res = (await service.getHybridFeed('viewer-1', {
        page: 1,
        limit: 10,
      })) as any;
      expect(res.data[0].recommendationReason).toBe('interest');
      expect(res.data[1].recommendationReason).toBe('popular');
    });
  });
});
