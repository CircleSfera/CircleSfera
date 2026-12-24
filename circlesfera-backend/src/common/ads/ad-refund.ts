import type { AdCampaignStatus, Prisma } from '@prisma/client';
import { closeAdPayments } from './ad-live-payments.js';
import { holdAdCampaign } from './ad-review.js';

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
