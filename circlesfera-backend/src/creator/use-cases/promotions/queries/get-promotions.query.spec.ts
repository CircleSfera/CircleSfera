import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GetPromotionsQuery } from './get-promotions.query.js';

describe('GetPromotionsQuery', () => {
  const prisma = {
    promotion: {
      updateMany: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      count: vi.fn(),
    },
    post: { findUnique: vi.fn() },
    story: { findUnique: vi.fn() },
  };
  const query = new GetPromotionsQuery(prisma as never);
  const promo = (status: string, disputedAt: Date | null = null) => ({
    id: 'promo-1',
    status,
    targetType: 'POST',
    targetId: 'post-1',
    disputedAt,
  });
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
    caption: 'Hello',
    type: 'POST',
    media: [{ url: 'https://cdn.example/1.jpg', type: 'image' }],
    ...over,
  });
  const listed = async (
    status: string,
    found: unknown,
    disputedAt: Date | null = null,
  ) => {
    prisma.promotion.findMany.mockResolvedValue([promo(status, disputedAt)]);
    prisma.promotion.count.mockResolvedValue(1);
    prisma.post.findUnique.mockResolvedValue(found);
    return (await query.execute('buyer')).data[0];
  };

  beforeEach(() => vi.clearAllMocks());

  it('has nothing to say of one that is shown, and gives only what the list needs of its post', async () => {
    expect(await listed('ACTIVE', post())).toEqual({
      ...promo('ACTIVE'),
      moneyBack: null,
      notShown: null,
      target: {
        caption: 'Hello',
        thumbnail: 'https://cdn.example/1.jpg',
        isVideo: false,
        type: 'POST',
      },
    });
  });

  it('gives the cover of a video, or says that what it gives is the video itself', async () => {
    const video = (thumbnailUrl: string | null) =>
      post({
        media: [
          { url: 'https://cdn.example/1.mp4', type: 'video', thumbnailUrl },
        ],
      });
    const cover = 'https://cdn.example/cover.jpg';
    expect((await listed('ACTIVE', video(cover))).target).toMatchObject({
      thumbnail: cover,
      isVideo: false,
    });
    expect((await listed('ACTIVE', video(null))).target).toMatchObject({
      thumbnail: 'https://cdn.example/1.mp4',
      isVideo: true,
    });
    expect((await listed('ACTIVE', post({ media: [] }))).target).toMatchObject({
      thumbnail: null,
      isVideo: false,
    });
  });

  it('says that its Profile is suspended while it runs, until the suspension ends', async () => {
    const until = (ms: number) =>
      post({
        profile: {
          privacyLevel: 'PUBLIC',
          suspendedUntil: new Date(Date.now() + ms),
        },
      });
    expect((await listed('ACTIVE', until(60_000))).notShown).toBe(
      'PROFILE_SUSPENDED',
    );
    expect((await listed('ACTIVE', until(-60_000))).notShown).toBeNull();
    // Its buyer stopped it: that is all there is to say.
    expect((await listed('PAUSED', until(60_000))).notShown).toBeNull();
    expect(prisma.post.findUnique).toHaveBeenLastCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          profile: {
            select: expect.objectContaining({ suspendedUntil: true }),
          },
        }),
      }),
    );
  });

  describe('of a story', () => {
    const HOUR = 3_600_000;
    const story = (over: Record<string, unknown> = {}) => ({
      id: 'story-1',
      moderationStatus: 'VISIBLE',
      moderationPassedAt: new Date(),
      deletedAt: null,
      expiresAt: new Date(Date.now() + HOUR),
      scheduledStatus: 'PUBLISHED',
      isCloseFriendsOnly: false,
      profile: { privacyLevel: 'PUBLIC', isAccountBanned: false },
      url: 'https://cdn.example/1.mp4',
      mediaType: 'video',
      thumbnailUrl: 'https://cdn.example/1.jpg',
      ...over,
    });
    const listedStory = async (status: string, found: unknown) => {
      prisma.promotion.findMany.mockResolvedValue([
        { ...promo(status), targetType: 'STORY', targetId: 'story-1' },
      ]);
      prisma.promotion.count.mockResolvedValue(1);
      prisma.story.findUnique.mockResolvedValue(found);
      return (await query.execute('buyer')).data[0];
    };

    it('gives its cover, or its picture or video without one, and when it ends', async () => {
      const expiresAt = new Date(Date.now() + HOUR);
      expect(await listedStory('ACTIVE', story({ expiresAt }))).toMatchObject({
        notShown: null,
        target: {
          expiresAt,
          caption: null,
          thumbnail: 'https://cdn.example/1.jpg',
          isVideo: false,
          type: 'STORY',
        },
      });
      const picture = story({
        url: 'https://cdn.example/2.jpg',
        mediaType: 'image',
        thumbnailUrl: null,
      });
      expect((await listedStory('ACTIVE', picture)).target).toMatchObject({
        thumbnail: 'https://cdn.example/2.jpg',
        isVideo: false,
      });
      const video = story({ thumbnailUrl: null });
      expect((await listedStory('ACTIVE', video)).target).toMatchObject({
        thumbnail: 'https://cdn.example/1.mp4',
        isVideo: true,
      });
    });

    it.each([
      ['it is erased', null, 'STORY_NOT_FOUND'],
      [
        'its time is over',
        story({ expiresAt: new Date(Date.now() - 1) }),
        'STORY_NOT_FOUND',
      ],
      [
        'its Profile went private',
        story({ profile: { privacyLevel: 'PRIVATE' } }),
        'PROMOTION_CONTENT_NOT_PUBLIC',
      ],
      [
        'staff look at it',
        story({ moderationStatus: 'FLAGGED' }),
        'CONTENT_UNDER_REVIEW',
      ],
      [
        'its Profile is suspended',
        story({
          profile: {
            privacyLevel: 'PUBLIC',
            suspendedUntil: new Date(Date.now() + HOUR),
          },
        }),
        'PROFILE_SUSPENDED',
      ],
    ])(
      'says why it is shown to nobody while it runs: %s',
      async (_why, found, reason) => {
        expect((await listedStory('ACTIVE', found)).notShown).toBe(reason);
        expect((await listedStory('COMPLETED', found)).notShown).toBeNull();
      },
    );
  });

  it.each([
    ['nothing_owed', null],
    ['refund_failed', new Date('2026-05-01T00:00:00Z')],
  ])(
    'gives the day of a refund only when there was one: %s',
    async (refundSkippedReason, refundedAt) => {
      prisma.promotion.findMany.mockResolvedValue([
        {
          ...promo('CANCELLED'),
          refundSkippedReason,
          refundedAt: new Date('2026-05-01T00:00:00Z'),
          disputedAt: new Date('2026-05-01T00:00:00Z'),
        },
      ]);
      prisma.promotion.count.mockResolvedValue(1);
      prisma.post.findUnique.mockResolvedValue(null);
      expect((await query.execute('buyer')).data[0]).toMatchObject({
        refundedAt,
        // Nothing waits for its end either once nothing was owed.
        disputedAt: refundedAt,
      });
    },
  );

  it('lists the rejected ones with why, for them to be appealed', async () => {
    prisma.promotion.findMany.mockResolvedValue([
      {
        ...promo('REJECTED'),
        rejectionRule: 'MISLEADING',
        rejectionReason: 'No such discount',
      },
    ]);
    prisma.promotion.count.mockResolvedValue(1);
    prisma.post.findUnique.mockResolvedValue(post());
    expect((await query.execute('buyer')).data[0]).toMatchObject({
      status: 'REJECTED',
      rejectionRule: 'MISLEADING',
      rejectionReason: 'No such discount',
      notShown: null,
    });
    const { status } = prisma.promotion.findMany.mock.calls[0][0].where;
    expect(status.in).toContain('REJECTED');
  });

  it.each([
    [{ refundedAt: new Date() }, 'DONE'],
    [{ refundedAt: new Date(), refundSkippedReason: 'nothing_owed' }, null],
    [{}, 'UNDER_WAY'],
    // Left to staff, disputed, spent or never paid: nothing is promised.
    [{ refundSkippedAt: new Date() }, null],
    [{ disputedAt: new Date() }, null],
    [{ budgetCents: 0 }, null],
    [{ chargedAt: null }, null],
    [{ status: 'ACTIVE' }, null],
  ])(
    'says what happens with the money of a rejected one: %o is %s',
    async (over, refund) => {
      prisma.promotion.findMany.mockResolvedValue([
        {
          ...promo('REJECTED'),
          chargedAt: new Date(),
          budgetCents: 500,
          refundedAt: null,
          refundSkippedAt: null,
          refundSkippedReason: null,
          disputedAt: null,
          ...over,
        },
      ]);
      prisma.promotion.count.mockResolvedValue(1);
      prisma.post.findUnique.mockResolvedValue(post());
      expect((await query.execute('buyer')).data[0].moneyBack).toBe(refund);
    },
  );

  it('says how one of their own stands, and nothing of another', async () => {
    prisma.promotion.findFirst.mockResolvedValueOnce({ status: 'REJECTED' });
    await expect(query.state('buyer', 'promo-1')).resolves.toEqual({
      status: 'REJECTED',
    });
    expect(prisma.promotion.findFirst).toHaveBeenCalledWith({
      where: { id: 'promo-1', userId: 'buyer' },
      select: { status: true },
    });
    prisma.promotion.findFirst.mockResolvedValueOnce(null);
    await expect(query.state('other', 'promo-1')).rejects.toThrow(
      'Promotion not found',
    );
  });

  it('keeps to staff how its refund is followed', async () => {
    prisma.promotion.findMany.mockResolvedValue([
      { ...promo('CANCELLED'), refundSkippedReason: 'x', refundWaivedCents: 5 },
    ]);
    prisma.promotion.count.mockResolvedValue(1);
    prisma.post.findUnique.mockResolvedValue(null);
    expect((await query.execute('buyer')).data).toEqual([
      {
        ...promo('CANCELLED'),
        moneyBack: null,
        notShown: null,
        target: null,
      },
    ]);
  });

  it.each([
    [
      'its Profile went private',
      post({ profile: { privacyLevel: 'PRIVATE' } }),
      'PROMOTION_CONTENT_NOT_PUBLIC',
    ],
    [
      'its new caption is being checked',
      post({ moderationPassedAt: null }),
      'CONTENT_UNDER_REVIEW',
    ],
    ['its post is gone', null, 'POST_NOT_FOUND'],
  ])(
    'says why one that runs is shown to nobody: %s',
    async (_why, found, reason) => {
      expect((await listed('ACTIVE', found)).notShown).toBe(reason);
    },
  );

  it('says the bank disputes its payment, whatever its post is and also paused, but not once it is over', async () => {
    const at = new Date();
    for (const found of [post(), null]) {
      expect((await listed('ACTIVE', found, at)).notShown).toBe(
        'PAYMENT_DISPUTED',
      );
    }
    expect((await listed('PAUSED', post(), at)).notShown).toBe(
      'PAYMENT_DISPUTED',
    );
    expect((await listed('CANCELLED', post(), at)).notShown).toBeNull();
  });

  it('says nothing of one that is not running', async () => {
    expect((await listed('PAUSED', null)).notShown).toBeNull();
    expect((await listed('COMPLETED', null)).notShown).toBeNull();
  });
});
