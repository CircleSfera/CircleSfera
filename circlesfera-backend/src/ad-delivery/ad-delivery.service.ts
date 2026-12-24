import {
  ADS_MIN_AGE,
  type AdPlacement,
  type AdReasons,
  type ShownAd,
} from '@circlesfera/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Prisma } from '@prisma/client';
import { dayOf } from '../ad-campaigns/ad-schedule.js';
import {
  holdAdCampaign,
  RUNNING_AD_CAMPAIGN,
} from '../common/ads/ad-review.js';
import { CryptoService } from '../common/services/crypto.service.js';
import { adAgeOf } from '../common/utils/ad-age.util.js';
import { verifiedCompanyName } from '../company-verification/company-mark.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  adBudgetLeft,
  adSpentOn,
  adViewCostCents,
  isOnPace,
  mayStillSpend,
} from './ad-pacing.js';
import { inTurnByBudget } from './ad-turn.js';

// One person sees the same ad at most this many times a day, and counts, and
// costs, once a day.
export const AD_VIEWS_PER_PERSON_PER_DAY = 3;
// The most ads looked at to fill the places of a page.
const ADS_CONSIDERED = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
// Who saw what is kept these days once the campaign is over, and never longer
// than what the privacy policy states for activity.
const KEPT_DAYS_ONCE_OVER = 7;
const KEPT_DAYS_AT_MOST = 90;

// Who is looking, and at what. The caller has already made sure that they may
// be shown ads at all: their age and their plan.
export interface AdViewer {
  profileId: string;
  userId: string;
  // Null of someone who objects to ads chosen by context, and so are none of
  // their interests: only what is aimed at everyone reaches them.
  country: string | null;
  interests: string[];
  objects: boolean;
}

export type AdToShow = { postId: string; ad: ShownAd };

// An ad on the air: approved, of a paid campaign with no payment in dispute.
const RUNNING = {
  reviewStatus: 'APPROVED',
  postId: { not: null },
} as const satisfies Prisma.AdWhereInput;

