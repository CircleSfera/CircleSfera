import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReviewPromotionUseCase } from './review-promotion.use-case.js';

describe('ReviewPromotionUseCase', () => {
  const prisma = {
    promotion: { findUnique: vi.fn(), update: vi.fn() },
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
  let useCase: ReviewPromotionUseCase;

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.promotion.findUnique.mockResolvedValue({
      id: 'promo-1',
      userId: 'owner',
      status: 'PENDING',
      chargedAt: new Date(),
      targetType: 'POST',
      targetId: 'post-1',
    });
    prisma.promotion.update.mockImplementation(({ data }) => ({
      id: 'promo-1',
      ...data,
    }));
    prisma.profile.findFirst.mockResolvedValue({ id: 'profile-owner' });
    prisma.adminIdentity.findUnique.mockResolvedValue(null);
    useCase = new ReviewPromotionUseCase(
      prisma as never,
      notifications as never,
      log as never,
      refund as never,
    );
  });

  it('keeps the reason of a rejection and tells it about the promotion', async () => {
    await useCase.execute(
      'admin-1',
      'promo-1',
      'REJECTED' as never,
      'Misleading',
    );

    expect(refund.execute).toHaveBeenCalledWith('promo-1', 'admin-reject');
    expect(prisma.promotion.update).toHaveBeenCalledWith({
      where: { id: 'promo-1' },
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

  it('clears any reason when it is approved', async () => {
    await useCase.execute('admin-1', 'promo-1', 'ACTIVE' as never);

    expect(refund.execute).not.toHaveBeenCalled();
    expect(prisma.promotion.update).toHaveBeenCalledWith({
      where: { id: 'promo-1' },
      data: {
        status: 'ACTIVE',
        rejectionReason: null,
        reviewedAt: expect.any(Date),
      },
    });
    expect(notifications.create.mock.calls[0][0]).toMatchObject({
      notice: { key: 'promotion_approved' },
      targetType: 'promotion_approved',
      targetId: 'promo-1',
    });
  });

  it.each([
    ['ACTIVE', undefined, 'PROMOTION_APPROVED', 'Status changed to ACTIVE'],
    [
      'REJECTED',
      'Spam',
      'PROMOTION_REJECTED',
      'Status changed to REJECTED: Spam',
    ],
  ])(
    'leaves in the audit log what was decided: %s',
    async (status, note, action, details) => {
      await useCase.execute('admin-1', 'promo-1', status as never, note);
      expect(log.execute).toHaveBeenCalledExactlyOnceWith(
        'admin-1',
        action,
        'promotion',
        'promo-1',
        details,
      );
    },
  );

  it('tells no refund when none was made', async () => {
    refund.execute.mockResolvedValueOnce({
      refunded: false,
      reason: 'no_remaining_budget',
    });
    await useCase.execute('admin-1', 'promo-1', 'REJECTED' as never, 'Spam');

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
    await useCase.execute('admin-1', 'promo-1', 'REJECTED' as never, 'Spam');

    expect(prisma.promotion.update).toHaveBeenCalledWith(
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
    await useCase.execute('admin-1', 'promo-1', 'REJECTED' as never, 'Spam');

    expect(notifications.create.mock.calls[0][0].notice).toEqual({
      key: 'promotion_rejected',
      note: 'Spam',
      refunded: false,
    });
  });
});
