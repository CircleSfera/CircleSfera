import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Logger } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RefundPromotionUseCase } from '../creator/use-cases/promotions/commands/refund-promotion.use-case.js';
import { HelpdeskDataPort } from '../helpdesk/helpdesk-data.port.js';
import { paymentEventServices } from '../payments/testing/payment-event-services.js';
import { PostDistributionService } from '../posts/services/post-distribution.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SITEMAP_GENERATION_KEY } from '../seo/sitemap-cache.js';
import { StoriesService } from '../stories/stories.service.js';
import {
  RefundedOutsideError,
  StripeRefundsService,
} from '../stripe/stripe-refunds.service.js';
import { UploadsService } from '../uploads/uploads.service.js';
import { DueChangesService } from './due-changes.service.js';
import { EndedPromotionsService } from './ended-promotions.service.js';
import { MediaRecoveryService } from './media-recovery.service.js';
import { RecordRetentionService } from './record-retention.service.js';

const mockSentry = vi.hoisted(() => ({ captureMessage: vi.fn() }));
vi.mock('@sentry/nestjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@sentry/nestjs')>()),
  captureMessage: mockSentry.captureMessage,
}));

describe('the jobs of maintenance', () => {
  let promotions: EndedPromotionsService;
  let media: MediaRecoveryService;
  let due: DueChangesService;
  let retention: RecordRetentionService;
  const mockStories = {
    announcePublished: vi.fn().mockResolvedValue(undefined),
  };
  const mockPostDistribution = {
    recordPublished: vi.fn().mockResolvedValue(undefined),
    sendRecorded: vi.fn(),
  };

  const mockCache = { del: vi.fn() };

  const mockPrismaService = {
    story: {
      findMany: vi.fn(),
      delete: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    promotion: {
      updateMany: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      deleteMany: vi.fn(),
    },
    transaction: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    paymentDispute: { findMany: vi.fn() },
    searchHistory: {
      deleteMany: vi.fn(),
    },
    report: {
      deleteMany: vi.fn(),
    },
    webhookEvent: {
      deleteMany: vi.fn(),
    },
    profile: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    user: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
    },
    post: {
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    deviceSignal: {
      deleteMany: vi.fn(),
    },
    profileStrike: {
      deleteMany: vi.fn(),
    },
    notification: { deleteMany: vi.fn() },
    supportTicket: { deleteMany: vi.fn() },
    appeal: { deleteMany: vi.fn() },
    adminAuditLog: { deleteMany: vi.fn() },
    secondStepReset: { deleteMany: vi.fn() },
    dataExportRequest: { deleteMany: vi.fn() },
    adCampaignPayment: { deleteMany: vi.fn() },
    adConsentProof: { deleteMany: vi.fn() },
    outboxEvent: { deleteMany: vi.fn() },
    companyVerification: { deleteMany: vi.fn(), updateMany: vi.fn() },
    waitlist: { deleteMany: vi.fn() },
    serverTaskRun: { findMany: vi.fn(), deleteMany: vi.fn() },
    interactionEvent: {
      deleteMany: vi.fn(),
    },
    postView: {
      deleteMany: vi.fn(),
    },
    promotionView: {
      deleteMany: vi.fn(),
    },
    media: {
      findMany: vi.fn(),
      updateManyAndReturn: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    storedFile: { findMany: vi.fn() },
    $transaction: vi.fn().mockResolvedValue([]),
  };

  const mockHelpdeskData = {
    deleteEndedBefore: vi.fn().mockResolvedValue({ count: 1 }),
  };

  const mockUploadsService = {
    deleteFile: vi.fn().mockResolvedValue(true),
    recoverStoryOverlay: vi.fn().mockResolvedValue('left'),
    recoverTranscode: vi.fn().mockResolvedValue(false),
    transcodeFailure: vi.fn().mockResolvedValue(null),
    isVideoQueueClear: vi.fn().mockResolvedValue(true),
  };

  const mockStripe = {
    createRefundFromCheckoutSession: vi.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EndedPromotionsService,
        MediaRecoveryService,
        DueChangesService,
        RecordRetentionService,
        // The real refund, with the provider mocked: what is refunded and
        // recorded is the one cancel and reject use.
        RefundPromotionUseCase,
        { provide: StripeRefundsService, useValue: mockStripe },
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: UploadsService, useValue: mockUploadsService },
        { provide: StoriesService, useValue: mockStories },
        { provide: PostDistributionService, useValue: mockPostDistribution },
        { provide: HelpdeskDataPort, useValue: mockHelpdeskData },
        { provide: CACHE_MANAGER, useValue: mockCache },
      ],
    }).compile();

    promotions = module.get(EndedPromotionsService);
    media = module.get(MediaRecoveryService);
    due = module.get(DueChangesService);
    retention = module.get(RecordRetentionService);
    vi.clearAllMocks();
    mockPrismaService.promotion.findMany.mockResolvedValue([]);
  });

  describe('checkExpiredPromotions', () => {
    it('should update status for expired promotions and log when count > 0', async () => {
      mockPrismaService.promotion.updateMany.mockResolvedValue({ count: 2 });

      await promotions.checkExpiredPromotions();
      expect(mockPrismaService.promotion.updateMany).toHaveBeenCalled();
    });

    it('should handle 0 count updated promotions', async () => {
      mockPrismaService.promotion.updateMany.mockResolvedValue({ count: 0 });

      await promotions.checkExpiredPromotions();
      expect(mockPrismaService.promotion.updateMany).toHaveBeenCalled();
    });

    it('should catch database errors gracefully', async () => {
      mockPrismaService.promotion.updateMany.mockRejectedValueOnce(
        new Error('DB error'),
      );
      await expect(promotions.checkExpiredPromotions()).resolves.not.toThrow();
    });

    describe('the unspent budget of a promotion ended by date', () => {
      type Row = {
        id: string;
        userId: string;
        status: string;
        endDate: Date;
        budgetCents: number;
        currency: string;
        stripePaymentIntentId: string | null;
        chargedAt: Date | null;
        refundedAt: Date | null;
        refundClaimedAt: Date | null;
        refundAttempts: number | null;
        refundSkippedAt: Date | null;
        refundSkippedReason: string | null;
        disputedAt: Date | null;
        updatedAt: Date;
      };
      const hourAgo = () => new Date(Date.now() - 60 * 60 * 1000);
      const promo = (over: Partial<Row>): Row => ({
        id: 'promo',
        userId: 'user-1',
        status: 'ACTIVE',
        endDate: hourAgo(),
        budgetCents: 0,
        currency: 'eur',
        stripePaymentIntentId: 'cs_1',
        chargedAt: new Date('2026-12-01T00:00:00Z'),
        refundedAt: null,
        refundClaimedAt: null,
        refundAttempts: null,
        refundSkippedAt: null,
        refundSkippedReason: null,
        disputedAt: null,
        updatedAt: new Date('2026-12-01T00:00:00Z'),
        ...over,
      });
      let rows: Row[];
      // Each write moves the row's updatedAt on, as the database does.
      let writes: number;
      const touched = () => new Date(Date.now() + ++writes);

      // The promotions table, held in memory: the job's own queries decide
      // which promotion is refunded, in which order.
      type Where = Record<string, any>;
      const same = (a: unknown, b: unknown) =>
        a instanceof Date && b instanceof Date
          ? a.getTime() === b.getTime()
          : a === b;
      const matches = (r: Row, w: Where): boolean =>
        Object.entries(w).every(([key, cond]) => {
          if (key === 'OR') {
            return (cond as Where[]).some((c) => matches(r, c));
          }
          const value = (r as Record<string, any>)[key];
          if (cond === null) return value === null;
          if (cond instanceof Date || typeof cond !== 'object') {
            return same(value, cond);
          }
          if ('in' in cond) return cond.in.includes(value);
          if ('notIn' in cond) return !cond.notIn.includes(value);
          if ('not' in cond) return cond.not === null && value !== null;
          return (
            (cond.lt === undefined || (value !== null && value < cond.lt)) &&
            (cond.gt === undefined || (value !== null && value > cond.gt)) &&
            (cond.gte === undefined || (value !== null && value >= cond.gte))
          );
        });

      afterEach(() => {
        vi.useRealTimers();
        mockPrismaService.$transaction.mockReset();
        mockPrismaService.$transaction.mockResolvedValue([]);
      });

      beforeEach(() => {
        // The refund's writes, run on the same table.
        mockPrismaService.$transaction.mockImplementation(
          async (fn: (tx: unknown) => unknown) => fn(mockPrismaService),
        );
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
        rows = [];
        writes = 0;
        mockSentry.captureMessage.mockClear();
        mockPrismaService.promotion.updateMany.mockImplementation(
          async ({ where, data }: { where: Where; data: Partial<Row> }) => {
            const hit = rows.filter((r) => matches(r, where));
            for (const r of hit) {
              Object.assign(r, data, { updatedAt: touched() });
            }
            return { count: hit.length };
          },
        );
        mockPrismaService.promotion.findMany.mockImplementation(
          async ({
            where,
            orderBy,
            take,
          }: {
            where: Where;
            orderBy: Partial<Record<'updatedAt' | 'endDate', 'asc'>>;
            take: number;
          }) => {
            // In the order the job asks for, oldest first.
            const [key] = Object.keys(orderBy) as ('updatedAt' | 'endDate')[];
            return rows
              .filter((r) => matches(r, where))
              .sort((a, b) => a[key].getTime() - b[key].getTime())
              .slice(0, take)
              .map((r) => ({
                id: r.id,
                status: r.status,
                refundAttempts: r.refundAttempts,
              }));
          },
        );
        mockPrismaService.promotion.findUnique.mockImplementation(
          async ({ where }: { where: { id: string } }) => {
            const row = rows.find((r) => r.id === where.id);
            return row ? { ...row } : null;
          },
        );
        mockPrismaService.promotion.update.mockImplementation(
          async ({
            where,
            data,
          }: {
            where: { id: string };
            data: Partial<Row>;
          }) =>
            Object.assign(rows.find((r) => r.id === where.id)!, data, {
              updatedAt: touched(),
            }),
        );
        // The payment: 2000 with 347 of tax inside.
        mockPrismaService.transaction.findFirst.mockResolvedValue({
          amount: 2000,
          vatCents: 347,
        });
        mockPrismaService.transaction.create.mockResolvedValue({});
        mockStripe.createRefundFromCheckoutSession.mockImplementation(
          async ({ amountInCents }: { amountInCents: number }) => ({
            id: `re_${amountInCents}`,
            amount: amountInCents,
            currency: 'eur',
          }),
        );
      });

      it('waits for the bank to settle a dispute of the payment before refunding what is left', async () => {
        rows = [promo({ id: 'held', budgetCents: 750, disputedAt: hourAgo() })];

        await promotions.checkExpiredPromotions();
        expect(rows[0].status).toBe('COMPLETED');
        expect(
          mockStripe.createRefundFromCheckoutSession,
        ).not.toHaveBeenCalled();
        expect(mockSentry.captureMessage).not.toHaveBeenCalled();

        rows[0].disputedAt = null;
        await promotions.checkExpiredPromotions();
        expect(
          mockStripe.createRefundFromCheckoutSession,
        ).toHaveBeenCalledTimes(1);
      });

      it('refunds what a promotion ended by date did not spend, once, after completing it', async () => {
        // 2000 paid, 1250 spent, 750 left.
        rows = [promo({ id: 'partial', budgetCents: 750 })];

        await promotions.checkExpiredPromotions();

        expect(rows[0].status).toBe('COMPLETED');
        expect(
          mockStripe.createRefundFromCheckoutSession,
        ).toHaveBeenCalledTimes(1);
        expect(mockStripe.createRefundFromCheckoutSession).toHaveBeenCalledWith(
          {
            checkoutSessionId: 'cs_1',
            amountInCents: 750,
            idempotencyKey: 'promotion-refund-partial',
            metadata: { promotionId: 'partial', type: 'ended-unspent' },
            oncePer: 'promotionId',
          },
        );
        // Completed before refunded: no view is charged once it is.
        expect(
          mockPrismaService.promotion.updateMany.mock.invocationCallOrder[0],
        ).toBeLessThan(
          mockStripe.createRefundFromCheckoutSession.mock
            .invocationCallOrder[0],
        );
        expect(rows[0].refundedAt).toEqual(expect.any(Date));
        expect(mockPrismaService.transaction.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            amount: -750,
            // Its share of the tax paid: 750 x 347 / 2000 = 130.1.
            vatCents: -130,
            status: 'REFUNDED',
            promotionId: 'partial',
            senderId: 'user-1',
            stripePaymentIntentId: 're_750',
          }),
        });

        // The next runs refund nothing more.
        await promotions.checkExpiredPromotions();
        await promotions.checkExpiredPromotions();
        expect(
          mockStripe.createRefundFromCheckoutSession,
        ).toHaveBeenCalledTimes(1);
        expect(mockPrismaService.transaction.create).toHaveBeenCalledTimes(1);
      });

      it('gives back all of a payment that came once the promotion had ended with its story', async () => {
        rows = [
          promo({
            id: 'late',
            status: 'PENDING',
            budgetCents: 2000,
            chargedAt: null,
          }),
        ];
        // The real handler of the payment notice, on the same table.
        mockPrismaService.transaction.findUnique.mockResolvedValue(null);
        mockPrismaService.paymentDispute.findMany.mockResolvedValue([]);
        await paymentEventServices(
          mockPrismaService as never,
        ).payments.handleCheckoutSessionCompleted({
          id: 'cs_1',
          amount_total: 2000,
          currency: 'eur',
          payment_intent: 'pi_late',
          metadata: { type: 'PROMOTION', promotionId: 'late' },
        } as never);
        // Its end is not moved by the payment: nothing shows it meanwhile, as
        // what is shown and what is charged both ask for an end to come.
        expect(rows[0].chargedAt).toEqual(expect.any(Date));
        expect(rows[0].endDate).toEqual(hourAgo());

        await promotions.checkExpiredPromotions();

        expect(rows[0].status).toBe('COMPLETED');
        expect(rows[0].refundedAt).toEqual(expect.any(Date));
        expect(
          mockStripe.createRefundFromCheckoutSession,
        ).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            checkoutSessionId: 'cs_1',
            amountInCents: 2000,
          }),
        );
        expect(mockPrismaService.transaction.create).toHaveBeenLastCalledWith({
          data: expect.objectContaining({
            amount: -2000,
            vatCents: -347,
            status: 'REFUNDED',
          }),
        });
      });

      it('refunds nothing for a promotion that spent its whole budget', async () => {
        rows = [
          promo({ id: 'spent', budgetCents: 0 }),
          // Spent in full by its views before its end date.
          promo({ id: 'spent-early', status: 'COMPLETED', budgetCents: 0 }),
        ];

        await promotions.checkExpiredPromotions();

        expect(rows[0].status).toBe('COMPLETED');
        expect(
          mockStripe.createRefundFromCheckoutSession,
        ).not.toHaveBeenCalled();
        expect(mockPrismaService.transaction.create).not.toHaveBeenCalled();
        expect(rows.every((r) => r.refundedAt === null)).toBe(true);
      });

      it('refunds nothing again for a promotion already refunded', async () => {
        const refundedAt = new Date('2026-12-04T00:00:00Z');
        rows = [promo({ id: 'refunded', budgetCents: 750, refundedAt })];

        await promotions.checkExpiredPromotions();

        expect(
          mockStripe.createRefundFromCheckoutSession,
        ).not.toHaveBeenCalled();
        expect(mockPrismaService.transaction.create).not.toHaveBeenCalled();
        expect(rows[0].refundedAt).toBe(refundedAt);
      });

      it('refunds one already refunded by the time its turn comes only once (the use case checks again)', async () => {
        rows = [promo({ id: 'raced', budgetCents: 750 })];
        // Picked while unrefunded, refunded by a cancel before its turn.
        mockPrismaService.promotion.findUnique.mockResolvedValueOnce({
          ...rows[0],
          refundedAt: new Date(),
        });

        await promotions.checkExpiredPromotions();

        expect(
          mockStripe.createRefundFromCheckoutSession,
        ).not.toHaveBeenCalled();
      });

      it('leaves alone a promotion still running and one never charged', async () => {
        rows = [
          promo({
            id: 'running',
            budgetCents: 750,
            endDate: new Date(Date.now() + 60 * 60 * 1000),
          }),
          promo({
            id: 'unpaid',
            budgetCents: 750,
            chargedAt: null,
            stripePaymentIntentId: null,
          }),
        ];

        await promotions.checkExpiredPromotions();

        expect(rows[0].status).toBe('ACTIVE');
        expect(
          mockStripe.createRefundFromCheckoutSession,
        ).not.toHaveBeenCalled();
      });

      it('refunds also a promotion that ended long ago with budget left', async () => {
        rows = [
          promo({
            id: 'ended-in-november',
            status: 'COMPLETED',
            budgetCents: 750,
            endDate: new Date('2026-11-15T00:00:00Z'),
          }),
        ];

        await promotions.checkExpiredPromotions();

        expect(mockStripe.createRefundFromCheckoutSession).toHaveBeenCalledWith(
          expect.objectContaining({
            checkoutSessionId: 'cs_1',
            amountInCents: 750,
          }),
        );
        expect(rows[0].refundedAt).toEqual(expect.any(Date));
        expect(mockPrismaService.promotion.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              OR: [
                { status: 'COMPLETED', endDate: { lt: expect.any(Date) } },
                { status: { in: ['CANCELLED', 'REJECTED'] } },
              ],
              budgetCents: { gt: 0 },
              chargedAt: { not: null },
              refundedAt: null,
              refundSkippedAt: null,
              disputedAt: null,
            },
          }),
        );
      });

      it('one refund that fails does not stop the others, is counted, and is tried again on the next run as a new try', async () => {
        rows = [
          promo({ id: 'fails', budgetCents: 300 }),
          promo({ id: 'works', budgetCents: 500 }),
        ];
        mockStripe.createRefundFromCheckoutSession.mockRejectedValueOnce(
          Object.assign(new Error('provider down'), {
            type: 'StripeConnectionError',
          }),
        );

        await expect(
          promotions.checkExpiredPromotions(),
        ).resolves.toBeUndefined();

        const fails = rows.find((r) => r.id === 'fails')!;
        expect(fails).toMatchObject({
          refundedAt: null,
          refundAttempts: 1,
          refundSkippedAt: null,
          // Let go of, so the next try can claim it.
          refundClaimedAt: null,
        });
        expect(rows.find((r) => r.id === 'works')!.refundedAt).toEqual(
          expect.any(Date),
        );

        await promotions.checkExpiredPromotions();

        expect(fails.refundedAt).toEqual(expect.any(Date));
        const keys = mockStripe.createRefundFromCheckoutSession.mock.calls.map(
          (call) => (call[0] as { idempotencyKey: string }).idempotencyKey,
        );
        expect(keys).toEqual([
          'promotion-refund-fails',
          'promotion-refund-works',
          'promotion-refund-fails-1',
        ]);
        expect(mockSentry.captureMessage).not.toHaveBeenCalled();
      });

      it('one whose payment cannot be refunded is not picked again, and staff are told once', async () => {
        rows = [
          promo({ id: 'no-payment', status: 'COMPLETED', budgetCents: 300 }),
        ];
        // The checkout has no payment to refund.
        mockStripe.createRefundFromCheckoutSession.mockResolvedValue(null);

        await promotions.checkExpiredPromotions();
        await promotions.checkExpiredPromotions();

        expect(
          mockStripe.createRefundFromCheckoutSession,
        ).toHaveBeenCalledTimes(1);
        expect(rows[0]).toMatchObject({
          refundedAt: null,
          refundSkippedAt: expect.any(Date),
          refundSkippedReason: 'skipped_unpaid',
          refundClaimedAt: null,
        });
        expect(mockSentry.captureMessage).toHaveBeenCalledTimes(1);
        expect(mockSentry.captureMessage).toHaveBeenCalledWith(
          'The unspent budget of promotion no-payment (COMPLETED) could not be refunded (skipped_unpaid); staff must refund it',
          expect.objectContaining({
            level: 'warning',
            fingerprint: ['promotion-unspent-refund-skipped', 'no-payment'],
          }),
        );
      });

      it('one whose payment holds a refund made outside (by hand) is not refunded nor picked again, and staff are told once', async () => {
        // Cancelled before the rule under the old terms; 30 of its 100 were
        // refunded by hand in the dashboard since.
        rows = [
          promo({ id: 'by-hand', status: 'CANCELLED', budgetCents: 3000 }),
        ];
        mockStripe.createRefundFromCheckoutSession.mockRejectedValue(
          new RefundedOutsideError('pi_1', 're_by_hand'),
        );

        await promotions.checkExpiredPromotions();
        await promotions.checkExpiredPromotions();

        expect(
          mockStripe.createRefundFromCheckoutSession,
        ).toHaveBeenCalledTimes(1);
        expect(mockPrismaService.transaction.create).not.toHaveBeenCalled();
        expect(rows[0]).toMatchObject({
          refundedAt: null,
          refundSkippedAt: expect.any(Date),
          refundSkippedReason: 'refunded_outside',
          refundClaimedAt: null,
          // Not a failed try.
          refundAttempts: null,
        });
        expect(mockSentry.captureMessage).toHaveBeenCalledTimes(1);
        expect(mockSentry.captureMessage).toHaveBeenCalledWith(
          'The unspent budget of promotion by-hand (CANCELLED) could not be refunded (refunded_outside); staff must refund it',
          expect.objectContaining({
            level: 'warning',
            fingerprint: ['promotion-unspent-refund-skipped', 'by-hand'],
          }),
        );
      });

      it('a refund the provider refuses for good is not tried again, and staff are told once', async () => {
        rows = [promo({ id: 'old', status: 'COMPLETED', budgetCents: 300 })];
        mockStripe.createRefundFromCheckoutSession.mockRejectedValue(
          Object.assign(new Error('Too old'), {
            type: 'StripeInvalidRequestError',
            code: 'charge_expired_for_refund',
          }),
        );

        await promotions.checkExpiredPromotions();
        await promotions.checkExpiredPromotions();

        expect(
          mockStripe.createRefundFromCheckoutSession,
        ).toHaveBeenCalledTimes(1);
        expect(rows[0]).toMatchObject({
          refundSkippedReason:
            'StripeInvalidRequestError: charge_expired_for_refund',
          refundAttempts: 1,
        });
        expect(mockSentry.captureMessage).toHaveBeenCalledTimes(1);
      });

      it('tries again a refund the provider refuses while the bank disputes the payment', async () => {
        rows = [
          promo({ id: 'disputed', status: 'COMPLETED', budgetCents: 300 }),
        ];
        mockStripe.createRefundFromCheckoutSession.mockRejectedValue(
          Object.assign(new Error('Charge is disputed'), {
            type: 'StripeInvalidRequestError',
            code: 'charge_disputed',
          }),
        );

        await promotions.checkExpiredPromotions();

        expect(rows[0]).toMatchObject({
          refundSkippedAt: null,
          refundAttempts: 1,
        });
        expect(mockSentry.captureMessage).not.toHaveBeenCalled();
      });

      it('given up while the bank disputes the payment, staff are told never to refund it besides', async () => {
        rows = [
          promo({
            id: 'disputed',
            status: 'COMPLETED',
            budgetCents: 300,
            refundAttempts: 47,
          }),
        ];
        mockStripe.createRefundFromCheckoutSession.mockRejectedValue(
          Object.assign(new Error('Charge is disputed'), {
            type: 'StripeInvalidRequestError',
            code: 'charge_disputed',
          }),
        );

        await promotions.checkExpiredPromotions();

        expect(mockSentry.captureMessage).toHaveBeenCalledTimes(1);
        expect(mockSentry.captureMessage).toHaveBeenCalledWith(
          expect.stringContaining('never refund it besides'),
          expect.anything(),
        );
      });

      it('a refund that keeps failing is given up after the last try, and staff are told once', async () => {
        rows = [
          promo({
            id: 'flaky',
            status: 'COMPLETED',
            budgetCents: 300,
            refundAttempts: 47,
          }),
        ];
        mockStripe.createRefundFromCheckoutSession.mockRejectedValue(
          Object.assign(new Error('provider down'), {
            type: 'StripeConnectionError',
          }),
        );

        await promotions.checkExpiredPromotions();
        await promotions.checkExpiredPromotions();

        expect(rows[0]).toMatchObject({
          refundAttempts: 48,
          refundSkippedAt: expect.any(Date),
          refundSkippedReason: 'StripeConnectionError',
        });
        expect(
          mockStripe.createRefundFromCheckoutSession,
        ).toHaveBeenCalledTimes(1);
        expect(mockSentry.captureMessage).toHaveBeenCalledTimes(1);
      });

      it('tells staff nothing more about one another path left to them meanwhile', async () => {
        rows = [
          promo({ id: 'no-payment', status: 'COMPLETED', budgetCents: 300 }),
        ];
        // While the provider answers, a staff reject meets its payment's
        // refund made by hand and leaves it to staff, telling them.
        mockStripe.createRefundFromCheckoutSession.mockImplementation(
          async () => {
            Object.assign(rows[0], {
              refundSkippedAt: new Date(),
              refundSkippedReason: 'refunded_outside',
            });
            return null;
          },
        );

        await promotions.checkExpiredPromotions();

        expect(rows[0].refundSkippedReason).toBe('refunded_outside');
        expect(mockSentry.captureMessage).not.toHaveBeenCalled();
      });

      it('refunds nothing, and does not fail the job, when the promotions cannot be read', async () => {
        rows = [promo({ id: 'partial', budgetCents: 750 })];
        mockPrismaService.promotion.findMany.mockRejectedValueOnce(
          new Error('DB down'),
        );

        await expect(
          promotions.checkExpiredPromotions(),
        ).resolves.toBeUndefined();

        expect(
          mockStripe.createRefundFromCheckoutSession,
        ).not.toHaveBeenCalled();
        expect(rows[0].refundedAt).toBeNull();
      });

      it('a failed try whose count cannot be written, or whose giving up cannot be recorded, is tried again on the next run, staff not told', async () => {
        rows = [
          promo({ id: 'flaky', status: 'COMPLETED', budgetCents: 300 }),
          promo({
            id: 'last',
            status: 'COMPLETED',
            budgetCents: 300,
            refundAttempts: 47,
          }),
        ];
        mockStripe.createRefundFromCheckoutSession.mockRejectedValue(
          Object.assign(new Error('provider down'), {
            type: 'StripeConnectionError',
          }),
        );
        const table =
          mockPrismaService.promotion.updateMany.getMockImplementation()!;
        // The writes of the count, and of giving up, fail; the rest is kept.
        mockPrismaService.promotion.updateMany.mockImplementation(
          async (args: { data: Partial<Row> }) => {
            if (args.data.refundAttempts !== undefined) {
              throw new Error('DB down');
            }
            return table(args);
          },
        );

        await expect(
          promotions.checkExpiredPromotions(),
        ).resolves.toBeUndefined();

        expect(rows[0]).toMatchObject({
          refundAttempts: null,
          refundSkippedAt: null,
          refundClaimedAt: null,
        });
        expect(rows[1]).toMatchObject({
          refundAttempts: 47,
          refundSkippedAt: null,
          refundClaimedAt: null,
        });
        expect(mockSentry.captureMessage).not.toHaveBeenCalled();

        // Next run: both tried again.
        await promotions.checkExpiredPromotions();
        expect(
          mockStripe.createRefundFromCheckoutSession,
        ).toHaveBeenCalledTimes(4);
      });

      it('promotions that keep failing never hold up one that ended later', async () => {
        // A full run of promotions whose refund keeps failing, older than
        // the one that ends now.
        rows = Array.from({ length: 50 }, (_, i) =>
          promo({
            id: `stuck-${i}`,
            status: 'COMPLETED',
            budgetCents: 300,
            endDate: new Date('2026-12-06T00:00:00Z'),
            updatedAt: new Date(
              `2026-12-06T00:00:${String(i).padStart(2, '0')}Z`,
            ),
          }),
        );
        rows.push(promo({ id: 'fresh', budgetCents: 500 }));
        mockStripe.createRefundFromCheckoutSession.mockImplementation(
          async ({
            amountInCents,
            metadata,
          }: {
            amountInCents: number;
            metadata: { promotionId: string };
          }) => {
            if (metadata.promotionId.startsWith('stuck')) {
              throw Object.assign(new Error('provider down'), {
                type: 'StripeConnectionError',
              });
            }
            return { id: 're_fresh', amount: amountInCents, currency: 'eur' };
          },
        );

        await promotions.checkExpiredPromotions();
        await promotions.checkExpiredPromotions();

        expect(rows.find((r) => r.id === 'fresh')!.refundedAt).toEqual(
          expect.any(Date),
        );
      });

      it('refunds a cancelled or rejected one left unrefunded, once its other try has let go of it', async () => {
        // A double tap on cancel: the first tap held the refund, the second
        // found it held and cancelled; the first one's provider call then
        // failed and let go. A staff reject the same way.
        rows = [
          promo({
            id: 'cancelled',
            status: 'CANCELLED',
            budgetCents: 750,
            endDate: hourAgo(),
          }),
          promo({
            id: 'rejected',
            status: 'REJECTED',
            budgetCents: 400,
            // A rejection leaves the end date it had, still ahead.
            endDate: new Date(Date.now() + 24 * 60 * 60 * 1000),
            // Still held by the reject's own try.
            refundClaimedAt: new Date(Date.now() - 60 * 1000),
          }),
          // Neither one never charged nor one refunded already.
          promo({
            id: 'cancelled-unpaid',
            status: 'CANCELLED',
            budgetCents: 750,
            chargedAt: null,
            stripePaymentIntentId: null,
          }),
          promo({
            id: 'rejected-refunded',
            status: 'REJECTED',
            budgetCents: 750,
            refundedAt: new Date('2026-12-04T00:00:00Z'),
          }),
        ];

        await promotions.checkExpiredPromotions();

        // The held one is left to the try that holds it.
        expect(
          mockStripe.createRefundFromCheckoutSession,
        ).toHaveBeenCalledTimes(1);
        expect(mockStripe.createRefundFromCheckoutSession).toHaveBeenCalledWith(
          expect.objectContaining({
            amountInCents: 750,
            idempotencyKey: 'promotion-refund-cancelled',
            metadata: { promotionId: 'cancelled', type: 'user-cancel' },
          }),
        );
        expect(rows[0]).toMatchObject({
          status: 'CANCELLED',
          refundedAt: expect.any(Date),
        });
        expect(rows[1].refundedAt).toBeNull();

        // That try failed and let go of it: the next run refunds it.
        rows[1].refundClaimedAt = null;
        await promotions.checkExpiredPromotions();

        expect(mockStripe.createRefundFromCheckoutSession).toHaveBeenCalledWith(
          expect.objectContaining({
            amountInCents: 400,
            idempotencyKey: 'promotion-refund-rejected',
            metadata: { promotionId: 'rejected', type: 'admin-reject' },
          }),
        );
        expect(rows[1]).toMatchObject({
          status: 'REJECTED',
          refundedAt: expect.any(Date),
        });
        expect(
          mockStripe.createRefundFromCheckoutSession,
        ).toHaveBeenCalledTimes(2);
        expect(mockPrismaService.transaction.create).toHaveBeenCalledTimes(2);
        expect(rows[2].refundedAt).toBeNull();
      });
    });
  });

  describe('cleanupOldSearchHistory', () => {
    it('should delete old search history and log when count > 0', async () => {
      mockPrismaService.searchHistory.deleteMany.mockResolvedValue({
        count: 5,
      });

      await retention.cleanupOldSearchHistory();
      expect(mockPrismaService.searchHistory.deleteMany).toHaveBeenCalledWith({
        where: {
          OR: [
            { expiresAt: { not: null, lte: expect.any(Date) } },
            { expiresAt: null, createdAt: { lt: expect.any(Date) } },
          ],
        },
      });
    });

    it('should handle 0 count deleted records', async () => {
      mockPrismaService.searchHistory.deleteMany.mockResolvedValue({
        count: 0,
      });
      await retention.cleanupOldSearchHistory();
      expect(mockPrismaService.searchHistory.deleteMany).toHaveBeenCalled();
    });

    it('should catch errors gracefully', async () => {
      mockPrismaService.searchHistory.deleteMany.mockRejectedValueOnce(
        new Error('DB error'),
      );
      await expect(retention.cleanupOldSearchHistory()).resolves.not.toThrow();
    });
  });

  describe('purgeOldResolvedReports', () => {
    it('should delete old resolved and rejected reports', async () => {
      mockPrismaService.report.deleteMany.mockResolvedValue({ count: 3 });

      await retention.purgeOldResolvedReports();
      expect(mockPrismaService.report.deleteMany).toHaveBeenCalledWith({
        where: {
          status: { in: ['RESOLVED', 'REJECTED'] },
          OR: [
            { resolvedAt: { not: null, lt: expect.any(Date) } },
            { resolvedAt: null, updatedAt: { lt: expect.any(Date) } },
          ],
        },
      });
    });

    it('should handle count = 0', async () => {
      mockPrismaService.report.deleteMany.mockResolvedValue({ count: 0 });
      await retention.purgeOldResolvedReports();
      expect(mockPrismaService.report.deleteMany).toHaveBeenCalled();
    });

    it('should catch errors gracefully', async () => {
      mockPrismaService.report.deleteMany.mockRejectedValueOnce(
        new Error('DB error'),
      );
      await expect(retention.purgeOldResolvedReports()).resolves.not.toThrow();
    });
  });

  describe('purgeOldWebhookEvents', () => {
    it('should delete webhook events older than 30 days', async () => {
      mockPrismaService.webhookEvent.deleteMany.mockResolvedValue({
        count: 10,
      });

      await retention.purgeOldWebhookEvents();
      expect(mockPrismaService.webhookEvent.deleteMany).toHaveBeenCalledWith({
        where: {
          createdAt: { lt: expect.any(Date) },
        },
      });
    });

    it('should handle count = 0', async () => {
      mockPrismaService.webhookEvent.deleteMany.mockResolvedValue({ count: 0 });
      await retention.purgeOldWebhookEvents();
      expect(mockPrismaService.webhookEvent.deleteMany).toHaveBeenCalled();
    });

    it('should catch errors gracefully', async () => {
      mockPrismaService.webhookEvent.deleteMany.mockRejectedValueOnce(
        new Error('DB error'),
      );
      await expect(retention.purgeOldWebhookEvents()).resolves.not.toThrow();
    });
  });

  describe('liftExpiredSuspensions', () => {
    it('should return early when no expired suspensions found', async () => {
      mockPrismaService.profile.findMany.mockResolvedValue([]);

      await due.liftExpiredSuspensions();
      expect(mockPrismaService.profile.findMany).toHaveBeenCalled();
      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
    });

    it('should lift expired suspensions and reactivate users in transaction', async () => {
      mockPrismaService.profile.findMany.mockResolvedValue([
        { id: 'prof-1', userId: 'user-1' },
        { id: 'prof-2', userId: 'user-1' },
      ]);
      mockPrismaService.profile.updateMany.mockReturnValue(
        'updateProfilesQuery',
      );
      mockPrismaService.user.updateMany.mockReturnValue('updateUsersQuery');

      await due.liftExpiredSuspensions();
      expect(mockPrismaService.$transaction).toHaveBeenCalled();
    });

    // The cached public view of each Profile of those accounts still said
    // suspended until it expired.
    it('drops the cached public profile of every Profile of each account', async () => {
      mockPrismaService.profile.findMany
        .mockResolvedValueOnce([{ id: 'prof-1', userId: 'user-1' }])
        .mockResolvedValueOnce([{ username: 'Ana' }, { username: 'ana.shop' }]);

      await due.liftExpiredSuspensions();

      expect(mockPrismaService.profile.findMany).toHaveBeenLastCalledWith({
        where: { userId: 'user-1' },
        select: { username: true },
      });
      expect(mockCache.del.mock.calls).toEqual([
        ['profile:ana'],
        ['profile:ana.shop'],
        // A Profile whose suspension ends may be listed again.
        [SITEMAP_GENERATION_KEY],
      ]);
    });

    it('should catch errors gracefully', async () => {
      mockPrismaService.profile.findMany.mockRejectedValueOnce(
        new Error('DB error'),
      );
      await expect(due.liftExpiredSuspensions()).resolves.not.toThrow();
    });
  });

  describe('publishScheduledPosts', () => {
    beforeEach(() => {
      mockPrismaService.$transaction.mockImplementation(
        async (fn: (tx: unknown) => unknown) => fn(mockPrismaService),
      );
    });

    afterEach(() => {
      mockPrismaService.$transaction.mockReset();
      mockPrismaService.$transaction.mockResolvedValue([]);
    });

    it('should return early when no scheduled posts or stories exist', async () => {
      mockPrismaService.post.findMany.mockResolvedValue([]);
      mockPrismaService.story.findMany.mockResolvedValue([]);

      await due.publishScheduledPosts();
      expect(mockPrismaService.post.updateMany).not.toHaveBeenCalled();
      expect(mockPrismaService.story.updateMany).not.toHaveBeenCalled();
    });

    it('should publish scheduled posts and stories', async () => {
      mockPrismaService.post.findMany.mockResolvedValue([{ id: 'post-1' }]);
      mockPrismaService.story.findMany.mockResolvedValue([
        { id: 'story-1', lastsHours: 48 },
      ]);
      mockPrismaService.post.updateMany.mockResolvedValue({ count: 1 });
      mockPrismaService.story.updateMany.mockResolvedValue({ count: 1 });

      await due.publishScheduledPosts();

      // The story lasts what it was scheduled with, from its publication.
      const { createdAt, expiresAt } =
        mockPrismaService.story.updateMany.mock.calls.at(-1)?.[0].data ?? {};
      expect(expiresAt.getTime() - createdAt.getTime()).toBe(
        48 * 60 * 60 * 1000,
      );

      // One its author deleted waits in Recently deleted, unpublished.
      expect(
        mockPrismaService.post.findMany.mock.calls.at(-1)?.[0].where,
      ).toMatchObject({ scheduledStatus: 'SCHEDULED', deletedAt: null });
      expect(
        mockPrismaService.story.findMany.mock.calls.at(-1)?.[0].where,
      ).toMatchObject({ scheduledStatus: 'SCHEDULED', deletedAt: null });
      expect(mockPrismaService.post.updateMany).toHaveBeenCalledWith({
        where: { id: 'post-1', scheduledStatus: 'SCHEDULED', deletedAt: null },
        data: expect.objectContaining({
          scheduledStatus: 'PUBLISHED',
          createdAt: expect.any(Date),
        }),
      });
      // It reaches feeds, tells its mentions and is moderated, as a post
      // shared at once.
      expect(mockPostDistribution.recordPublished).toHaveBeenCalledWith(
        mockPrismaService,
        'post-1',
        { moderationUnchecked: true, wasScheduled: true },
      );
      expect(mockPostDistribution.sendRecorded).toHaveBeenCalledTimes(1);
      expect(mockPrismaService.story.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'story-1',
          scheduledStatus: 'SCHEDULED',
          deletedAt: null,
        },
        data: expect.objectContaining({
          scheduledStatus: 'PUBLISHED',
          expiresAt: expect.any(Date),
        }),
      });
      // Its mentions are told and it is moderated, as on sharing at once.
      expect(mockStories.announcePublished).toHaveBeenCalledWith('story-1');
    });

    it('announces a story only on the server that published it, and goes on when announcing fails', async () => {
      mockPrismaService.post.findMany.mockResolvedValue([]);
      mockPrismaService.story.findMany.mockResolvedValue([
        { id: 'taken' },
        { id: 'mine' },
      ]);
      mockPrismaService.story.updateMany
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 1 });
      mockStories.announcePublished.mockRejectedValueOnce(new Error('queue'));

      await expect(due.publishScheduledPosts()).resolves.toBeUndefined();

      expect(mockStories.announcePublished).toHaveBeenCalledTimes(1);
      expect(mockStories.announcePublished).toHaveBeenCalledWith('mine');
    });

    it('sends a post out only on the server that published it, and goes on when one cannot be published', async () => {
      mockPrismaService.post.findMany.mockResolvedValue([
        { id: 'taken' },
        { id: 'first' },
        { id: 'second' },
      ]);
      mockPrismaService.story.findMany.mockResolvedValue([]);
      mockPrismaService.post.updateMany
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 1 });
      mockPostDistribution.recordPublished.mockRejectedValueOnce(
        new Error('database'),
      );

      await expect(due.publishScheduledPosts()).resolves.toBeUndefined();

      expect(
        mockPostDistribution.recordPublished.mock.calls.map(([, id]) => id),
      ).toEqual(['first', 'second']);
    });

    it('should catch errors gracefully', async () => {
      mockPrismaService.post.findMany.mockRejectedValueOnce(
        new Error('DB error'),
      );
      await expect(due.publishScheduledPosts()).resolves.not.toThrow();
    });
  });

  describe('purgeExpiredRecords', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const now = new Date('2026-10-06T03:00:00.000Z');

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(now);
      mockPrismaService.promotion.findMany.mockResolvedValue([]);
      mockPrismaService.serverTaskRun.findMany.mockResolvedValue([]);
      for (const model of [
        'notification',
        'appeal',
        'adminAuditLog',
        'secondStepReset',
        'dataExportRequest',
        'companyVerification',
        'waitlist',
        'serverTaskRun',
        'adCampaignPayment',
        'promotion',
        'adConsentProof',
        'outboxEvent',
      ] as const) {
        mockPrismaService[model].deleteMany.mockResolvedValue({ count: 1 });
      }
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('applies each retention period', async () => {
      const twoYears = new Date(now.getTime() - 730 * DAY);

      await retention.purgeExpiredRecords();

      expect(mockPrismaService.notification.deleteMany).toHaveBeenCalledWith({
        where: {
          read: true,
          createdAt: { lt: new Date(now.getTime() - 90 * DAY) },
        },
      });
      // Tickets are the Help Desk's: it is asked to delete the ended ones.
      expect(mockHelpdeskData.deleteEndedBefore).toHaveBeenCalledWith(twoYears);
      expect(mockPrismaService.appeal.deleteMany).toHaveBeenCalledWith({
        where: {
          status: { in: ['APPROVED', 'REJECTED', 'WITHDRAWN'] },
          OR: [
            { resolvedAt: { lt: twoYears } },
            { resolvedAt: null, updatedAt: { lt: twoYears } },
          ],
        },
      });
      expect(mockPrismaService.adminAuditLog.deleteMany).toHaveBeenCalledWith({
        where: { createdAt: { lt: twoYears } },
      });
      // Never one that goes on: it has no end.
      expect(mockPrismaService.secondStepReset.deleteMany).toHaveBeenCalledWith(
        { where: { endedAt: { lt: twoYears } } },
      );
      // Of the emails kept in the outbox, only those of a second step reset,
      // sent or given up: no other is anybody's to delete here.
      const emails = mockPrismaService.outboxEvent.deleteMany.mock.calls
        .map(([args]) => args)
        .filter((args) => /email/i.test(JSON.stringify(args)));
      expect(emails).toEqual([
        {
          where: {
            status: { in: ['PUBLISHED', 'FAILED'] },
            queueName: 'email-processing',
            options: {
              path: ['jobId'],
              string_starts_with: 'second-step-reset-',
            },
            updatedAt: { lt: new Date(now.getTime() - 7 * DAY) },
          },
        },
      ]);
      expect(
        mockPrismaService.dataExportRequest.deleteMany,
      ).toHaveBeenCalledWith({
        where: {
          status: 'FAILED',
          createdAt: { lt: new Date(now.getTime() - 7 * DAY) },
        },
      });
      // What each post left to do, once it is done; nothing of others.
      expect(mockPrismaService.outboxEvent.deleteMany).toHaveBeenCalledWith({
        where: {
          status: 'PUBLISHED',
          eventName: { in: ['post-published', 'cover'] },
          publishedAt: { lt: new Date(now.getTime() - 7 * DAY) },
        },
      });
      // Each proof says itself how long it is kept.
      expect(mockPrismaService.adConsentProof.deleteMany).toHaveBeenCalledWith({
        where: { eraseAfter: { lt: now } },
      });
      // Only what was closed unpaid: one still open may have been paid, and
      // the rest is evidence of a sale.
      expect(
        mockPrismaService.adCampaignPayment.deleteMany,
      ).toHaveBeenCalledWith({
        where: {
          status: 'CANCELLED',
          createdAt: { lt: new Date(now.getTime() - 30 * DAY) },
        },
      });
      // Never one of an account that exists, nor one still owed.
      expect(mockPrismaService.promotion.deleteMany).toHaveBeenCalledWith({
        where: {
          userId: null,
          OR: [
            { refundedAt: { lt: new Date(now.getTime() - 90 * DAY) } },
            { id: { in: [] }, refundedAt: null, refundSkippedAt: null },
          ],
        },
      });
    });

    it('deletes of the disputed promotions without an owner only those the bank took back whole', async () => {
      mockPrismaService.promotion.findMany.mockResolvedValue([
        { id: 'taken-back' },
        { id: 'still-disputed' },
      ]);
      mockPrismaService.transaction.findMany.mockResolvedValue([
        { promotionId: 'taken-back' },
      ]);

      await retention.purgeExpiredRecords();

      expect(mockPrismaService.promotion.findMany).toHaveBeenCalledWith({
        where: {
          userId: null,
          disputedAt: { lt: new Date(now.getTime() - 730 * DAY) },
          refundedAt: null,
          refundSkippedAt: null,
        },
        select: { id: true },
      });
      expect(mockPrismaService.transaction.findMany).toHaveBeenCalledWith({
        where: {
          promotionId: { in: ['taken-back', 'still-disputed'] },
          amount: { gt: 0 },
          status: 'REFUNDED',
        },
        select: { promotionId: true },
      });
      const { where } = mockPrismaService.promotion.deleteMany.mock.calls[0][0];
      expect(where.OR[1]).toEqual({
        id: { in: ['taken-back'] },
        refundedAt: null,
        refundSkippedAt: null,
      });
    });

    it('never deletes unread notifications, open tickets or pending appeals', async () => {
      await retention.purgeExpiredRecords();

      expect(
        mockPrismaService.notification.deleteMany.mock.calls[0][0].where.read,
      ).toBe(true);
      expect(mockPrismaService.supportTicket.deleteMany).not.toHaveBeenCalled();
      expect(
        mockPrismaService.appeal.deleteMany.mock.calls[0][0].where.status,
      ).toEqual({ in: ['APPROVED', 'REJECTED', 'WITHDRAWN'] });
    });

    it("deletes the results of the server's tasks after 90 days, of those that still work", async () => {
      mockPrismaService.serverTaskRun.findMany.mockResolvedValue([
        { task: 'DATABASE_BACKUP' },
      ]);
      await retention.purgeExpiredRecords();

      const cutoff = new Date(now.getTime() - 90 * DAY);
      expect(mockPrismaService.serverTaskRun.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { outcome: 'WORKED', finishedAt: { gte: cutoff } },
        }),
      );
      expect(mockPrismaService.serverTaskRun.deleteMany).toHaveBeenCalledWith({
        where: {
          task: { in: ['DATABASE_BACKUP'] },
          finishedAt: { lt: cutoff },
        },
      });
    });

    it('deletes an email on the Waitlist 12 months after it was left', async () => {
      vi.setSystemTime(new Date('2027-05-10T03:00:00Z'));
      await retention.purgeExpiredRecords();
      expect(mockPrismaService.waitlist.deleteMany).toHaveBeenCalledWith({
        where: { createdAt: { lt: new Date('2026-05-10T03:00:00Z') } },
      });
    });

    it('one failing job does not stop the others', async () => {
      mockPrismaService.notification.deleteMany.mockRejectedValueOnce(
        new Error('db'),
      );

      await retention.purgeExpiredRecords();

      expect(mockPrismaService.adminAuditLog.deleteMany).toHaveBeenCalled();
      expect(mockPrismaService.dataExportRequest.deleteMany).toHaveBeenCalled();
      expect(
        mockPrismaService.companyVerification.deleteMany,
      ).toHaveBeenCalledTimes(5);
    });

    // As the Privacy Policy says: a draft goes 30 days after it last changed,
    // a rejected or withdrawn application 12 months after its decision or
    // withdrawal, and an approved one 12 months after it ends. The
    // applications are kept in memory and each write applies the filter the
    // job sends, so what is checked is which rows it picks.
    describe('company verification applications', () => {
      type Row = {
        id: string;
        status: string;
        updatedAt: Date;
        decidedAt: Date | null;
        withdrawnAt: Date | null;
        endedAt: Date | null;
        profileId: string | null;
        // Of its Profile, null when it is gone.
        accountType: string | null;
      };
      type Where = Record<string, unknown>;
      let table: Row[];

      // As the database compares: nothing is less than, among or different
      // from a value that is not there.
      const matches = (row: Row, where: Where): boolean =>
        Object.entries(where).every(([field, condition]) => {
          if (field === 'OR') {
            return (condition as Where[]).some((branch) =>
              matches(row, branch),
            );
          }
          if (field === 'profile') {
            const { is } = condition as { is: Where };
            return row.profileId !== null && matches(row, is);
          }
          const value = row[field as keyof Row];
          if (condition && typeof condition === 'object') {
            return Object.entries(condition).every(([operator, against]) => {
              if (operator === 'not' && against === null) return value !== null;
              if (value === null) return false;
              switch (operator) {
                case 'lt':
                  return value < against;
                case 'not':
                  return value !== against;
                case 'notIn':
                  return !against.includes(value);
                default:
                  throw new Error(`Unknown filter ${operator}`);
              }
            });
          }
          return value === condition;
        });

      const daysBefore = (days: number) => new Date(now.getTime() - days * DAY);
      // 12 months before now, give or take whole days.
      const monthsBefore = (months: number, plusDays: number) => {
        const date = new Date(now);
        date.setUTCMonth(date.getUTCMonth() - months);
        return new Date(date.getTime() - plusDays * DAY);
      };
      const row = (id: string, status: string, at: Partial<Row>): Row => ({
        id,
        status,
        updatedAt: now,
        decidedAt: null,
        withdrawnAt: null,
        endedAt: null,
        profileId: `profile-of-${id}`,
        accountType: 'BUSINESS',
        ...at,
      });
      const kept = () => table.map((r) => r.id).sort();

      beforeEach(() => {
        mockPrismaService.companyVerification.deleteMany.mockImplementation(
          async ({ where }: { where: Where }) => {
            const before = table.length;
            table = table.filter((r) => !matches(r, where));
            return { count: before - table.length };
          },
        );
        mockPrismaService.companyVerification.updateMany.mockImplementation(
          async ({ where, data }: { where: Where; data: Partial<Row> }) => {
            const picked = table.filter((r) => matches(r, where));
            for (const one of picked) Object.assign(one, data);
            return { count: picked.length };
          },
        );
      });

      it('deletes a draft changed 31 days ago and keeps one changed 29 days ago', async () => {
        table = [
          row('old-draft', 'DRAFT', { updatedAt: daysBefore(31) }),
          row('recent-draft', 'DRAFT', { updatedAt: daysBefore(29) }),
        ];

        await retention.purgeExpiredRecords();

        expect(kept()).toEqual(['recent-draft']);
      });

      it('deletes a rejected one decided 12 months and a day ago and keeps one decided 12 months less a day ago', async () => {
        table = [
          row('old-rejected', 'REJECTED', {
            decidedAt: monthsBefore(12, 1),
            updatedAt: daysBefore(1),
          }),
          row('recent-rejected', 'REJECTED', {
            decidedAt: monthsBefore(12, -1),
            updatedAt: daysBefore(400),
          }),
        ];

        await retention.purgeExpiredRecords();

        expect(kept()).toEqual(['recent-rejected']);
      });

      it('deletes a withdrawn one withdrawn 12 months and a day ago and keeps one withdrawn 12 months less a day ago', async () => {
        table = [
          row('old-withdrawn', 'WITHDRAWN', {
            withdrawnAt: monthsBefore(12, 1),
            updatedAt: daysBefore(1),
          }),
          row('recent-withdrawn', 'WITHDRAWN', {
            withdrawnAt: monthsBefore(12, -1),
            updatedAt: daysBefore(400),
          }),
        ];

        await retention.purgeExpiredRecords();

        expect(kept()).toEqual(['recent-withdrawn']);
      });

      // A withdrawal written with no withdrawnAt (by code older than the
      // column, after the migration's one-time backfill or a rollback) is
      // judged by updatedAt, never earlier than the withdrawal.
      it('judges a withdrawn one with no withdrawal date by when it last changed', async () => {
        table = [
          row('old-undated-withdrawn', 'WITHDRAWN', {
            updatedAt: monthsBefore(12, 1),
          }),
          row('recent-undated-withdrawn', 'WITHDRAWN', {
            updatedAt: monthsBefore(12, -1),
          }),
        ];

        await retention.purgeExpiredRecords();

        expect(kept()).toEqual(['recent-undated-withdrawn']);
      });

      // 12 calendar months, not 365 days: on 29 February 2028 the cutoff is
      // 28 February 2027 (there is no 29th), and 365 days before it would be
      // 1 March 2027, a day early.
      it('counts 12 calendar months on a leap day, ending on the last day of February', async () => {
        vi.setSystemTime(new Date('2028-02-29T03:00:00.000Z'));
        const beforeCutoff = new Date('2027-02-28T02:00:00.000Z');
        const afterCutoff = new Date('2027-03-01T01:00:00.000Z');
        table = [
          row('rejected-before', 'REJECTED', { decidedAt: beforeCutoff }),
          row('rejected-after', 'REJECTED', { decidedAt: afterCutoff }),
          row('withdrawn-before', 'WITHDRAWN', { withdrawnAt: beforeCutoff }),
          row('withdrawn-after', 'WITHDRAWN', { withdrawnAt: afterCutoff }),
        ];

        await retention.purgeExpiredRecords();

        expect(kept()).toEqual(['rejected-after', 'withdrawn-after']);
      });

      it('never deletes one that stands or one waiting for staff, however old', async () => {
        const longAgo = daysBefore(3650);
        table = ['APPROVED', 'PENDING'].map((status) =>
          row(status, status, {
            updatedAt: longAgo,
            decidedAt: status === 'PENDING' ? null : longAgo,
          }),
        );

        await retention.purgeExpiredRecords();

        expect(kept()).toEqual(['APPROVED', 'PENDING']);
        expect(table.map((r) => r.endedAt)).toEqual([null, null]);
      });

      it('deletes an approved one 12 months after it ended, whatever ended it', async () => {
        const ended = { endedAt: monthsBefore(12, 1) };
        const endedLater = { endedAt: monthsBefore(12, -1) };
        const gone = { profileId: null, accountType: null };
        table = [
          row('old-replaced', 'REPLACED', ended),
          row('recent-replaced', 'REPLACED', endedLater),
          row('old-without-account', 'APPROVED', { ...gone, ...ended }),
          row('recent-without-account', 'APPROVED', { ...gone, ...endedLater }),
          row('old-personal', 'APPROVED', {
            accountType: 'PERSONAL',
            ...ended,
          }),
          row('recent-personal', 'APPROVED', {
            accountType: 'PERSONAL',
            ...endedLater,
          }),
        ];

        await retention.purgeExpiredRecords();

        expect(kept()).toEqual([
          'recent-personal',
          'recent-replaced',
          'recent-without-account',
        ]);
      });

      it('one ends the day its Profile is found gone or of another kind, and the day already written stays', async () => {
        const before = daysBefore(40);
        table = [
          row('creator', 'APPROVED', { accountType: 'CREATOR' }),
          row('gone', 'APPROVED', { profileId: null, accountType: null }),
          row('ended', 'APPROVED', {
            accountType: 'PERSONAL',
            endedAt: before,
          }),
        ];

        await retention.purgeExpiredRecords();

        expect(table.map((r) => r.endedAt)).toEqual([now, now, before]);
      });

      it('one whose Profile is a Business Profile again stands again, however long ago it ended', async () => {
        table = [
          row('back', 'APPROVED', { endedAt: monthsBefore(13, 0) }),
          // Its place was taken: the Profile coming back does not matter.
          row('replaced', 'REPLACED', { endedAt: monthsBefore(11, 0) }),
        ];

        await retention.purgeExpiredRecords();

        expect(kept()).toEqual(['back', 'replaced']);
        expect(table[0].endedAt).toBeNull();
        expect(table[1].endedAt).toEqual(monthsBefore(11, 0));
      });

      it('when what ended cannot be written down, one that stands again is still not deleted', async () => {
        mockPrismaService.companyVerification.updateMany.mockRejectedValue(
          new Error('db'),
        );
        table = [
          row('back', 'APPROVED', { endedAt: monthsBefore(13, 0) }),
          row('old-draft', 'DRAFT', { updatedAt: daysBefore(31) }),
        ];

        await retention.purgeExpiredRecords();

        expect(kept()).toEqual(['back']);
      });

      it('judges a replaced one with no date by when it last changed', async () => {
        table = [
          row('old-undated', 'REPLACED', { updatedAt: monthsBefore(12, 1) }),
          row('recent-undated', 'REPLACED', {
            updatedAt: monthsBefore(12, -1),
          }),
        ];

        await retention.purgeExpiredRecords();

        expect(kept()).toEqual(['recent-undated']);
      });

      it('deletes at once what was not approved and lost its Profile', async () => {
        table = ['DRAFT', 'PENDING', 'REJECTED', 'WITHDRAWN', 'APPROVED'].map(
          (status) =>
            row(status, status, {
              profileId: null,
              accountType: null,
              decidedAt: now,
              withdrawnAt: now,
            }),
        );

        await retention.purgeExpiredRecords();

        expect(kept()).toEqual(['APPROVED']);
      });

      it('one kind that fails does not stop the other kinds', async () => {
        table = [
          row('old-draft', 'DRAFT', { updatedAt: daysBefore(31) }),
          row('old-rejected', 'REJECTED', { decidedAt: monthsBefore(12, 1) }),
          row('old-withdrawn', 'WITHDRAWN', {
            withdrawnAt: monthsBefore(12, 1),
          }),
        ];
        mockPrismaService.companyVerification.deleteMany.mockRejectedValueOnce(
          new Error('db'),
        );

        await retention.purgeExpiredRecords();

        // The drafts' delete failed; the rejected and withdrawn ones went.
        expect(kept()).toEqual(['old-draft']);
      });

      it('logs only how many it deleted, never an application', async () => {
        const log = vi.spyOn(
          (retention as unknown as { logger: Logger }).logger,
          'log',
        );
        table = [row('app-secret-id', 'DRAFT', { updatedAt: daysBefore(31) })];

        await retention.purgeExpiredRecords();

        expect(log).toHaveBeenCalledWith(
          'Purged 1 company verification drafts.',
        );
        for (const [message] of log.mock.calls) {
          expect(String(message)).not.toContain('app-secret-id');
        }
      });
    });
  });

  describe('erasePlaintextIps', () => {
    it('erases sign-up IPs older than 90 days and last IPs recorded over 90 days ago or never dated', async () => {
      vi.useFakeTimers();
      const now = new Date('2026-10-06T03:00:00.000Z');
      vi.setSystemTime(now);
      const cutoff = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
      mockPrismaService.user.updateMany
        .mockResolvedValueOnce({ count: 2 })
        .mockResolvedValueOnce({ count: 3 });

      await retention.erasePlaintextIps();

      expect(mockPrismaService.user.updateMany).toHaveBeenNthCalledWith(1, {
        where: { signupIp: { not: null }, createdAt: { lt: cutoff } },
        data: { signupIp: null },
      });
      expect(mockPrismaService.user.updateMany).toHaveBeenNthCalledWith(2, {
        where: {
          lastIp: { not: null },
          OR: [{ lastIpAt: null }, { lastIpAt: { lt: cutoff } }],
        },
        data: { lastIp: null, lastIpAt: null },
      });
      vi.useRealTimers();
    });

    it('logs and continues when the update fails', async () => {
      mockPrismaService.user.updateMany.mockRejectedValueOnce(new Error('db'));
      await expect(retention.erasePlaintextIps()).resolves.toBeUndefined();
    });
  });

  describe('purgeExpiredStrikeRecords', () => {
    it('deletes records expired over 12 months ago, keeping causes of restrictions in force', async () => {
      vi.useFakeTimers();
      const now = new Date('2026-10-06T03:00:00.000Z');
      vi.setSystemTime(now);
      mockPrismaService.profile.findMany.mockResolvedValue([
        { banStrikeId: 's-ban', suspensionStrikeId: null },
        { banStrikeId: null, suspensionStrikeId: 's-susp' },
      ]);
      mockPrismaService.profileStrike.deleteMany.mockResolvedValue({
        count: 4,
      });

      await retention.purgeExpiredStrikeRecords();

      expect(mockPrismaService.profileStrike.deleteMany).toHaveBeenCalledWith({
        where: {
          expiresAt: {
            lt: new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000),
          },
          id: { notIn: ['s-ban', 's-susp'] },
        },
      });
      vi.useRealTimers();
    });

    it('deletes without exclusions when no restriction has a strike cause', async () => {
      mockPrismaService.profile.findMany.mockResolvedValue([]);
      mockPrismaService.profileStrike.deleteMany.mockResolvedValue({
        count: 0,
      });

      await retention.purgeExpiredStrikeRecords();

      expect(
        mockPrismaService.profileStrike.deleteMany.mock.calls[0][0].where,
      ).not.toHaveProperty('id');
    });

    it('logs and continues when the delete fails', async () => {
      mockPrismaService.profile.findMany.mockRejectedValueOnce(new Error('db'));
      await expect(
        retention.purgeExpiredStrikeRecords(),
      ).resolves.toBeUndefined();
    });
  });

  describe('purgeStaleDeviceSignals', () => {
    it('should purge device signals older than 180 days and log when count > 0', async () => {
      mockPrismaService.deviceSignal.deleteMany.mockResolvedValue({ count: 8 });

      await retention.purgeStaleDeviceSignals();
      expect(mockPrismaService.deviceSignal.deleteMany).toHaveBeenCalledWith({
        where: {
          lastSeenAt: { lt: expect.any(Date) },
        },
      });
    });

    it('should handle count = 0', async () => {
      mockPrismaService.deviceSignal.deleteMany.mockResolvedValue({ count: 0 });
      await retention.purgeStaleDeviceSignals();
      expect(mockPrismaService.deviceSignal.deleteMany).toHaveBeenCalled();
    });

    it('should catch errors gracefully', async () => {
      mockPrismaService.deviceSignal.deleteMany.mockRejectedValueOnce(
        new Error('DB error'),
      );
      await expect(retention.purgeStaleDeviceSignals()).resolves.not.toThrow();
    });
  });

  describe('purgeOldInteractionEvents', () => {
    it('should purge interaction events older than 90 days and log when count > 0', async () => {
      mockPrismaService.interactionEvent.deleteMany.mockResolvedValue({
        count: 150,
      });

      await retention.purgeOldInteractionEvents();
      expect(
        mockPrismaService.interactionEvent.deleteMany,
      ).toHaveBeenCalledWith({
        where: {
          createdAt: { lt: expect.any(Date) },
        },
      });
    });

    it('should handle count = 0', async () => {
      mockPrismaService.interactionEvent.deleteMany.mockResolvedValue({
        count: 0,
      });
      await retention.purgeOldInteractionEvents();
      expect(mockPrismaService.interactionEvent.deleteMany).toHaveBeenCalled();
    });

    it('should catch errors gracefully', async () => {
      mockPrismaService.interactionEvent.deleteMany.mockRejectedValueOnce(
        new Error('DB error'),
      );
      await expect(
        retention.purgeOldInteractionEvents(),
      ).resolves.not.toThrow();
    });
  });

  describe('purgeOldPostViews', () => {
    it('should purge post views older than 90 days and log when count > 0', async () => {
      mockPrismaService.postView.deleteMany.mockResolvedValue({ count: 75 });

      await retention.purgeOldPostViews();
      expect(mockPrismaService.postView.deleteMany).toHaveBeenCalledWith({
        where: {
          createdAt: { lt: expect.any(Date) },
        },
      });
    });

    it('should handle count = 0', async () => {
      mockPrismaService.postView.deleteMany.mockResolvedValue({ count: 0 });
      await retention.purgeOldPostViews();
      expect(mockPrismaService.postView.deleteMany).toHaveBeenCalled();
    });

    it('should catch errors gracefully', async () => {
      mockPrismaService.postView.deleteMany.mockRejectedValueOnce(
        new Error('DB error'),
      );
      await expect(retention.purgeOldPostViews()).resolves.not.toThrow();
    });
  });

  describe('purgeOldPromotionViews', () => {
    it('purges the views by person only once their promotion ended over a week ago, so a person is never counted twice while it runs', async () => {
      mockPrismaService.promotionView.deleteMany.mockResolvedValue({
        count: 3,
      });
      const before = Date.now();

      await retention.purgeOldPromotionViews();

      const where =
        mockPrismaService.promotionView.deleteMany.mock.calls[0][0].where;
      const cut = where.day.lt.getTime();
      expect(cut).toBeLessThanOrEqual(before - 7 * 24 * 60 * 60 * 1000 + 1000);
      expect(cut).toBeGreaterThan(before - 8 * 24 * 60 * 60 * 1000);
      expect(where.promotion.endDate.lt.getTime()).toBe(cut);
    });

    it('catches errors', async () => {
      mockPrismaService.promotionView.deleteMany.mockRejectedValueOnce(
        new Error('DB error'),
      );
      await expect(retention.purgeOldPromotionViews()).resolves.not.toThrow();
    });
  });

  describe('recoverVideoStreams', () => {
    // Videos with no stream, and what the storage's record says of each:
    // kept, detached (its content was deleted) or, left out, gone.
    const videos = (
      kept: Record<string, Date | null>,
      ids = Object.keys(kept),
    ) => {
      const rows = ids.map((id) => ({ id, url: `/uploads/${id}.mp4` }));
      mockPrismaService.media.findMany.mockResolvedValueOnce(rows);
      mockPrismaService.media.updateManyAndReturn.mockResolvedValueOnce(rows);
      mockPrismaService.storedFile.findMany.mockResolvedValueOnce(
        Object.entries(kept).map(([id, detachedAt]) => ({
          key: `/uploads/${id}.mp4`,
          detachedAt,
        })),
      );
    };

    it('asks for the stream of the videos waiting longest, after new uploads, a few each run', async () => {
      videos({ a: null, b: null });
      mockUploadsService.recoverTranscode.mockResolvedValue(true);
      const before = Date.now();

      await media.recoverVideoStreams();

      const [query] = mockPrismaService.media.findMany.mock.calls[0];
      expect(query).toMatchObject({
        where: {
          kind: 'VIDEO',
          standardUrl: null,
          // Of those FAILED, only the ones nobody tried: no reason written.
          OR: [
            { status: 'PENDING' },
            { status: 'FAILED', failureReason: null },
          ],
        },
        orderBy: { updatedAt: 'asc' },
        take: 50,
      });
      // One just published is left alone: its stream may be on its way.
      expect(
        before - query.where.updatedAt.lt.getTime(),
      ).toBeGreaterThanOrEqual(60 * 60 * 1000 - 50);
      expect(mockUploadsService.recoverTranscode.mock.calls).toEqual([
        ['/uploads/a.mp4'],
        ['/uploads/b.mp4'],
      ]);
      expect(mockPrismaService.media.updateMany).not.toHaveBeenCalled();
      mockUploadsService.recoverTranscode.mockResolvedValue(false);
    });

    it('takes each row by writing the time on it under the same conditions, and works on those it took only', async () => {
      videos({ mine: null });
      mockPrismaService.media.findMany.mockReset().mockResolvedValueOnce([
        { id: 'mine' },
        // Taken by another server between the two statements.
        { id: 'theirs' },
      ]);

      await media.recoverVideoStreams();

      const { where } = mockPrismaService.media.findMany.mock.calls[0][0];
      const [claim] = mockPrismaService.media.updateManyAndReturn.mock.calls[0];
      expect(claim.where).toEqual({ id: { in: ['mine', 'theirs'] }, ...where });
      // Waiting from now on, whatever it was before.
      expect(claim.data).toMatchObject({ status: 'PENDING', failedAt: null });
      // Past the wait again, so it comes back after all the others.
      expect(claim.data.updatedAt.getTime()).toBeGreaterThan(
        where.updatedAt.lt.getTime(),
      );
      expect(mockUploadsService.recoverTranscode.mock.calls).toEqual([
        ['/uploads/mine.mp4'],
      ]);
    });

    it('adds nothing while a video waits in the queue', async () => {
      mockUploadsService.isVideoQueueClear.mockResolvedValueOnce(false);
      await media.recoverVideoStreams();
      expect(mockPrismaService.media.findMany).not.toHaveBeenCalled();
    });

    it('does nothing more when no video waits', async () => {
      mockPrismaService.media.findMany.mockResolvedValueOnce([]);
      await media.recoverVideoStreams();
      expect(
        mockPrismaService.media.updateManyAndReturn,
      ).not.toHaveBeenCalled();
    });

    it('gives up on a video that is gone, and leaves that of deleted content', async () => {
      videos({ deleted: new Date() }, ['gone', 'deleted']);

      await media.recoverVideoStreams();

      expect(mockUploadsService.recoverTranscode).not.toHaveBeenCalled();
      expect(mockPrismaService.media.updateMany.mock.calls).toEqual([
        [
          {
            where: { id: 'gone', status: 'PENDING' },
            data: {
              status: 'FAILED',
              failedAt: expect.any(Date),
              failureReason: 'The video is not stored',
            },
          },
        ],
      ]);
    });

    it('marks FAILED a video whose stream failed for good before it was published, and leaves one on its way', async () => {
      videos({ failed: null, coming: null });
      mockUploadsService.transcodeFailure
        .mockResolvedValueOnce('ffmpeg exited with code 1')
        .mockResolvedValueOnce(null);

      await media.recoverVideoStreams();

      expect(mockPrismaService.media.updateMany.mock.calls).toEqual([
        [
          {
            where: { id: 'failed', status: 'PENDING' },
            data: {
              status: 'FAILED',
              failedAt: expect.any(Date),
              failureReason: 'ffmpeg exited with code 1',
            },
          },
        ],
      ]);
    });

    it('keeps going when the queue cannot be read', async () => {
      mockUploadsService.isVideoQueueClear.mockRejectedValueOnce(
        new Error('redis down'),
      );
      await expect(media.recoverVideoStreams()).resolves.toBeUndefined();
    });
  });

  describe('recoverStoryOverlays', () => {
    it('gives the joins still waiting after ten minutes another chance, for stories not expired', async () => {
      mockPrismaService.story.findMany.mockResolvedValueOnce([
        { id: 's-1' },
        { id: 's-2' },
      ]);
      const before = Date.now();

      await media.recoverStoryOverlays();

      const [[{ where }]] = mockPrismaService.story.findMany.mock.calls.slice(
        0,
        1,
      );
      expect(where.overlayUrl).toEqual({ not: null });
      expect(before - where.createdAt.lt.getTime()).toBeGreaterThanOrEqual(
        10 * 60 * 1000 - 50,
      );
      expect(where.expiresAt.gt.getTime()).toBeGreaterThanOrEqual(before - 50);
      expect(mockUploadsService.recoverStoryOverlay).toHaveBeenCalledWith(
        's-1',
      );
      expect(mockUploadsService.recoverStoryOverlay).toHaveBeenCalledWith(
        's-2',
      );
    });

    it('keeps going when the queue cannot be read', async () => {
      mockPrismaService.story.findMany.mockRejectedValueOnce(new Error('db'));
      await expect(media.recoverStoryOverlays()).resolves.toBeUndefined();
    });
  });

  describe('recoverStoryOverlays, when a join is given another chance', () => {
    it('says which joins it gave again', async () => {
      mockPrismaService.story.findMany.mockResolvedValueOnce([{ id: 's-9' }]);
      mockUploadsService.recoverStoryOverlay.mockResolvedValueOnce('retried');
      const log = vi.spyOn(
        (media as unknown as { logger: Logger }).logger,
        'log',
      );

      await media.recoverStoryOverlays();

      expect(log).toHaveBeenCalledWith('Join of story s-9 retried again');
    });
  });

  describe('recoverStoryOverlays, for a video with no stream', () => {
    it('asks again for the stream of a video story that has none after ten minutes', async () => {
      mockPrismaService.story.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 's-v', url: '/uploads/v.mp4' }]);
      mockUploadsService.recoverTranscode.mockResolvedValueOnce(true);
      const log = vi.spyOn(
        (media as unknown as { logger: Logger }).logger,
        'log',
      );

      await media.recoverStoryOverlays();

      const [[{ where }]] =
        mockPrismaService.story.findMany.mock.calls.slice(-1);
      expect(where).toMatchObject({
        mediaType: 'video',
        overlayUrl: null,
        standardUrl: null,
      });
      expect(mockUploadsService.recoverTranscode).toHaveBeenCalledWith(
        '/uploads/v.mp4',
      );
      expect(log).toHaveBeenCalledWith('Stream of story s-v asked for again');
    });
  });
});
