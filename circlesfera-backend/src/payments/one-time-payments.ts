import type { Prisma } from '@prisma/client';
import { AD_CAMPAIGN_CHECKOUT } from './ad-campaign-checkout.js';

// The kinds of checkout (metadata.type) that PaymentEventsService follows, not
// the plans of PaymentNoticesService. STRIPE_SUBSCRIPTION is dead legacy
// metadata (VIP subscriptions were removed): known here so that it stays a
// no-op instead of falling through to plan checkout processing.
const ONE_TIME_CHECKOUT_TYPES = new Set([
  'PROMOTION',
  AD_CAMPAIGN_CHECKOUT,
  'STRIPE_SUBSCRIPTION',
]);

export function isOneTimeCheckoutType(type: string | undefined): boolean {
  return !!type && ONE_TIME_CHECKOUT_TYPES.has(type);
}

export const stripeId = (
  value: string | { id: string } | null | undefined,
): string | undefined => (typeof value === 'string' ? value : value?.id);

// Holds a payment until the transaction ends, so its notices take turns. A
// row that only refers to it, as a dispute does, is not kept waiting.
export const holdPayment = (
  db: Prisma.TransactionClient,
  paymentIntentId: string,
) =>
  db.$queryRaw`SELECT id FROM "transactions" WHERE "stripePaymentIntentId" = ${paymentIntentId} FOR NO KEY UPDATE`;

// Nobody pays any more for a promotion whose payment was given back whole,
// by a refund or by the bank: it is not shown. Whose refund it was, the
// app's or one made by hand, is for the job that refunds cancelled
// promotions to find out and record.
export async function endRefundedPromotion(
  db: Prisma.TransactionClient,
  promotionId: string,
): Promise<void> {
  await db.promotion.updateMany({
    where: {
      id: promotionId,
      status: { in: ['ACTIVE', 'PAUSED'] },
    },
    data: { status: 'CANCELLED' },
  });
}

// The payment a provider payment intent made, with what a refund or a
// dispute needs of it.
export function paymentOf(
  paymentIntentId: string,
  db: Prisma.TransactionClient,
) {
  return db.transaction.findUnique({
    where: { stripePaymentIntentId: paymentIntentId },
    select: {
      id: true,
      status: true,
      amount: true,
      currency: true,
      refundedCents: true,
      takenBackCents: true,
      createdAt: true,
      adPaymentId: true,
      promotionId: true,
    },
  });
}
