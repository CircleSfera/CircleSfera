import {
  AD_FIGURES_MIN_PEOPLE,
  type AdCampaignFigures,
  type AdFigures,
} from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { AD_IMPRESSION_KEPT_DAYS } from '../common/constants/promotion.constants.js';
import { utcDay } from '../common/promotions/promotion-pacing.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { campaignNotFound, campaignsOf } from './ad-drafts.js';
import type { Advertiser } from './ads-access.service.js';

const DAY_MS = 24 * 60 * 60 * 1000;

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
    // Of a campaign longer than what is kept of who saw it, whoever came back
    // was counted again: only how many there are at least is known.
    const last = byDay[0]?.day.getTime() ?? 0;
    const first = byDay.at(-1)?.day.getTime() ?? 0;
    const isCounted = last - first < AD_IMPRESSION_KEPT_DAYS * DAY_MS;
    const atLeast = isCounted
      ? campaign.peopleReached
      : Math.max(...byAd.map(atLeastIn));
    const enough = isCrowd(atLeast);
    const ads = shownOf(byAd, ({ adId }) => reached.get(adId) ?? 0);
    // Whoever bought them knows where and when each ad ran: with one kept back,
    // the places and the days would tell it.
    // And with a place or a day kept back, what each of several ads got would.
    const besideAds = <T extends Group>(
      groups: T[],
      peopleIn: (group: T) => number,
    ): Set<T> => {
      const shown = shownOf(groups, peopleIn);
      const isWhole = shown.size === groups.length || byAd.length === 1;
      return ads.size === byAd.length && isWhole ? shown : new Set();
    };
    const placements = besideAds(byPlacement, (group) =>
      // The only place is where everybody saw it.
      byPlacement.length === 1 ? atLeast : atLeastIn(group),
    );
    const days = besideAds(byDay, atLeastIn);
    return {
      // What was paid for is always told.
      views: total.views,
      spentCents: total.spentCents,
      people: enough && isCounted ? campaign.peopleReached : null,
      clicks: enough ? total.clicks : null,
      byAd: byAd.map((group) => ({
        adId: group.adId,
        people: ads.has(group) ? (reached.get(group.adId) ?? 0) : null,
        figures: ads.has(group) ? totalsOf(group) : null,
      })),
      byPlacement: byPlacement.map((group) => ({
        placement: group.placement,
        figures: placements.has(group) ? totalsOf(group) : null,
      })),
      byDay: byDay.map((group) => ({
        day: utcDay(group.day),
        figures: days.has(group) ? totalsOf(group) : null,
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
const atLeastIn = (group: Group): number => group._max.views ?? 0;

const isCrowd = (people: number): boolean => people >= AD_FIGURES_MIN_PEOPLE;

// The groups whose figures are told. When one is too small, the smallest of
// the others is kept back too: what is missing from the total would tell it.
function shownOf<T extends Group>(
  groups: T[],
  peopleIn: (group: T) => number,
): Set<T> {
  const shown = groups.filter((group) => isCrowd(peopleIn(group)));
  if (shown.length < groups.length) {
    shown.sort((one, other) => totalsOf(other).views - totalsOf(one).views);
    shown.pop();
  }
  return new Set(shown);
}
