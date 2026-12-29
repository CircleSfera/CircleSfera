import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  REVIEW_WORTH_TELLING_MS,
  TellPromotionsNotShownUseCase,
} from './tell-promotions-not-shown.use-case.js';

const NOW = new Date('2026-06-15T12:00:00Z');
const later = (ms: number) => new Date(NOW.getTime() + ms);
const MINUTE = 60_000;

describe('TellPromotionsNotShownUseCase', () => {
  // The promotion and the post the database holds.
  let row: Record<string, unknown>;
  let post: Record<string, unknown> | null;
  const prisma = {
    promotion: { findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    post: { findMany: vi.fn(), findFirst: vi.fn() },
    story: { findMany: vi.fn(), findFirst: vi.fn() },
    profile: { findFirst: vi.fn() },
  };
  const notifications = { create: vi.fn() };
  const useCase = new TellPromotionsNotShownUseCase(
    prisma as never,
    notifications as never,
  );
  const reasons = () =>
    notifications.create.mock.calls.map(([{ notice }]) => notice.reason);

  beforeEach(() => {
    vi.resetAllMocks();
    row = {
      id: 'promo-1',
      userId: 'buyer',
      status: 'ACTIVE',
      targetType: 'POST',
      targetId: 'post-1',
      disputedAt: null,
      refundClaimedAt: null,
      refundedAt: null,
      notShownReason: null,
      notShownSince: null,
      notShownTold: null,
    };
    post = {
      id: 'post-1',
      moderationStatus: 'VISIBLE',
      moderationPassedAt: NOW,
      deletedAt: null,
      archivedAt: null,
      scheduledStatus: 'PUBLISHED',
      visibility: 'PUBLIC',
      contentRating: 'GENERAL',
      profile: { privacyLevel: 'PUBLIC', isAccountBanned: false },
    };
    prisma.promotion.findMany.mockImplementation(async ({ where }) =>
      where.OR[0].status.in.includes(row.status) ||
      (where.OR[1].status.in.includes(row.status) &&
        row.notShownReason === where.OR[1].notShownReason &&
        row.notShownTold === null &&
        row.disputedAt === null)
        ? [{ ...row }]
        : [],
    );
    prisma.promotion.update.mockImplementation(async ({ data }) => {
      Object.assign(row, data);
    });
    prisma.promotion.updateMany.mockImplementation(async ({ where, data }) => {
      const { OR, ...fields } = where;
      const claimed = row.refundClaimedAt as Date | null;
      const same =
        Object.entries(fields).every(
          ([field, value]) => row[field] === value,
        ) &&
        (!OR || !claimed || claimed < OR[1].refundClaimedAt.lt);
      if (same) Object.assign(row, data);
      return { count: same ? 1 : 0 };
    });
    prisma.post.findMany.mockImplementation(async () => (post ? [post] : []));
    prisma.post.findFirst.mockResolvedValue({ profileId: 'profile-shop' });
    prisma.story.findMany.mockResolvedValue([]);
    prisma.story.findFirst.mockResolvedValue(null);
    prisma.profile.findFirst.mockResolvedValue({ id: 'profile-first' });
    notifications.create.mockResolvedValue({ id: 'notice-1' });
  });

  it('looks only at the paid ones that could still be shown', async () => {
    await useCase.execute(NOW);
    expect(prisma.promotion.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [
            {
              status: { in: ['ACTIVE', 'PAUSED'] },
              chargedAt: { not: null },
              endDate: { gt: NOW },
              budgetCents: { gt: 0 },
            },
            {
              status: { in: ['CANCELLED', 'REJECTED'] },
              notShownReason: 'PAID_ONCE_ENDED',
              notShownTold: null,
              disputedAt: null,
            },
          ],
        },
      }),
    );
    expect(notifications.create).not.toHaveBeenCalled();
    expect(prisma.promotion.update).not.toHaveBeenCalled();
  });

  it('tells the Profile of the post once, not on every run', async () => {
    post!.visibility = 'PRIVATE';
    await useCase.execute(NOW);
    await useCase.execute(later(10 * MINUTE));

    expect(notifications.create).toHaveBeenCalledExactlyOnceWith({
      recipientId: 'profile-shop',
      type: 'PAYMENT',
      notice: {
        key: 'promotion_not_shown',
        reason: 'PROMOTION_CONTENT_NOT_PUBLIC',
      },
      targetType: 'promotion_not_shown',
      targetId: 'promo-1',
    });
  });

  it('tells it again when it is shown and stops once more', async () => {
    post!.visibility = 'PRIVATE';
    await useCase.execute(NOW);
    post!.visibility = 'PUBLIC';
    await useCase.execute(later(10 * MINUTE));
    expect(row).toMatchObject({
      notShownReason: null,
      notShownSince: null,
      notShownTold: null,
    });
    post!.deletedAt = NOW;
    await useCase.execute(later(20 * MINUTE));
    expect(reasons()).toEqual([
      'PROMOTION_CONTENT_NOT_PUBLIC',
      'POST_NOT_FOUND',
    ]);
  });

  it('tells it again when the reason changes, as what can be done does', async () => {
    post!.moderationPassedAt = null;
    await useCase.execute(NOW);
    await useCase.execute(later(REVIEW_WORTH_TELLING_MS));
    post!.moderationStatus = 'REMOVED';
    await useCase.execute(later(40 * MINUTE));
    row.disputedAt = NOW;
    await useCase.execute(later(50 * MINUTE));
    await useCase.execute(later(60 * MINUTE));
    expect(reasons()).toEqual([
      'CONTENT_UNDER_REVIEW',
      'POST_NOT_FOUND',
      'PAYMENT_DISPUTED',
    ]);
  });

  it('tells once that the Profile is suspended, and nothing once the suspension ends', async () => {
    post!.profile = {
      privacyLevel: 'PUBLIC',
      isAccountBanned: false,
      suspendedUntil: later(30 * MINUTE),
    };
    await useCase.execute(NOW);
    await useCase.execute(later(10 * MINUTE));
    expect(reasons()).toEqual(['PROFILE_SUSPENDED']);
    await useCase.execute(later(30 * MINUTE));
    expect(reasons()).toEqual(['PROFILE_SUSPENDED']);
    expect(row).toMatchObject({ notShownReason: null, notShownTold: null });
  });

  it('does not repeat a reason after a short review between', async () => {
    post!.visibility = 'PRIVATE';
    await useCase.execute(NOW);
    post!.visibility = 'PUBLIC';
    post!.moderationPassedAt = null;
    await useCase.execute(later(10 * MINUTE));
    post!.visibility = 'PRIVATE';
    await useCase.execute(later(20 * MINUTE));
    expect(reasons()).toEqual(['PROMOTION_CONTENT_NOT_PUBLIC']);
  });

  it('counts the time of a review from when it began, not from another stop', async () => {
    row.status = 'PAUSED';
    post!.visibility = 'PRIVATE';
    await useCase.execute(NOW);
    row.status = 'ACTIVE';
    post!.visibility = 'PUBLIC';
    post!.moderationPassedAt = null;
    await useCase.execute(later(60 * MINUTE));
    expect(notifications.create).not.toHaveBeenCalled();
    await useCase.execute(later(60 * MINUTE + REVIEW_WORTH_TELLING_MS));
    expect(reasons()).toEqual(['CONTENT_UNDER_REVIEW']);
  });

  it.each(['REJECTED', 'CANCELLED'])(
    'tells once whoever paid when it was already %s that the money goes back',
    async (status) => {
      row.status = status;
      row.notShownReason = 'PAID_ONCE_ENDED';
      // Its refund may be made before it is told.
      row.refundedAt = NOW;
      await useCase.execute(NOW);
      await useCase.execute(later(10 * MINUTE));
      expect(reasons()).toEqual(['PAID_ONCE_ENDED']);
    },
  );

  it.each(['refundClaimedAt', 'refundedAt'])(
    'says nothing while its buyer is cancelling it: %s',
    async (field) => {
      post = null;
      row[field] = NOW;
      await useCase.execute(NOW);
      expect(notifications.create).not.toHaveBeenCalled();
    },
  );

  it('goes on telling one whose cancelling stopped half-way', async () => {
    post = null;
    row.refundClaimedAt = NOW;
    await useCase.execute(later(10 * MINUTE));
    expect(notifications.create).not.toHaveBeenCalled();
    await useCase.execute(later(20 * MINUTE));
    expect(reasons()).toEqual(['POST_NOT_FOUND']);
  });

  it('tells the first Profile of the buyer once the post is erased', async () => {
    post = null;
    prisma.post.findFirst.mockResolvedValue(null);
    await useCase.execute(NOW);
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({ recipientId: 'profile-first' }),
    );
    expect(reasons()).toEqual(['POST_NOT_FOUND']);
  });

  it('says nothing of a review that ends soon, and tells one that does not', async () => {
    post!.moderationPassedAt = null;
    await useCase.execute(NOW);
    await useCase.execute(later(REVIEW_WORTH_TELLING_MS - 1));
    expect(notifications.create).not.toHaveBeenCalled();
    await useCase.execute(later(REVIEW_WORTH_TELLING_MS));
    expect(reasons()).toEqual(['CONTENT_UNDER_REVIEW']);
  });

  it('tells that the bank disputes the payment, also of one that is paused', async () => {
    row.disputedAt = NOW;
    row.status = 'PAUSED';
    await useCase.execute(NOW);
    expect(reasons()).toEqual(['PAYMENT_DISPUTED']);
  });

  it('does not tell what its buyer stopped until they set it going again', async () => {
    post = null;
    row.status = 'PAUSED';
    await useCase.execute(NOW);
    expect(notifications.create).not.toHaveBeenCalled();
    row.status = 'ACTIVE';
    await useCase.execute(later(10 * MINUTE));
    expect(reasons()).toEqual(['POST_NOT_FOUND']);

    row.notShownTold = null;
    row.status = 'CANCELLED';
    await useCase.execute(later(20 * MINUTE));
    expect(notifications.create).toHaveBeenCalledOnce();
  });

  it('says nothing of one its buyer cancelled since it was read', async () => {
    post = null;
    prisma.promotion.update.mockImplementationOnce(async () => {
      row.status = 'CANCELLED';
    });
    await useCase.execute(NOW);
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('says nothing of a post or story when what was promoted was neither', async () => {
    row.targetType = 'PROFILE';
    post = null;
    await useCase.execute(NOW);
    expect(notifications.create).not.toHaveBeenCalled();
  });

  describe('of a story', () => {
    // It lasts an hour more.
    let story: Record<string, unknown> | null;

    beforeEach(() => {
      row.targetType = 'STORY';
      row.targetId = 'story-1';
      story = {
        id: 'story-1',
        moderationStatus: 'VISIBLE',
        moderationPassedAt: NOW,
        deletedAt: null,
        expiresAt: later(60 * MINUTE),
        scheduledStatus: 'PUBLISHED',
        isCloseFriendsOnly: false,
        profile: { privacyLevel: 'PUBLIC', isAccountBanned: false },
      };
      prisma.post.findFirst.mockResolvedValue(null);
      prisma.story.findMany.mockImplementation(async ({ where }) =>
        story && where.id.in.includes('story-1') ? [story] : [],
      );
      prisma.story.findFirst.mockResolvedValue({ profileId: 'profile-shop' });
    });

    it('says nothing while it is shown, and looks for no post of its id', async () => {
      await useCase.execute(NOW);
      expect(notifications.create).not.toHaveBeenCalled();
      expect(prisma.post.findMany.mock.calls[0][0].where.id.in).toEqual([]);
    });

    it.each([
      ['PROMOTION_CONTENT_NOT_PUBLIC', { isCloseFriendsOnly: true }],
      [
        'PROFILE_SUSPENDED',
        {
          profile: {
            privacyLevel: 'PUBLIC',
            isAccountBanned: false,
            suspendedUntil: later(24 * 60 * MINUTE),
          },
        },
      ],
      ['STORY_NOT_FOUND', { deletedAt: NOW }],
      ['STORY_NOT_FOUND', { moderationStatus: 'REMOVED' }],
    ])(
      'tells its Profile once what stopped it before its end: %s',
      async (reason, over) => {
        Object.assign(story as object, over);
        await useCase.execute(NOW);
        await useCase.execute(later(10 * MINUTE));
        // Nor is it news later, once the time of the story is over too.
        await useCase.execute(later(60 * MINUTE));
        expect(notifications.create).toHaveBeenCalledExactlyOnceWith({
          recipientId: 'profile-shop',
          type: 'PAYMENT',
          notice: { key: 'promotion_not_shown', reason, ofStory: true },
          targetType: 'promotion_not_shown',
          targetId: 'promo-1',
        });
      },
    );

    it('tells that it is gone once it is erased before its end', async () => {
      story = null;
      await useCase.execute(NOW);
      expect(reasons()).toEqual(['STORY_NOT_FOUND']);
    });

    it('does not tell that it simply ended, with its promotion or before it', async () => {
      await useCase.execute(later(60 * MINUTE));
      await useCase.execute(later(90 * MINUTE));
      expect(notifications.create).not.toHaveBeenCalled();
      expect(row.notShownReason).toBeNull();
    });

    it('still tells once it ended that the bank disputes the payment, or that one paid too late is refunded', async () => {
      row.disputedAt = NOW;
      await useCase.execute(later(60 * MINUTE));
      expect(reasons()).toEqual(['PAYMENT_DISPUTED']);

      Object.assign(row, {
        disputedAt: null,
        status: 'REJECTED',
        notShownReason: 'PAID_ONCE_ENDED',
        notShownTold: null,
      });
      await useCase.execute(later(70 * MINUTE));
      expect(reasons()).toEqual(['PAYMENT_DISPUTED', 'PAID_ONCE_ENDED']);
    });
  });

  it('has nobody to tell once the account is erased, or with no Profile left', async () => {
    post = null;
    row.userId = null;
    await useCase.execute(NOW);
    row.userId = 'buyer';
    row.notShownTold = null;
    prisma.post.findFirst.mockResolvedValue(null);
    prisma.profile.findFirst.mockResolvedValue(null);
    await useCase.execute(NOW);
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('tries again on the next run when the notice could not be written', async () => {
    post = null;
    notifications.create.mockResolvedValueOnce(undefined);
    await useCase.execute(NOW);
    expect(row.notShownTold).toBeNull();
    await useCase.execute(later(10 * MINUTE));
    expect(notifications.create).toHaveBeenCalledTimes(2);
    expect(row.notShownTold).toBe('POST_NOT_FOUND');
  });

  it.each([
    ['who to tell', () => prisma.post.findFirst],
    ['the notice', () => notifications.create],
  ])('tries again on the next run when %s fails', async (_what, failing) => {
    post = null;
    failing().mockRejectedValueOnce(new Error('no connection'));
    await useCase.execute(NOW);
    expect(row).toMatchObject({
      notShownReason: 'POST_NOT_FOUND',
      notShownTold: null,
    });
    await useCase.execute(later(10 * MINUTE));
    expect(row.notShownTold).toBe('POST_NOT_FOUND');
    expect(notifications.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ targetId: 'promo-1' }),
    );
  });

  it.each([
    ['stories', 'story', 'promo-post'],
    ['posts', 'post', 'promo-story'],
  ] as const)(
    'when the %s cannot be read, says nothing of theirs and goes on with the others',
    async (_what, unread, told) => {
      prisma.promotion.updateMany.mockResolvedValue({ count: 1 });
      prisma.promotion.findMany.mockResolvedValue([
        { ...row, id: 'promo-post' },
        {
          ...row,
          id: 'promo-story',
          targetType: 'STORY',
          targetId: 'story-1',
        },
      ]);
      // Neither is there, so both would be told as gone.
      post = null;
      prisma[unread].findMany.mockRejectedValue(new Error('no connection'));
      await useCase.execute(NOW);
      expect(notifications.create).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ targetId: told }),
      );
      expect(prisma.promotion.update).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ where: { id: told } }),
      );
    },
  );

  it('goes on with the others when one fails, and waits when nothing can be read', async () => {
    const other = { ...row, id: 'promo-2' };
    prisma.promotion.updateMany.mockResolvedValue({ count: 1 });
    prisma.promotion.findMany.mockResolvedValueOnce([{ ...row }, other]);
    post = null;
    prisma.promotion.update.mockRejectedValueOnce(new Error('no connection'));
    await useCase.execute(NOW);
    expect(notifications.create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ targetId: 'promo-2' }),
    );

    prisma.promotion.findMany.mockRejectedValueOnce(new Error('no connection'));
    await expect(useCase.execute(NOW)).resolves.toBeUndefined();
  });
});
