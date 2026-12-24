import {
  AD_FIGURES_MIN_PEOPLE,
  type AdCampaignFigures,
  type AdFigures,
} from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { utcDay } from '../common/promotions/promotion-pacing.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { campaignNotFound, campaignsOf } from './ad-drafts.js';
import type { Advertiser } from './ads-access.service.js';

const OF_A_GROUP = {
  _sum: { views: true, clicks: true, spentCents: true },
  _max: { views: true },
} as const;

interface Group {
  _sum: {
    views: number | null;
    clicks: number | null;
    spentCents: number | null;
  };
  _max: { views: number | null };
}

// What a campaign got for its money, for its owner: totals, never a person,
// and nothing of a group of people so small that it could point at one.
@Injectable()
export class AdFiguresService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async of(who: Advertiser, id: string): Promise<AdCampaignFigures> {
    const campaign = await this.prisma.adCampaign.findFirst({
      where: { id, ...campaignsOf(who) },
      select: {
        peopleReached: true,
        adSets: {
          select: { ads: { select: { id: true, peopleReached: true } } },
        },
      },
    });
    if (!campaign) throw campaignNotFound();

    const where = {
      ad: { adSet: { campaignId: id } },
    } satisfies Prisma.AdDayStatWhereInput;
    const [byAd, byPlacement, byDay] = await Promise.all([
      this.prisma.adDayStat.groupBy({ by: ['adId'], where, ...OF_A_GROUP }),
      this.prisma.adDayStat.groupBy({
        by: ['placement'],
        where,
        ...OF_A_GROUP,
      }),
      this.prisma.adDayStat.groupBy({
        by: ['day'],
        where,
        ...OF_A_GROUP,
        orderBy: { day: 'desc' },
      }),
    ]);

    const reached = new Map(
      campaign.adSets.flatMap(({ ads }) =>
        ads.map((ad) => [ad.id, ad.peopleReached] as const),
      ),
    );
    const total = byAd.map(totalsOf).reduce(added, NOTHING);
    const enough = campaign.peopleReached >= AD_FIGURES_MIN_PEOPLE;
    return {
      // What was paid for is always told.
      views: total.views,
      spentCents: total.spentCents,
      people: enough ? campaign.peopleReached : null,
      clicks: enough ? total.clicks : null,
      byAd: byAd.map((group) => {
        const people = reached.get(group.adId) ?? 0;
        const shown = people >= AD_FIGURES_MIN_PEOPLE;
        return {
          adId: group.adId,
          people: shown ? people : null,
          figures: shown ? totalsOf(group) : null,
        };
      }),
      byPlacement: byPlacement.map((group) => ({
        placement: group.placement,
        // The only place is where everybody saw it.
        figures: figuresOf(
          group,
          byPlacement.length === 1 ? campaign.peopleReached : 0,
        ),
      })),
      byDay: byDay.map((group) => ({
        day: utcDay(group.day),
        figures: figuresOf(group),
      })),
    };
  }
}

const NOTHING: AdFigures = { views: 0, clicks: 0, spentCents: 0 };

const totalsOf = ({ _sum }: Group): AdFigures => ({
  views: _sum.views ?? 0,
  clicks: _sum.clicks ?? 0,
  spentCents: _sum.spentCents ?? 0,
});

const added = (one: AdFigures, other: AdFigures): AdFigures => ({
  views: one.views + other.views,
  clicks: one.clicks + other.clicks,
  spentCents: one.spentCents + other.spentCents,
});

// Of several days or ads together, how many people there are is not kept. Each
// one counts once a day for an ad, so there are at least as many as the views
// of the ad most seen in a day.
const figuresOf = (group: Group, people = 0): AdFigures | null =>
  Math.max(group._max.views ?? 0, people) >= AD_FIGURES_MIN_PEOPLE
    ? totalsOf(group)
    : null;
