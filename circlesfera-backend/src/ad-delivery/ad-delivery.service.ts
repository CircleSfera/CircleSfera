import {
  AD_LANGUAGES,
  type AdLanguage,
  type AdPlacement,
  type AdReasons,
  type ShownAd,
} from '@circlesfera/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Prisma } from '@prisma/client';
import { ADVERTISABLE_POST } from '../ad-campaigns/ad-post.js';
import { dayOf } from '../ad-campaigns/ad-schedule.js';
import { holdAdCampaign } from '../common/ads/ad-review.js';
import { mayBeShownAds } from '../common/ads/ad-viewer.js';
import { topicsInForce } from '../common/ads/post-topics-in-force.js';
import { AD_IMPRESSION_KEPT_DAYS } from '../common/constants/promotion.constants.js';
import { stillReaches } from '../common/promotions/promotion-country.js';
import { CryptoService } from '../common/services/crypto.service.js';
import { verifiedCompanyNames } from '../company-verification/company-mark.js';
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
// The most ads looked at to fill the places of a page, and how many of them of
// one advertiser: enough for another to take the place of one not shown, and
// never all of them.
const ADS_CONSIDERED = 30;
const ADS_OF_ONE_ADVERTISER = 3;
// How many ad sets have their ads read first, in their turn. When too few of
// them can be shown, this many times more are read next.
const AD_SETS_READ_FIRST = 60;
const MORE_AD_SETS_EACH_TIME = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
// Who saw what is kept these days from the view: as long as the advertiser may
// question what it cost, and it is given back if it is found to be false.
// While the campaign runs, AD_IMPRESSION_KEPT_DAYS: as long as the privacy
// policy states for activity.
const KEPT_DAYS_ONCE_OVER = 60;

// Who is looking, and at what. The caller has already made sure that they may
// be shown ads at all: their age and their plan.
export interface AdViewer {
  profileId: string;
  userId: string;
  // The one they use the app in. It is not a way of choosing for them: whoever
  // objects is shown ads in their language too.
  language: AdLanguage;
  // Null of someone who objects to ads chosen by context, and so are none of
  // their interests: only what is aimed at everyone reaches them.
  country: string | null;
  interests: string[];
  objects: boolean;
}

export type AdToShow = { postId: string; advertiserId: string; ad: ShownAd };

// What says whether a Profile may advertise.
const ADVERTISER = { id: true, accountType: true, verificationLevel: true };

// What says whether an ad set reaches a person, and how often it comes first.
const AD_SET_TURN = {
  id: true,
  countries: true,
  languages: true,
  topics: true,
  budgetType: true,
  budgetCents: true,
  notChargedCents: true,
  startsOn: true,
  endsOn: true,
  spentCents: true,
  spendDay: true,
  spentTodayCents: true,
  campaign: { select: { profileId: true } },
} satisfies Prisma.AdSetSelect;

// The days and the campaign of an ad set that runs: paid, with no payment in
// dispute.
const running = (now: Date) => ({
  startsOn: { lte: dayOf(now) },
  endsOn: { gte: dayOf(now) },
  campaign: { status: 'ACTIVE' as const, disputedAt: null },
});

// An ad on the air on a day: approved, of a post that may still be
// advertised, of a paid campaign with no payment in dispute, and of a Profile
// and an account in good standing. Never for the person who pays for it,
// whichever of their Profiles they are on, nor for one who hid the advertiser.
const onTheAir = (viewerUserId: string, now: Date) =>
  ({
    reviewStatus: 'APPROVED',
    post: ADVERTISABLE_POST,
    adSet: {
      ...running(now),
      campaign: {
        ...running(now).campaign,
        profile: {
          userId: { not: viewerUserId },
          user: { isActive: true },
          isAccountBanned: false,
          adsHiddenBy: { none: { userId: viewerUserId } },
          OR: [{ suspendedUntil: null }, { suspendedUntil: { lte: now } }],
        },
      },
    },
  }) satisfies Prisma.AdWhereInput;

// What is read of an ad to show it.
const AD_TO_SHOW = {
  id: true,
  adSetId: true,
  postId: true,
  destinationUrl: true,
  payerName: true,
  adSet: {
    select: {
      campaign: {
        select: { objective: true, profile: { select: ADVERTISER } },
      },
    },
  },
} satisfies Prisma.AdSelect;

type DrawnAd = Prisma.AdGetPayload<{ select: typeof AD_TO_SHOW }> & {
  postId: string;
  advertiser: string;
  reasons: AdReasons;
};

// The ads this person saw as often as a day allows, and the posts of the page.
type LeftOut = { adIds: Set<string>; postIds: Set<string> };

