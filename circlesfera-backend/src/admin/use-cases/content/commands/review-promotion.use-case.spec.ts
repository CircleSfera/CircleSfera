import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReviewPromotionUseCase } from './review-promotion.use-case.js';

describe('ReviewPromotionUseCase', () => {
  // What a decision writes, all of it or none.
  const tx = {
    promotion: { updateMany: vi.fn(), findUniqueOrThrow: vi.fn() },
  };
  const prisma = {
    promotion: { findUnique: vi.fn(), updateMany: tx.promotion.updateMany },
    $transaction: vi.fn((run: (db: typeof tx) => unknown) => run(tx)),
    profile: { findFirst: vi.fn() },
    adminIdentity: { findUnique: vi.fn() },
  };
  const notifications = { create: vi.fn() };
  const log = { execute: vi.fn() };
  const refund = {
    execute: vi
      .fn()
      .mockResolvedValue({ refunded: true, amount: 1, currency: 'EUR' }),
  };
  const stripe = { expireCheckoutSession: vi.fn() };
  let useCase: ReviewPromotionUseCase;

  beforeEach(() => {
    vi.clearAllMocks();
    stripe.expireCheckoutSession.mockResolvedValue({});
    prisma.promotion.findUnique.mockResolvedValue({
      id: 'promo-1',
      userId: 'owner',
      status: 'ACTIVE',
      chargedAt: new Date(),
      stripePaymentIntentId: 'cs_1',
      targetType: 'POST',
      targetId: 'post-1',
    });
    tx.promotion.updateMany.mockImplementation(({ data }) => {
      tx.promotion.findUniqueOrThrow.mockResolvedValue({
        id: 'promo-1',
        ...data,
      });
      return { count: 1 };
    });
    prisma.profile.findFirst.mockResolvedValue({ id: 'profile-owner' });
    prisma.adminIdentity.findUnique.mockResolvedValue(null);
    useCase = new ReviewPromotionUseCase(
      prisma as never,
      notifications as never,
      log as never,
      refund as never,
      stripe as never,
    );
  });

  it('keeps the reason of a rejection and tells it about the promotion', async () => {
    await useCase.execute('admin-1', 'promo-1', 'Misleading');

    expect(refund.execute).toHaveBeenCalledWith('promo-1', 'admin-reject');
    expect(prisma.promotion.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'promo-1',
        status: { in: ['PENDING', 'ACTIVE', 'PAUSED'] },
      },
      data: {
        status: 'REJECTED',
        rejectionReason: 'Misleading',
        reviewedAt: expect.any(Date),
      },
    });
    const notice = notifications.create.mock.calls[0][0];
    expect(notice).toMatchObject({
      recipientId: 'profile-owner',
      notice: { key: 'promotion_rejected', note: 'Misleading', refunded: true },
      targetType: 'promotion_rejected',
      targetId: 'promo-1',
    });
    // Not about a post: it is not appealed as a post removed.
    expect(notice.postId).toBeUndefined();
  });

  it.each(['COMPLETED', 'CANCELLED', 'REJECTED', 'FAILED'])(
    'leaves alone one that is over: %s',
    async (status) => {
      prisma.promotion.findUnique.mockResolvedValue({ id: 'promo-1', status });

      await expect(
        useCase.execute('admin-1', 'promo-1', 'Spam'),
      ).rejects.toThrow('is over');
      expect(refund.execute).not.toHaveBeenCalled();
      expect(prisma.promotion.updateMany).not.toHaveBeenCalled();
    },
  );

  it('decides nothing on one that ended since it was read', async () => {
    tx.promotion.updateMany.mockReturnValue({ count: 0 });

    await expect(useCase.execute('admin-1', 'promo-1', 'Spam')).rejects.toThrow(
      'is over',
    );
    expect(log.execute).not.toHaveBeenCalled();
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'closes the payment page of one not paid yet, and refunds nothing (closed: %s)',
    async (closed) => {
      prisma.promotion.findUnique.mockResolvedValue({
        id: 'promo-1',
        userId: 'owner',
        status: 'PENDING',
        chargedAt: null,
        stripePaymentIntentId: 'cs_1',
      });
      if (!closed) {
        stripe.expireCheckoutSession.mockRejectedValue(new Error('paid'));
      }
      await useCase.execute('admin-1', 'promo-1', 'Spam');

      expect(refund.execute).not.toHaveBeenCalled();
      expect(stripe.expireCheckoutSession).toHaveBeenCalledWith('cs_1');
      expect(notifications.create.mock.calls[0][0].notice).toEqual({
        key: 'promotion_rejected',
        note: 'Spam',
        refunded: false,
      });
    },
  );

  it('closes no payment page of one already paid', async () => {
    await useCase.execute('admin-1', 'promo-1', 'Spam');
    expect(stripe.expireCheckoutSession).not.toHaveBeenCalled();
  });

  it('leaves in the audit log what was decided', async () => {
    await useCase.execute('admin-1', 'promo-1', 'Spam');
    expect(log.execute).toHaveBeenCalledExactlyOnceWith(
      'admin-1',
      'PROMOTION_REJECTED',
      'promotion',
      'promo-1',
      'Status changed to REJECTED: Spam',
      undefined,
      tx,
    );
  });

  it('is not decided nor told when its record cannot be kept', async () => {
    log.execute.mockRejectedValueOnce(new Error('no database'));
    await expect(useCase.execute('admin-1', 'promo-1', 'Spam')).rejects.toThrow(
      'no database',
    );
    // The record fails inside the transaction, so the decision goes with it.
    expect(prisma.$transaction).toHaveBeenCalledOnce();
    await expect(prisma.$transaction.mock.results[0].value).rejects.toThrow();
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('tells the refund a first try made, when the decision is tried again', async () => {
    refund.execute.mockResolvedValueOnce({
      refunded: false,
      reason: 'already_refunded',
    });
    await useCase.execute('admin-1', 'promo-1', 'Spam');

    expect(notifications.create.mock.calls[0][0].notice).toEqual({
      key: 'promotion_rejected',
      note: 'Spam',
      refunded: true,
    });
  });

  it('tells no refund when none was made', async () => {
    refund.execute.mockResolvedValueOnce({
      refunded: false,
      reason: 'no_remaining_budget',
    });
    await useCase.execute('admin-1', 'promo-1', 'Spam');

    expect(notifications.create.mock.calls[0][0].notice).toEqual({
      key: 'promotion_rejected',
      note: 'Spam',
      refunded: false,
    });
  });

  it('tells the refund is under way when another try holds it, never that it was made nor that nothing comes back', async () => {
    // The owner's cancel or the end-date job is refunding it at this
    // moment; that try may still find nothing to refund.
    refund.execute.mockResolvedValueOnce({
      refunded: false,
      reason: 'in_progress',
    });
    await useCase.execute('admin-1', 'promo-1', 'Spam');

    expect(prisma.promotion.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'REJECTED' }),
      }),
    );
    expect(notifications.create.mock.calls[0][0].notice).toEqual({
      key: 'promotion_rejected',
      note: 'Spam',
      refunded: false,
      refundUnderWay: true,
    });
  });

  it('tells no refund when its payment holds one made outside and it is left to staff', async () => {
    refund.execute.mockResolvedValueOnce({
      refunded: false,
      reason: 'refunded_outside',
    });
    await useCase.execute('admin-1', 'promo-1', 'Spam');

    expect(notifications.create.mock.calls[0][0].notice).toEqual({
      key: 'promotion_rejected',
      note: 'Spam',
      refunded: false,
    });
  });
});
