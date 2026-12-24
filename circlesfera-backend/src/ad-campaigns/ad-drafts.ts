import { ErrorCode } from '@circlesfera/shared';
import type { Prisma } from '@prisma/client';
import { closeAdPayments } from '../common/ads/ad-live-payments.js';
import {
  holdAdCampaign,
  RUNNING_AD_CAMPAIGN,
} from '../common/ads/ad-review.js';
import { AppException } from '../common/errors/app.exception.js';
import {
  AD_SELECT,
  AD_SET_SELECT,
  type AdRow,
  type AdSetRow,
} from './ad-campaign-view.js';
import type { Advertiser } from './ads-access.service.js';

export const campaignNotFound = () =>
  AppException.NotFound(
    ErrorCode.AD_CAMPAIGN_NOT_FOUND,
    'No campaign of this Profile has this id',
  );

export const adSetNotFound = () =>
  AppException.NotFound(
    ErrorCode.AD_SET_NOT_FOUND,
    'No ad set of this Profile has this id',
  );

const adNotFound = () =>
  AppException.NotFound(
    ErrorCode.AD_NOT_FOUND,
    'No ad of this Profile has this id',
  );

// The campaigns of the Profile in use, for the person who owns it. Every
// read and write of a campaign, an ad set or an ad goes through it: what is
// somebody else's is not found, as what does not exist.
export function campaignsOf(who: Advertiser) {
  return {
    profileId: who.profileId || '__no_profile__',
    profile: { userId: who.userId },
  } satisfies Prisma.AdCampaignWhereInput;
}

export type HeldCampaign = Prisma.AdCampaignGetPayload<{
  select: { id: true; objective: true; status: true };
}>;

// Holds a campaign until the transaction ends, for a write to it, its ad
// sets or its ads: two at the same moment take turns, so neither counts
// without the other. Only a draft is written to, and not while a payment of
// it is open: what is paid is what was written when it was asked for.
export async function holdDraft(
  tx: Prisma.TransactionClient,
  who: Advertiser,
  campaignId: string,
): Promise<HeldCampaign> {
  return assertDraft(tx, await holdOwn(tx, who, campaignId));
}

async function assertDraft(
  tx: Prisma.TransactionClient,
  campaign: HeldCampaign,
): Promise<HeldCampaign> {
  if (campaign.status !== 'DRAFT') {
    throw AppException.Conflict(
      ErrorCode.AD_CAMPAIGN_NOT_DRAFT,
      'Only a draft is changed, deleted or paid',
    );
  }
  return assertNotBeingPaid(tx, campaign);
}

async function assertNotBeingPaid(
  tx: Prisma.TransactionClient,
  campaign: HeldCampaign,
): Promise<HeldCampaign> {
  const open = await tx.adCampaignPayment.findFirst({
    where: { campaignId: campaign.id, status: 'PENDING' },
    select: { id: true },
  });
  if (open) {
    throw AppException.Conflict(
      ErrorCode.AD_CAMPAIGN_BEING_PAID,
      'A payment of this campaign is open',
    );
  }
  return campaign;
}

// The same for what may also change once it is paid: an ad and its audience,
// which are then reviewed again. Not in a campaign that is over.
export async function holdEditable(
  tx: Prisma.TransactionClient,
  who: Advertiser,
  campaignId: string,
): Promise<HeldCampaign> {
  const campaign = await holdOwn(tx, who, campaignId);
  return isRunning(campaign) ? campaign : assertDraft(tx, campaign);
}

const isRunning = ({ status }: HeldCampaign) =>
  (RUNNING_AD_CAMPAIGN as readonly string[]).includes(status);

function assertRunning(campaign: HeldCampaign): HeldCampaign {
  if (!isRunning(campaign)) {
    throw AppException.Conflict(
      ErrorCode.AD_CAMPAIGN_NOT_RUNNING,
      'The campaign is not paid, or it is over',
    );
  }
  return campaign;
}

// The same for a campaign that is paid and not over, to make its budget
// larger: one payment at a time.
export async function holdRunning(
  tx: Prisma.TransactionClient,
  who: Advertiser,
  campaignId: string,
): Promise<HeldCampaign> {
  return assertNotBeingPaid(
    tx,
    assertRunning(await holdOwn(tx, who, campaignId)),
  );
}

// Ends a campaign that is paid and not over, for good: it is not shown any
// more, and what it did not spend is worked out to be given back.
export async function cancelOwn(
  tx: Prisma.TransactionClient,
  who: Advertiser,
  campaignId: string,
): Promise<void> {
  assertRunning(await holdOwn(tx, who, campaignId));
  await tx.adCampaign.update({
    where: { id: campaignId },
    data: { status: 'CANCELLED' },
  });
  await closeAdPayments(tx, campaignId);
}

async function holdOwn(
  tx: Prisma.TransactionClient,
  who: Advertiser,
  campaignId: string,
): Promise<HeldCampaign> {
  const where = { id: campaignId, ...campaignsOf(who) };
  // Somebody else's is never held.
  const own = await tx.adCampaign.findFirst({ where, select: { id: true } });
  if (!own) throw campaignNotFound();
  await holdAdCampaign(tx, campaignId);
  const campaign = await tx.adCampaign.findFirst({
    where,
    select: { id: true, objective: true, status: true },
  });
  if (!campaign) throw campaignNotFound();
  return campaign;
}

// An ad set, held with its campaign and read once it is held: of a draft, or
// of one that may be edited when the caller says so.
export async function holdAdSet(
  tx: Prisma.TransactionClient,
  who: Advertiser,
  adSetId: string,
  hold: typeof holdDraft = holdDraft,
): Promise<{ campaign: HeldCampaign; adSet: AdSetRow }> {
  const where = { id: adSetId, campaign: campaignsOf(who) };
  const found = await tx.adSet.findFirst({
    where,
    select: { campaignId: true },
  });
  if (!found) throw adSetNotFound();
  const campaign = await hold(tx, who, found.campaignId);
  const adSet = await tx.adSet.findFirst({ where, select: AD_SET_SELECT });
  if (!adSet) throw adSetNotFound();
  return { campaign, adSet };
}

// The same for an ad.
export async function holdAd(
  tx: Prisma.TransactionClient,
  who: Advertiser,
  adId: string,
  hold: typeof holdDraft = holdDraft,
): Promise<{ campaign: HeldCampaign; ad: AdRow }> {
  const where = { id: adId, adSet: { campaign: campaignsOf(who) } };
  const found = await tx.ad.findFirst({
    where,
    select: { adSet: { select: { campaignId: true } } },
  });
  if (!found) throw adNotFound();
  const campaign = await hold(tx, who, found.adSet.campaignId);
  const ad = await tx.ad.findFirst({ where, select: AD_SELECT });
  if (!ad) throw adNotFound();
  return { campaign, ad };
}
