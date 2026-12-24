import {
  AD_CAMPAIGN_COST_MAX_CENTS,
  AD_CAMPAIGN_PROBLEMS,
  AD_INTEREST_TOPICS,
  type AdCampaignProblem,
  type AdCampaignSummary,
  type AdCampaignView,
  type AdPaymentView,
  type AdPostView,
  type AdRefundView,
  type AdReviewView,
  type AdSetView,
  type AdView,
} from '@circlesfera/shared';
import type { Prisma } from '@prisma/client';
import { budgetRaisesOf } from '../common/ads/ad-budget-raise.js';
import { bankSideFrom } from '../common/payments/payment-disputes.js';
import { isUnlisted } from '../common/policies/removed-content.policy.js';
import { utcDay } from '../common/promotions/promotion-pacing.js';
import { resolveMediaFields } from '../common/utils/media-lifecycle.util.js';
import { usesDestination } from './ad-destination.js';
import { ADVERTISABLE_POST } from './ad-post.js';
import { costCentsOf, dayOf, daysOf } from './ad-schedule.js';

// The topics an ad may be aimed at. One stored before it left the list has to
// be taken off its ad set: leaving it out unsaid would aim the ads wider.
const AIMED_AT = new Set<string>(AD_INTEREST_TOPICS);

// The order they were made in, the same on every read.
const OLDEST_FIRST = [
  { createdAt: 'asc' },
  { id: 'asc' },
] satisfies Prisma.AdSetOrderByWithRelationInput[];

export const AD_POST_SELECT = {
  type: true,
  caption: true,
  media: { orderBy: { order: 'asc' }, take: 1, include: { media: true } },
} satisfies Prisma.PostSelect;

export const AD_SELECT = {
  id: true,
  name: true,
  postId: true,
  destinationUrl: true,
  payerName: true,
  political: true,
  politicalDeclaredAt: true,
  reviewStatus: true,
  submittedAt: true,
  reviewedAt: true,
  rejectionRule: true,
  rejectionReason: true,
  createdAt: true,
  updatedAt: true,
  post: {
    select: {
      ...AD_POST_SELECT,
      moderationStatus: true,
      deletedAt: true,
      archivedAt: true,
    },
  },
} satisfies Prisma.AdSelect;

export const AD_SET_SELECT = {
  id: true,
  name: true,
  budgetType: true,
  budgetCents: true,
  notChargedCents: true,
  startsOn: true,
  endsOn: true,
  countries: true,
  languages: true,
  topics: true,
  placements: true,
  createdAt: true,
  updatedAt: true,
  ads: { select: AD_SELECT, orderBy: OLDEST_FIRST },
} satisfies Prisma.AdSetSelect;

// What was never paid is not told.
const AD_PAYMENT_SELECT = {
  id: true,
  status: true,
  budgetCents: true,
  budgetRaises: true,
  vatCents: true,
  totalCents: true,
  paidAt: true,
  refundBudgetCents: true,
  refundedCents: true,
  creditNoteId: true,
  refundSkippedAt: true,
  closedAt: true,
  createdAt: true,
} satisfies Prisma.AdCampaignPaymentSelect;

export const AD_CAMPAIGN_SELECT = {
  id: true,
  name: true,
  objective: true,
  status: true,
  disputedAt: true,
  createdAt: true,
  updatedAt: true,
  adSets: { select: AD_SET_SELECT, orderBy: OLDEST_FIRST },
  payments: {
    where: { status: { not: 'CANCELLED' } },
    select: AD_PAYMENT_SELECT,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  },
} satisfies Prisma.AdCampaignSelect;

type AdPostRow = Prisma.PostGetPayload<{ select: typeof AD_POST_SELECT }>;
export type AdRow = Prisma.AdGetPayload<{ select: typeof AD_SELECT }>;
export type AdSetRow = Prisma.AdSetGetPayload<{ select: typeof AD_SET_SELECT }>;
export type AdCampaignRow = Prisma.AdCampaignGetPayload<{
  select: typeof AD_CAMPAIGN_SELECT;
}>;

