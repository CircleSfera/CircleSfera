import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RefundWatchService } from './refund-watch.service.js';

describe('RefundWatchService', () => {
  const prisma = {
    promotion: { findMany: vi.fn(), updateMany: vi.fn() },
    adCampaignPayment: { findMany: vi.fn() },
    transaction: { findFirst: vi.fn(), findMany: vi.fn() },
    $transaction: vi.fn(),
  };
  const stripe = {
    listFailedRefundEvents: vi.fn(),
    getRefund: vi.fn(),
    getRefundsOf: vi.fn(),
  };
  const payments = { processWebhookEvent: vi.fn() };
  const paymentEvents = { handleRefundFailed: vi.fn() };
  let watch: RefundWatchService;

  beforeEach(() => {
    vi.resetAllMocks();
    payments.processWebhookEvent.mockResolvedValue(undefined);
    watch = new RefundWatchService(
      prisma as never,
      stripe as never,
      payments as never,
      paymentEvents as never,
    );
  });

  describe('the refunds that failed', () => {
    it('are each processed as their notice, though one of them fails', async () => {
      const events = [{ id: 'evt_1' }, { id: 'evt_2' }];
      stripe.listFailedRefundEvents.mockResolvedValue(events);
      payments.processWebhookEvent.mockRejectedValueOnce(new Error('db down'));

      await watch.applyFailedRefunds(new Date('2026-10-30T12:00:00.000Z'));

      // Less than the thirty days a processed notice is kept for.
      expect(stripe.listFailedRefundEvents).toHaveBeenCalledWith(
        new Date('2026-10-05T12:00:00.000Z'),
      );
      expect(
        payments.processWebhookEvent.mock.calls.map(([event]) => event),
      ).toEqual(events);
    });

    it('are read again later when the provider does not answer', async () => {
      stripe.listFailedRefundEvents.mockRejectedValue(new Error('no answer'));
      await expect(watch.applyFailedRefunds()).resolves.toBeUndefined();
    });
  });

  it('looks at every refund left to staff, though one cannot be read', async () => {
    prisma.promotion.findMany.mockResolvedValue([{ id: 'promo_1' }]);
    prisma.adCampaignPayment.findMany.mockResolvedValue([{ id: 'pay_1' }]);
    prisma.transaction.findMany.mockResolvedValue([
      { id: 'tx_1' },
      { id: 'tx_2' },
    ]);
    prisma.$transaction.mockRejectedValue(new Error('db down'));

    await expect(watch.settleGivenBack()).resolves.toBeUndefined();

    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
  });

  describe('a refund written down before the bank gave it back', () => {
    const waiting = { refundedAt: { not: null }, refundConfirmedAt: null };

    beforeEach(() => {
      prisma.promotion.findMany.mockResolvedValue([{ id: 'promo_1' }]);
      prisma.transaction.findFirst.mockResolvedValue({
        stripePaymentIntentId: 're_1',
      });
    });

    it('is confirmed once the bank gave it back', async () => {
      stripe.getRefund.mockResolvedValue({ id: 're_1', status: 'succeeded' });
      await watch.confirmRefunds();
      expect(prisma.promotion.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: waiting }),
      );
      expect(stripe.getRefund).toHaveBeenCalledWith('re_1');
      expect(prisma.promotion.updateMany).toHaveBeenCalledWith({
        where: { id: 'promo_1', ...waiting },
        data: { refundConfirmedAt: expect.any(Date) },
      });
      expect(paymentEvents.handleRefundFailed).not.toHaveBeenCalled();
    });

    it.each(['failed', 'canceled'])(
      'is undone, and not asked about again, when it %s',
      async (status) => {
        const refund = { id: 're_1', status };
        stripe.getRefund.mockResolvedValue(refund);
        await watch.confirmRefunds();
        expect(paymentEvents.handleRefundFailed).toHaveBeenCalledWith(
          refund,
          expect.any(Function),
        );
        const stand = { refundedCents: 300, someFailed: true };
        stripe.getRefundsOf.mockResolvedValue(stand);
        const [, readRefunds] = paymentEvents.handleRefundFailed.mock.calls[0];
        await expect(readRefunds('pi_1')).resolves.toBe(stand);
        expect(stripe.getRefundsOf).toHaveBeenCalledWith('pi_1');
        // One undone is no longer waiting: only one nothing is owed of is.
        expect(prisma.promotion.updateMany).toHaveBeenCalledExactlyOnceWith({
          where: { id: 'promo_1', ...waiting },
          data: { refundConfirmedAt: expect.any(Date) },
        });
      },
    );

    it('is asked about again while it is pending, after the others', async () => {
      stripe.getRefund.mockResolvedValue({ id: 're_1', status: 'pending' });
      await watch.confirmRefunds();
      expect(prisma.promotion.updateMany).toHaveBeenCalledWith({
        where: { id: 'promo_1', ...waiting },
        data: { updatedAt: expect.any(Date) },
      });
    });

    it('needs no asking when it was made by hand', async () => {
      prisma.transaction.findFirst.mockResolvedValue(null);
      await watch.confirmRefunds();
      expect(stripe.getRefund).not.toHaveBeenCalled();
      expect(prisma.promotion.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { refundConfirmedAt: expect.any(Date) },
        }),
      );
    });

    it('does not hold back the others when the provider does not answer', async () => {
      prisma.promotion.findMany.mockResolvedValue([
        { id: 'promo_1' },
        { id: 'promo_2' },
      ]);
      stripe.getRefund
        .mockRejectedValueOnce(new Error('no answer'))
        .mockResolvedValueOnce({ id: 're_2', status: 'succeeded' });
      await watch.confirmRefunds();
      expect(prisma.promotion.updateMany).toHaveBeenCalledTimes(1);
      expect(prisma.promotion.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'promo_2', ...waiting } }),
      );
    });
  });
});
