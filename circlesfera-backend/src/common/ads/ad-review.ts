import type { AdCampaignStatus, Prisma } from '@prisma/client';
import { budgetRaisesOf } from './ad-budget-raise.js';

// A campaign that is paid and not over: what stops it, and what sends its ads
// back to review, acts on these only.
export const RUNNING_AD_CAMPAIGN = [
  'IN_REVIEW',
  'ACTIVE',
  'PAUSED',
] as const satisfies AdCampaignStatus[];

// A payment that still pays for its campaign: taken, and nobody has worked
// out yet what is given back of it.
export const LIVE_AD_PAYMENT = {
  status: 'PAID',
  refundBudgetCents: null,
  closedAt: null,
} as const satisfies Prisma.AdCampaignPaymentWhereInput;

// Holds a campaign until the transaction ends, as every write to it, its ad
// sets or its ads does.
export async function holdAdCampaign(
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
  campaignId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "ad_campaigns" WHERE id = ${campaignId} FOR UPDATE`;
}

// A company of Spain pays VAT unless its postal code is of the Canary
// Islands, Ceuta or Melilla, and that code is its own word: charged none,
// staff check its address before anything of it is shown.
export function hasAddressToCheck(
  payment:
    | { billingCountry: string; vatCents: number | null }
    | null
    | undefined,
): boolean {
  return payment?.billingCountry === 'ES' && !payment.vatCents;
}

// Sends ads of a campaign the caller holds to review: whatever staff decided
// of them before no longer counts, and they are not shown until they are
// approved again. An appeal still open against one of those decisions has
// nothing left to decide. In a draft nobody reviews them yet: they are sent
// when it is paid.
export async function askForReview(
  tx: Prisma.TransactionClient,
  ads: Prisma.AdWhereInput,
  campaignStatus: AdCampaignStatus,
): Promise<void> {
  const rejected = await tx.ad.findMany({
    where: { AND: [ads, { reviewStatus: 'REJECTED' }] },
    select: { id: true },
  });
  if (rejected.length > 0) {
    await tx.appeal.updateMany({
      where: {
        targetType: 'AD_REJECTION',
        targetId: { in: rejected.map(({ id }) => id) },
        status: 'PENDING',
      },
      data: { status: 'WITHDRAWN', resolvedAt: new Date() },
    });
  }
  await tx.ad.updateMany({
    where: ads,
    data: {
      reviewStatus: 'PENDING',
      submittedAt: campaignStatus === 'DRAFT' ? null : new Date(),
      reviewedAt: null,
      decidedVersion: null,
      reviewedById: null,
      rejectionRule: null,
      rejectionReason: null,
    },
  });
}

// Puts a campaign the caller holds where the review of its ads says:
// - one approved: it runs, unless the advertiser paused it.
// - none approved and one waiting: it is in review.
// - all of them rejected: it is rejected.
// A rejected one comes back when an appeal is won: running if its payments are
// still ours, or as a draft to pay again if one was given back. While the bank
// disputes a payment nothing moves; it is settled once the dispute is won.
export async function settleAdReview(
  tx: Prisma.TransactionClient,
  campaignId: string,
): Promise<AdCampaignStatus | null> {
  const campaign = await tx.adCampaign.findUnique({
    where: { id: campaignId },
    select: {
      status: true,
      disputedAt: true,
      adSets: { select: { ads: { select: { reviewStatus: true } } } },
    },
  });
  if (!campaign) return null;
  const { status } = campaign;
  const running = (RUNNING_AD_CAMPAIGN as readonly string[]).includes(status);
  if (campaign.disputedAt || !(running || status === 'REJECTED')) {
    return status;
  }
  const reviews = campaign.adSets.flatMap(({ ads }) =>
    ads.map((ad) => ad.reviewStatus),
  );
  let next: AdCampaignStatus = 'REJECTED';
  if (reviews.includes('APPROVED')) next = 'ACTIVE';
  else if (reviews.includes('PENDING')) next = 'IN_REVIEW';

  if (next !== 'REJECTED') {
    if (status === 'PAUSED') next = 'PAUSED';
    if (status === 'REJECTED' && !(await isStillPaid(tx, campaignId))) {
      next = 'DRAFT';
    }
  }
  if (next === 'DRAFT') {
    // Paid again, its budgets are charged for all their days.
    await tx.adSet.updateMany({
      where: { campaignId },
      data: { notChargedCents: 0 },
    });
    await tx.ad.updateMany({
      where: { reviewStatus: 'PENDING', adSet: { campaignId } },
      data: { submittedAt: null },
    });
  }
  if (next !== status) {
    await tx.adCampaign.update({
      where: { id: campaignId },
      data: { status: next },
    });
  }
  return next;
}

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
async function isStillPaid(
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
      },
      select: { adPaymentId: true },
    }),
  ]);
  return (
    live === ids.length &&
    ids.every((id) => kept.some(({ adPaymentId }) => adPaymentId === id))
  );
}

// The content of a post changed: the ads that show it are reviewed again, so
// what was approved is what is shown. In a campaign already rejected, a
// rejection stays, for its appeal, and the ad only remembers that it changed;
// one approved by an appeal while the bank disputes the payment is reviewed
// again too.
export async function reviewAdsOfPost(
  tx: Prisma.TransactionClient,
  postId: string,
): Promise<void> {
  const ads = await tx.ad.findMany({
    where: {
      postId,
      adSet: {
        campaign: {
          status: { in: ['DRAFT', ...RUNNING_AD_CAMPAIGN, 'REJECTED'] },
        },
      },
    },
    select: { adSet: { select: { campaignId: true } } },
  });
  // Always in the same order, so two changes at once never wait for each
  // other.
  const campaignIds = [
    ...new Set(ads.map(({ adSet }) => adSet.campaignId)),
  ].sort();
  for (const campaignId of campaignIds) {
    await holdAdCampaign(tx, campaignId);
    const campaign = await tx.adCampaign.findUnique({
      where: { id: campaignId },
      select: { status: true },
    });
    if (!campaign) continue;
    const { status } = campaign;
    const which = { postId, adSet: { campaignId } };
    if (status === 'REJECTED') {
      await tx.ad.updateMany({
        where: { ...which, reviewStatus: 'REJECTED' },
        data: { submittedAt: new Date() },
      });
      await askForReview(
        tx,
        { ...which, reviewStatus: { not: 'REJECTED' } },
        status,
      );
    } else if (
      status === 'DRAFT' ||
      (RUNNING_AD_CAMPAIGN as readonly string[]).includes(status)
    ) {
      // One that ended while it was waited for keeps its decisions.
      await askForReview(tx, which, status);
      await settleAdReview(tx, campaignId);
    }
  }
}