// Which posts of these campaigns may still be advertised, in one read.
export async function advertisablePosts(
  prisma: Pick<Prisma.TransactionClient, 'post'>,
  profileId: string,
  campaigns: AdCampaignRow[],
): Promise<Set<string>> {
  const ids = new Set(
    campaigns
      .flatMap((campaign) => campaign.adSets)
      .flatMap((adSet) => adSet.ads)
      .flatMap((ad) => ad.postId ?? []),
  );
  if (ids.size === 0) return new Set();
  const posts = await prisma.post.findMany({
    where: { id: { in: [...ids] }, profileId, ...ADVERTISABLE_POST },
    select: { id: true },
  });
  return new Set(posts.map((post) => post.id));
}

// Which payments of a campaign the bank disputes, or took back.
export async function disputesOf(
  prisma: Pick<Prisma.TransactionClient, 'transaction' | 'paymentDispute'>,
  campaign: AdCampaignRow,
): Promise<Map<string, AdPaymentView['dispute']>> {
  const paid = await prisma.transaction.findMany({
    where: {
      adPaymentId: { in: campaign.payments.map(({ id }) => id) },
      amount: { gt: 0 },
    },
    select: { adPaymentId: true, stripePaymentIntentId: true },
  });
  const disputes = await prisma.paymentDispute.findMany({
    where: {
      stripePaymentIntentId: {
        in: paid.flatMap((one) => one.stripePaymentIntentId ?? []),
      },
    },
    select: {
      stripePaymentIntentId: true,
      status: true,
      amountCents: true,
      currency: true,
    },
  });
  return new Map(
    paid.flatMap(({ adPaymentId, stripePaymentIntentId: intent }) => {
      const { isOpen, state } = bankSideFrom(
        disputes.filter((one) => one.stripePaymentIntentId === intent),
      );
      // While one is open nothing is given back, whatever another took.
      if (!adPaymentId || !(isOpen || state === 'LOST')) return [];
      return [[adPaymentId, isOpen ? 'OPEN' : 'LOST'] as const];
    }),
  );
}

// What a draft lacks to be ready, each code once, in the order of the list.
// A campaign that is no longer a draft lacks nothing.
export function problemsOf(
  campaign: AdCampaignRow,
  advertisable: ReadonlySet<string>,
  now: Date,
): AdCampaignProblem[] {
  if (campaign.status !== 'DRAFT') return [];
  const today = dayOf(now);
  const { adSets } = campaign;
  const ads = adSets.flatMap((adSet) => adSet.ads);
  const has: Record<AdCampaignProblem, boolean> = {
    NO_AD_SETS: adSets.length === 0,
    AD_SET_WITHOUT_ADS: adSets.some((adSet) => adSet.ads.length === 0),
    START_DAY_PASSED: adSets.some((adSet) => adSet.startsOn < today),
    TOPIC_NOT_AVAILABLE: adSets.some((adSet) =>
      adSet.topics.some((topic) => !AIMED_AT.has(topic)),
    ),
    POST_NOT_AVAILABLE: ads.some(
      (ad) => !ad.postId || !advertisable.has(ad.postId),
    ),
    POLITICAL_AD: ads.some((ad) => ad.political),
    DESTINATION_MISSING:
      usesDestination(campaign.objective) &&
      ads.some((ad) => !ad.destinationUrl),
    COST_OVER_LIMIT: campaignCostCents(adSets) > AD_CAMPAIGN_COST_MAX_CENTS,
  };
  return AD_CAMPAIGN_PROBLEMS.filter((problem) => has[problem]);
}

export function campaignCostCents(
  adSets: Parameters<typeof costCentsOf>[0][],
): number {
  return adSets.reduce((total, adSet) => total + costCentsOf(adSet), 0);
}

export function reviewView(
  ad: Pick<
    AdRow,
    'reviewStatus' | 'reviewedAt' | 'rejectionRule' | 'rejectionReason'
  >,
): AdReviewView {
  return {
    status: ad.reviewStatus,
    reviewedAt: ad.reviewedAt?.toISOString() ?? null,
    rejectionRule: ad.rejectionRule,
    rejectionReason: ad.rejectionReason,
  };
}

// The first picture of a post, or the cover of its video.
function thumbnailOf(post: AdPostRow): string | null {
  const [first] = post.media.map(resolveMediaFields);
  if (!first) return null;
  const isVideo = first.type.toLowerCase().startsWith('video');
  return first.thumbnailUrl ?? (isVideo ? null : first.url);
}

export function adPostView(post: AdPostRow): AdPostView {
  return {
    type: post.type,
    caption: post.caption,
    thumbnailUrl: thumbnailOf(post),
  };
}