// Which ads fill the places of a page, and what their views and clicks do.
@Injectable()
export class AdDeliveryService {
  private readonly logger = new Logger(AdDeliveryService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CryptoService) private readonly crypto: CryptoService,
  ) {}

  // The ads that may go on a page, in their turn. Whether their posts are
  // shown to this person is for the caller to see, as of any other post, and
  // so is showing one of each advertiser: the next takes the place of one that
  // cannot be shown.
  async candidates(
    viewer: AdViewer,
    placement: AdPlacement,
    // The posts of the page: what the person is watching.
    pagePostIds: string[],
    now: Date = new Date(),
  ): Promise<AdToShow[]> {
    const day = dayOf(now);
    // First the ad sets alone, by what they say themselves: with many
    // campaigns on the air, reading the ads, posts and advertisers of all of
    // them for each page would take far longer than choosing.
    const sets = await this.prisma.adSet.findMany({
      where: {
        ...running(now),
        placements: { has: placement },
        ...within(viewer),
      },
      select: AD_SET_TURN,
    });
    const onPace = sets.filter((adSet) => isOnPace(adSet, now, day));
    if (onPace.length === 0) return [];

    const [seen, watched] = await Promise.all([
      this.prisma.adImpression.findMany({
        where: {
          userId: viewer.userId,
          day,
          views: { gte: AD_VIEWS_PER_PERSON_PER_DAY },
        },
        select: { adId: true },
      }),
      this.topicsOf(viewer, onPace, pagePostIds),
    ]);
    const leftOut: LeftOut = {
      adIds: new Set(seen.map(({ adId }) => adId)),
      postIds: new Set(pagePostIds),
    };
    const seed = `${viewer.profileId}:${day.toISOString()}:${pagePostIds[0]}`;
    // Each ad set by what is left of its budget: more ads in it give it no
    // more turns.
    const inTurn = inTurnByBudget(
      onPace.flatMap((adSet) => {
        const reasons = reasonsFor(adSet, viewer, watched);
        return reasons
          ? [
              {
                id: adSet.id,
                advertiserId: adSet.campaign.profileId,
                reasons,
                budgetLeft: adBudgetLeft(adSet),
              },
            ]
          : [];
      }),
      seed,
    );

    const drawn: DrawnAd[] = [];
    const taken = new Map<string, number>();
    const hasRoom = (advertiserId: string) =>
      (taken.get(advertiserId) ?? 0) < ADS_OF_ONE_ADVERTISER;
    let left = inTurn;
    let next = AD_SETS_READ_FIRST;
    while (left.length > 0 && drawn.length < ADS_CONSIDERED) {
      const ads = await this.adsOf(
        left.slice(0, next),
        viewer,
        placement,
        leftOut,
        seed,
        now,
      );
      // The ads of a set keep its turn together: when the person is not shown
      // the first, the next of the same set takes its place.
      for (const ad of ads) {
        const { id } = ad.adSet.campaign.profile;
        if (!hasRoom(id)) continue;
        taken.set(id, (taken.get(id) ?? 0) + 1);
        drawn.push(ad);
      }
      // No more of an advertiser that already has all it may.
      left = left
        .slice(next)
        .filter(({ advertiserId }) => hasRoom(advertiserId));
      next *= MORE_AD_SETS_EACH_TIME;
    }
    return drawn
      .slice(0, ADS_CONSIDERED)
      .map(({ id, postId, advertiser, reasons, ...ad }) => {
        const { profile, objective } = ad.adSet.campaign;
        return {
          postId,
          advertiserId: profile.id,
          ad: {
            id,
            placement,
            objective,
            advertiser,
            payer: ad.payerName,
            destinationUrl:
              objective === 'LINK_CLICKS' ? ad.destinationUrl : null,
            reasons,
          },
        };
      });
  }

  // The ads of these ad sets that may go on the page, in the order of their
  // sets, and those of each set in the order drawn for them.
  private async adsOf(
    sets: Array<{ id: string; reasons: AdReasons }>,
    viewer: AdViewer,
    placement: AdPlacement,
    leftOut: LeftOut,
    seed: string,
    now: Date,
  ): Promise<DrawnAd[]> {
    const read = await this.prisma.ad.findMany({
      where: {
        AND: [
          { adSetId: { in: sets.map(({ id }) => id) } },
          onTheAir(viewer.userId, now),
          // Among Frames there are only Frames.
          ...(placement === 'FRAMES'
            ? [{ post: { type: 'FRAME' } } as const]
            : []),
        ],
      },
      select: AD_TO_SHOW,
    });
    const ads = read.filter(
      ({ id, postId }) =>
        !leftOut.adIds.has(id) && !leftOut.postIds.has(postId ?? ''),
    );
    // Only while the Profile shows the mark of its company, whose name the
    // person reads on the ad.
    const names = await verifiedCompanyNames(this.prisma, this.crypto, [
      ...new Map(
        ads.map(({ adSet: { campaign } }) => [
          campaign.profile.id,
          campaign.profile,
        ]),
      ).values(),
    ]);
    const bySet = new Map<string, Array<(typeof ads)[number]>>();
    for (const ad of ads) {
      bySet.set(ad.adSetId, [...(bySet.get(ad.adSetId) ?? []), ad]);
    }
    return sets.flatMap(({ id, reasons }) =>
      inTurnByBudget(
        (bySet.get(id) ?? []).map((ad) => ({ ...ad, budgetLeft: 1 })),
        seed,
      ).flatMap((ad) => {
        const advertiser = names.get(ad.adSet.campaign.profile.id);
        return ad.postId && advertiser
          ? [{ ...ad, postId: ad.postId, advertiser, reasons }]
          : [];
      }),
    );
  }

  // What the person is watching, read only when some ad is aimed at a topic,
  // never of someone who objects to it, and never before topics are in force.
  private async topicsOf(
    viewer: AdViewer,
    adSets: Array<{ topics: string[] }>,
    postIds: string[],
  ): Promise<string[]> {
    if (
      viewer.objects ||
      !topicsInForce() ||
      !adSets.some(({ topics }) => topics.length > 0)
    ) {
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
    } catch (error) {
      this.logger.error('Could not keep the ads given', error);
    }
  }

  // A view of an ad by a signed-in person: half of it on screen for a second.
  // It counts, and costs, the first time that person sees it on a day, and
  // nothing after; never more on a day than its budget, nor more than what is
  // left. One of an ad that was not given to them, of an account that is shown
  // no ads, or of one that may no longer be shown or is no longer aimed at them
  // does nothing.
  async recordView(
    adId: string,
    userId: string,
    // Where they saw it: one page may have given it to them and another,
    // opened later and left, given it too.
    shownIn: AdPlacement,
    // Read again once it is its turn, unless one is given: a view that waited
    // past midnight is of the new day.
    now?: Date,
  ): Promise<{ success: boolean }> {
    const refused = { success: false };
    const known = await this.prisma.ad.findUnique({
      where: { id: adId },
      select: {
        adSet: {
          select: {
            campaignId: true,
            campaign: { select: { profile: { select: ADVERTISER } } },
          },
        },
      },
    });
    if (!known || !(await mayBeShownAds(this.prisma, userId))) return refused;
    // Counted today already: only how often they saw it changes, with no need
    // to wait for the campaign.
    const again = await this.prisma.adImpression.updateMany({
      where: {
        adId,
        userId,
        day: dayOf(now ?? new Date()),
        views: { gte: 1, lt: AD_VIEWS_PER_PERSON_PER_DAY },
      },
      data: { views: { increment: 1 } },
    });
    if (again.count > 0) return { success: true };
    const { campaignId, campaign } = known.adSet;
    const names = await verifiedCompanyNames(this.prisma, this.crypto, [
      campaign.profile,
    ]);
    if (names.size === 0) return refused;

    return this.prisma.$transaction(async (tx) => {
      // Held: no other view of the campaign counts at the same moment, and it
      // neither ends nor is given back meanwhile.
      await holdAdCampaign(tx, campaignId);
      const moment = now ?? new Date();
      const day = dayOf(moment);
      const ad = await tx.ad.findFirst({
        where: { id: adId, ...onTheAir(userId, moment) },
        include: {
          adSet: { include: { campaign: { select: { updatedAt: true } } } },
        },
      });
      const last = await this.lastGiven(tx, adId, userId, day);
      // One already seen on its day is counted: a new day needs giving anew.
      if (!ad || !last || last.views > 0) return refused;
      const { adSet } = ad;
      if (!mayStillSpend(adSet, day)) return refused;
      if (!(await stillReaches(tx, userId, adSet))) return refused;

      const mine = { userId, views: { gt: 0 } };
      const [seenAd, seenCampaign] = await Promise.all([
        tx.adImpression.count({ where: { ...mine, adId } }),
        tx.adImpression.count({
          where: { ...mine, ad: { adSet: { campaignId } } },
        }),
      ]);
      const placement = placeOf(shownIn, adSet, last);
      // Given before midnight and seen after it: a row of the new day, which
      // another page may be writing at the same moment.
      await tx.adImpression.createMany({
        data: [{ adId, userId, day, placement }],
        skipDuplicates: true,
      });
      await tx.adImpression.updateMany({
        where: { adId, userId, day },
        data: { views: { increment: 1 }, placement },
      });

      // What people see does not change when the advertiser last edited it.
      const costCents = adViewCostCents(adSet.viewCount);
      await tx.adSet.update({
        where: { id: adSet.id },
        data: {
          viewCount: { increment: 1 },
          spentCents: { increment: costCents },
          spendDay: day,
          spentTodayCents: adSpentOn(adSet, day) + costCents,
          updatedAt: adSet.updatedAt,
        },
      });
      await tx.adCampaign.update({
        where: { id: campaignId },
        data: {
          spentCents: { increment: costCents },
          peopleReached: { increment: seenCampaign === 0 ? 1 : 0 },
          updatedAt: adSet.campaign.updatedAt,
        },
      });
      if (seenAd === 0) {
        await tx.ad.update({
          where: { id: adId },
          data: {
            peopleReached: { increment: 1 },
            updatedAt: ad.updatedAt,
          },
        });
      }
      await this.addToDay(
        tx,
        { adId, day, placement },
        { views: 1, spentCents: costCents },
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
    // Where they opened it.
    openedIn: AdPlacement,
    now?: Date,
  ): Promise<{ success: boolean }> {
    const refused = { success: false };
    const ad = await this.prisma.ad.findUnique({
      where: { id: adId },
      select: { adSet: { select: { campaignId: true, placements: true } } },
    });
    if (!ad || !(await mayBeShownAds(this.prisma, userId))) return refused;
    return this.prisma.$transaction(async (tx) => {
      // The campaign first and then the person's row, as a view does.
      await holdAdCampaign(tx, ad.adSet.campaignId);
      const day = dayOf(now ?? new Date());
      const given = await this.lastGiven(tx, adId, userId, day);
      if (!given || given.clicked) return refused;
      await tx.adImpression.update({
        where: { id: given.id },
        data: { clicked: true },
      });
      const placement = placeOf(openedIn, ad.adSet, given);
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
  // totals stay. One in draft or rejected may still run, and whoever saw it is
  // not to be counted twice: that is kept for the most days there are.
  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async purgeOldImpressions(): Promise<void> {
    const today = dayOf(new Date()).getTime();
    const before = (days: number) => new Date(today - days * DAY_MS);
    try {
      await this.prisma.adImpression.deleteMany({
        where: {
          OR: [
            { day: { lt: before(AD_IMPRESSION_KEPT_DAYS) } },
            {
              day: { lt: before(KEPT_DAYS_ONCE_OVER) },
              ad: {
                adSet: {
                  campaign: { status: { in: ['COMPLETED', 'CANCELLED'] } },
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
}

// What the database can tell of whom an ad set reaches: those of no country, or
// of the person's; for whoever objects, only those aimed at everyone. Always
// in the language they use the app in.
function within({
  country,
  language,
  objects,
}: AdViewer): Prisma.AdSetWhereInput {
  const everywhere = { countries: { isEmpty: true } };
  const inTheirLanguage = {
    OR: [{ languages: { isEmpty: true } }, { languages: { has: language } }],
  };
  if (objects) {
    return {
      AND: [inTheirLanguage],
      ...everywhere,
      topics: { isEmpty: true },
    };
  }
  return {
    AND: [inTheirLanguage],
    OR: [everywhere, ...(country ? [{ countries: { has: country } }] : [])],
  };
}

// Why an ad set reaches a person, or null when it does not: one aimed at
// languages needs theirs, one aimed at countries or topics needs one of each,
// and whoever objects to being chosen by them has none.
function reasonsFor(
  adSet: { countries: string[]; languages: AdLanguage[]; topics: string[] },
  viewer: AdViewer,
  watched: string[],
): AdReasons | null {
  const { languages } = adSet;
  if (languages.length > 0 && !languages.includes(viewer.language)) return null;
  const everyLanguage = AD_LANGUAGES.every((one) => languages.includes(one));
  const language =
    languages.length === 0 || everyLanguage ? null : viewer.language;
  const country =
    adSet.countries.find(
      (code) => !viewer.objects && code === viewer.country,
    ) ?? null;
  if (adSet.countries.length > 0 && !country) return null;
  const among = (topics: string[]) =>
    viewer.objects ? [] : adSet.topics.filter((one) => topics.includes(one));
  const interests = among(viewer.interests);
  const isWatched = among(watched).length > 0;
  if (adSet.topics.length > 0 && interests.length === 0 && !isWatched) {
    return null;
  }
  // Beside an interest, which is named, it would tell the topic of a post.
  const context = isWatched && interests.length === 0;
  return { language, country, interests, context };
}

// Where a view or a click counts: where the app says, if the ad is bought for
// that place, or else where it was given.
function placeOf(
  said: AdPlacement,
  adSet: { placements: AdPlacement[] },
  given: { placement: AdPlacement },
): AdPlacement {
  return adSet.placements.includes(said) ? said : given.placement;
}
