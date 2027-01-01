import { NotFoundException } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import { StripeService } from '../../../../stripe/stripe.service.js';
import { StripeCheckoutService } from '../../../../stripe/stripe-checkout.service.js';
import {
  RefundedOutsideError,
  StripeRefundsService,
} from '../../../../stripe/stripe-refunds.service.js';
import { StripeSubscriptionsService } from '../../../../stripe/stripe-subscriptions.service.js';
import { RefundPromotionUseCase } from './refund-promotion.use-case.js';

const mockSentry = vi.hoisted(() => ({ captureMessage: vi.fn() }));
vi.mock('@sentry/nestjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@sentry/nestjs')>()),
  captureMessage: mockSentry.captureMessage,
}));

function basePromo(overrides: Record<string, unknown> = {}) {
  return {
    id: 'promo-1',
    userId: 'user-1',
    refundedAt: null,
    chargedAt: new Date(),
    stripePaymentIntentId: 'cs_test_123',
    budgetCents: 1000,
    currency: 'eur',
    ...overrides,
  };
}

describe('RefundPromotionUseCase', () => {
  let useCase: RefundPromotionUseCase;

  const mockPrismaService = {
    // The writes inside run on the same mocks unless a test says otherwise.
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) =>
      fn(mockPrismaService),
    ),
    promotion: {
      findUnique: vi.fn(),
      update: vi.fn(),
      // The claim, and letting go of it: free unless a test says otherwise.
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    transaction: {
      create: vi.fn(),
      // The payment refunded: 3500 with 607 of VAT inside.
      findFirst: vi.fn().mockResolvedValue({ amount: 3500, vatCents: 607 }),
    },
  };
  const mockStripeService = {
    createRefundFromCheckoutSession: vi.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RefundPromotionUseCase,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: StripeService, useValue: mockStripeService },
        { provide: StripeCheckoutService, useValue: mockStripeService },
        { provide: StripeRefundsService, useValue: mockStripeService },
        { provide: StripeSubscriptionsService, useValue: mockStripeService },
      ],
    }).compile();

    useCase = module.get<RefundPromotionUseCase>(RefundPromotionUseCase);
    vi.clearAllMocks();
  });

  it('throws NotFoundException for a missing promotion', async () => {
    mockPrismaService.promotion.findUnique.mockResolvedValue(null);

    await expect(useCase.execute('promo-1', 'admin-reject')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('does not say it was refunded when staff found nothing owed', async () => {
    mockPrismaService.promotion.findUnique.mockResolvedValue(
      basePromo({
        refundedAt: new Date(),
        refundSkippedReason: 'nothing_owed',
      }),
    );
    expect(await useCase.execute('promo-1', 'admin-reject')).toEqual({
      refunded: false,
      reason: 'no_remaining_budget',
    });
  });

  it('reports already_refunded without calling Stripe', async () => {
    mockPrismaService.promotion.findUnique.mockResolvedValue(
      basePromo({ refundedAt: new Date() }),
    );

    const result = await useCase.execute('promo-1', 'admin-reject');

    expect(result).toEqual({ refunded: false, reason: 'already_refunded' });
    expect(
      mockStripeService.createRefundFromCheckoutSession,
    ).not.toHaveBeenCalled();
  });

  it('reports not_charged when there is no chargedAt or checkout session id', async () => {
    mockPrismaService.promotion.findUnique.mockResolvedValue(
      basePromo({ chargedAt: null }),
    );

    const result = await useCase.execute('promo-1', 'admin-reject');

    expect(result).toEqual({ refunded: false, reason: 'not_charged' });
  });

  it('refunds nothing of a payment the bank disputes, or took back', async () => {
    mockPrismaService.promotion.findUnique.mockResolvedValue(
      basePromo({ disputedAt: new Date() }),
    );

    const result = await useCase.execute('promo-1', 'user-cancel');

    expect(result).toEqual({ refunded: false, reason: 'disputed' });
    expect(mockPrismaService.promotion.updateMany).not.toHaveBeenCalled();
    expect(
      mockStripeService.createRefundFromCheckoutSession,
    ).not.toHaveBeenCalled();
  });

  it('refunds nothing when the bank begins to dispute the payment before the claim', async () => {
    mockPrismaService.promotion.findUnique
      .mockResolvedValueOnce(basePromo())
      .mockResolvedValueOnce({ disputedAt: new Date() });
    mockPrismaService.promotion.updateMany.mockImplementationOnce(
      async ({ where }: { where: Record<string, unknown> }) => ({
        count: 'disputedAt' in where && where.disputedAt === null ? 0 : 1,
      }),
    );

    expect(await useCase.execute('promo-1', 'user-cancel')).toEqual({
      refunded: false,
      reason: 'disputed',
    });
    expect(
      mockStripeService.createRefundFromCheckoutSession,
    ).not.toHaveBeenCalled();
  });

  it('reports no_remaining_budget when budgetCents is 0', async () => {
    mockPrismaService.promotion.findUnique.mockResolvedValue(
      basePromo({ budgetCents: 0 }),
    );

    const result = await useCase.execute('promo-1', 'admin-reject');

    expect(result).toEqual({ refunded: false, reason: 'no_remaining_budget' });
  });

  it('reports skipped_unpaid when Stripe returns no refund for the checkout session', async () => {
    mockPrismaService.promotion.findUnique.mockResolvedValue(basePromo());
    mockStripeService.createRefundFromCheckoutSession.mockResolvedValue(null);

    const result = await useCase.execute('promo-1', 'admin-reject');

    expect(result).toEqual({ refunded: false, reason: 'skipped_unpaid' });
    expect(mockPrismaService.transaction.create).not.toHaveBeenCalled();
  });

  it('marks the promotion refunded and writes a REFUNDED Transaction row on success', async () => {
    mockPrismaService.promotion.findUnique.mockResolvedValue(basePromo());
    mockStripeService.createRefundFromCheckoutSession.mockResolvedValue({
      id: 're_test_123',
      amount: 1000,
      currency: 'eur',
    });
    mockPrismaService.promotion.update.mockResolvedValue({});
    mockPrismaService.transaction.create.mockResolvedValue({});

    const result = await useCase.execute('promo-1', 'user-cancel');

    expect(result).toEqual({ refunded: true, amount: 10, currency: 'EUR' });
    expect(mockPrismaService.promotion.update).toHaveBeenCalledWith({
      where: { id: 'promo-1' },
      data: {
        refundedAt: expect.any(Date),
        refundConfirmedAt: expect.any(Date),
      },
    });
    expect(mockPrismaService.transaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'PROMOTION_PAYMENT',
        amount: -1000,
        // Its share of the payment's VAT: 1000 x 607 / 3500 = 173.4.
        vatCents: -173,
        currency: 'EUR',
        status: 'REFUNDED',
        senderId: 'user-1',
        promotionId: 'promo-1',
        // Regression test: the refund's own Stripe id must be
        // stored so Transaction.stripePaymentIntentId's unique constraint
        // protects against a concurrent duplicate refund double-counting
        // in the ledger, same as every other Transaction.
        stripePaymentIntentId: 're_test_123',
      }),
    });
  });

  it('records no VAT on the refund when the payment row is not found', async () => {
    mockPrismaService.promotion.findUnique.mockResolvedValue(basePromo());
    mockStripeService.createRefundFromCheckoutSession.mockResolvedValue({
      id: 're_no_payment',
      amount: 1000,
      currency: 'eur',
    });
    mockPrismaService.promotion.update.mockResolvedValue({});
    mockPrismaService.transaction.create.mockResolvedValue({});
    mockPrismaService.transaction.findFirst.mockResolvedValueOnce(null);

    await useCase.execute('promo-1', 'user-cancel');

    expect(mockPrismaService.transaction.findFirst).toHaveBeenCalledWith({
      where: {
        promotionId: 'promo-1',
        type: 'PROMOTION_PAYMENT',
        amount: { gt: 0 },
      },
      select: { amount: true, vatCents: true },
    });
    expect(mockPrismaService.transaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ amount: -1000, vatCents: 0 }),
    });
  });

  it('returns success idempotently when a concurrent call already wrote the same refund Transaction', async () => {
    // Regression test: two concurrent executions can both pass the
    // promo.refundedAt check and get the same refund.id back from Stripe
    // (its idempotency key guarantees that). The loser of the race must
    // see this as success, not a raw Prisma P2002 constraint error.
    mockPrismaService.promotion.findUnique.mockResolvedValue(basePromo());
    mockStripeService.createRefundFromCheckoutSession.mockResolvedValue({
      id: 're_test_123',
      amount: 1000,
      currency: 'eur',
    });
    mockPrismaService.promotion.update.mockResolvedValue({});
    mockPrismaService.transaction.create.mockRejectedValue({
      code: 'P2002',
      message:
        'Unique constraint failed on the fields: (`stripePaymentIntentId`)',
    });

    const result = await useCase.execute('promo-1', 'user-cancel');

    expect(result).toEqual({ refunded: true, amount: 10, currency: 'EUR' });
    // The mark rolled back with the duplicate is written on its own.
    expect(mockPrismaService.promotion.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'promo-1', refundedAt: null },
      data: {
        refundedAt: expect.any(Date),
        refundConfirmedAt: expect.any(Date),
      },
    });
  });

  describe('one refund whoever asks (cancel, staff reject, the end-date job)', () => {
    // The promotion's row as the database holds it: the claim takes it only
    // when no other try holds it, or the other's claim is stale.
    let row: Record<string, any>;
    const holds = (where: Record<string, any>) =>
      where.id === row.id &&
      (!('refundedAt' in where) || row.refundedAt === null) &&
      (!where.OR ||
        where.OR.some(
          (c: Record<string, any>) =>
            (c.refundClaimedAt === null && row.refundClaimedAt === null) ||
            (c.refundClaimedAt?.lt !== undefined &&
              row.refundClaimedAt !== null &&
              row.refundClaimedAt < c.refundClaimedAt.lt),
        )) &&
      (!(where.refundClaimedAt instanceof Date) ||
        row.refundClaimedAt?.getTime() === where.refundClaimedAt.getTime()) &&
      (!('refundSkippedAt' in where) || row.refundSkippedAt == null);

    beforeEach(() => {
      row = basePromo({ refundClaimedAt: null });
      mockPrismaService.promotion.findUnique.mockImplementation(async () => ({
        ...row,
      }));
      mockPrismaService.promotion.updateMany.mockImplementation(
        async ({ where, data }) => {
          if (!holds(where)) return { count: 0 };
          Object.assign(row, data);
          return { count: 1 };
        },
      );
      mockPrismaService.promotion.update.mockImplementation(async ({ data }) =>
        Object.assign(row, data),
      );
      mockPrismaService.transaction.create.mockResolvedValue({});
      mockStripeService.createRefundFromCheckoutSession.mockImplementation(
        async ({ amountInCents }) => ({
          id: 're_1',
          amount: amountInCents,
          currency: 'eur',
        }),
      );
    });
    afterEach(() => {
      mockPrismaService.promotion.updateMany.mockReset();
      mockPrismaService.promotion.updateMany.mockResolvedValue({ count: 1 });
      mockPrismaService.$transaction.mockReset();
      mockPrismaService.$transaction.mockImplementation(
        async (fn: (tx: unknown) => unknown) => fn(mockPrismaService),
      );
    });

    it('marks it refunded only with its ledger row: a failed write leaves neither, and the try that takes over records the same refund', async () => {
      // The database's transaction: what is written inside is kept only
      // when all of it is.
      mockPrismaService.$transaction.mockImplementation(
        async (fn: (tx: unknown) => unknown) => {
          const staged = { ...row };
          const result = await fn({
            promotion: {
              update: async ({ data }: { data: object }) =>
                Object.assign(staged, data),
            },
            transaction: { create: mockPrismaService.transaction.create },
          });
          Object.assign(row, staged);
          return result;
        },
      );
      mockPrismaService.transaction.create.mockRejectedValueOnce(
        new Error('DB connection lost'),
      );

      await expect(useCase.execute('promo-1', 'user-cancel')).rejects.toThrow(
        'DB connection lost',
      );
      expect(row.refundedAt).toBeNull();
      // Still claimed: nobody refunds it again until the claim is stale.
      expect(row.refundClaimedAt).not.toBeNull();

      row.refundClaimedAt = new Date(Date.now() - 11 * 60 * 1000);
      await expect(
        useCase.execute('promo-1', 'ended-unspent'),
      ).resolves.toMatchObject({ refunded: true });
      expect(row.refundedAt).toBeInstanceOf(Date);
      expect(mockPrismaService.transaction.create).toHaveBeenLastCalledWith({
        data: expect.objectContaining({ stripePaymentIntentId: 're_1' }),
      });
    });

    it('two asking at the same moment refund once: the second finds it claimed', async () => {
      const [cancel, job] = await Promise.all([
        useCase.execute('promo-1', 'user-cancel'),
        useCase.execute('promo-1', 'ended-unspent'),
      ]);

      expect(
        mockStripeService.createRefundFromCheckoutSession,
      ).toHaveBeenCalledTimes(1);
      expect(cancel).toEqual({ refunded: true, amount: 10, currency: 'EUR' });
      expect(job).toEqual({ refunded: false, reason: 'in_progress' });
      expect(mockPrismaService.transaction.create).toHaveBeenCalledTimes(1);
    });

    it('asks the provider under the promotion’s key, whatever the reason', async () => {
      await useCase.execute('promo-1', 'admin-reject');
      row = basePromo({ refundClaimedAt: null });
      await useCase.execute('promo-1', 'ended-unspent');

      const keys =
        mockStripeService.createRefundFromCheckoutSession.mock.calls.map(
          (call) => (call[0] as { idempotencyKey: string }).idempotencyKey,
        );
      expect(keys).toEqual([
        'promotion-refund-promo-1',
        'promotion-refund-promo-1',
      ]);
    });

    it('lets go of the claim when the provider fails or has nothing to refund, so a later try can', async () => {
      mockStripeService.createRefundFromCheckoutSession.mockRejectedValueOnce(
        new Error('provider down'),
      );
      await expect(useCase.execute('promo-1', 'user-cancel')).rejects.toThrow(
        'provider down',
      );
      expect(row.refundClaimedAt).toBeNull();

      mockStripeService.createRefundFromCheckoutSession.mockResolvedValueOnce(
        null,
      );
      await expect(
        useCase.execute('promo-1', 'ended-unspent'),
      ).resolves.toEqual({ refunded: false, reason: 'skipped_unpaid' });
      expect(row.refundClaimedAt).toBeNull();

      await expect(
        useCase.execute('promo-1', 'ended-unspent'),
      ).resolves.toMatchObject({ refunded: true });
    });

    it('takes one given back whole by hand as refunded, and asks nothing of staff', async () => {
      mockStripeService.createRefundFromCheckoutSession.mockRejectedValue(
        new RefundedOutsideError('pi_1', 're_by_hand', true),
      );

      await expect(
        useCase.execute('promo-1', 'ended-unspent'),
      ).resolves.toEqual({ refunded: false, reason: 'already_refunded' });
      expect(row.refundedAt).toBeInstanceOf(Date);
      expect(row.refundClaimedAt).toBeNull();
      expect(row.refundSkippedAt).toBeFalsy();
      expect(mockSentry.captureMessage).not.toHaveBeenCalled();
      expect(mockPrismaService.transaction.create).not.toHaveBeenCalled();
    });

    it('refunds nothing when its payment holds a refund made outside (by hand in the dashboard): left to staff once, on every path', async () => {
      // 100 paid, 70 spent, 30 refunded by hand earlier: the provider has
      // no refund under the promotion's key, but one stands on the payment.
      mockStripeService.createRefundFromCheckoutSession.mockRejectedValue(
        new RefundedOutsideError('pi_1', 're_by_hand'),
      );
      row.status = 'CANCELLED';

      await expect(
        useCase.execute('promo-1', 'ended-unspent'),
      ).resolves.toEqual({ refunded: false, reason: 'refunded_outside' });
      expect(mockPrismaService.transaction.create).not.toHaveBeenCalled();
      expect(row.refundedAt).toBeNull();
      // Kept with why, not tried again, and its claim let go.
      expect(row.refundSkippedAt).toBeInstanceOf(Date);
      expect(row.refundSkippedReason).toBe('refunded_outside');
      expect(row.refundClaimedAt).toBeNull();
      expect(mockSentry.captureMessage).toHaveBeenCalledTimes(1);
      expect(mockSentry.captureMessage).toHaveBeenCalledWith(
        'The unspent budget of promotion promo-1 (CANCELLED) could not be refunded (refunded_outside); staff must refund it',
        expect.objectContaining({
          tags: { area: 'promotion-unspent-refund' },
          fingerprint: ['promotion-unspent-refund-skipped', 'promo-1'],
        }),
      );

      // A staff reject (or a second tap) meeting it again: the same answer,
      // no second alert, and its claim let go.
      const skippedAt = row.refundSkippedAt;
      await expect(useCase.execute('promo-1', 'admin-reject')).resolves.toEqual(
        { refunded: false, reason: 'refunded_outside' },
      );
      expect(row.refundSkippedAt).toBe(skippedAt);
      expect(row.refundClaimedAt).toBeNull();
      expect(mockSentry.captureMessage).toHaveBeenCalledTimes(1);
      expect(mockPrismaService.transaction.create).not.toHaveBeenCalled();
    });

    it.each(['pending', 'requires_action'])(
      'records nothing while the bank has not given it back (%s), and records it once it does',
      async (status) => {
        const refund = { id: 're_1', amount: 3000, currency: 'eur' };
        mockStripeService.createRefundFromCheckoutSession
          .mockResolvedValueOnce({ ...refund, status })
          .mockResolvedValueOnce({ ...refund, status: 'succeeded' });

        await expect(
          useCase.execute('promo-1', 'user-cancel'),
        ).resolves.toEqual({ refunded: false, reason: 'in_progress' });
        expect(mockPrismaService.transaction.create).not.toHaveBeenCalled();
        expect(row.refundedAt).toBeNull();
        expect(row.refundClaimedAt).toBeNull();
        expect(mockSentry.captureMessage).not.toHaveBeenCalled();

        await expect(
          useCase.execute('promo-1', 'ended-unspent'),
        ).resolves.toMatchObject({ refunded: true });
        expect(mockPrismaService.transaction.create).toHaveBeenCalledTimes(1);
        expect(row.refundedAt).toBeInstanceOf(Date);
      },
    );

    it.each(['failed', 'canceled'])(
      'records nothing as refunded when the provider holds the refund as %s: left to staff once',
      async (status) => {
        mockStripeService.createRefundFromCheckoutSession.mockResolvedValue({
          id: 're_failed',
          amount: 3000,
          currency: 'eur',
          status,
        });

        await expect(
          useCase.execute('promo-1', 'ended-unspent'),
        ).resolves.toEqual({ refunded: false, reason: 'refund_failed' });
        expect(mockPrismaService.transaction.create).not.toHaveBeenCalled();
        expect(row.refundedAt).toBeNull();
        expect(row.refundSkippedReason).toBe('refund_failed');
        expect(row.refundClaimedAt).toBeNull();
        expect(mockSentry.captureMessage).toHaveBeenCalledTimes(1);
        expect(mockSentry.captureMessage).toHaveBeenCalledWith(
          expect.stringContaining('could not be refunded (refund_failed)'),
          expect.anything(),
        );
      },
    );

    it('left to staff because the bank refused it, is never asked for again', async () => {
      Object.assign(row, {
        refundSkippedAt: new Date(),
        refundSkippedReason: 'refund_failed',
      });
      await expect(useCase.execute('promo-1', 'admin-reject')).resolves.toEqual(
        { refunded: false, reason: 'refund_failed' },
      );
      expect(
        mockStripeService.createRefundFromCheckoutSession,
      ).not.toHaveBeenCalled();
    });

    it('takes over a claim left by a try that stopped half-way, ten minutes on', async () => {
      row.refundClaimedAt = new Date(Date.now() - 5 * 60 * 1000);
      await expect(
        useCase.execute('promo-1', 'ended-unspent'),
      ).resolves.toEqual({ refunded: false, reason: 'in_progress' });

      row.refundClaimedAt = new Date(Date.now() - 11 * 60 * 1000);
      await expect(
        useCase.execute('promo-1', 'ended-unspent'),
      ).resolves.toMatchObject({ refunded: true });
      expect(
        mockStripeService.createRefundFromCheckoutSession,
      ).toHaveBeenCalledTimes(1);
    });
  });

  it('rethrows non-duplicate errors from the Transaction write', async () => {
    mockPrismaService.promotion.findUnique.mockResolvedValue(basePromo());
    mockStripeService.createRefundFromCheckoutSession.mockResolvedValue({
      id: 're_test_123',
      amount: 1000,
      currency: 'eur',
    });
    mockPrismaService.promotion.update.mockResolvedValue({});
    mockPrismaService.transaction.create.mockRejectedValue(
      new Error('DB connection lost'),
    );

    await expect(useCase.execute('promo-1', 'user-cancel')).rejects.toThrow(
      'DB connection lost',
    );
  });
});
