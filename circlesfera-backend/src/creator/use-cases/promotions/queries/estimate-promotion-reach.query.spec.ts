import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bornBeforeAge } from '../../../../common/utils/ad-age.util.js';
import { EstimatePromotionReachQuery } from './estimate-promotion-reach.query.js';

describe('EstimatePromotionReachQuery', () => {
  const prisma = {
    $queryRaw: vi.fn(),
    post: { findFirst: vi.fn() },
    story: { findFirst: vi.fn() },
    user: { findUnique: vi.fn() },
  };
  const cache = { get: vi.fn(), set: vi.fn() };
  const query = new EstimatePromotionReachQuery(
    prisma as never,
    cache as never,
  );

  beforeEach(() => {
    prisma.$queryRaw.mockReset();
    prisma.post.findFirst.mockReset();
    cache.get.mockReset();
    cache.set.mockReset();
  });

  it('counts the people by country and language, keeps the count ten minutes, and gives a range for the countries chosen together', async () => {
    cache.get.mockResolvedValue(undefined);
    prisma.$queryRaw.mockResolvedValue([
      { country: 'ES', language: 'es', people: 3000n },
      { country: 'ES', language: 'en', people: 487 },
      { country: 'MX', language: 'es', people: 1503 },
      { country: null, language: 'es', people: 700 },
    ]);

    // 4,990 people: from 4,200 to 5,000, and the low end for app bundles
    // that read one figure, so they never say more people than there are.
    await expect(query.execute(5, 7, ['ES', 'MX'])).resolves.toEqual({
      peopleRange: { from: 4200, to: 5000 },
      people: 4200,
      maxShows: 7000,
      notPromotable: null,
    });
    expect(cache.set).toHaveBeenCalledWith(
      'promotions:audience-by-country-and-language:of-age-by-profile',
      { ES: { es: 3000, en: 487 }, MX: { es: 1503 }, '': { es: 700 } },
      600_000,
    );
    // The count leaves out Test Accounts and people none of whose Profiles
    // is shown promoted posts, as the feed does; which people that is, is
    // proven against the database in test/promotion-audience.e2e-spec.ts.
    const sql = prisma.$queryRaw.mock.calls[0][0].join('');
    expect(sql).toContain('"isTestAccount" = false');
    expect(sql).toContain('"botLabeledAt" IS NULL');
    expect(sql).toContain("'no_promoted_content' = ANY");
  });

  it('counts only people 18 or older by their date of birth, as the feed shows promotions', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-29T10:00:00Z'));
    try {
      cache.get.mockResolvedValue(undefined);
      prisma.$queryRaw.mockResolvedValue([]);

      await query.execute(5, 7);

      const [strings, ...values] = prisma.$queryRaw.mock.calls[0];
      const sql = strings.join('?');
      // No date of birth: never counted.
      expect(sql).toContain('u."dateOfBirth" IS NOT NULL');
      // Born before the bound: 18 or older today, the same people adAgeFrom
      // marks `ofAge`; someone born on 29 November 2008 turns 18 today.
      expect(sql).toMatch(/u\."dateOfBirth" < \?/);
      expect(values).toContainEqual(bornBeforeAge(18));
      expect(bornBeforeAge(18)).toEqual(new Date('2008-11-30T00:00:00Z'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts the people of the language of the buyer when none is chosen', async () => {
    cache.get.mockResolvedValue({ ES: { es: 3000, en: 2000 } });
    prisma.user.findUnique.mockResolvedValueOnce({ locale: 'en' });
    const { peopleRange } = await query.execute(5, 7, ['ES'], undefined, {
      userId: 'ana',
    });
    expect(peopleRange).toEqual(
      (await query.execute(5, 7, ['ES'], ['en'])).peopleRange,
    );
    expect(peopleRange).not.toEqual(
      (await query.execute(5, 7, ['ES'], ['es', 'en'])).peopleRange,
    );
  });

  it('reads the kept count instead of counting again; everywhere counts everyone', async () => {
    cache.get.mockResolvedValue({
      ES: { es: 3000, en: 487 },
      MX: { es: 1503 },
      '': { es: 700 },
    });

    await expect(query.execute(50, 30)).resolves.toEqual({
      peopleRange: { from: 4800, to: 5700 },
      people: 4800,
      maxShows: 300_000,
      notPromotable: null,
    });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('counts only the people who use the app in the languages chosen', async () => {
    cache.get.mockResolvedValue({
      ES: { es: 3487, en: 900 },
      FR: { es: 100, en: 1200 },
    });
    const range = async (countries: string[], languages: ('es' | 'en')[]) =>
      (await query.execute(5, 7, countries, languages)).peopleRange;

    expect(await range([], ['es'])).toEqual({ from: 3000, to: 3600 });
    expect(await range([], ['en'])).toEqual({ from: 1700, to: 2100 });
    expect(await range(['ES'], ['es', 'en'])).toEqual({ from: 3700, to: 4400 });
    // Few in that language, though the country has more.
    expect(await range(['ES'], ['en'])).toBeNull();
    expect(await range(['ES', 'FR'], ['es'])).toBeNull();
  });

  it('gives no range when a chosen country has few people, and still the most shows', async () => {
    cache.get.mockResolvedValue({ ES: { es: 3487 }, AD: { es: 2 } });

    await expect(query.execute(5, 7, ['AD'])).resolves.toEqual({
      peopleRange: null,
      people: null,
      maxShows: 7000,
      notPromotable: null,
    });
    await expect(query.execute(5, 7, ['ES', 'AD'])).resolves.toEqual({
      peopleRange: null,
      people: null,
      maxShows: 7000,
      notPromotable: null,
    });
    await expect(query.execute(5, 7, ['ES'])).resolves.toEqual({
      peopleRange: { from: 2900, to: 3500 },
      people: 2900,
      maxShows: 7000,
      notPromotable: null,
    });
  });

  describe('with the post to promote', () => {
    const promoted = { postId: 'post-1', userId: 'buyer' };
    const post = (over: Record<string, unknown> = {}) => ({
      id: 'post-1',
      moderationStatus: 'VISIBLE',
      moderationPassedAt: new Date(),
      deletedAt: null,
      archivedAt: null,
      scheduledStatus: 'PUBLISHED',
      visibility: 'PUBLIC',
      contentRating: 'GENERAL',
      profile: { privacyLevel: 'PUBLIC' },
      ...over,
    });
    const counted = () => {
      const [strings, ...values] = prisma.$queryRaw.mock.calls[0];
      const at = strings.findIndex((part: string) =>
        part.startsWith(' OR s."contentPreference"'),
      );
      return { everyone: values[at - 1], key: cache.set.mock.calls[0][0] };
    };

    it('counts for a sensitive one only the people who allow it, and keeps that count apart', async () => {
      cache.get.mockResolvedValue(undefined);
      prisma.$queryRaw.mockResolvedValue([]);
      prisma.post.findFirst.mockResolvedValue(
        post({ contentRating: 'MATURE' }),
      );

      const reach = await query.execute(5, 7, [], undefined, promoted);

      expect(reach.notPromotable).toBeNull();
      expect(counted()).toEqual({
        everyone: false,
        key: 'promotions:audience-by-country-and-language:of-age-by-profile:sensitive',
      });
    });

    it('counts everyone for any other', async () => {
      cache.get.mockResolvedValue(undefined);
      prisma.$queryRaw.mockResolvedValue([]);
      prisma.post.findFirst.mockResolvedValue(post());

      await query.execute(5, 7, [], undefined, promoted);

      expect(counted()).toEqual({
        everyone: true,
        key: 'promotions:audience-by-country-and-language:of-age-by-profile',
      });
    });

    it('says before buying why it cannot be promoted, reading only the buyer’s own', async () => {
      cache.get.mockResolvedValue({ ES: { es: 3487 } });
      prisma.post.findFirst.mockResolvedValueOnce(
        post({ visibility: 'FOLLOWERS' }),
      );
      expect(await query.execute(5, 7, [], undefined, promoted)).toMatchObject({
        notPromotable: 'PROMOTION_CONTENT_NOT_PUBLIC',
      });

      prisma.post.findFirst.mockResolvedValueOnce(null);
      expect(await query.execute(5, 7, [], undefined, promoted)).toMatchObject({
        notPromotable: 'POST_NOT_FOUND',
      });
      expect(prisma.post.findFirst).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: {
            id: 'post-1',
            profile: {
              userId: 'buyer',
              isAccountBanned: false,
              OR: [
                { suspendedUntil: null },
                { suspendedUntil: { lte: expect.any(Date) } },
              ],
            },
          },
        }),
      );
      expect(
        await query.execute(5, 7, [], undefined, promoted),
      ).not.toHaveProperty('endsAt');
    });
  });

  describe('with the story to promote', () => {
    const NOW = new Date('2026-06-15T12:00:00Z');
    const HOUR = 3_600_000;
    const inHours = (hours: number) => new Date(NOW.getTime() + hours * HOUR);
    const promoted = { storyId: 'story-1', userId: 'buyer' };
    const story = (over: Record<string, unknown> = {}) => ({
      id: 'story-1',
      moderationStatus: 'VISIBLE',
      moderationPassedAt: NOW,
      deletedAt: null,
      expiresAt: inHours(20),
      scheduledStatus: 'PUBLISHED',
      isCloseFriendsOnly: false,
      profile: { privacyLevel: 'PUBLIC', isAccountBanned: false },
      ...over,
    });
    const estimate = (days: number, countries: string[] = []) =>
      query.execute(5, days, countries, ['es'], promoted);

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: NOW });
      cache.get.mockResolvedValue({ ES: { es: 3487 } });
      prisma.story.findFirst.mockReset();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('says when it would end, with the story or before, and reaches the general audience', async () => {
      prisma.story.findFirst.mockResolvedValue(story());
      expect(await estimate(1)).toEqual({
        peopleRange: { from: 2900, to: 3500 },
        people: 2900,
        maxShows: 1000,
        notPromotable: null,
        endsAt: inHours(20),
      });
      expect(cache.get).toHaveBeenCalledWith(
        'promotions:audience-by-country-and-language:of-age-by-profile',
      );
      expect(prisma.story.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'story-1',
            profile: {
              userId: 'buyer',
              isAccountBanned: false,
              OR: [{ suspendedUntil: null }, { suspendedUntil: { lte: NOW } }],
            },
          },
        }),
      );
      expect(prisma.post.findFirst).not.toHaveBeenCalled();

      prisma.story.findFirst.mockResolvedValue(
        story({ expiresAt: inHours(40) }),
      );
      // Also when too few people are there to give a range.
      expect(await estimate(1, ['MX'])).toMatchObject({
        peopleRange: null,
        endsAt: inHours(24),
      });
      expect(await estimate(2)).toMatchObject({
        maxShows: 2000,
        endsAt: inHours(40),
      });
    });

    it.each([
      ['only the people who allow it, for a sensitive one', { id: 'p' }, true],
      ['everyone, for any other', null, false],
    ])(
      'counts for one that shares a post %s',
      async (_who, sensitivePost, sensitive) => {
        prisma.story.findFirst.mockResolvedValue(
          story({ stickers: [{ kind: 'POST', settings: { postId: 'p' } }] }),
        );
        prisma.post.findFirst.mockResolvedValue(sensitivePost);

        expect(await estimate(1)).toEqual({
          peopleRange: { from: 2900, to: 3500 },
          people: 2900,
          maxShows: 1000,
          notPromotable: null,
          endsAt: inHours(20),
        });
        expect(cache.get).toHaveBeenCalledExactlyOnceWith(
          `promotions:audience-by-country-and-language:of-age-by-profile${
            sensitive ? ':sensitive' : ''
          }`,
        );
        // Only a post whose card the story still shows.
        expect(prisma.post.findFirst).toHaveBeenCalledWith({
          where: expect.objectContaining({
            id: { in: ['p'] },
            contentRating: 'MATURE',
            visibility: 'PUBLIC',
            moderationStatus: { in: ['VISIBLE', 'FLAGGED'] },
          }),
          select: { id: true },
        });
      },
    );

    it.each([
      ['somebody else’s', null, 1, 'STORY_NOT_FOUND'],
      ['ended', { expiresAt: NOW }, 1, 'STORY_NOT_FOUND'],
      [
        'for close friends',
        { isCloseFriendsOnly: true },
        1,
        'PROMOTION_CONTENT_NOT_PUBLIC',
      ],
      ['held', { moderationStatus: 'FLAGGED' }, 1, 'CONTENT_UNDER_REVIEW'],
      [
        'about to end',
        { expiresAt: new Date(NOW.getTime() + HOUR - 1) },
        1,
        'PROMOTION_STORY_ENDING_SOON',
      ],
      ['with 20 hours left, for 2 days', {}, 2, 'PROMOTION_LONGER_THAN_STORY'],
    ])(
      'says why one %s cannot be promoted, as when buying',
      async (_what, over, days, notPromotable) => {
        prisma.story.findFirst.mockResolvedValue(over && story(over));
        expect(await estimate(days)).toMatchObject({
          notPromotable,
          endsAt: null,
        });
      },
    );
  });
});
