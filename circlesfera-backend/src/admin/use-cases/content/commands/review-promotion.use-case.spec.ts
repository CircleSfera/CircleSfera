import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReviewPromotionUseCase } from './review-promotion.use-case.js';

const WHY = {
  rule: 'MISLEADING',
  reason: 'There is no such discount',
} as const;
const OPEN = { in: ['PENDING', 'ACTIVE', 'PAUSED'] };

describe('ReviewPromotionUseCase', () => {
  // The promotion the database holds, and what was done, in order.
  let row: Record<string, unknown>;
  let done: string[];
  // What a decision writes, all of it or none.
  const tx = {
    promotion: { updateMany: vi.fn(), findUniqueOrThrow: vi.fn() },
  };
  const prisma = {
    promotion: { findUnique: vi.fn(), findMany: vi.fn() },
    adCampaignPayment: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    $transaction: vi.fn(),
    post: { findFirst: vi.fn() },
    story: { findFirst: vi.fn() },
    profile: { findFirst: vi.fn() },
  };
  const notifications = { create: vi.fn() };
  const log = { execute: vi.fn() };
  const refund = { execute: vi.fn() };
  const stripe = {
    expireCheckoutSession: vi.fn(),
    listOpenCheckoutSessions: vi.fn(),
  };
  let useCase: ReviewPromotionUseCase;
  const reject = () => useCase.execute('admin-1', 'promo-1', WHY);
  const told = () => notifications.create.mock.calls[0][0].notice;

  beforeEach(() => {
    vi.resetAllMocks();
    done = [];
    row = {
      id: 'promo-1',
      userId: 'owner',
      targetId: 'post-1',
      status: 'ACTIVE',
      chargedAt: new Date(),
      stripePaymentIntentId: 'cs_1',
    };
    prisma.promotion.findUnique.mockImplementation(async () => ({ ...row }));
    prisma.$transaction.mockImplementation(async (run) => {
      const result = await run(tx);
      done.push('decided');
      return result;
    });
    tx.promotion.updateMany.mockImplementation(async ({ where, data }) => {
      if (!where.status.in.includes(row.status)) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    });
    tx.promotion.findUniqueOrThrow.mockImplementation(async () => ({ ...row }));
    prisma.profile.findFirst.mockResolvedValue({ id: 'profile-owner' });
    refund.execute.mockImplementation(async () => {
      done.push('refunded');
      return { refunded: true, amount: 1, currency: 'EUR' };
    });
    stripe.expireCheckoutSession.mockResolvedValue({});
    useCase = new ReviewPromotionUseCase(
      prisma as never,
      notifications as never,
      log as never,
      refund as never,
      stripe as never,
    );
  });

  it('keeps the rule and the facts of a rejection and tells both about the promotion', async () => {
    await expect(reject()).resolves.toMatchObject({ status: 'REJECTED' });

    expect(tx.promotion.updateMany).toHaveBeenCalledWith({
      where: { id: 'promo-1', status: OPEN },
      data: {
        status: 'REJECTED',
        rejectionRule: 'MISLEADING',
        rejectionReason: 'There is no such discount',
        reviewedAt: expect.any(Date),
      },
    });
    const notice = notifications.create.mock.calls[0][0];
    expect(notice).toMatchObject({
      recipientId: 'profile-owner',
      notice: { key: 'promotion_rejected', ...WHY, refunded: true },
      targetType: 'promotion_rejected',
      targetId: 'promo-1',
    });
    // Not about a post: it is not appealed as a post removed.
    expect(notice.postId).toBeUndefined();
    expect(log.execute).toHaveBeenCalledExactlyOnceWith(
      'admin-1',
      'PROMOTION_REJECTED',
      'promotion',
      'promo-1',
      'Status changed to REJECTED (MISLEADING): There is no such discount',
      undefined,
      tx,
    );
  });

  it.each([
    ['STORY', true],
    ['POST', undefined],
  ])('says of what it was the ad: %s', async (targetType, ofStory) => {
    row.targetType = targetType;
    await reject();
    expect(told().ofStory).toBe(ofStory);
  });

  it('tells the Profile whose post it is, of the several a person may have', async () => {
    prisma.post.findFirst.mockResolvedValue({ profileId: 'profile-shop' });
    await reject();
    expect(prisma.post.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'post-1',
        profile: expect.objectContaining({ userId: 'owner' }),
      },
      select: { profileId: true },
    });
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({ recipientId: 'profile-shop' }),
    );
  });

  describe('because whoever paid is under 18', () => {
    const underAge = () =>
      useCase.execute('admin-1', 'promo-1', {
        rule: 'BUYER_UNDER_18',
        reason: 'Their guardian wrote',
      });
    const closed = () =>
      stripe.expireCheckoutSession.mock.calls.map(([page]) => page);

    beforeEach(() => {
      prisma.promotion.findMany.mockResolvedValue([
        { stripePaymentIntentId: 'cs_other' },
      ]);
      prisma.adCampaignPayment.findMany.mockResolvedValue([
        { checkoutSessionId: 'cs_campaign' },
      ]);
      prisma.user.findUnique.mockResolvedValue({ stripeCustomerId: 'cus_1' });
      stripe.listOpenCheckoutSessions.mockResolvedValue([
        { id: 'cs_other' },
        { id: 'cs_plan' },
      ]);
    });

    it('closes every payment page they have open, each once', async () => {
      await underAge();
      expect(prisma.promotion.findMany).toHaveBeenCalledWith({
        where: {
          userId: 'owner',
          status: 'PENDING',
          chargedAt: null,
          stripePaymentIntentId: { not: null },
        },
        select: { stripePaymentIntentId: true },
      });
      expect(prisma.adCampaignPayment.findMany).toHaveBeenCalledWith({
        where: {
          userId: 'owner',
          status: 'PENDING',
          checkoutSessionId: { not: null },
        },
        select: { checkoutSessionId: true },
      });
      expect(stripe.listOpenCheckoutSessions).toHaveBeenCalledWith('cus_1');
      expect(closed()).toEqual(['cs_other', 'cs_campaign', 'cs_plan']);
    });

    it('closes those of promotions for someone the provider has no record of', async () => {
      prisma.user.findUnique.mockResolvedValue({ stripeCustomerId: null });
      await underAge();
      expect(stripe.listOpenCheckoutSessions).not.toHaveBeenCalled();
      expect(closed()).toEqual(['cs_other', 'cs_campaign']);
    });

    it('stands, and is told, when a page cannot be closed or read', async () => {
      stripe.expireCheckoutSession.mockRejectedValueOnce(new Error('paid'));
      await expect(underAge()).resolves.toMatchObject({ status: 'REJECTED' });
      expect(closed()).toEqual(['cs_other', 'cs_campaign', 'cs_plan']);

      row.status = 'ACTIVE';
      stripe.listOpenCheckoutSessions.mockRejectedValue(new Error('down'));
      await expect(underAge()).resolves.toMatchObject({ status: 'REJECTED' });
      expect(notifications.create).toHaveBeenCalledTimes(2);
    });

    it('closes none for another reason, nor once the account is erased', async () => {
      await reject();
      row.status = 'ACTIVE';
      row.userId = null;
      await underAge();
      expect(prisma.promotion.findMany).not.toHaveBeenCalled();
      expect(stripe.listOpenCheckoutSessions).not.toHaveBeenCalled();
    });
  });

  it('is decided before its money goes back, whose notice would end it', async () => {
    await reject();
    expect(done).toEqual(['decided', 'refunded']);
    expect(refund.execute).toHaveBeenCalledWith('promo-1', 'admin-reject');
    // Paid: it has no payment page left to close.
    expect(stripe.expireCheckoutSession).not.toHaveBeenCalled();
  });

  it('is not decided, refunded nor told when its record cannot be kept', async () => {
    log.execute.mockRejectedValueOnce(new Error('no database'));
    await expect(reject()).rejects.toThrow('no database');
    // The record fails inside the transaction, so the decision goes with it.
    expect(done).toEqual([]);
    expect(refund.execute).not.toHaveBeenCalled();
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it.each(['COMPLETED', 'CANCELLED', 'REJECTED', 'FAILED'])(
    'leaves alone one that is over: %s',
    async (status) => {
      row.status = status;
      await expect(reject()).rejects.toMatchObject({
        errorCode: 'PROMOTION_CLOSED',
        status: 400,
      });
      expect(tx.promotion.updateMany).not.toHaveBeenCalled();
      expect(refund.execute).not.toHaveBeenCalled();
    },
  );

  it('decides nothing on one that ended since it was read', async () => {
    prisma.promotion.findUnique.mockResolvedValue({ status: 'ACTIVE' });
    row.status = 'CANCELLED';
    await expect(reject()).rejects.toMatchObject({
      errorCode: 'PROMOTION_CLOSED',
      status: 400,
    });
    expect(log.execute).not.toHaveBeenCalled();
    expect(refund.execute).not.toHaveBeenCalled();
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('says so when there is no such promotion', async () => {
    prisma.promotion.findUnique.mockResolvedValue(null);
    await expect(reject()).rejects.toMatchObject({
      errorCode: 'PROMOTION_NOT_FOUND',
      status: 404,
    });
  });

  it.each([true, false])(
    'closes the payment page of one not paid yet, and refunds nothing (closed: %s)',
    async (closed) => {
      Object.assign(row, { status: 'PENDING', chargedAt: null });
      if (!closed) {
        stripe.expireCheckoutSession.mockRejectedValue(new Error('paid'));
      }
      await reject();

      expect(stripe.expireCheckoutSession).toHaveBeenCalledWith('cs_1');
      expect(refund.execute).not.toHaveBeenCalled();
      expect(told()).toEqual({
        key: 'promotion_rejected',
        ...WHY,
        refunded: false,
      });
    },
  );

  it('refunds one paid since staff opened it', async () => {
    prisma.promotion.findUnique.mockResolvedValue({ status: 'PENDING' });
    await reject();
    expect(refund.execute).toHaveBeenCalled();
    expect(stripe.expireCheckoutSession).not.toHaveBeenCalled();
  });

  it.each([
    ['made before', 'already_refunded', { refunded: true }],
    [
      'held by another try, which may still find nothing to refund',
      'in_progress',
      { refunded: false, refundUnderWay: true },
    ],
    ['with nothing left to refund', 'no_remaining_budget', { refunded: false }],
    ['left to staff', 'refunded_outside', { refunded: false }],
    ['held by a dispute', 'disputed', { refunded: false }],
  ])('tells what happens with its money: %s', async (_case, reason, money) => {
    refund.execute.mockResolvedValue({ refunded: false, reason });
    await reject();
    expect(told()).toEqual({ key: 'promotion_rejected', ...WHY, ...money });
  });

  it('stays rejected when its refund fails: it is under way, as the job tries again', async () => {
    refund.execute.mockRejectedValue(new Error('no answer'));
    await expect(reject()).resolves.toMatchObject({ status: 'REJECTED' });
    expect(told()).toMatchObject({ refunded: false, refundUnderWay: true });
  });

  it('is decided though nobody is left to tell', async () => {
    prisma.profile.findFirst.mockResolvedValue(null);
    await reject();
    expect(done).toEqual(['decided', 'refunded']);
    expect(notifications.create).not.toHaveBeenCalled();
  });
});
