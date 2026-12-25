import type { Prisma } from '@prisma/client';
import { budgetRaisesOf } from './ad-budget-raise.js';

// A payment that still pays for its campaign: taken, and nobody has worked
// out yet what is given back of it.
export const LIVE_AD_PAYMENT = {
  status: 'PAID',
  refundBudgetCents: null,
  closedAt: null,
} as const satisfies Prisma.AdCampaignPaymentWhereInput;

// The last payment of a whole campaign, and those that made its budget larger
// since.
export async function paymentsItLivesOn(
  tx: Prisma.TransactionClient,
  campaignId: string,
): Promise<string[]> {
  const paid = await tx.adCampaignPayment.findMany({
    where: { campaignId, status: 'PAID' },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, budgetRaises: true },
  });
  const whole = paid.findIndex((one) => budgetRaisesOf(one).length === 0);
  return paid.slice(0, whole + 1).map(({ id }) => id);
}

// Whether all it lives on still pays for the campaign: nothing given back nor
// about to be.
export async function isStillPaid(
  tx: Prisma.TransactionClient,
  campaignId: string,
): Promise<boolean> {
  const ids = await paymentsItLivesOn(tx, campaignId);
  if (ids.length === 0) return false;
  const [live, kept] = await Promise.all([
    tx.adCampaignPayment.count({
      where: { id: { in: ids }, ...LIVE_AD_PAYMENT },
    }),
    tx.transaction.findMany({
      where: {
        adPaymentId: { in: ids },
        status: { notIn: ['REFUNDED', 'FAILED'] },
        // One the bank took back in part keeps the rest, and pays for no
        // campaign.
        takenBackCents: 0,
      },
      select: { adPaymentId: true },
    }),
  ]);
  return (
    live === ids.length &&
    ids.every((id) => kept.some(({ adPaymentId }) => adPaymentId === id))
  );
}

// Works out what is given back of each payment of a campaign the caller holds
// and that spends nothing more: what its views did not use, before VAT, taken
// from the last payment first. From here on they no longer pay for it, and
// the amount never changes, however often the refund is tried. One spent
// whole is closed: nothing of it is owed. `givenBackId` is one closed already
// because all of it is back with the buyer, whose amount was not worked out:
// it is what is owed if that is undone. It counts as not spent before the
// others, or the buyer would be given back more than they did not spend.
export async function closeAdPayments(
  tx: Prisma.TransactionClient,
  campaignId: string,
  givenBackId?: string,
): Promise<void> {
  const { closedAt, ...taken } = LIVE_AD_PAYMENT;
  const [campaign, payments] = await Promise.all([
    tx.adCampaign.findUnique({
      where: { id: campaignId },
      select: { spentCents: true },
    }),
    tx.adCampaignPayment.findMany({
      where: {
        campaignId,
        ...taken,
        OR: [{ closedAt }, ...(givenBackId ? [{ id: givenBackId }] : [])],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, budgetCents: true },
    }),
  ]);
  if (givenBackId) {
    payments.sort(
      (a, b) => Number(b.id === givenBackId) - Number(a.id === givenBackId),
    );
  }
  const paid = payments.reduce((sum, payment) => sum + payment.budgetCents, 0);
  let unspent = Math.max(0, paid - (campaign?.spentCents ?? 0));
  for (const { id, budgetCents } of payments) {
    const refundBudgetCents = Math.min(budgetCents, unspent);
    unspent -= refundBudgetCents;
    await tx.adCampaignPayment.update({
      where: { id },
      data: {
        refundBudgetCents,
        ...(refundBudgetCents === 0 && { closedAt: new Date() }),
      },
    });
  }
}
