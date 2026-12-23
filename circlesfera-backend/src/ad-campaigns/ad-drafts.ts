import { ErrorCode } from '@circlesfera/shared';
import type { Prisma } from '@prisma/client';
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

const adSetNotFound = () =>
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
  select: { id: true; objective: true };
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
  await tx.$queryRaw`SELECT id FROM "ad_campaigns" WHERE id = ${campaignId} AND "profileId" = ${who.profileId} FOR UPDATE`;
  const campaign = await tx.adCampaign.findFirst({
    where: { id: campaignId, ...campaignsOf(who) },
    select: { id: true, objective: true, status: true },
  });
  if (!campaign) throw campaignNotFound();
  if (campaign.status !== 'DRAFT') {
    throw AppException.Conflict(
      ErrorCode.AD_CAMPAIGN_NOT_DRAFT,
      'Only a draft is changed, deleted or paid',
    );
  }
  const open = await tx.adCampaignPayment.findFirst({
    where: { campaignId, status: 'PENDING' },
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

// An ad set of a draft, held with its campaign and read once it is held.
export async function holdAdSet(
  tx: Prisma.TransactionClient,
  who: Advertiser,
  adSetId: string,
): Promise<{ campaign: HeldCampaign; adSet: AdSetRow }> {
  const where = { id: adSetId, campaign: campaignsOf(who) };
  const found = await tx.adSet.findFirst({
    where,
    select: { campaignId: true },
  });
  if (!found) throw adSetNotFound();
  const campaign = await holdDraft(tx, who, found.campaignId);
  const adSet = await tx.adSet.findFirst({ where, select: AD_SET_SELECT });
  if (!adSet) throw adSetNotFound();
  return { campaign, adSet };
}

// An ad of a draft, held with its campaign and read once it is held.
export async function holdAd(
  tx: Prisma.TransactionClient,
  who: Advertiser,
  adId: string,
): Promise<{ campaign: HeldCampaign; ad: AdRow }> {
  const where = { id: adId, adSet: { campaign: campaignsOf(who) } };
  const found = await tx.ad.findFirst({
    where,
    select: { adSet: { select: { campaignId: true } } },
  });
  if (!found) throw adNotFound();
  const campaign = await holdDraft(tx, who, found.adSet.campaignId);
  const ad = await tx.ad.findFirst({ where, select: AD_SELECT });
  if (!ad) throw adNotFound();
  return { campaign, ad };
}
