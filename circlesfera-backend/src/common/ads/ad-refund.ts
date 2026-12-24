import type { AdCampaignStatus, Prisma } from '@prisma/client';
import { holdAdCampaign, LIVE_AD_PAYMENT } from './ad-review.js';

// A campaign that is over: nothing more of it is shown or spent.
export const ENDED_AD_CAMPAIGN = [
  'COMPLETED',
  'REJECTED',
  'CANCELLED',
] as const satisfies AdCampaignStatus[];

// What is given back of a payment, with the share of the VAT charged on it.
export function unspentWithVat(payment: {
  refundBudgetCents: number | null;
  budgetCents: number;
  totalCents: number | null;
}): number {
  const unspent = payment.refundBudgetCents ?? 0;
  const { totalCents, budgetCents } = payment;
  if (!totalCents || budgetCents <= 0) return unspent;
  return Math.round((unspent * totalCents) / budgetCents);
}

// Works out what is given back of each payment of a campaign the caller holds
// and that spends nothing more: what its views did not use, before VAT, taken
// from the last payment first. From here on they no longer pay for it, and
// the amount never changes, however often the refund is tried. One spent
// whole is closed: nothing of it is owed. `givenBackId` is one closed already
// because it was given back whole, whose amount was not worked out: it is
// what is owed if that refund fails.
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

// Works out what is given back of every campaign of a person who is being
// erased: the payments are kept, their campaigns are not. Each is held before
// its payments are looked at, so one paid at the same moment is not missed;
// and the ledger before all of them, in the order the payment notices do.
export async function endAdCampaignsOf(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "transactions" WHERE "senderId" = ${userId} ORDER BY id FOR NO KEY UPDATE`;
  const campaigns = await tx.adCampaign.findMany({
    where: { profile: { userId } },
    // Always in the same order, so two changes at once never wait for each
    // other.
    orderBy: { id: 'asc' },
    select: { id: true },
  });
  for (const { id } of campaigns) {
    await holdAdCampaign(tx, id);
    await closeAdPayments(tx, id);
  }
  // Taken off the person and the campaign here, and not by the erasure: of a
  // row written in the same transaction, the database checks its campaign
  // again when the person is taken off it, and by then it is already gone.
  await tx.adCampaignPayment.updateMany({
    where: { OR: [{ userId }, { campaign: { profile: { userId } } }] },
    data: { userId: null, campaignId: null },
  });
}
