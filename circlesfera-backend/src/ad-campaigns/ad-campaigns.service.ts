import {
  AD_CAMPAIGN_DRAFTS_MAX,
  type AdCampaignPage,
  type AdCampaignView,
  type AdObjective,
  ErrorCode,
} from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import { AppException } from '../common/errors/app.exception.js';
import {
  decodeKeysetCursor,
  keysetBeforeDesc,
  toKeysetPage,
} from '../common/pagination/keyset.util.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  AD_CAMPAIGN_SELECT,
  advertisablePosts,
  campaignSummary,
  campaignView,
  disputesOf,
} from './ad-campaign-view.js';
import { usesDestination } from './ad-destination.js';
import { campaignNotFound, campaignsOf, holdDraft } from './ad-drafts.js';
import { AdsAccessService, type Advertiser } from './ads-access.service.js';

export const AD_CAMPAIGNS_PAGE_DEFAULT = 20;

// The campaigns of a Business Profile, written by its owner. Creating and
// changing one asks for everything AdsAccessService does; reading and
// deleting one's own asks only that they are one's own.
@Injectable()
export class AdCampaignsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AdsAccessService) private readonly access: AdsAccessService,
  ) {}

  async list(
    who: Advertiser,
    encodedCursor?: string,
    limit = AD_CAMPAIGNS_PAGE_DEFAULT,
  ): Promise<AdCampaignPage> {
    const cursor = encodedCursor ? decodeKeysetCursor(encodedCursor) : null;
    const rows = await this.prisma.adCampaign.findMany({
      where: {
        ...campaignsOf(who),
        ...(cursor ? keysetBeforeDesc(cursor) : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: AD_CAMPAIGN_SELECT,
    });
    const page = toKeysetPage(rows, limit);
    const advertisable = await advertisablePosts(
      this.prisma,
      who.profileId,
      page.data,
    );
    const now = new Date();
    return {
      data: page.data.map((row) => campaignSummary(row, advertisable, now)),
      nextCursor: page.nextCursor,
    };
  }

  async get(who: Advertiser, id: string): Promise<AdCampaignView> {
    const campaign = await this.prisma.adCampaign.findFirst({
      where: { id, ...campaignsOf(who) },
      select: AD_CAMPAIGN_SELECT,
    });
    if (!campaign) throw campaignNotFound();
    const [advertisable, disputes] = await Promise.all([
      advertisablePosts(this.prisma, who.profileId, [campaign]),
      disputesOf(this.prisma, campaign),
    ]);
    return campaignView(campaign, advertisable, disputes, new Date());
  }

  async create(
    who: Advertiser,
    input: { name: string; objective: AdObjective },
  ): Promise<AdCampaignView> {
    await this.access.assertMayWrite(who);
    const { profileId } = who;
    const { id } = await this.prisma.$transaction(async (tx) => {
      // The Profile is locked so two at once cannot pass the limit.
      await tx.$queryRaw`SELECT id FROM "profiles" WHERE id = ${profileId} FOR UPDATE`;
      const drafts = await tx.adCampaign.count({
        where: { profileId, status: 'DRAFT' },
      });
      if (drafts >= AD_CAMPAIGN_DRAFTS_MAX) {
        throw AppException.Conflict(
          ErrorCode.AD_CAMPAIGN_DRAFTS_FULL,
          `A Profile keeps at most ${AD_CAMPAIGN_DRAFTS_MAX} drafts`,
          { max: AD_CAMPAIGN_DRAFTS_MAX },
        );
      }
      return tx.adCampaign.create({
        data: { profileId, name: input.name, objective: input.objective },
        select: { id: true },
      });
    });
    return this.get(who, id);
  }

  async update(
    who: Advertiser,
    id: string,
    input: { name?: string; objective?: AdObjective },
  ): Promise<AdCampaignView> {
    await this.access.assertMayWrite(who);
    await this.prisma.$transaction(async (tx) => {
      await holdDraft(tx, who, id);
      if (input.objective && !usesDestination(input.objective)) {
        // Its ads would keep an address the new objective does not take:
        // the person removes it, never this change on its own.
        const withDestination = await tx.ad.findFirst({
          where: {
            adSet: { campaignId: id },
            destinationUrl: { not: null },
          },
          select: { id: true },
        });
        if (withDestination) {
          throw AppException.Conflict(
            ErrorCode.AD_OBJECTIVE_HAS_DESTINATIONS,
            'Remove the destination of its ads first',
          );
        }
      }
      await tx.adCampaign.update({
        where: { id },
        data: { name: input.name, objective: input.objective },
      });
    });
    return this.get(who, id);
  }

  async remove(who: Advertiser, id: string) {
    await this.prisma.$transaction(async (tx) => {
      await holdDraft(tx, who, id);
      // A payment never made is erased with its draft; one with money in it
      // stays, without the campaign.
      await tx.adCampaignPayment.deleteMany({
        where: { campaignId: id, status: 'CANCELLED' },
      });
      await tx.adCampaign.delete({ where: { id } });
    });
    return { success: true };
  }
}
