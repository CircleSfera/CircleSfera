import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import * as Sentry from '@sentry/nestjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { DisputeEventsService } from './dispute-events.service.js';
import { isOneTimeCheckoutType } from './one-time-payments.js';
import { PaymentEventsService } from './payment-events.service.js';
import { paymentEventServices } from './testing/payment-event-services.js';

vi.mock('@sentry/nestjs', () => ({ captureMessage: vi.fn() }));

describe('PaymentEventsService', () => {
  let service: PaymentEventsService;
  let prisma: any;
  let eventEmitter: { emitAsync: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentEventsService,
        DisputeEventsService,
        {
          provide: PrismaService,
          useValue: {
            transaction: {
              create: vi.fn(),
              findUnique: vi.fn(),
              findMany: vi.fn(),
              update: vi.fn(),
              updateMany: vi.fn(),
            },
            // No dispute reported before its payment, unless a test says so.
            paymentDispute: {
              findMany: vi.fn().mockResolvedValue([]),
              findUnique: vi.fn().mockResolvedValue(null),
              updateMany: vi.fn(),
            },
            promotion: {
              updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            },
            $queryRaw: vi.fn(),
            $transaction: vi.fn((callback) => callback(prisma)),
          },
        },
        {
          provide: EventEmitter2,
          useValue: { emitAsync: vi.fn().mockResolvedValue([true]) },
        },
      ],
    }).compile();

    service = module.get<PaymentEventsService>(PaymentEventsService);
    prisma = module.get<PrismaService>(PrismaService);
    eventEmitter = module.get(EventEmitter2);
  });

  it('routes only promotions and the legacy subscription metadata here', () => {
    expect(isOneTimeCheckoutType('PROMOTION')).toBe(true);
    expect(isOneTimeCheckoutType('STRIPE_SUBSCRIPTION')).toBe(true);
    expect(isOneTimeCheckoutType('TIP')).toBe(false);
    expect(isOneTimeCheckoutType(undefined)).toBe(false);
  });

  describe('handleCheckoutSessionCompleted', () => {
    it('processes a PROMOTION checkout', async () => {
      const session = {
        id: 'cs_promo_1',
        amount_total: 5000,
        currency: 'eur',
        payment_intent: 'pi_promo_1',
        total_details: { amount_tax: 868 },
        metadata: {
          type: 'PROMOTION',
          promotionId: 'promo_test_id',
          userId: 'user_promo',
        },
      } as any;

      await service.handleCheckoutSessionCompleted(session);

      expect(prisma.promotion.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'promo_test_id',
          status: { notIn: ['CANCELLED', 'REJECTED'] },
        },
        data: { status: 'ACTIVE', chargedAt: expect.any(Date) },
      });
      expect(prisma.promotion.updateMany).toHaveBeenCalledTimes(1);
      expect(prisma.transaction.create).toHaveBeenCalledWith({
        data: {
          type: 'PROMOTION_PAYMENT',
          amount: 5000,
          currency: 'EUR',
          status: 'COMPLETED',
          senderId: 'user_promo',
          promotionId: 'promo_test_id',
          vatCents: 868,
          stripePaymentIntentId: 'pi_promo_1',
          description: 'Promotion checkout cs_promo_1',
          pendingAlert: expect.stringContaining('promo_test_id'),
        },
      });
      expect(eventEmitter.emitAsync).toHaveBeenCalledWith('payment.alert', {
        eventType: 'Promotion Payment',
        amount: 5000,
        currency: 'eur',
        description: 'Promotion ID: promo_test_id',
      });
    });

    it('records a promotion paid without amount, currency, buyer or payment named, by its checkout', async () => {
      const session = {
        id: 'cs_promo_2',
        payment_intent: { id: 'pi_obj' },
        metadata: { type: 'PROMOTION', promotionId: 'promo_2' },
      } as any;

      await service.handleCheckoutSessionCompleted(session);

      expect(prisma.transaction.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          amount: 0,
          currency: 'EUR',
          senderId: null,
          // No tax worked out: none recorded.
          vatCents: 0,
          stripePaymentIntentId: 'pi_obj',
        }),
      });
      expect(eventEmitter.emitAsync).toHaveBeenCalledWith(
        'payment.alert',
        expect.objectContaining({ amount: 0, currency: 'eur' }),
      );

      prisma.transaction.create.mockClear();
      await service.handleCheckoutSessionCompleted({
        id: 'cs_promo_3',
        payment_intent: null,
        metadata: { type: 'PROMOTION', promotionId: 'promo_3' },
      } as any);
      expect(prisma.transaction.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ stripePaymentIntentId: 'cs_promo_3' }),
      });
    });

    it('changes nothing for a notice sent again after the payment was recorded: the promotion is not turned on again, nor staff told twice', async () => {
      // Cancelled or rejected since: a replayed notice must not revive it.
      prisma.transaction.findUnique.mockResolvedValueOnce({ id: 'tx-1' });

      await service.handleCheckoutSessionCompleted({
        id: 'cs_promo_again',
        amount_total: 5000,
        currency: 'eur',
        payment_intent: 'pi_again',
        metadata: { type: 'PROMOTION', promotionId: 'promo_cancelled' },
      } as any);

      expect(prisma.transaction.findUnique).toHaveBeenCalledWith({
        where: { stripePaymentIntentId: 'pi_again' },
        select: { id: true },
      });
      expect(prisma.promotion.updateMany).not.toHaveBeenCalled();
      expect(prisma.transaction.create).not.toHaveBeenCalled();
      expect(eventEmitter.emitAsync).not.toHaveBeenCalled();
    });

    it('never shows one paid after it was cancelled or rejected: its payment is kept, for the job that refunds it', async () => {
      prisma.promotion.updateMany
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 1 });

      await service.handleCheckoutSessionCompleted({
        id: 'cs_promo_late',
        amount_total: 5000,
        currency: 'eur',
        payment_intent: 'pi_late',
        metadata: { type: 'PROMOTION', promotionId: 'promo_late' },
      } as any);

      expect(prisma.promotion.updateMany).toHaveBeenLastCalledWith({
        where: { id: 'promo_late' },
        data: {
          chargedAt: expect.any(Date),
          notShownReason: 'PAID_ONCE_ENDED',
        },
      });
      expect(prisma.transaction.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          promotionId: 'promo_late',
          status: 'COMPLETED',
        }),
      });
    });

    it('records the money of a promotion erased meanwhile, and tells staff to refund it', async () => {
      prisma.promotion.updateMany.mockResolvedValue({ count: 0 });

      await service.handleCheckoutSessionCompleted({
        id: 'cs_promo_gone',
        amount_total: 5000,
        currency: 'eur',
        payment_intent: 'pi_gone',
        metadata: {
          type: 'PROMOTION',
          promotionId: 'promo_gone',
          userId: 'user_gone',
        },
      } as any);

      expect(prisma.transaction.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          amount: 5000,
          senderId: null,
          promotionId: null,
          stripePaymentIntentId: 'pi_gone',
        }),
      });
      expect(eventEmitter.emitAsync).toHaveBeenCalledWith(
        'payment.alert',
        expect.objectContaining({ eventType: 'Promotion Payment to refund' }),
      );
    });

    it('keeps what staff must be told until they are, and tells it later when it failed', async () => {
      const session = {
        id: 'cs_promo_a',
        amount_total: 5000,
        currency: 'eur',
        payment_intent: 'pi_a',
        metadata: { type: 'PROMOTION', promotionId: 'promo_a' },
      } as any;
      const settle = () => new Promise((resolve) => setImmediate(resolve));
      prisma.transaction.updateMany.mockResolvedValue({ count: 1 });
      eventEmitter.emitAsync.mockResolvedValueOnce([false]);

      await service.handleCheckoutSessionCompleted(session);
      await settle();

      const { pendingAlert } = prisma.transaction.create.mock.calls[0][0].data;
      expect(prisma.transaction.updateMany).not.toHaveBeenCalled();

      prisma.transaction.findMany.mockResolvedValue([
        // One with no payment named could not be marked as told.
        { stripePaymentIntentId: null, pendingAlert },
        { stripePaymentIntentId: 'pi_a', pendingAlert },
      ]);
      // Failing or throwing, it stays pending; taken by another server, it is
      // not told here.
      const cleared = {
        where: { stripePaymentIntentId: 'pi_a' },
        data: { pendingAlert: null },
      };
      eventEmitter.emitAsync.mockRejectedValueOnce(new Error('down'));
      await service.tellStaffWhatIsPending();
      eventEmitter.emitAsync.mockResolvedValueOnce([]);
      await service.tellStaffWhatIsPending();
      const told = eventEmitter.emitAsync.mock.calls.length;
      prisma.transaction.updateMany.mockResolvedValueOnce({ count: 0 });
      await service.tellStaffWhatIsPending();
      expect(eventEmitter.emitAsync).toHaveBeenCalledTimes(told);
      expect(prisma.transaction.updateMany).not.toHaveBeenCalledWith(cleared);

      await service.tellStaffWhatIsPending();

      const waiting = {
        pendingAlert: { not: null },
        updatedAt: { lt: expect.any(Date) },
      };
      expect(prisma.transaction.findMany.mock.calls[0][0].where).toEqual(
        waiting,
      );
      expect(prisma.transaction.updateMany).toHaveBeenCalledWith({
        where: { stripePaymentIntentId: 'pi_a', ...waiting },
        data: { updatedAt: expect.any(Date) },
      });
      expect(eventEmitter.emitAsync).toHaveBeenLastCalledWith('payment.alert', {
        eventType: 'Promotion Payment',
        amount: 5000,
        currency: 'eur',
        description: 'Promotion ID: promo_a',
      });
      expect(prisma.transaction.updateMany).toHaveBeenLastCalledWith(cleared);
    });

    it('raises a payment to refund as an error once, however often it is told again', async () => {
      vi.mocked(Sentry.captureMessage).mockClear();
      prisma.promotion.updateMany.mockResolvedValue({ count: 0 });
      eventEmitter.emitAsync.mockResolvedValue([false]);
      await service.handleCheckoutSessionCompleted({
        id: 'cs_gone',
        payment_intent: 'pi_gone',
        metadata: { type: 'PROMOTION', promotionId: 'promo_gone' },
      } as any);

      prisma.transaction.updateMany.mockResolvedValue({ count: 1 });
      const { pendingAlert } = prisma.transaction.create.mock.calls[0][0].data;
      prisma.transaction.findMany.mockResolvedValue([
        { stripePaymentIntentId: 'pi_gone', pendingAlert },
      ]);
      await service.tellStaffWhatIsPending();

      expect(eventEmitter.emitAsync).toHaveBeenCalledTimes(2);
      expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
    });

    it('throws BadRequest when PROMOTION metadata lacks promotionId', async () => {
      const session = {
        id: 'cs_promo_err',
        metadata: { type: 'PROMOTION' },
      } as any;

      await expect(
        service.handleCheckoutSessionCompleted(session),
      ).rejects.toThrow('PROMOTION checkout missing promotionId');
    });

    it('records the promotion without telling staff when nobody listens for alerts', async () => {
      const { payments: quiet } = paymentEventServices(prisma);

      await quiet.handleCheckoutSessionCompleted({
        id: 'cs_promo_q',
        payment_intent: 'pi_q',
        metadata: { type: 'PROMOTION', promotionId: 'promo_q' },
      } as any);

      expect(prisma.transaction.create).toHaveBeenCalled();
      expect(eventEmitter.emitAsync).not.toHaveBeenCalled();
    });

    describe('a dispute reported before its payment was recorded', () => {
      const session = {
        id: 'cs_promo_d',
        amount_total: 1000,
        currency: 'eur',
        payment_intent: 'pi_disputed',
        metadata: {
          type: 'PROMOTION',
          promotionId: 'promo_d',
          userId: 'buyer1',
        },
      } as any;
      const recorded = {
        id: 'tx-new',
        status: 'COMPLETED',
        amount: 1000,
        refundedCents: 0,
        takenBackCents: 0,
      };

      it('is tied to the payment and applied once the payment is recorded', async () => {
        prisma.paymentDispute.findMany.mockResolvedValueOnce([
          {
            id: 'pd-1',
            stripeDisputeId: 'du_early',
            status: 'lost',
            transactionId: null,
          },
        ]);
        // Not recorded before this notice; recorded by it.
        prisma.transaction.findUnique
          .mockResolvedValueOnce(null)
          .mockResolvedValue(recorded);

        await service.handleCheckoutSessionCompleted(session);

        expect(prisma.paymentDispute.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { stripePaymentIntentId: 'pi_disputed' },
          }),
        );
        expect(prisma.paymentDispute.updateMany).toHaveBeenCalledWith({
          where: { stripeDisputeId: 'du_early', transactionId: null },
          data: { transactionId: 'tx-new' },
        });
        // Lost: the payment is refunded.
        expect(prisma.transaction.update).toHaveBeenCalledWith({
          where: { id: 'tx-new' },
          data: { status: 'REFUNDED', takenBackCents: 1000 },
        });
      });

      it.each([
        ['open', 'needs_response', 'DISPUTED'],
        ['won', 'won', 'COMPLETED'],
      ])(
        'holds the payment when the earlier dispute is %s, as its notice would have',
        async (_, status, expected) => {
          prisma.paymentDispute.findMany.mockResolvedValueOnce([
            { stripeDisputeId: 'du_early', status },
          ]);
          prisma.transaction.findUnique.mockResolvedValueOnce(null);
          prisma.transaction.findUnique.mockResolvedValue({
            ...recorded,
            status: status === 'won' ? 'DISPUTED' : 'COMPLETED',
          });

          await service.handleCheckoutSessionCompleted(session);

          expect(prisma.transaction.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({ data: { status: expected } }),
          );
        },
      );

      it('keeps the payment recorded when the earlier dispute cannot be applied', async () => {
        prisma.paymentDispute.findMany.mockResolvedValueOnce([
          { stripeDisputeId: 'du_early', status: 'lost' },
        ]);
        prisma.transaction.findUnique
          .mockResolvedValueOnce(null)
          .mockRejectedValueOnce(new Error('db down'));

        await expect(
          service.handleCheckoutSessionCompleted(session),
        ).resolves.toBeUndefined();
        expect(prisma.transaction.create).toHaveBeenCalled();
      });

      it('changes nothing for a payment no dispute was reported about', async () => {
        await service.handleCheckoutSessionCompleted(session);

        expect(prisma.paymentDispute.updateMany).not.toHaveBeenCalled();
        expect(prisma.transaction.update).not.toHaveBeenCalled();
      });
    });

    it('ignores legacy VIP Subscription (STRIPE_SUBSCRIPTION) metadata as a no-op', async () => {
      const session = {
        id: 'cs_vip',
        metadata: { type: 'STRIPE_SUBSCRIPTION' },
      } as any;

      await expect(
        service.handleCheckoutSessionCompleted(session),
      ).resolves.toBeUndefined();
      expect(prisma.transaction.create).not.toHaveBeenCalled();
      // A checkout that names no payment looks for no earlier dispute.
      expect(prisma.paymentDispute.findMany).not.toHaveBeenCalled();
    });
  });

  describe('handleCheckoutSessionExpired', () => {
    it('marks a PENDING promotion FAILED', async () => {
      await service.handleCheckoutSessionExpired({
        id: 'cs_exp',
        metadata: { type: 'PROMOTION', promotionId: 'promo_exp' },
      } as any);

      expect(prisma.promotion.updateMany).toHaveBeenCalledWith({
        where: { id: 'promo_exp', status: 'PENDING' },
        data: { status: 'FAILED' },
      });
    });

    it('changes nothing for any other checkout, or a promotion that names none', async () => {
      await service.handleCheckoutSessionExpired({
        id: 'cs_exp_2',
        metadata: { type: 'PROMOTION' },
      } as any);
      await service.handleCheckoutSessionExpired({
        id: 'cs_exp_3',
        metadata: null,
      } as any);

      expect(prisma.promotion.updateMany).not.toHaveBeenCalled();
    });
  });
});
