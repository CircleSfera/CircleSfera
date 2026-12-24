import { describe, expect, it, vi } from 'vitest';
import { assertNothingTakenBack } from './payment-disputes.js';

describe('assertNothingTakenBack', () => {
  const check = (payment: Record<string, unknown> | null) => {
    const db = {
      paymentDispute: {
        findMany: vi
          .fn()
          .mockResolvedValue(
            payment ? [{ transaction: { adPaymentId: 'payment' } }] : [],
          ),
      },
      adCampaignPayment: { findMany: vi.fn().mockResolvedValue([payment]) },
    };
    return { db, answer: assertNothingTakenBack(db as never, 'buyer') };
  };

  it('looks only at the disputes lost of their advertising that staff have not settled', async () => {
    const { db, answer } = check(null);
    await expect(answer).resolves.toBeUndefined();
    expect(db.paymentDispute.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: 'lost',
          settledAt: null,
          transaction: { type: 'AD_CAMPAIGN_PAYMENT', senderId: 'buyer' },
        },
      }),
    );
  });

  it.each([
    ['whose ads were shown', 'PAID', 600],
    ['whose campaign has not been worked out yet', 'PAID', null],
  ])(
    'stops who has the money of a payment %s',
    async (_which, status, refund) => {
      await expect(
        check({ status, budgetCents: 1000, refundBudgetCents: refund }).answer,
      ).rejects.toMatchObject({ errorCode: 'PAYMENT_TAKEN_BACK' });
    },
  );

  it.each([
    ['whose ads were never shown', 'PAID', 1000],
    ['that never paid for its campaign', 'NOT_APPLIED', 400],
  ])('lets buy who has that of one %s', async (_which, status, refund) => {
    await expect(
      check({ status, budgetCents: 1000, refundBudgetCents: refund }).answer,
    ).resolves.toBeUndefined();
  });
});
