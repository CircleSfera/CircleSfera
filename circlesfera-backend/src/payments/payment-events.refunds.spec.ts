import { beforeEach, describe, expect, it, vi } from 'vitest';
import { paymentEventServices } from './testing/payment-event-services.js';

const sentry = vi.hoisted(() => ({ captureMessage: vi.fn() }));
vi.mock('@sentry/nestjs', async (original) => ({
  ...(await original<typeof import('@sentry/nestjs')>()),
  captureMessage: sentry.captureMessage,
}));

// A payment of €10.00 for a promotion.
const PAYMENT = {
  id: 'tx_1',
  status: 'COMPLETED',
  amount: 1000,
  currency: 'EUR',
  refundedCents: 0,
  takenBackCents: 0,
  createdAt: new Date('2026-12-01T00:00:00Z'),
};

describe('What the provider tells of refunds and disputes', () => {
  const prisma = {
    transaction: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    paymentDispute: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    promotion: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    adCampaignPayment: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn((work: (tx: unknown) => Promise<unknown>) =>
      work(prisma),
    ),
  };
  // The payment provider is never asked: a refund or a dispute only
  // changes what the payment counts.
  let events: ReturnType<typeof paymentEventServices>;

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.transaction.findUnique.mockResolvedValue({ ...PAYMENT });
    prisma.paymentDispute.findUnique.mockResolvedValue(null);
    prisma.paymentDispute.findMany.mockResolvedValue([]);
    prisma.promotion.updateMany.mockResolvedValue({ count: 1 });
    events = paymentEventServices(prisma as never);
  });

  describe('handleRefundFailed', () => {
    // What the database holds of the refund and of its payment.
    let line: { id: string; promotionId: string | null } | null;
    let payment: { status: string; refundedCents: number };
    // What the provider still counts as refunded of the payment.
    let standing: number;
    const failed = (
      metadata: Record<string, string> = {},
      failure_reason = 'declined',
    ) =>
      events.refunds.handleRefundFailed(
        { id: 're_1', payment_intent: 'pi_1', metadata, failure_reason },
        async () => ({ refundedCents: standing, someFailed: true }),
      );
    const told = () => sentry.captureMessage.mock.calls.length;
    const undone = {
      refundedAt: null,
      refundConfirmedAt: null,
      refundClaimedAt: null,
      refundSkippedAt: expect.any(Date),
      refundSkippedReason: 'refund_failed',
    };

    beforeEach(() => {
      line = { id: 'tx_refund', promotionId: 'promo_1' };
      payment = { status: 'COMPLETED', refundedCents: 400 };
      standing = 0;
      prisma.transaction.findUnique.mockImplementation(({ where }) =>
        where.stripePaymentIntentId === 're_1'
          ? line
          : { ...PAYMENT, ...payment },
      );
      prisma.transaction.updateMany.mockResolvedValue({ count: 1 });
      prisma.promotion.updateMany.mockResolvedValue({ count: 1 });
      prisma.promotion.findUnique.mockResolvedValue({ id: 'promo_1' });
      prisma.paymentDispute.findMany.mockResolvedValue([]);
    });

    it('undoes the refund written down, and staff are told once', async () => {
      await failed();
      prisma.transaction.updateMany.mockResolvedValue({ count: 0 });
      await failed();

      expect(prisma.transaction.updateMany).toHaveBeenCalledWith({
        where: { id: 'tx_refund', status: { not: 'FAILED' } },
        data: { status: 'FAILED' },
      });
      expect(prisma.promotion.updateMany).toHaveBeenCalledTimes(1);
      expect(prisma.promotion.updateMany).toHaveBeenCalledWith({
        // Whatever staff were told of it before.
        where: { id: 'promo_1' },
        data: undone,
      });
      expect(told()).toBe(1);
      expect(sentry.captureMessage).toHaveBeenCalledWith(
        expect.stringContaining('Refund re_1 failed'),
        expect.objectContaining({ level: 'error' }),
      );
    });

    it('leaves to staff one of a promotion that was still pending, once', async () => {
      line = null;
      await failed({ promotionId: 'promo_1' });
      expect(prisma.promotion.updateMany).toHaveBeenCalledWith({
        where: { id: 'promo_1', refundSkippedAt: null, refundedAt: null },
        data: undone,
      });
      expect(told()).toBe(1);

      prisma.promotion.updateMany.mockResolvedValue({ count: 0 });
      await failed({ promotionId: 'promo_1' });
      expect(told()).toBe(1);
      // Its payment is put right all the same: staff may have been told by
      // the job that refunds it.
      expect(prisma.transaction.update).toHaveBeenCalledTimes(2);

      // Erased since: nobody else would ever know of it.
      prisma.promotion.findUnique.mockResolvedValue(null);
      await failed({ promotionId: 'promo_1' });
      expect(told()).toBe(2);
    });

    it('tells staff never to refund besides one whose payment was disputed', async () => {
      await failed({}, 'charge_for_pending_refund_disputed');
      expect(sentry.captureMessage).toHaveBeenCalledWith(
        expect.stringContaining('staff must answer it, never refund it'),
        expect.anything(),
      );
      // Kept with the reason that a dispute settled for us takes away.
      expect(prisma.promotion.updateMany).toHaveBeenCalledWith({
        where: { id: 'promo_1' },
        data: {
          ...undone,
          refundSkippedReason: expect.stringMatching(/charge_disputed$/),
        },
      });
    });

    it.each([
      ['settled for us', ['won', 'warning_closed'], true],
      ['still open', ['won', 'needs_response'], false],
    ])(
      'makes a refund the dispute stopped due again only when the dispute is over: %s',
      async (_, statuses, isDue) => {
        prisma.paymentDispute.findMany.mockResolvedValue(
          statuses.map((status) => ({ status })),
        );

        await failed({}, 'charge_for_pending_refund_disputed');

        expect(prisma.promotion.updateMany).toHaveBeenCalledTimes(1);
        expect(prisma.promotion.updateMany).toHaveBeenCalledWith({
          where: { id: 'promo_1' },
          data: expect.objectContaining({
            refundedAt: null,
            refundSkippedAt: isDue ? null : expect.any(Date),
          }),
        });
        // Nothing for staff to answer once it is over.
        expect(told()).toBe(isDue ? 0 : 1);
      },
    );

    it.each([
      ['all of the payment', 1000, 0],
      ['a part of it', 100, 1],
    ])(
      'asks nobody for one of a payment the bank took back since, unless only in part: %s',
      async (_, amountCents, times) => {
        prisma.paymentDispute.findMany.mockResolvedValue([
          { status: 'lost', amountCents, currency: PAYMENT.currency },
        ]);
        payment = { status: 'REFUNDED', refundedCents: 0 };
        await failed();
        expect(told()).toBe(times);
        expect(prisma.promotion.updateMany).toHaveBeenCalledTimes(times);
      },
    );

    it('leaves to staff one the dispute stopped whose payment is not told, once', async () => {
      const comes = () =>
        events.refunds.handleRefundFailed(
          {
            id: 're_1',
            payment_intent: null,
            metadata: {},
            failure_reason: 'charge_for_pending_refund_disputed',
          },
          async () => ({ refundedCents: 0, someFailed: true }),
        );
      await comes();

      expect(prisma.paymentDispute.findMany).not.toHaveBeenCalled();
      expect(prisma.promotion.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ refundSkippedAt: expect.any(Date) }),
        }),
      );
      expect(told()).toBe(1);

      prisma.transaction.updateMany.mockResolvedValue({ count: 0 });
      await comes();
      expect(told()).toBe(1);
    });

    it('tells staff of one that is of no promotion', async () => {
      line = null;
      await failed();
      expect(told()).toBe(1);
      expect(prisma.promotion.updateMany).not.toHaveBeenCalled();
    });

    it.each([
      ['a part of it', 'COMPLETED', 700, [], { refundedCents: 300 }],
      [
        'all of it',
        'REFUNDED',
        400,
        // Settled for CircleSfera, or never more than a question.
        ['won', 'warning_needs_response'],
        { refundedCents: 0, status: 'COMPLETED' },
      ],
      [
        'what the bank disputes still',
        'REFUNDED',
        400,
        ['won', 'needs_response'],
        { refundedCents: 0, status: 'DISPUTED' },
      ],
      [
        'what the bank took back too',
        'REFUNDED',
        400,
        ['needs_response', 'lost'],
        { refundedCents: 0, takenBackCents: 1000 },
      ],
    ])(
      'its payment counts again when it was %s',
      async (_case, status, refundedCents, disputes, data) => {
        payment = { status, refundedCents };
        standing = data.refundedCents;
        prisma.paymentDispute.findMany.mockResolvedValue(
          disputes.map((status) => ({ status })),
        );
        await failed();
        expect(prisma.transaction.update).toHaveBeenCalledWith({
          where: { id: 'tx_1' },
          data,
        });
      },
    );

    it.each([
      [[], 'COMPLETED'],
      [['needs_response'], 'DISPUTED'],
    ])(
      'counts of one the bank took back in part what it left, with %j open',
      async (others, status) => {
        payment = {
          status: 'REFUNDED',
          refundedCents: 600,
          takenBackCents: 400,
        } as typeof payment;
        standing = 0;
        const of = (status: string) => ({
          status,
          amountCents: 400,
          currency: 'EUR',
        });
        prisma.paymentDispute.findMany.mockResolvedValue(
          ['lost', ...others].map(of),
        );
        await failed();
        expect(prisma.transaction.update).toHaveBeenCalledWith({
          where: { id: 'tx_1' },
          data: { refundedCents: 0, status },
        });
      },
    );

    it('takes nothing off a payment already right, or that is not known', async () => {
      standing = 400;
      await failed();
      const read = vi.fn();
      await events.refunds.handleRefundFailed(
        { id: 're_1', payment_intent: null, metadata: null },
        read,
      );
      expect(read).not.toHaveBeenCalled();
      expect(prisma.transaction.update).not.toHaveBeenCalled();
      expect(told()).toBe(2);
    });

    it('changes nothing when the provider does not say what stands, and is tried again', async () => {
      await expect(
        events.refunds.handleRefundFailed(
          { id: 're_1', payment_intent: 'pi_1', metadata: {} },
          () => Promise.reject(new Error('no answer')),
        ),
      ).rejects.toThrow('no answer');
      expect(prisma.transaction.updateMany).not.toHaveBeenCalled();
      expect(told()).toBe(0);
    });
  });

  describe('handleChargeRefunded', () => {
    const refund = (amount_refunded: number) =>
      events.refunds.handleChargeRefunded({
        payment_intent: { id: 'pi_1' },
        amount: 1000,
        amount_refunded,
      });

    it('keeps a payment refunded in part, recording what the buyer got back', async () => {
      await refund(500);

      expect(prisma.transaction.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { stripePaymentIntentId: 'pi_1' } }),
      );
      expect(prisma.transaction.update).toHaveBeenCalledWith({
        where: { id: 'tx_1' },
        data: { refundedCents: 500 },
      });
    });

    it.each([
      [
        'counts what stands when a refund it counted failed since',
        400,
        true,
        400,
      ],
      ['never counts more than it says', 900, true, 500],
      ['is believed when no refund failed', 0, false, 500],
      ['changes nothing when none stands', 0, true, null],
    ])(
      'a notice that comes late %s',
      async (_case, refundedCents, someFailed, counted) => {
        const read = vi.fn().mockResolvedValue({ refundedCents, someFailed });
        await events.refunds.handleChargeRefunded(
          { payment_intent: 'pi_1', amount: 1000, amount_refunded: 500 },
          read,
        );
        expect(read).toHaveBeenCalledWith('pi_1');
        expect(
          prisma.transaction.update.mock.calls.map(([{ data }]) => data),
        ).toEqual(counted === null ? [] : [{ refundedCents: counted }]);
      },
    );

    it('records the refunded total, not a sum, when more of the payment is refunded', async () => {
      prisma.transaction.findUnique.mockResolvedValue({
        ...PAYMENT,
        refundedCents: 300,
      });

      await refund(500);

      expect(prisma.transaction.update).toHaveBeenCalledWith({
        where: { id: 'tx_1' },
        data: { refundedCents: 500 },
      });
    });

    it('never lowers what was refunded when an older notice arrives after a later one', async () => {
      let stored = { ...PAYMENT };
      prisma.transaction.findUnique.mockImplementation(() =>
        Promise.resolve({ ...stored }),
      );
      prisma.transaction.update.mockImplementation(({ data }) => {
        stored = { ...stored, ...data };
        return Promise.resolve(stored);
      });

      await refund(500);
      await refund(300);

      expect(stored.refundedCents).toBe(500);
      expect(prisma.transaction.update).toHaveBeenCalledTimes(1);
    });

    it('keeps the full refund of a payment refunded in full when an older partial notice arrives', async () => {
      prisma.transaction.findUnique.mockResolvedValue({
        ...PAYMENT,
        status: 'REFUNDED',
        refundedCents: 1000,
      });

      await refund(300);

      expect(prisma.transaction.update).not.toHaveBeenCalled();
    });

    it('records the refunded part of a payment whose lost dispute already refunded it', async () => {
      prisma.transaction.findUnique.mockResolvedValue({
        ...PAYMENT,
        status: 'REFUNDED',
      });

      await refund(300);

      expect(prisma.transaction.update).toHaveBeenCalledWith({
        where: { id: 'tx_1' },
        data: { refundedCents: 300 },
      });
    });

    it.each([
      // The rest of what the bank left is given back: nothing is left of it.
      [600, 400, { status: 'REFUNDED', refundedCents: 600 }],
      [500, 400, { refundedCents: 500 }],
      // Never more than the payment between the two.
      [
        700,
        400,
        { status: 'REFUNDED', refundedCents: 700, takenBackCents: 300 },
      ],
    ])(
      'adds a refund of %i to the %i the bank took back',
      async (refunded, takenBackCents, data) => {
        prisma.transaction.findUnique.mockResolvedValue({
          ...PAYMENT,
          takenBackCents,
        });
        await refund(refunded);
        expect(prisma.transaction.update).toHaveBeenCalledWith({
          where: { id: 'tx_1' },
          data,
        });
      },
    );

    it('writes nothing again for a partial refund it already knows', async () => {
      prisma.transaction.findUnique.mockResolvedValue({
        ...PAYMENT,
        refundedCents: 500,
      });

      await refund(500);

      expect(prisma.transaction.update).not.toHaveBeenCalled();
    });

    it('marks a payment refunded in full', async () => {
      await refund(1000);

      expect(prisma.transaction.update).toHaveBeenCalledWith({
        where: { id: 'tx_1' },
        data: { status: 'REFUNDED', refundedCents: 1000 },
      });
    });

    it('takes a full refund from what the payment recorded when the notice leaves out the charge', async () => {
      await events.refunds.handleChargeRefunded({
        payment_intent: 'pi_1',
        amount_refunded: 1000,
      });

      expect(prisma.transaction.update).toHaveBeenCalledWith({
        where: { id: 'tx_1' },
        data: { status: 'REFUNDED', refundedCents: 1000 },
      });
    });

    it('marks refunded a payment held by a dispute, or one never completed, when refunded in full', async () => {
      for (const status of ['DISPUTED', 'PENDING']) {
        prisma.transaction.findUnique.mockResolvedValue({
          ...PAYMENT,
          status,
        });
        await refund(1000);
      }

      expect(prisma.transaction.update).toHaveBeenCalledTimes(2);
      expect(prisma.transaction.update).toHaveBeenLastCalledWith({
        where: { id: 'tx_1' },
        data: { status: 'REFUNDED', refundedCents: 1000 },
      });
    });

    it('changes nothing for a payment already marked refunded', async () => {
      prisma.transaction.findUnique.mockResolvedValue({
        ...PAYMENT,
        status: 'REFUNDED',
        refundedCents: 1000,
      });

      await refund(1000);

      expect(prisma.transaction.update).not.toHaveBeenCalled();
    });

    it('leaves a failed payment as it is', async () => {
      prisma.transaction.findUnique.mockResolvedValue({
        ...PAYMENT,
        status: 'FAILED',
      });

      await refund(1000);

      expect(prisma.transaction.update).not.toHaveBeenCalled();
    });

    it('does nothing for a notice with no payment, nothing refunded or an unknown payment', async () => {
      await events.refunds.handleChargeRefunded({ amount_refunded: 500 });
      await events.refunds.handleChargeRefunded({ payment_intent: 'pi_1' });
      expect(prisma.transaction.findUnique).not.toHaveBeenCalled();

      prisma.transaction.findUnique.mockResolvedValue(null);
      await refund(500);

      expect(prisma.transaction.update).not.toHaveBeenCalled();
    });
  });

  describe('handleChargeRefunded, of a promotion', () => {
    const refund = (amount_refunded: number, type = 'PROMOTION') =>
      events.refunds.handleChargeRefunded({
        payment_intent: 'pi_1',
        amount: 1000,
        amount_refunded,
        metadata: { type, promotionId: 'promo_1' },
      });

    it('is refused before its payment is recorded, for the provider to send it again', async () => {
      prisma.transaction.findUnique.mockResolvedValue(null);

      await expect(refund(1000)).rejects.toThrow(
        'refunded before it was recorded',
      );
      // A payment that is not recorded here is not waited for.
      await refund(1000, 'OTHER');
    });

    it('in full, ends it, and leaves who refunded it to the job of the refunds', async () => {
      prisma.transaction.findUnique.mockResolvedValue({
        ...PAYMENT,
        promotionId: 'promo_1',
      });

      await refund(400);
      expect(prisma.promotion.updateMany).not.toHaveBeenCalled();

      await refund(1000);
      expect(prisma.promotion.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'promo_1',
          status: { in: ['ACTIVE', 'PAUSED'] },
        },
        data: { status: 'CANCELLED' },
      });
    });
  });

  describe('applyDisputeToPayment', () => {
    const dispute = (status: string) =>
      events.disputes.applyDisputeToPayment({
        id: 'dp_1',
        amount: 1000,
        status,
        payment_intent: 'pi_1',
      });

    it('changes nothing for an inquiry, before any dispute', async () => {
      await dispute('warning_needs_response');
      await dispute('warning_closed');

      expect(prisma.transaction.findUnique).not.toHaveBeenCalled();
      expect(prisma.transaction.updateMany).not.toHaveBeenCalled();
    });

    it.each(['needs_response', 'under_review'])(
      'holds a completed payment while its dispute is %s',
      async (status) => {
        await dispute(status);

        expect(prisma.transaction.updateMany).toHaveBeenCalledWith({
          where: { id: 'tx_1', status: 'COMPLETED' },
          data: { status: 'DISPUTED' },
        });
      },
    );

    it('counts a held payment again when the dispute is won', async () => {
      await dispute('won');

      expect(prisma.transaction.updateMany).toHaveBeenCalledWith({
        where: { id: 'tx_1', status: 'DISPUTED' },
        data: { status: 'COMPLETED' },
      });
      expect(prisma.transaction.update).not.toHaveBeenCalled();
    });

    it('never holds again a payment whose dispute was already won, when an older notice arrives late', async () => {
      prisma.paymentDispute.findUnique.mockResolvedValue({ status: 'won' });

      await dispute('under_review');

      expect(prisma.paymentDispute.findUnique).toHaveBeenCalledWith({
        where: { stripeDisputeId: 'dp_1' },
        select: { status: true },
      });
      expect(prisma.transaction.updateMany).toHaveBeenCalledWith({
        where: { id: 'tx_1', status: 'DISPUTED' },
        data: { status: 'COMPLETED' },
      });
    });

    it('refunds a payment whose dispute is lost', async () => {
      prisma.transaction.findUnique.mockResolvedValue({
        ...PAYMENT,
        status: 'DISPUTED',
      });

      await dispute('lost');

      expect(prisma.transaction.update).toHaveBeenCalledWith({
        where: { id: 'tx_1' },
        data: { status: 'REFUNDED', takenBackCents: 1000 },
      });
    });

    // Of any kind: what it was for changes nothing of what is left of it.
    describe.each([
      ['a plan', {}],
      ['a promotion', { promotionId: 'promo_1' }],
    ])('lost by the payment of %s', (_, kind) => {
      const lost = (
        amountCents: number,
        { others = [] as string[], currency = 'EUR', ...held } = {},
      ) => {
        prisma.transaction.findUnique.mockResolvedValue({
          ...PAYMENT,
          status: 'DISPUTED',
          ...kind,
          ...held,
        });
        prisma.paymentDispute.findMany.mockResolvedValue([
          { stripeDisputeId: 'dp_1', status: 'lost', amountCents, currency },
          ...others.map((status, index) => ({
            stripeDisputeId: `dp_${index + 2}`,
            status,
            amountCents: 100,
            currency: 'EUR',
          })),
        ]);
        return dispute('lost');
      };
      const written = () => prisma.transaction.update.mock.calls[0]?.[0].data;

      it('in part, counts again with how much the bank took back', async () => {
        await lost(400);
        expect(written()).toEqual({ status: 'COMPLETED', takenBackCents: 400 });
      });

      it('in part, is held while the bank disputes another part', async () => {
        await lost(400, { others: ['needs_response'] });
        expect(written()).toEqual({ status: 'DISPUTED', takenBackCents: 400 });
      });

      it('whole, is refunded', async () => {
        await lost(1000);
        expect(written()).toEqual({ status: 'REFUNDED', takenBackCents: 1000 });
      });

      it('with the rest given back before, is refunded', async () => {
        await lost(700, { refundedCents: 300 } as object);
        expect(written()).toEqual({ status: 'REFUNDED', takenBackCents: 700 });
      });

      it('in a currency that cannot be compared, is refunded', async () => {
        await lost(400, { currency: 'USD' });
        expect(written()).toEqual({ status: 'REFUNDED', takenBackCents: 1000 });
      });

      it('and decided for us later, counts again whole', async () => {
        await lost(400, {
          status: 'COMPLETED',
          takenBackCents: 400,
        } as object);
        prisma.paymentDispute.findMany.mockResolvedValue([
          { stripeDisputeId: 'dp_1', status: 'won', amountCents: 400 },
        ]);
        await dispute('won');
        expect(written()).toEqual({ status: 'COMPLETED', takenBackCents: 0 });
      });

      it.each([
        ['is written down later', 0, '2026-12-01', 1],
        ['is left alone once refunded whole', 1000, '2026-12-01', 0],
        // Nobody can tell the refund from what the bank took.
        ['is left alone when a refund may hide in it', 0, '2026-10-01', 0],
      ])(
        'before that was counted, %s',
        async (_case, refundedCents, day, times) => {
          const payment = {
            ...PAYMENT,
            stripePaymentIntentId: 'pi_1',
            status: 'REFUNDED',
            refundedCents,
            createdAt: new Date(day),
          };
          await lost(400, payment as object);
          if (!times) expect(written()).toBeUndefined();
          prisma.transaction.update.mockClear();
          prisma.transaction.findMany.mockImplementation(async ({ where }) =>
            where.takenBackCents === 0 ? [payment] : [],
          );
          prisma.paymentDispute.findMany.mockResolvedValue([
            {
              stripeDisputeId: 'dp_1',
              stripePaymentIntentId: 'pi_1',
              status: 'lost',
              amountCents: 400,
              currency: 'EUR',
            },
          ]);
          prisma.promotion.findMany.mockResolvedValue([]);
          prisma.adCampaignPayment.findMany.mockResolvedValue([]);

          await events.disputes.applyMissedDisputes();

          expect(prisma.transaction.update).toHaveBeenCalledTimes(times);
          if (times) {
            expect(written()).toEqual({
              status: 'COMPLETED',
              takenBackCents: 400,
            });
          }
        },
      );

      it('writes nothing again when it comes again', async () => {
        await lost(400, {
          status: 'COMPLETED',
          takenBackCents: 400,
        } as object);
        expect(written()).toBeUndefined();
      });
    });

    describe('of a promotion', () => {
      beforeEach(() => {
        prisma.transaction.findUnique.mockResolvedValue({
          ...PAYMENT,
          promotionId: 'promo_1',
        });
      });
      const held = {
        where: { id: 'promo_1', disputedAt: null },
        data: { disputedAt: expect.any(Date) },
      };
      const released = {
        where: { id: 'promo_1', disputedAt: { not: null } },
        data: { disputedAt: null },
      };
      const ended = {
        where: { id: 'promo_1', status: { in: ['ACTIVE', 'PAUSED'] } },
        data: { status: 'CANCELLED' },
      };
      // Nothing is left for staff to give back.
      const cleared = {
        where: {
          id: 'promo_1',
          refundedAt: null,
          refundSkippedAt: { not: null },
        },
        data: {
          refundAttempts: null,
          refundSkippedAt: null,
          refundSkippedReason: null,
        },
      };
      const mirrored = (
        id: string,
        status: string,
        amountCents = 1000,
        currency = 'EUR',
      ) => ({ stripeDisputeId: id, status, amountCents, currency });

      it('holds the promotion while the dispute is open, without ending it', async () => {
        await dispute('needs_response');

        expect(prisma.promotion.updateMany.mock.calls).toEqual([[held]]);
      });

      it.each(['won', 'prevented'])(
        'lets the promotion go on where it was once the dispute is %s, and a refund the dispute stopped be made',
        async (status) => {
          await dispute(status);

          expect(prisma.promotion.updateMany.mock.calls).toEqual([
            [released],
            [
              {
                where: {
                  id: 'promo_1',
                  refundedAt: null,
                  refundSkippedReason: { endsWith: 'charge_disputed' },
                },
                data: {
                  refundAttempts: null,
                  refundSkippedAt: null,
                  refundSkippedReason: null,
                },
              },
            ],
          ]);
        },
      );

      it('keeps holding the promotion while another dispute of its payment is open', async () => {
        prisma.paymentDispute.findMany.mockResolvedValue([
          mirrored('dp_1', 'won'),
          mirrored('dp_2', 'under_review'),
          mirrored('dp_3', 'warning_needs_response'),
        ]);

        await dispute('won');

        expect(prisma.paymentDispute.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: { stripePaymentIntentId: 'pi_1' } }),
        );
        expect(prisma.promotion.updateMany.mock.calls).toEqual([[held]]);
      });

      it('never lets go of a promotion whose payment another dispute took back', async () => {
        prisma.paymentDispute.findMany.mockResolvedValue([
          mirrored('dp_1', 'won'),
          mirrored('dp_2', 'lost'),
        ]);

        await dispute('won');

        expect(prisma.promotion.updateMany.mock.calls).toEqual([
          [held],
          [ended],
          [cleared],
        ]);
      });

      it('counts no other dispute that was released, nor an inquiry', async () => {
        prisma.paymentDispute.findMany.mockResolvedValue([
          mirrored('dp_2', 'won'),
          mirrored('dp_3', 'warning_closed'),
        ]);

        await dispute('won');

        expect(prisma.promotion.updateMany.mock.calls[0]).toEqual([released]);
      });

      it('leaves the rest to staff, once, when the bank took back only a part', async () => {
        prisma.paymentDispute.findMany.mockResolvedValue([
          mirrored('dp_1', 'lost', 400),
        ]);

        await dispute('lost');
        prisma.promotion.updateMany.mockResolvedValue({ count: 0 });
        await dispute('lost');

        expect(prisma.promotion.updateMany.mock.calls.slice(0, 3)).toEqual([
          [held],
          [ended],
          [
            {
              where: {
                id: 'promo_1',
                budgetCents: { gt: 0 },
                refundedAt: null,
                // One a dispute stopped was not settled by anybody.
                OR: [
                  { refundSkippedAt: null },
                  { refundSkippedReason: { endsWith: 'charge_disputed' } },
                ],
              },
              data: {
                refundSkippedAt: expect.any(Date),
                refundSkippedReason: 'disputed_in_part',
              },
            },
          ],
        ]);
        expect(sentry.captureMessage).toHaveBeenCalledTimes(1);
      });

      it.each([
        ['nothing else was left of the payment', 'EUR', 600],
        ['it is told in another currency', 'USD', 0],
      ])(
        'asks staff for nothing when %s',
        async (_, currency, refundedCents) => {
          prisma.transaction.findUnique.mockResolvedValue({
            ...PAYMENT,
            promotionId: 'promo_1',
            refundedCents,
          });
          prisma.paymentDispute.findMany.mockResolvedValue([
            mirrored('dp_1', 'lost', 400, currency),
          ]);

          await dispute('lost');

          expect(prisma.promotion.updateMany.mock.calls).toEqual([
            [held],
            [ended],
            [cleared],
          ]);
          expect(sentry.captureMessage).not.toHaveBeenCalled();
        },
      );

      it('tells staff nothing of what was not written', async () => {
        prisma.paymentDispute.findMany.mockResolvedValue([
          mirrored('dp_1', 'lost', 400),
        ]);
        prisma.transaction.update.mockRejectedValueOnce(new Error('db down'));

        await expect(dispute('lost')).rejects.toThrow('db down');

        expect(sentry.captureMessage).not.toHaveBeenCalled();
      });

      describe('whose notice ended nothing', () => {
        beforeEach(() => {
          prisma.paymentDispute.findMany.mockImplementation(({ where }) =>
            where.status === 'lost'
              ? [
                  { stripeDisputeId: 'dp_1', stripePaymentIntentId: 'pi_1' },
                  { stripeDisputeId: 'dp_2', stripePaymentIntentId: 'pi_2' },
                ].map((one) => ({ ...one, status: 'lost' }))
              : [],
          );
          // None is held for nothing.
          prisma.transaction.findMany.mockImplementation(({ where }) =>
            where.status === 'DISPUTED'
              ? []
              : [
                  { stripePaymentIntentId: 'pi_1', promotionId: 'promo_1' },
                  { stripePaymentIntentId: 'pi_2', promotionId: 'promo_2' },
                ],
          );
          prisma.adCampaignPayment.findMany.mockResolvedValue([]);
        });

        it('is ended later, tied to its payment or not, and no other', async () => {
          prisma.promotion.findMany.mockResolvedValue([
            { id: 'promo_1', status: 'ACTIVE', disputedAt: null },
          ]);

          await events.disputes.applyMissedDisputes();

          expect(prisma.promotion.updateMany.mock.calls).toEqual([
            [held],
            [ended],
            [cleared],
          ]);
        });

        it('does not keep the others from ending when it fails', async () => {
          prisma.promotion.findMany.mockResolvedValue([
            { id: 'promo_1', status: 'PAUSED', disputedAt: new Date() },
            { id: 'promo_2', status: 'EXPIRED', disputedAt: null },
          ]);
          prisma.$transaction.mockRejectedValueOnce(new Error('db down'));

          await events.disputes.applyMissedDisputes();

          expect(prisma.promotion.updateMany).toHaveBeenCalledTimes(3);
        });

        it.each([
          ['a part of the payment', 400, 1000, 1],
          ['a part, with nothing left to owe', 400, 0, 0],
          ['all of the payment', 1000, 1000, 0],
        ])(
          'looks again at one that is over only when something is owed: the bank took back %s',
          async (_, amountCents, budgetCents, times) => {
            prisma.paymentDispute.findMany.mockResolvedValue([
              {
                ...mirrored('dp_1', 'lost', amountCents),
                stripePaymentIntentId: 'pi_1',
              },
            ]);
            prisma.transaction.findMany.mockResolvedValueOnce([
              {
                ...PAYMENT,
                stripePaymentIntentId: 'pi_1',
                promotionId: 'promo_1',
              },
            ]);
            prisma.promotion.findMany.mockResolvedValue([
              {
                id: 'promo_1',
                status: 'CANCELLED',
                disputedAt: new Date(),
                budgetCents,
              },
            ]);

            await events.disputes.applyMissedDisputes();

            expect(prisma.$transaction).toHaveBeenCalledTimes(times);
            // Staff are asked for the rest.
            expect(sentry.captureMessage).toHaveBeenCalledTimes(times);
          },
        );

        it.each([
          ['no longer asked for one the bank gave back whole', 1000, {}, 1],
          ['not asked again for the rest of one', 400, {}, 0],
          [
            'left alone once they settled it',
            1000,
            { refundedAt: new Date() },
            0,
          ],
        ])('staff are %s', async (_, amountCents, over, times) => {
          prisma.paymentDispute.findMany.mockResolvedValue([
            {
              ...mirrored('dp_1', 'lost', amountCents),
              stripePaymentIntentId: 'pi_1',
            },
          ]);
          prisma.transaction.findMany.mockResolvedValueOnce([
            {
              ...PAYMENT,
              stripePaymentIntentId: 'pi_1',
              promotionId: 'promo_1',
            },
          ]);
          prisma.promotion.findMany.mockResolvedValue([
            {
              id: 'promo_1',
              status: 'CANCELLED',
              disputedAt: new Date(),
              budgetCents: 1000,
              refundedAt: null,
              refundSkippedAt: new Date(),
              refundSkippedReason: 'refund_failed',
              ...over,
            },
          ]);

          await events.disputes.applyMissedDisputes();

          expect(prisma.$transaction).toHaveBeenCalledTimes(times);
          if (times) {
            expect(prisma.promotion.updateMany).toHaveBeenLastCalledWith(
              cleared,
            );
          }
          expect(sentry.captureMessage).not.toHaveBeenCalled();
        });

        it('asks nothing more when no dispute was lost', async () => {
          prisma.paymentDispute.findMany.mockResolvedValue([]);

          await events.disputes.applyMissedDisputes();

          expect(prisma.promotion.findMany).not.toHaveBeenCalled();
        });
      });

      describe('still held though the bank decided', () => {
        const disputes = (...statuses: string[]) => {
          prisma.transaction.findMany.mockResolvedValue([
            { stripePaymentIntentId: 'pi_1' },
          ]);
          prisma.transaction.findUnique.mockResolvedValue({
            ...PAYMENT,
            status: 'DISPUTED',
            promotionId: 'promo_1',
          });
          prisma.paymentDispute.findMany.mockImplementation(({ where }) =>
            where.status === 'lost'
              ? []
              : statuses.map((status, i) => ({
                  ...mirrored(`dp_${i}`, status),
                  stripePaymentIntentId: 'pi_1',
                })),
          );
        };
        const released = {
          where: { id: 'tx_1', status: 'DISPUTED' },
          data: { status: 'COMPLETED' },
        };

        it('is let go of later', async () => {
          disputes('won', 'won');
          await events.disputes.applyMissedDisputes();
          expect(prisma.transaction.updateMany).toHaveBeenCalledTimes(1);
          expect(prisma.transaction.updateMany).toHaveBeenCalledWith(released);
        });

        it.each([
          ['one of them is still open', ['won', 'needs_response']],
          ['one ended with what may be a refund', ['won', 'prevented']],
          ['none is known', []],
        ])('stays held while %s', async (_case, statuses) => {
          disputes(...statuses);
          await events.disputes.applyMissedDisputes();
          expect(prisma.transaction.updateMany).not.toHaveBeenCalled();
        });
      });

      it('ends the promotion when the dispute is lost, and keeps it held', async () => {
        await dispute('lost');

        expect(prisma.promotion.updateMany.mock.calls).toEqual([
          [held],
          [ended],
          [cleared],
        ]);
      });

      it('changes nothing for an inquiry', async () => {
        await dispute('warning_needs_response');

        expect(prisma.promotion.updateMany).not.toHaveBeenCalled();
      });
    });

    it('touches no promotion for a payment of something else', async () => {
      await dispute('lost');

      expect(prisma.promotion.updateMany).not.toHaveBeenCalled();
    });

    it('writes nothing again for a lost dispute already recorded, nor for a failed payment', async () => {
      for (const status of ['REFUNDED', 'FAILED']) {
        prisma.transaction.findUnique.mockResolvedValue({
          ...PAYMENT,
          status,
          takenBackCents: status === 'REFUNDED' ? 1000 : 0,
        });
        await dispute('lost');
      }

      expect(prisma.transaction.update).not.toHaveBeenCalled();
    });

    it('does nothing for a dispute with no id, no payment or an unknown payment', async () => {
      await events.disputes.applyDisputeToPayment({ payment_intent: 'pi_1' });
      await events.disputes.applyDisputeToPayment({ id: 'dp_1' });
      expect(prisma.transaction.findUnique).not.toHaveBeenCalled();

      prisma.transaction.findUnique.mockResolvedValue(null);
      await events.disputes.applyDisputeToPayment({
        id: 'dp_1',
        payment_intent: 'pi_1',
      });

      expect(prisma.transaction.updateMany).not.toHaveBeenCalled();
    });

    it('holds the payment of a dispute that names no state yet', async () => {
      await events.disputes.applyDisputeToPayment({
        id: 'dp_1',
        payment_intent: 'pi_1',
      });

      expect(prisma.transaction.updateMany).toHaveBeenCalledWith({
        where: { id: 'tx_1', status: 'COMPLETED' },
        data: { status: 'DISPUTED' },
      });
    });
  });
});