// Which ads fill the places of a page, and what their views and clicks do.
@Injectable()
export class AdDeliveryService {
  private readonly logger = new Logger(AdDeliveryService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CryptoService) private readonly crypto: CryptoService,
  ) {}

  // The ads that may go on a page, in their turn; one for each advertiser.
  // Whether their posts are shown to this person is for the caller to see, as
  // of any other post.
  async candidates(
    viewer: AdViewer,
    placement: AdPlacement,
    // The posts of the page: what the person is watching.
    pagePostIds: string[],
    now: Date = new Date(),
  ): Promise<AdToShow[]> {
    const day = dayOf(now);
    const running = await this.prisma.ad.findMany({
      where: {
        ...RUNNING,
        adSet: {
          startsOn: { lte: day },
          endsOn: { gte: day },
          campaign: {
            status: 'ACTIVE',
            disputedAt: null,
            profile: {
              // Never to the person who pays for it, whichever of their
              // Profiles they are on.
              userId: { not: viewer.userId },
              isAccountBanned: false,
              OR: [{ suspendedUntil: null }, { suspendedUntil: { lte: now } }],
            },
          },
        },
      },
      include: {
        adSet: { include: { campaign: { include: { profile: true } } } },
      },
    });
    const onTheAir = running.filter(
      ({ adSet }) =>
        adSet.placements.includes(placement) && isOnPace(adSet, now, day),
    );
    if (onTheAir.length === 0) return [];

    const [seen, watched] = await Promise.all([
      this.prisma.adImpression.findMany({
        where: {
          userId: viewer.userId,
          day,
          views: { gte: AD_VIEWS_PER_PERSON_PER_DAY },
        },
        select: { adId: true },
      }),
      this.topicsOf(viewer, onTheAir, pagePostIds),
    ]);
    const seenEnough = new Set(seen.map(({ adId }) => adId));
    const onPage = new Set(pagePostIds);

    const aimed = onTheAir.flatMap((ad) => {
      const reasons = reasonsFor(ad.adSet, viewer, watched);
      return reasons && !seenEnough.has(ad.id) && !onPage.has(ad.postId ?? '')
        ? [{ ...ad, reasons, budgetLeft: adBudgetLeft(ad.adSet) }]
        : [];
    });
    const seed = `${viewer.profileId}:${day.toISOString()}:${pagePostIds[0]}`;
    const chosen: AdToShow[] = [];
    const advertisers = new Set<string>();
    for (const ad of inTurnByBudget(aimed, seed)) {
      const { profile, objective } = ad.adSet.campaign;
      if (!ad.postId || advertisers.has(profile.id)) continue;
      advertisers.add(profile.id);
      if (advertisers.size > ADS_CONSIDERED) break;
      // Only while the Profile shows the mark of its company, whose name the
      // person reads on the ad.
      const advertiser = await verifiedCompanyName(
        this.prisma,
        this.crypto,
        profile,
      );
      if (!advertiser) continue;
      chosen.push({
        postId: ad.postId,
        ad: {
          id: ad.id,
          objective,
          advertiser,
          payer: ad.payerName,
          destinationUrl:
            objective === 'LINK_CLICKS' ? ad.destinationUrl : null,
          reasons: ad.reasons,
        },
      });
    }
    return chosen;
  }

  // What the person is watching, read only when some ad is aimed at a topic,
  // and never of someone who objects to it.
  private async topicsOf(
    viewer: AdViewer,
    ads: Array<{ adSet: { topics: string[] } }>,
    postIds: string[],
  ): Promise<string[]> {
    if (viewer.objects || !ads.some(({ adSet }) => adSet.topics.length > 0)) {
      return [];
    }
    const posts = await this.prisma.post.findMany({
      where: { id: { in: postIds }, topic: { not: null } },
      select: { topic: true },
    });
    return [...new Set(posts.flatMap(({ topic }) => topic ?? []))];
  }

  // Kept as given, not yet seen: a view is only charged of a person the ad
  // was given to. When it cannot be written, they are not charged.
  async keepGiven(
    adIds: string[],
    userId: string,
    placement: AdPlacement,
    now: Date = new Date(),
  ): Promise<void> {
    if (adIds.length === 0) return;
    const day = dayOf(now);
    // Always in the same order: two pages of one person written at once would
    // otherwise wait for each other.
    const given = [...adIds].sort();
    try {
      await this.prisma.adImpression.createMany({
        data: given.map((adId) => ({ adId, userId, day, placement })),
        skipDuplicates: true,
      });
      // One given earlier that day somewhere else, and not seen there.
      await this.prisma.adImpression.updateMany({
        where: {
          adId: { in: given },
          userId,
          day,
          views: 0,
          placement: { not: placement },
        },
        data: { placement },
      });
    } catch (error) {
      this.logger.error('Could not keep the ads given', error);
    }
  }

  // A view of an ad by a signed-in person: half of it on screen for a second.
  // It counts, and costs, the first time that person sees it on a day, and
  // nothing after; never more on a day than its budget, nor more than what is
  // left. One of an ad that was not given to them, of someone too young for
  // ads, or of a campaign that stopped meanwhile does nothing.
  async recordView(
    adId: string,
    userId: string,
    now: Date = new Date(),
  ): Promise<{ success: boolean }> {
    const refused = { success: false };
    const known = await this.prisma.ad.findUnique({
      where: { id: adId },
      select: { adSet: { select: { campaignId: true } } },
    });
    if (!known || !(await this.mayBeShownAds(userId))) return refused;
    const { campaignId } = known.adSet;
    const day = dayOf(now);

    return this.prisma.$transaction(async (tx) => {
      // Held: no other view of the campaign counts at the same moment, and it
      // neither ends nor is given back meanwhile.
      await holdAdCampaign(tx, campaignId);
      const ad = await tx.ad.findFirst({
        where: {
          id: adId,
          ...RUNNING,
          adSet: {
            startsOn: { lte: day },
            endsOn: { gte: day },
            campaign: {
              status: 'ACTIVE',
              disputedAt: null,
              profile: { userId: { not: userId } },
            },
          },
        },
        include: { adSet: true },
      });
      const given = await this.lastGiven(tx, adId, userId, day);
      if (!ad || !given) return refused;
      const { adSet } = ad;

      const today = given.day.getTime() === day.getTime();
      // One seen the day before is no showing of today.
      if (!today && given.views > 0) return refused;
      const viewsToday = today ? given.views : 0;
      if (viewsToday >= AD_VIEWS_PER_PERSON_PER_DAY) return refused;
      // Seen before today: counted and paid already.
      const isNew = viewsToday === 0;
      if (isNew && !mayStillSpend(adSet, day)) return refused;
      const mine = { userId, views: { gt: 0 } };
      const [seenAd, seenCampaign] = isNew
        ? await Promise.all([
            tx.adImpression.count({ where: { ...mine, adId } }),
            tx.adImpression.count({
              where: { ...mine, ad: { adSet: { campaignId } } },
            }),
          ])
        : [1, 1];

      if (today) {
        await tx.adImpression.update({
          where: { id: given.id },
          data: { views: { increment: 1 } },
        });
      } else {
        const { placement } = given;
        await tx.adImpression.create({
          data: { adId, userId, day, placement, views: 1 },
        });
      }
      if (!isNew) return { success: true };

      const costCents = adViewCostCents(adSet.viewCount);
      await tx.adSet.update({
        where: { id: adSet.id },
        data: {
          viewCount: { increment: 1 },
          spentCents: { increment: costCents },
          spendDay: day,
          spentTodayCents: adSpentOn(adSet, day) + costCents,
        },
      });
      await tx.adCampaign.update({
        where: { id: campaignId },
        data: {
          spentCents: { increment: costCents },
          peopleReached: { increment: seenCampaign === 0 ? 1 : 0 },
        },
      });
      if (seenAd === 0) {
        await tx.ad.update({
          where: { id: adId },
          data: { peopleReached: { increment: 1 } },
        });
      }
      await this.addToDay(
        tx,
        { adId, day, placement: given.placement },
        {
          views: 1,
          spentCents: costCents,
        },
      );
      return { success: true };
    });
  }

  // A click on an ad: the person opened its post, its author or where it
  // leads. It counts once for each day it was given to them, today or
  // yesterday, also when the campaign has ended since. It costs nothing.
  async recordClick(
    adId: string,
    userId: string,
    now: Date = new Date(),
  ): Promise<{ success: boolean }> {
    const refused = { success: false };
    const ad = await this.prisma.ad.findUnique({
      where: { id: adId },
      select: { adSet: { select: { campaignId: true } } },
    });
    if (!ad || !(await this.mayBeShownAds(userId))) return refused;
    const day = dayOf(now);
    return this.prisma.$transaction(async (tx) => {
      // The campaign first and then the person's row, as a view does.
      await holdAdCampaign(tx, ad.adSet.campaignId);
      const given = await this.lastGiven(tx, adId, userId, day);
      if (!given || given.clicked) return refused;
      await tx.adImpression.update({
        where: { id: given.id },
        data: { clicked: true },
      });
      const { placement } = given;
      await this.addToDay(
        tx,
        { adId, day: given.day, placement },
        {
          clicks: 1,
        },
      );
      return { success: true };
    });
  }

  // The row of the day the ad was last given to the person: today, or
  // yesterday, as a page opened before midnight is read after it.
  private lastGiven(
    tx: Prisma.TransactionClient,
    adId: string,
    userId: string,
    day: Date,
  ) {
    return tx.adImpression.findFirst({
      where: { adId, userId, day: { gte: new Date(day.getTime() - DAY_MS) } },
      orderBy: { day: 'desc' },
    });
  }

  // Adds to the totals of a day. The caller holds the campaign, so nobody
  // else writes the same row.
  private async addToDay(
    tx: Prisma.TransactionClient,
    which: { adId: string; day: Date; placement: AdPlacement },
    more: { views?: number; clicks?: number; spentCents?: number },
  ): Promise<void> {
    const kept = await tx.adDayStat.findFirst({
      where: which,
      select: { id: true },
    });
    if (!kept) {
      await tx.adDayStat.create({ data: { ...which, ...more } });
      return;
    }
    const { views = 0, clicks = 0, spentCents = 0 } = more;
    await tx.adDayStat.update({
      where: { id: kept.id },
      data: {
        views: { increment: views },
        clicks: { increment: clicks },
        spentCents: { increment: spentCents },
      },
    });
  }

  // Who saw an ad on which day is erased soon after it is of no use; the
  // totals stay.
  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async purgeOldImpressions(): Promise<void> {
    const today = dayOf(new Date()).getTime();
    const before = (days: number) => new Date(today - days * DAY_MS);
    try {
      await this.prisma.adImpression.deleteMany({
        where: {
          OR: [
            { day: { lt: before(KEPT_DAYS_AT_MOST) } },
            {
              day: { lt: before(KEPT_DAYS_ONCE_OVER) },
              ad: {
                adSet: {
                  campaign: { status: { notIn: [...RUNNING_AD_CAMPAIGN] } },
                },
              },
            },
          ],
        },
      });
    } catch (error) {
      this.logger.error('Old ad impressions were not erased', error);
    }
  }

  private async mayBeShownAds(userId: string): Promise<boolean> {
    return (await adAgeOf(this.prisma, userId, ADS_MIN_AGE)).ofAge;
  }
}

// Why an ad set reaches a person, or null when it does not: one aimed at
// countries or topics needs one of each, and whoever objects to being chosen
// by them has none.
function reasonsFor(
  adSet: { countries: string[]; topics: string[] },
  viewer: AdViewer,
  watched: string[],
): AdReasons | null {
  const country =
    adSet.countries.find(
      (code) => !viewer.objects && code === viewer.country,
    ) ?? null;
  if (adSet.countries.length > 0 && !country) return null;
  const among = (topics: string[]) =>
    viewer.objects ? [] : adSet.topics.filter((one) => topics.includes(one));
  const interests = among(viewer.interests);
  const context = among(watched);
  if (adSet.topics.length > 0 && interests.length + context.length === 0) {
    return null;
  }
  return { country, interests, context };
}
