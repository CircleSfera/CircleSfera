import type { Prisma } from '@prisma/client';
import { unspentWithVat } from '../common/ads/ad-refund.js';
import {
  NOTHING_WAS_OWED,
  refundFailedReason,
} from '../common/payments/refund-errors.js';

// What staff refund of a payment from the provider's own pages. The provider
// tells of it, so nobody writes it down: what was left to staff is settled
// once all of it was given back, and owed again if the bank refuses it.

interface PaidFor {
  adPaymentId: string | null;
  promotionId: string | null;
}

// `refundedCents` is what was refunded of the payment in total.
export async function settleRefundedByHand(
  db: Prisma.TransactionClient,
  { adPaymentId, promotionId }: PaidFor,
  refundedCents: number,
): Promise<void> {
  const now = new Date();
  if (promotionId) {
    await db.promotion.updateMany({
      where: {
        id: promotionId,
        refundSkippedAt: { not: null },
        refundedAt: null,
        budgetCents: { gt: 0, lte: refundedCents },
      },
      data: { refundedAt: now, refundConfirmedAt: now },
    });
  }
  if (!adPaymentId) return;
  const left = { id: adPaymentId, refundSkippedAt: { not: null } };
  const payment = await db.adCampaignPayment.findFirst({
    where: { ...left, closedAt: null, refundBudgetCents: { gt: 0 } },
    select: { budgetCents: true, totalCents: true, refundBudgetCents: true },
  });
  if (!payment || unspentWithVat(payment) > refundedCents) return;
  await db.adCampaignPayment.updateMany({
    where: { ...left, closedAt: null },
    data: { closedAt: now },
  });
}

// A refund made by hand that the bank refused: what it had settled of a
// promotion is owed again, and left to staff. Not when a refund of ours or a
// transfer gave it back, nor when staff said that nothing was owed.
export async function reopenPromotionRefund(
  db: Prisma.TransactionClient,
  promotionId: string,
  isStopped: boolean,
): Promise<void> {
  const givenBack = await db.transaction.findFirst({
    where: { promotionId, amount: { lt: 0 }, status: { not: 'FAILED' } },
    select: { id: true },
  });
  if (givenBack) return;
  await db.promotion.updateMany({
    where: {
      id: promotionId,
      refundedAt: { not: null },
      budgetCents: { gt: 0 },
      OR: [
        { refundSkippedReason: null },
        { refundSkippedReason: { not: NOTHING_WAS_OWED } },
      ],
    },
    data: {
      refundedAt: null,
      refundConfirmedAt: null,
      refundSkippedAt: new Date(),
      refundSkippedReason: refundFailedReason(isStopped),
    },
  });
}
