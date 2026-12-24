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
      notShownSince: null,
      notShownToldAt: null,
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
      where.status.in.includes(row.status) ? [{ ...row }] : [],
    );
    prisma.promotion.update.mockImplementation(async ({ data }) => {
      Object.assign(row, data);
    });
    prisma.promotion.updateMany.mockImplementation(async ({ where, data }) => {
      const same =
        (where.status === undefined || where.status === row.status) &&
        where.notShownToldAt === row.notShownToldAt;
      if (same) Object.assign(row, data);
      return { count: same ? 1 : 0 };
    });
    prisma.post.findMany.mockImplementation(async () => (post ? [post] : []));
    prisma.post.findFirst.mockResolvedValue({ profileId: 'profile-shop' });
    prisma.profile.findFirst.mockResolvedValue({ id: 'profile-first' });
    notifications.create.mockResolvedValue({ id: 'notice-1' });
  });

  it('looks only at the paid ones that could still be shown', async () => {
    await useCase.execute(NOW);
    expect(prisma.promotion.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: { in: ['ACTIVE', 'PAUSED'] },
          chargedAt: { not: null },
          endDate: { gt: NOW },
          budgetCents: { gt: 0 },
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
    expect(row).toMatchObject({ notShownSince: null, notShownToldAt: null });
    post!.deletedAt = NOW;
    await useCase.execute(later(20 * MINUTE));
    expect(reasons()).toEqual([
      'PROMOTION_CONTENT_NOT_PUBLIC',
      'POST_NOT_FOUND',
    ]);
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

    row.notShownToldAt = null;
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

  it('says nothing of a post when what was promoted was not one', async () => {
    row.targetType = 'STORY';
    post = null;
    await useCase.execute(NOW);
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('has nobody to tell once the account is erased, or with no Profile left', async () => {
    post = null;
    row.userId = null;
    await useCase.execute(NOW);
    row.userId = 'buyer';
    row.notShownToldAt = null;
    prisma.post.findFirst.mockResolvedValue(null);
    prisma.profile.findFirst.mockResolvedValue(null);
    await useCase.execute(NOW);
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('tries again on the next run when the notice could not be written', async () => {
    post = null;
    notifications.create.mockResolvedValueOnce(undefined);
    await useCase.execute(NOW);
    expect(row.notShownToldAt).toBeNull();
    await useCase.execute(later(10 * MINUTE));
    expect(notifications.create).toHaveBeenCalledTimes(2);
    expect(row.notShownToldAt).toEqual(later(10 * MINUTE));
  });

  it('goes on with the others when one fails, and waits when nothing can be read', async () => {
    const other = { ...row, id: 'promo-2' };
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