export function adView(ad: AdRow): AdView {
  return {
    id: ad.id,
    name: ad.name,
    postId: ad.postId,
    // One out of everyone's sight is out of its author's here too.
    post: ad.post && !isUnlisted(ad.post) ? adPostView(ad.post) : null,
    destinationUrl: ad.destinationUrl,
    payerName: ad.payerName,
    political: ad.political,
    politicalDeclaredAt: ad.politicalDeclaredAt.toISOString(),
    review: ad.submittedAt ? reviewView(ad) : null,
    createdAt: ad.createdAt.toISOString(),
    updatedAt: ad.updatedAt.toISOString(),
  };
}

export function adSetView(adSet: AdSetRow): AdSetView {
  return {
    id: adSet.id,
    name: adSet.name,
    budgetType: adSet.budgetType,
    budgetCents: adSet.budgetCents,
    startsOn: utcDay(adSet.startsOn),
    endsOn: utcDay(adSet.endsOn),
    days: daysOf(adSet),
    costCents: costCentsOf(adSet),
    countries: adSet.countries,
    languages: adSet.languages,
    topics: adSet.topics,
    placements: adSet.placements,
    createdAt: adSet.createdAt.toISOString(),
    updatedAt: adSet.updatedAt.toISOString(),
    ads: adSet.ads.map(adView),
  };
}

// What is given back of a payment: null while nothing is, or when the bank
// or staff settled it some other way.
function refundView(
  payment: Pick<
    AdCampaignRow['payments'][number],
    | 'refundBudgetCents'
    | 'refundedCents'
    | 'creditNoteId'
    | 'refundSkippedAt'
    | 'closedAt'
  >,
): AdRefundView | null {
  const { refundBudgetCents, refundedCents, creditNoteId } = payment;
  if (!refundBudgetCents) return null;
  // Staff looked at it and nothing was owed.
  if (refundedCents === 0) return null;
  if (refundedCents === null && payment.closedAt) return null;
  let status: AdRefundView['status'] = 'DUE';
  if (refundedCents !== null) status = 'MADE';
  else if (payment.refundSkippedAt) status = 'BY_HAND';
  return {
    status,
    budgetCents: refundBudgetCents,
    totalCents: refundedCents,
    hasCreditNote: creditNoteId !== null,
  };
}

function paymentViews(
  campaign: AdCampaignRow,
  disputes: Awaited<ReturnType<typeof disputesOf>>,
): AdPaymentView[] {
  return campaign.payments.flatMap(({ status, ...payment }) =>
    status === 'CANCELLED'
      ? []
      : {
          id: payment.id,
          status,
          budgetCents: payment.budgetCents,
          raises: budgetRaisesOf(payment).map(
            ({ adSetId, fromCents, toCents }) => ({
              adSetId,
              fromCents,
              toCents,
            }),
          ),
          vatCents: payment.vatCents,
          totalCents: payment.totalCents,
          paidAt: payment.paidAt?.toISOString() ?? null,
          dispute: disputes.get(payment.id) ?? null,
          refund: refundView(payment),
          createdAt: payment.createdAt.toISOString(),
        },
  );
}

export function campaignSummary(
  campaign: AdCampaignRow,
  advertisable: ReadonlySet<string>,
  now: Date,
): AdCampaignSummary {
  return {
    id: campaign.id,
    name: campaign.name,
    objective: campaign.objective,
    status: campaign.status,
    costCents: campaignCostCents(campaign.adSets),
    problems: problemsOf(campaign, advertisable, now),
    beingPaid: campaign.payments.some(({ status }) => status === 'PENDING'),
    disputed: campaign.disputedAt !== null,
    adSetCount: campaign.adSets.length,
    adCount: campaign.adSets.reduce((n, adSet) => n + adSet.ads.length, 0),
    createdAt: campaign.createdAt.toISOString(),
    updatedAt: campaign.updatedAt.toISOString(),
  };
}

export function campaignView(
  campaign: AdCampaignRow,
  advertisable: ReadonlySet<string>,
  disputes: Awaited<ReturnType<typeof disputesOf>>,
  now: Date,
): AdCampaignView {
  return {
    ...campaignSummary(campaign, advertisable, now),
    adSets: campaign.adSets.map(adSetView),
    payments: paymentViews(campaign, disputes),
  };
}
