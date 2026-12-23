import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { PromotionStatus } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import { StripeService } from '../../../../stripe/stripe.service.js';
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
        { provide: StripeService, useValue: mockStripeService },
        {
          provide: RefundPromotionUseCase,
          useValue: mockRefundPromotionUseCase,
        },
      ],
    }).compile();

    useCase = module.get<ManagePromotionUseCase>(ManagePromotionUseCase);
    vi.clearAllMocks();
  });

  it('throws NotFoundException when the promotion is not owned by the user', async () => {
    mockPrismaService.promotion.findFirst.mockResolvedValue(null);

    await expect(useCase.cancelPromotion('user-1', 'promo-1')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('delegates the refund to RefundPromotionUseCase and records the resulting Transaction', async () => {
    // Ledger consistency: the refund goes through RefundPromotionUseCase,
    // never Stripe directly, so a Transaction row is always written.
    mockPrismaService.promotion.findFirst.mockResolvedValue(basePromo());
    mockRefundPromotionUseCase.execute.mockResolvedValue({
      refunded: true,
      amount: 10,
      currency: 'EUR',
    });
    mockPrismaService.promotion.update.mockResolvedValue(
      basePromo({ status: PromotionStatus.CANCELLED }),
    );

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
    expect(mockPrismaService.promotion.update).toHaveBeenCalledWith(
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
    mockPrismaService.promotion.update.mockResolvedValue(
      basePromo({ status: PromotionStatus.CANCELLED }),
    );

    const result = await useCase.cancelPromotion('user-1', 'promo-1');

    expect(result.refund.status).toBe('skipped_unpaid');
  });

  it('leaves refund status as none when RefundPromotionUseCase reports no_remaining_budget', async () => {
    mockPrismaService.promotion.findFirst.mockResolvedValue(basePromo());
    mockRefundPromotionUseCase.execute.mockResolvedValue({
      refunded: false,
      reason: 'no_remaining_budget',
    });
    mockPrismaService.promotion.update.mockResolvedValue(
      basePromo({ status: PromotionStatus.CANCELLED }),
    );

    const result = await useCase.cancelPromotion('user-1', 'promo-1');

    expect(result.refund.status).toBe('none');
  });

  it('tells no refund, and cancels, when its payment holds a refund made outside and it is left to staff', async () => {
    mockPrismaService.promotion.findFirst.mockResolvedValue(basePromo());
    mockRefundPromotionUseCase.execute.mockResolvedValue({
      refunded: false,
      reason: 'refunded_outside',
    });
    mockPrismaService.promotion.update.mockResolvedValue(
      basePromo({ status: PromotionStatus.CANCELLED }),
    );

    const result = await useCase.cancelPromotion('user-1', 'promo-1');

    expect(result.refund).toMatchObject({ status: 'none', amount: 0 });
    expect(mockPrismaService.promotion.update).toHaveBeenCalledWith({
      where: { id: 'promo-1' },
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
    mockPrismaService.promotion.update.mockResolvedValue(
      basePromo({ status: PromotionStatus.CANCELLED }),
    );

    const result = await useCase.cancelPromotion('user-1', 'promo-1');

    expect(result.refund.status).toBe('in_progress');
    // Not marked refunded: the try that holds it, or the end-date job,
    // marks it.
    expect(mockPrismaService.promotion.update).toHaveBeenCalledWith({
      where: { id: 'promo-1' },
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

  it('throws BadRequestException and does not cancel when the refund attempt errors', async () => {
    mockPrismaService.promotion.findFirst.mockResolvedValue(basePromo());
    mockRefundPromotionUseCase.execute.mockRejectedValue(
      new Error('stripe down'),
    );

    await expect(useCase.cancelPromotion('user-1', 'promo-1')).rejects.toThrow(
      BadRequestException,
    );
    expect(mockPrismaService.promotion.update).not.toHaveBeenCalled();
  });

  it('never calls RefundPromotionUseCase for a never-charged PENDING promotion, expiring the checkout instead', async () => {
    mockPrismaService.promotion.findFirst.mockResolvedValue(
      basePromo({
        status: PromotionStatus.PENDING,
        chargedAt: null,
      }),
    );
    mockPrismaService.promotion.update.mockResolvedValue(
      basePromo({ status: PromotionStatus.CANCELLED }),
    );

    const result = await useCase.cancelPromotion('user-1', 'promo-1');

    expect(mockStripeService.expireCheckoutSession).toHaveBeenCalledWith(
      'cs_test_123',
    );
    expect(mockRefundPromotionUseCase.execute).not.toHaveBeenCalled();
    expect(result.refund.status).toBe('none');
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
      await expect(useCase[action]('user-1', 'promo-1')).rejects.toThrow(
        BadRequestException,
      );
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
    mockPrismaService.promotion.update.mockResolvedValue(
      basePromo({ status: PromotionStatus.CANCELLED }),
    );

    const result = await useCase.cancelPromotion('user-1', 'promo-1');
    expect(result.refund).toMatchObject({ status: 'none', amount: 0 });
    expect(mockPrismaService.promotion.update).toHaveBeenCalled();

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
  });
});
