import { beforeEach, describe, expect, it, vi } from 'vitest';
import { settleRefundedByHand } from './hand-refunds.js';

describe('what staff refund from the provider', () => {
  const db = {
    promotion: { updateMany: vi.fn() },
    adCampaignPayment: { findFirst: vi.fn(), updateMany: vi.fn() },
  };
  const settle = (refundedCents: number) =>
    settleRefundedByHand(
      db as never,
      { adPaymentId: 'pay-1', promotionId: null },
      refundedCents,
    );

  beforeEach(() => {
    vi.resetAllMocks();
    db.adCampaignPayment.findFirst.mockResolvedValue({
      budgetCents: 5000,
      totalCents: 6050,
      refundBudgetCents: 2000,
    });
  });

  it('settles a payment left to them once all that was owed is back, VAT included', async () => {
    await settle(2419);
    expect(db.adCampaignPayment.updateMany).not.toHaveBeenCalled();

    await settle(2420);
    // Without an amount: refused later by the bank, it is owed again.
    expect(db.adCampaignPayment.updateMany.mock.calls).toEqual([
      [
        {
          where: {
            id: 'pay-1',
            refundSkippedAt: { not: null },
            closedAt: null,
          },
          data: { closedAt: expect.any(Date) },
        },
      ],
    ]);
    expect(db.promotion.updateMany).not.toHaveBeenCalled();
  });

  it('leaves alone a payment that was not left to them', async () => {
    db.adCampaignPayment.findFirst.mockResolvedValue(null);
    await settle(6050);
    expect(db.adCampaignPayment.updateMany).not.toHaveBeenCalled();
  });
});
