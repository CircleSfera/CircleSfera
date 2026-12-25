import {
  AD_FIGURES_MIN_PEOPLE,
  type AdCampaignFigures,
  type AdFigures,
} from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import type { AdDayStat, Prisma } from '@prisma/client';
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

type Row = Pick<AdDayStat, 'adId' | 'placement' | 'day' | 'views'>;

// What a campaign got for its money, for its owner: totals, never a person,
// and nothing of a group of people so small that it could point at one.
@Injectable()
export class AdFiguresService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async of(who: Advertiser, id: string): Promise<AdCampaignFigures> {
    const own = { id, ...campaignsOf(who) };
    const where = {
      ad: { adSet: { campaign: own } },
    } satisfies Prisma.AdDayStatWhereInput;
    // All of the same moment: an ad deleted between two of them would be in the
    // figures and not in what decides whether they can be told.
    const [campaign, byAd, byPlacement, byDay, rows] =
      await this.prisma.$transaction(
        [
          this.prisma.adCampaign.findFirst({
            where: own,
            select: {
              peopleReached: true,
              adSets: {
                select: { ads: { select: { id: true, peopleReached: true } } },
              },
            },
          }),
          this.prisma.adDayStat.groupBy({
            by: ['adId'],
            where,
            _sum: OF_A_GROUP._sum,
            _min: { day: true },
            _max: { views: true, day: true },
          }),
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
          // Each ad in each place each day: the smallest groups there are.
          this.prisma.adDayStat.findMany({
            where: {
              ...where,
              OR: [{ views: { gt: 0 } }, { clicks: { gt: 0 } }],
            },
            select: { adId: true, placement: true, day: true, views: true },
          }),
        ],
        { isolationLevel: 'RepeatableRead' },
      );
    if (!campaign) throw campaignNotFound();

    const reached = new Map(
      campaign.adSets.flatMap(({ ads }) =>
        ads.map((ad) => [ad.id, ad.peopleReached] as const),
      ),
    );
    const total = byAd.map(totalsOf).reduce(added, NOTHING);
    // How many people an ad reached, when each was counted once.
    const peopleOf = new Map(
      byAd.map((group) => [
        group.adId,
        isCounted(group._min.day, group._max.day)
          ? (reached.get(group.adId) ?? 0)
          : null,
      ]),
    );
    // The campaign reached as many as its ad with the most, at least. Its own
    // count may take in those of an ad that was deleted since.
    const atLeast = Math.max(
      0,
      ...byAd.map((group) => peopleOf.get(group.adId) ?? atLeastIn(group)),
    );
    const enough = isCrowd(atLeast);
    const isPeopleKnown =
      isCounted(byDay.at(-1)?.day, byDay[0]?.day) &&
      campaign.peopleReached <=
        byAd.reduce((sum, { adId }) => sum + (reached.get(adId) ?? 0), 0);

    const ads = shownOf(
      byAd,
      (group) => peopleOf.get(group.adId) ?? atLeastIn(group),
    );
    // Whoever bought them knows where and when each ad ran, and could take
    // one figure away from another. So the places of several ads are told only
    // when each ad is seen by a crowd in each place, and beside the ads and the
    // places only the days that keep it so.
    const isOneAd = byAd.length === 1;
    const placements = isOneAd
      ? shownOf(byPlacement, (group) =>
          // The only place is where everybody saw it.
          byPlacement.length === 1 ? atLeast : atLeastIn(group),
        )
      : new Set(isEachCrowd(rows) ? byPlacement : []);
    const isOnlyByDay =
      isOneAd && (byPlacement.length === 1 || placements.size === 0);
    const days = isOnlyByDay
      ? shownOf(byDay, atLeastIn)
      : daysBeside(rows, byDay);
    return {
      // What was paid for is always told.
      views: total.views,
      spentCents: total.spentCents,
      people: enough && isPeopleKnown ? campaign.peopleReached : null,
      clicks: enough ? total.clicks : null,
      byAd: byAd.map((group) => ({
        adId: group.adId,
        people: ads.has(group) ? (peopleOf.get(group.adId) ?? null) : null,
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

// Who saw it is kept so long: past it, whoever comes back is counted again.
const isCounted = (first?: Date | null, last?: Date | null): boolean =>
  (last?.getTime() ?? 0) - (first?.getTime() ?? 0) <
  AD_IMPRESSION_KEPT_DAYS * DAY_MS;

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

// What one ad got in one place.
const cellOf = ({ adId, placement }: Row): string => `${adId} ${placement}`;

// Whether each ad is seen by a crowd in each place it was seen in.
function isEachCrowd(rows: Row[]): boolean {
  return thinCells(rows).size === 0;
}

function thinCells(rows: Row[]): Set<string> {
  const most = new Map<string, number>();
  for (const row of rows) {
    const cell = cellOf(row);
    most.set(cell, Math.max(most.get(cell) ?? 0, row.views));
  }
  return new Set(
    [...most].flatMap(([cell, views]) => (isCrowd(views) ? [] : [cell])),
  );
}

// The days that can be told beside the ads and the places: those in which
// each ad is seen by a crowd in each place. The rest of the total is what the
// other days got together, so days are kept back, the smallest first, until
// that is of crowds too.
function daysBeside<T extends Group & { day: Date }>(
  rows: Row[],
  days: T[],
): Set<T> {
  const rowsOf = new Map<number, Row[]>();
  for (const row of rows) {
    const at = row.day.getTime();
    rowsOf.set(at, [...(rowsOf.get(at) ?? []), row]);
  }
  const of = (day: T) => rowsOf.get(day.day.getTime()) ?? [];
  const shown = days
    .filter((day) => isEachCrowd(of(day)))
    .sort((one, other) => totalsOf(one).views - totalsOf(other).views);
  const hidden = days.filter((day) => !shown.includes(day)).flatMap(of);
  for (;;) {
    const thin = thinCells(hidden);
    if (thin.size === 0) return new Set(shown);
    const next = shown.findIndex((day) =>
      of(day).some((row) => thin.has(cellOf(row))),
    );
    if (next < 0) return new Set();
    hidden.push(...shown.splice(next, 1).flatMap(of));
  }
}
