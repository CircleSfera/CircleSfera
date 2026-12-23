import {
  AD_CAMPAIGN_COST_MAX_CENTS,
  AD_SETS_PER_CAMPAIGN_MAX,
  type AdBudgetType,
  type AdPlacement,
  type AdSetView,
  ErrorCode,
} from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { askForReview, settleAdReview } from '../common/ads/ad-review.js';
import { AppException } from '../common/errors/app.exception.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  AD_SET_SELECT,
  type AdSetRow,
  adSetView,
  campaignCostCents,
} from './ad-campaign-view.js';
import { holdAdSet, holdDraft, holdEditable } from './ad-drafts.js';
import {
  type AdSetBudget,
  type AdSetDays,
  assertAdSetBudget,
  assertAdSetDays,
  costCentsOf,
  dayFrom,
} from './ad-schedule.js';
import { AdsAccessService, type Advertiser } from './ads-access.service.js';

export type AdSetInput = {
  name: string;
  budgetType: AdBudgetType;
  budgetCents: number;
  startsOn: string;
  endsOn: string;
  countries?: string[];
  topics?: string[];
  placements: AdPlacement[];
};

// Who sees its ads and where, in any order.
const sameAudience = (a: AdSetRow, b: AdSetRow) =>
  (['countries', 'topics', 'placements'] as const).every(
    (field) => [...a[field]].sort().join() === [...b[field]].sort().join(),
  );

// The ad sets of a campaign: where, when and for how much its ads show. What
// they cost is worked out here from the budget and the days, never taken
// from the request. Once paid, its days and budget stay as they are; its
// audience may change, and its ads are then reviewed again.
@Injectable()
export class AdSetsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AdsAccessService) private readonly access: AdsAccessService,
  ) {}

  async create(
    who: Advertiser,
    campaignId: string,
    input: AdSetInput,
  ): Promise<AdSetView> {
    await this.access.assertMayWrite(who);
    const plan = {
      budgetType: input.budgetType,
      budgetCents: input.budgetCents,
      startsOn: dayFrom(input.startsOn),
      endsOn: dayFrom(input.endsOn),
    };
    const adSet = await this.prisma.$transaction(async (tx) => {
      await holdDraft(tx, who, campaignId);
      const count = await tx.adSet.count({ where: { campaignId } });
      if (count >= AD_SETS_PER_CAMPAIGN_MAX) {
        throw AppException.Conflict(
          ErrorCode.AD_SETS_FULL,
          `A campaign has at most ${AD_SETS_PER_CAMPAIGN_MAX} ad sets`,
          { max: AD_SETS_PER_CAMPAIGN_MAX },
        );
      }
      assertAdSetDays(plan, { startIsNew: true, now: new Date() });
      assertAdSetBudget(plan);
      await this.assertCampaignCost(tx, campaignId, plan);
      return tx.adSet.create({
        data: {
          campaignId,
          name: input.name,
          ...plan,
          countries: input.countries ?? [],
          topics: input.topics ?? [],
          placements: input.placements,
        },
        select: AD_SET_SELECT,
      });
    });
    return adSetView(adSet);
  }

  async update(
    who: Advertiser,
    id: string,
    input: Partial<AdSetInput>,
  ): Promise<AdSetView> {
    await this.access.assertMayWrite(who);
    const adSet = await this.prisma.$transaction(async (tx) => {
      const { campaign, adSet: current } = await holdAdSet(
        tx,
        who,
        id,
        holdEditable,
      );
      const plan = {
        budgetType: input.budgetType ?? current.budgetType,
        budgetCents: input.budgetCents ?? current.budgetCents,
        startsOn: input.startsOn ? dayFrom(input.startsOn) : current.startsOn,
        endsOn: input.endsOn ? dayFrom(input.endsOn) : current.endsOn,
      };
      const startIsNew = plan.startsOn.getTime() !== current.startsOn.getTime();
      // Days and budget are checked only when one of them changes: a draft
      // whose first day has passed can still be renamed.
      if (
        startIsNew ||
        plan.endsOn.getTime() !== current.endsOn.getTime() ||
        plan.budgetType !== current.budgetType ||
        plan.budgetCents !== current.budgetCents
      ) {
        if (campaign.status !== 'DRAFT') {
          throw AppException.Conflict(
            ErrorCode.AD_CAMPAIGN_ALREADY_PAID,
            'The days and the budget of a paid campaign do not change',
          );
        }
        assertAdSetDays(plan, { startIsNew, now: new Date() });
        assertAdSetBudget(plan);
        await this.assertCampaignCost(tx, campaign.id, plan, current);
      }
      const changed = await tx.adSet.update({
        where: { id },
        data: {
          name: input.name,
          ...plan,
          countries: input.countries,
          topics: input.topics,
          placements: input.placements,
        },
        select: AD_SET_SELECT,
      });
      if (sameAudience(current, changed)) return changed;
      await askForReview(tx, { adSetId: id }, campaign.status);
      await settleAdReview(tx, campaign.id);
      return tx.adSet.findUniqueOrThrow({
        where: { id },
        select: AD_SET_SELECT,
      });
    });
    return adSetView(adSet);
  }

  async remove(who: Advertiser, id: string) {
    await this.prisma.$transaction(async (tx) => {
      await holdAdSet(tx, who, id);
      await tx.adSet.delete({ where: { id } });
    });
    return { success: true };
  }

  // What the campaign costs with this ad set in it, beside its others. The
  // campaign is held by the caller, so no other ad set comes in meanwhile.
  // Lowering what an ad set costs is never refused.
  private async assertCampaignCost(
    tx: Prisma.TransactionClient,
    campaignId: string,
    plan: AdSetDays & AdSetBudget,
    current?: AdSetRow,
  ): Promise<void> {
    if (current && costCentsOf(plan) <= costCentsOf(current)) return;
    const others = await tx.adSet.findMany({
      where: { campaignId, ...(current ? { id: { not: current.id } } : {}) },
      select: {
        budgetType: true,
        budgetCents: true,
        startsOn: true,
        endsOn: true,
      },
    });
    if (
      campaignCostCents(others) + costCentsOf(plan) >
      AD_CAMPAIGN_COST_MAX_CENTS
    ) {
      throw AppException.BadRequest(
        ErrorCode.AD_CAMPAIGN_COST_OVER_LIMIT,
        'The campaign would cost more than it may',
        {
          maxCents: AD_CAMPAIGN_COST_MAX_CENTS,
          maxEuros: AD_CAMPAIGN_COST_MAX_CENTS / 100,
        },
      );
    }
  }
}
