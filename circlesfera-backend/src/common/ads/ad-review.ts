import type { AdCampaignStatus, Prisma } from '@prisma/client';

// A campaign that is paid and not over: what stops it, and what sends its ads
// back to review, acts on these only.
export const RUNNING_AD_CAMPAIGN = [
  'IN_REVIEW',
  'ACTIVE',
  'PAUSED',
] as const satisfies AdCampaignStatus[];

// Holds a campaign until the transaction ends, as every write to it, its ad
// sets or its ads does.
export async function holdAdCampaign(
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
  campaignId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "ad_campaigns" WHERE id = ${campaignId} FOR UPDATE`;
}

// Sends ads of a campaign the caller holds to review: whatever staff decided
// of them before no longer counts, and they are not shown until they are
// approved again. In a draft nobody reviews them yet: they are sent when it is
// paid.
export async function askForReview(
  tx: Prisma.TransactionClient,
  ads: Prisma.AdWhereInput,
  campaignStatus: AdCampaignStatus,
): Promise<void> {
  await tx.ad.updateMany({
    where: ads,
    data: {
      reviewStatus: 'PENDING',
      submittedAt: campaignStatus === 'DRAFT' ? null : new Date(),
      reviewedAt: null,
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
// A rejected one comes back when an appeal is won: running if its payment is
// still ours, or as a draft to pay again if it was given back. While the bank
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

// Whether a payment of the campaign was not given back.
async function isStillPaid(
  tx: Prisma.TransactionClient,
  campaignId: string,
): Promise<boolean> {
  const payments = await tx.adCampaignPayment.findMany({
    where: { campaignId, status: 'PAID' },
    select: { id: true },
  });
  if (payments.length === 0) return false;
  const kept = await tx.transaction.findFirst({
    where: {
      adPaymentId: { in: payments.map(({ id }) => id) },
      status: { not: 'REFUNDED' },
    },
    select: { id: true },
  });
  return kept !== null;
}

// The content of a post changed: the ads that show it are reviewed again, so
// what was approved is what is shown. The rejection of a campaign already
// rejected stays, for its appeal; the ad only remembers that it changed.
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
    const which = { postId, adSet: { campaignId } };
    if (!campaign) continue;
    if (campaign.status === 'REJECTED') {
      await tx.ad.updateMany({
        where: which,
        data: { submittedAt: new Date() },
      });
    } else {
      await askForReview(tx, which, campaign.status);
      await settleAdReview(tx, campaignId);
    }
  }
}

// An appeal against the rejection of an ad was won. The ad is approved, or
// reviewed anew if it changed after it was rejected. Nothing happens to one
// that is gone, or that is no longer rejected by the decision appealed.
export async function acceptAdAppeal(
  tx: Prisma.TransactionClient,
  adId: string,
  appealedAt: Date,
  adminId: string,
): Promise<void> {
  const where = { id: adId };
  const found = await tx.ad.findUnique({
    where,
    select: { adSet: { select: { campaignId: true } } },
  });
  if (!found) return;
  const { campaignId } = found.adSet;
  await holdAdCampaign(tx, campaignId);
  const ad = await tx.ad.findUnique({
    where,
    select: { reviewStatus: true, reviewedAt: true, submittedAt: true },
  });
  if (
    ad?.reviewStatus !== 'REJECTED' ||
    !ad.reviewedAt ||
    ad.reviewedAt > appealedAt
  ) {
    return;
  }
  if (ad.submittedAt && ad.submittedAt > ad.reviewedAt) {
    await askForReview(tx, where, 'IN_REVIEW');
  } else {
    await tx.ad.update({
      where,
      data: {
        reviewStatus: 'APPROVED',
        reviewedAt: new Date(),
        reviewedById: adminId,
        rejectionRule: null,
        rejectionReason: null,
      },
    });
  }
  await settleAdReview(tx, campaignId);
}
