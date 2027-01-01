import { Test, type TestingModule } from '@nestjs/testing';
import { PromotionStatus } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import { StripeCheckoutService } from '../../../../stripe/stripe-checkout.service.js';
import { StripeRefundsService } from '../../../../stripe/stripe-refunds.service.js';
import { ManagePromotionUseCase } from './manage-promotion.use-case.js';
import { RefundPromotionUseCase } from './refund-promotion.use-case.js';

function basePromo(overrides: Record<string, unknown> = {}) {
  return {
    id: 'promo-1',
    userId: 'user-1',
    status: PromotionStatus.ACTIVE,
    endDate: new Date(Date.now() + 86_400_000),
    refundedAt: null,
    chargedAt: new Date(),
    stripePaymentIntentId: 'cs_test_123',
    budgetCents: 1000,
    currency: 'EUR',
    ...overrides,
  };
}

describe('ManagePromotionUseCase.cancelPromotion', () => {
  let useCase: ManagePromotionUseCase;

  const mockPrismaService = {
    promotion: {
      findFirst: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    story: { findUnique: vi.fn() },
  };
  const mockStripeService = {
    expireCheckoutSession: vi.fn(),
  };
  const mockRefundPromotionUseCase = {
    execute: vi.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ManagePromotionUseCase,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: StripeCheckoutService, useValue: mockStripeService },
        { provide: StripeRefundsService, useValue: mockStripeService },
        {
          provide: RefundPromotionUseCase,
          useValue: mockRefundPromotionUseCase,
        },
      ],
    }).compile();

    useCase = module.get<ManagePromotionUseCase>(ManagePromotionUseCase);
    vi.clearAllMocks();
  });

  it('says it is not found when the promotion is not owned by the user', async () => {
    mockPrismaService.promotion.findFirst.mockResolvedValue(null);

    await expect(
      useCase.cancelPromotion('user-1', 'promo-1'),
    ).rejects.toMatchObject({ status: 404, errorCode: 'PROMOTION_NOT_FOUND' });
  });

  it.each([
    [new Date(), true],
    [null, false],
  ])(
    'has its buyer told of a payment that came while it was cancelled: %s',
    async (chargedAt, told) => {
      const pending = { status: PromotionStatus.PENDING, chargedAt: null };
      mockPrismaService.promotion.findFirst
        .mockResolvedValueOnce(basePromo(pending))
        .mockResolvedValue(basePromo({ status: 'CANCELLED', chargedAt }));
      mockStripeService.expireCheckoutSession.mockResolvedValue({});

      await useCase.cancelPromotion('user-1', 'promo-1');

      const marks = mockPrismaService.promotion.updateMany.mock.calls.filter(
        ([{ data }]) => data.notShownReason === 'PAID_ONCE_ENDED',
      );
      expect(marks).toHaveLength(told ? 1 : 0);
    },
  );

  it('delegates the refund to RefundPromotionUseCase and records the resulting Transaction', async () => {
    // Ledger consistency: the refund goes through RefundPromotionUseCase,
    // never Stripe directly, so a Transaction row is always written.
    mockPrismaService.promotion.findFirst.mockResolvedValue(basePromo());
    mockRefundPromotionUseCase.execute.mockResolvedValue({
      refunded: true,
      amount: 10,
      currency: 'EUR',
    });

    const result = await useCase.cancelPromotion('user-1', 'promo-1');

    expect(mockRefundPromotionUseCase.execute).toHaveBeenCalledWith(
      'promo-1',
      'user-cancel',
    );
    expect(result.refund).toEqual({
      amountCents: 1000,
      amount: 10,
      currency: 'EUR',
      status: 'succeeded',
    });
    expect(mockPrismaService.promotion.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: PromotionStatus.CANCELLED,
          refundedAt: expect.any(Date),
        }),
      }),
    );
  });

  it('reports skipped_unpaid when the checkout session had nothing to refund', async () => {
    mockPrismaService.promotion.findFirst.mockResolvedValue(basePromo());
    mockRefundPromotionUseCase.execute.mockResolvedValue({
      refunded: false,
      reason: 'skipped_unpaid',
    });

    const result = await useCase.cancelPromotion('user-1', 'promo-1');

    expect(result.refund.status).toBe('skipped_unpaid');
  });

  it('leaves refund status as none when RefundPromotionUseCase reports no_remaining_budget', async () => {
    mockPrismaService.promotion.findFirst.mockResolvedValue(basePromo());
    mockRefundPromotionUseCase.execute.mockResolvedValue({
      refunded: false,
      reason: 'no_remaining_budget',
    });

    const result = await useCase.cancelPromotion('user-1', 'promo-1');

    expect(result.refund.status).toBe('none');
  });

  it('tells no refund, and cancels, when its payment holds a refund made outside and it is left to staff', async () => {
    mockPrismaService.promotion.findFirst.mockResolvedValue(basePromo());
    mockRefundPromotionUseCase.execute.mockResolvedValue({
      refunded: false,
      reason: 'refunded_outside',
    });

    const result = await useCase.cancelPromotion('user-1', 'promo-1');

    expect(result.refund).toMatchObject({ status: 'none', amount: 0 });
    expect(mockPrismaService.promotion.updateMany).toHaveBeenCalledWith({
      where: { id: 'promo-1', status: { not: PromotionStatus.REJECTED } },
      data: { status: PromotionStatus.CANCELLED, endDate: expect.any(Date) },
    });
  });

  it('says the refund is under way, never that there is nothing to refund, when another try holds it', async () => {
    // A double tap: the first tap is refunding it at this moment.
    mockPrismaService.promotion.findFirst.mockResolvedValue(basePromo());
    mockRefundPromotionUseCase.execute.mockResolvedValue({
      refunded: false,
      reason: 'in_progress',
    });

    const result = await useCase.cancelPromotion('user-1', 'promo-1');

    expect(result.refund.status).toBe('in_progress');
    // Not marked refunded: the try that holds it, or the end-date job,
    // marks it.
    expect(mockPrismaService.promotion.updateMany).toHaveBeenCalledWith({
      where: { id: 'promo-1', status: { not: PromotionStatus.REJECTED } },
      data: { status: PromotionStatus.CANCELLED, endDate: expect.any(Date) },
    });
  });

  it.each([
    ['in_progress', {}],
    ['none', { refundSkippedAt: new Date() }],
    ['none', { budgetCents: 0 }],
    ['none', { chargedAt: null }],
  ])(
    'says %s when cancelled again before it is refunded (%o)',
    async (status, over) => {
      mockPrismaService.promotion.findFirst.mockResolvedValue(
        basePromo({
          status: PromotionStatus.CANCELLED,
          refundSkippedAt: null,
          ...over,
        }),
      );

      const result = await useCase.cancelPromotion('user-1', 'promo-1');

      expect(mockRefundPromotionUseCase.execute).not.toHaveBeenCalled();
      expect(result.refund.status).toBe(status);
    },
  );

  it('says so and does not cancel when the refund attempt errors', async () => {
    mockPrismaService.promotion.findFirst.mockResolvedValue(basePromo());
    mockRefundPromotionUseCase.execute.mockRejectedValue(
      new Error('stripe down'),
    );

    await expect(
      useCase.cancelPromotion('user-1', 'promo-1'),
    ).rejects.toMatchObject({
      status: 400,
      errorCode: 'PROMOTION_REFUND_FAILED',
    });
    expect(mockPrismaService.promotion.updateMany).not.toHaveBeenCalled();
  });

  it('never calls RefundPromotionUseCase for a never-charged PENDING promotion, expiring the checkout instead', async () => {
    mockPrismaService.promotion.findFirst.mockResolvedValue(
      basePromo({
        status: PromotionStatus.PENDING,
        chargedAt: null,
      }),
    );

    const result = await useCase.cancelPromotion('user-1', 'promo-1');

    expect(mockStripeService.expireCheckoutSession).toHaveBeenCalledWith(
      'cs_test_123',
    );
    expect(mockRefundPromotionUseCase.execute).not.toHaveBeenCalled();
    expect(result.refund.status).toBe('none');
  });

  it('leaves a rejection made while it was being cancelled as staff decided it', async () => {
    mockPrismaService.promotion.findFirst
      .mockResolvedValueOnce(basePromo())
      .mockResolvedValueOnce(basePromo({ status: PromotionStatus.REJECTED }));
    mockRefundPromotionUseCase.execute.mockResolvedValue({
      refunded: false,
      reason: 'in_progress',
    });

    const result = await useCase.cancelPromotion('user-1', 'promo-1');

    expect(result.status).toBe('REJECTED');
    expect(
      mockPrismaService.promotion.updateMany.mock.calls[0][0].where,
    ).toEqual({ id: 'promo-1', status: { not: 'REJECTED' } });
  });

  const soon = new Date(Date.now() + 86_400_000);
  it.each([
    ['pausePromotion', PromotionStatus.ACTIVE, PromotionStatus.PAUSED],
    ['resumePromotion', PromotionStatus.PAUSED, PromotionStatus.ACTIVE],
  ] as const)(
    '%s changes only one that is still as it was read',
    async (action, from, to) => {
      const read = (status: PromotionStatus) =>
        basePromo({ status, endDate: soon });
      mockPrismaService.promotion.findFirst
        .mockResolvedValueOnce(read(from))
        .mockResolvedValueOnce(read(to));
      mockPrismaService.promotion.updateMany.mockResolvedValue({ count: 1 });
      expect(await useCase[action]('user-1', 'promo-1')).toMatchObject({
        status: to,
      });
      expect(mockPrismaService.promotion.updateMany).toHaveBeenCalledWith({
        where: { id: 'promo-1', status: from },
        data: { status: to },
      });

      // The bank took its payment back in between.
      mockPrismaService.promotion.findFirst
        .mockResolvedValueOnce(read(from))
        .mockResolvedValueOnce(read(PromotionStatus.CANCELLED));
      mockPrismaService.promotion.updateMany.mockResolvedValue({ count: 0 });
      await expect(useCase[action]('user-1', 'promo-1')).rejects.toMatchObject({
        status: 400,
        errorCode: 'PROMOTION_CHANGED',
      });
    },
  );

  it('cancels one whose payment the bank disputes, and tells no refund, then or later', async () => {
    mockPrismaService.promotion.findFirst.mockResolvedValue(
      basePromo({ disputedAt: new Date() }),
    );
    mockRefundPromotionUseCase.execute.mockResolvedValue({
      refunded: false,
      reason: 'disputed',
    });

    const result = await useCase.cancelPromotion('user-1', 'promo-1');
    expect(result.refund).toMatchObject({ status: 'none', amount: 0 });
    expect(mockPrismaService.promotion.updateMany).toHaveBeenCalled();

    mockPrismaService.promotion.findFirst.mockResolvedValue(
      basePromo({
        status: PromotionStatus.CANCELLED,
        disputedAt: new Date(),
      }),
    );
    const again = await useCase.cancelPromotion('user-1', 'promo-1');
    expect(again.refund.status).toBe('none');
  });

  it('returns early for an already-CANCELLED promotion without calling the refund use-case', async () => {
    mockPrismaService.promotion.findFirst.mockResolvedValue(
      basePromo({ status: PromotionStatus.CANCELLED, refundedAt: new Date() }),
    );

    const result = await useCase.cancelPromotion('user-1', 'promo-1');

    expect(mockRefundPromotionUseCase.execute).not.toHaveBeenCalled();
    expect(result.refund.status).toBe('already_refunded');

    // Closed by staff with nothing to give back.
    mockPrismaService.promotion.findFirst.mockResolvedValue(
      basePromo({
        status: PromotionStatus.CANCELLED,
        refundedAt: new Date(),
        refundSkippedReason: 'nothing_owed',
      }),
    );
    const again = await useCase.cancelPromotion('user-1', 'promo-1');
    expect(again.refund.status).toBe('none');
  });

  it('writes the languages an edit names, and leaves them alone in any other', async () => {
    mockPrismaService.promotion.findFirst.mockResolvedValue(basePromo());
    mockPrismaService.promotion.update.mockResolvedValue(basePromo());
    const written = () =>
      mockPrismaService.promotion.update.mock.lastCall?.[0].data;

    await useCase.updatePromotion('user-1', 'promo-1', { languages: ['en'] });
    expect(written()).toEqual({ languages: ['en'] });
    await useCase.updatePromotion('user-1', 'promo-1', { countries: ['ES'] });
    expect(written()).toEqual({ countries: 'ES', languages: undefined });
  });

  describe('a new end date', () => {
    const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000);
    const edit = (endDate: Date) =>
      useCase.updatePromotion('user-1', 'promo-1', {
        endDate: endDate.toISOString(),
      });
    const written = () =>
      mockPrismaService.promotion.update.mock.lastCall?.[0].data;
    const promotes = (targetType: string, story: unknown = null) => {
      const promo = basePromo({ targetType, targetId: 'target-1' });
      mockPrismaService.promotion.findFirst.mockResolvedValue(promo);
      mockPrismaService.promotion.update.mockResolvedValue(promo);
      mockPrismaService.story.findUnique.mockResolvedValue(story);
    };

    it('is never after the story it promotes ends', async () => {
      const expiresAt = inHours(10);
      promotes('STORY', { expiresAt });
      await edit(inHours(30));
      expect(written()).toEqual({ languages: undefined, endDate: expiresAt });
      expect(mockPrismaService.story.findUnique).toHaveBeenCalledWith({
        where: { id: 'target-1' },
        select: { expiresAt: true },
      });

      const sooner = inHours(5);
      await edit(sooner);
      expect(written().endDate).toEqual(sooner);
    });

    it.each([
      ['has ended', { expiresAt: inHours(-1) }, 'PROMOTION_ENDED'],
      ['is gone', null, 'STORY_NOT_FOUND'],
    ])(
      'does not bring back one whose story %s',
      async (_what, story, errorCode) => {
        promotes('STORY', story);
        await expect(edit(inHours(5))).rejects.toMatchObject({ errorCode });
        expect(mockPrismaService.promotion.update).not.toHaveBeenCalled();
      },
    );

    it('is the one asked for when it promotes a post', async () => {
      promotes('POST');
      const later = inHours(24 * 60);
      await edit(later);
      expect(written().endDate).toEqual(later);
      expect(mockPrismaService.story.findUnique).not.toHaveBeenCalled();
    });
  });
});
