import { type AdPlacement, type ShownAd } from '@circlesfera/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Locale, Prisma, Promotion } from '@prisma/client';
import {
  AdDeliveryService,
  type AdToShow,
  type AdViewer,
} from '../ad-delivery/ad-delivery.service.js';
import { AdRetentionService } from '../ad-delivery/ad-retention.service.js';
import { byTurns } from '../ad-delivery/ad-turn.js';
import { AD_VIEWER_SELECT, isAdViewer } from '../common/ads/ad-viewer.js';
import { PROMOTION_VIEWS_PER_PERSON_PER_DAY } from '../common/constants/promotion.constants.js';
import {
  loadViewerContent,
  matureWhere,
  type ViewerContent,
} from '../common/content/viewer-content.js';
import { MODERATION_PASSED_POST } from '../common/policies/removed-content.policy.js';
import { isTestViewerProfile } from '../common/policies/test-account.policy.js';
import {
  adCountryOf,
  promotionReaches,
} from '../common/promotions/promotion-country.js';
import {
  dailyBudgetReached,
  utcDay,
} from '../common/promotions/promotion-pacing.js';
import { inTurn } from '../common/promotions/promotion-turn.js';
import { profilePlanFeatures } from '../payments/plan-features.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FeedPreferencesService } from './feed-preferences.service.js';

// The most promotions looked at to fill the places of a page.
const PROMOTIONS_CONSIDERED = 30;
// One place after this many posts.
const POSTS_FOR_A_PLACE = 5;

// What a place needs to know of a post, whatever the shape of its list.
interface Listed {
  id: string;
  caption?: string | null;
}

// Reads posts in the shape of their list, as the person asked to see sensitive
// content.
type LoadPosts<T> = (
  where: Prisma.PostWhereInput,
  content: ViewerContent,
) => Promise<T[]>;

// What says that a post is paid for, and by which ad or promotion.
type Paid = { isPromoted: true } & (
  | { ad: ShownAd }
  // For "Why am I seeing this?": the countries and languages it is aimed at.
  | {
      promotionId: string;
      promotionCountries: string[];
      promotionLanguages: Locale[];
    }
);

const postIdOf = (one: Promotion | AdToShow): string =>
  'ad' in one ? one.postId : one.targetId;

// Fills the places of a list with what is paid for: the promotions of posts,
// in the feed only, and the ads of campaigns wherever they were bought for.
@Injectable()
export class PaidPostsService {
  private readonly logger = new Logger(PaidPostsService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(FeedPreferencesService)
    private readonly feedPreferences: FeedPreferencesService,
    @Inject(AdDeliveryService) private readonly adDelivery: AdDeliveryService,
    @Inject(AdRetentionService) private readonly retention: AdRetentionService,
  ) {}

  // A page of posts with what is paid for in its places. It is chosen each
  // time the page is read, never cached with it: what stopped being shown, was
  // seen often enough or is no longer wanted by the person leaves at once.
  async among<T extends Listed>(
    posts: T[],
    profileId: string,
    placement: AdPlacement,
    load: LoadPosts<T>,
  ): Promise<Array<T | (T & Paid)>> {
    const places = Math.floor(posts.length / POSTS_FOR_A_PLACE);
    const paid = await this.choose(
      posts.map(({ id }) => id),
      places,
      profileId,
      placement,
      load,
    );
    return posts.flatMap((post, index) => {
      const place = (index + 1) / POSTS_FOR_A_PLACE;
      const next = Number.isInteger(place) ? paid[place - 1] : undefined;
      return next ? [post, next] : [post];
    });
  }

  // What is paid for that fills as many places, in its turn. Without it the
  // list is shown all the same.
  async choose<T extends Listed>(
    // What the person is watching: it is not shown to them twice.
    pageIds: string[],
    places: number,
    profileId: string,
    placement: AdPlacement,
    load: LoadPosts<T>,
  ): Promise<Array<T & Paid>> {
    if (places === 0) return [];
    try {
      const viewer = await this.viewerOf(profileId);
      return viewer
        ? await this.fill(pageIds, places, viewer, placement, load)
        : [];
    } catch (error) {
      this.logger.error('Could not add the paid posts to a list', error);
      return [];
    }
  }

  // Who is looking, or null of someone who is shown nothing that is paid for:
  // under ADS_MIN_AGE, with no date of birth, labelled as automated, or on a
  // Profile whose plan (Premium, Elite Creator, Business) includes seeing none.
  private async viewerOf(profileId: string): Promise<AdViewer | null> {
    const profile = await this.prisma.profile.findUnique({
      where: { id: profileId },
      include: {
        user: {
          select: {
            ...AD_VIEWER_SELECT,
            locale: true,
            signupCountry: true,
            settings: { select: { country: true } },
            adContextObjection: { select: { userId: true } },
            adInterests: { select: { topics: true } },
          },
        },
      },
    });
    if (!profile?.user) return null;
    if (!isAdViewer(profile.user)) return null;
    const features = await profilePlanFeatures(this.prisma, profileId);
    if (features.has('no_promoted_content')) return null;
    const objects = !!profile.user.adContextObjection;
    return {
      profileId,
      userId: profile.userId,
      language: profile.user.locale,
      country: adCountryOf(profile.user),
      interests: objects ? [] : (profile.user.adInterests?.topics ?? []),
      objects,
    };
  }

  private async fill<T extends Listed>(
    pageIds: string[],
    places: number,
    viewer: AdViewer,
    placement: AdPlacement,
    load: LoadPosts<T>,
  ): Promise<Array<T & Paid>> {
    const day = utcDay();
    const [promotions, ads] = await Promise.all([
      placement === 'FEED'
        ? this.promotionsFor(viewer, pageIds, day)
        : Promise.resolve<Promotion[]>([]),
      this.adDelivery.candidates(viewer, placement, pageIds),
    ]);
    if (promotions.length === 0 && ads.length === 0) return [];

    const { where, content, saysMutedWord } = await this.shownTo(viewer);
    const loaded = await load(
      {
        ...where,
        id: { in: [...promotions, ...ads].map(postIdOf), ...where.id },
      },
      content,
    );
    const posts = new Map(
      loaded
        .filter(({ caption }) => !saysMutedWord(caption ?? ''))
        .map((post) => [post.id, post]),
    );
    // One whose post this person is not shown leaves its place to the next,
    // a post both promoted and advertised is shown once, and so is each
    // advertiser.
    const placed = new Set<string>();
    const advertisers = new Set<string>();
    const shown = byTurns<Promotion, AdToShow>(
      promotions,
      ads,
      `${viewer.profileId}:${day}:${pageIds[0]}`,
    )
      .filter((one) => {
        const postId = postIdOf(one);
        if (placed.has(postId) || !posts.has(postId)) return false;
        if ('ad' in one) {
          if (advertisers.has(one.advertiserId)) return false;
          advertisers.add(one.advertiserId);
        }
        placed.add(postId);
        return true;
      })
      .slice(0, places);
    if (shown.length === 0) return [];
    if (await this.retention.withholdsFrom(viewer.userId, day)) return [];

    await this.adDelivery.keepGiven(
      shown.flatMap((one) => ('ad' in one ? [one.ad.id] : [])),
      viewer.userId,
      placement,
    );
    await this.keepPromotionsGiven(
      shown.flatMap((one) => ('ad' in one ? [] : [one.id])),
      viewer.userId,
      day,
    );
    return shown.flatMap((one) => {
      const post = posts.get(postIdOf(one));
      if (!post) return [];
      const paid: Paid = {
        isPromoted: true,
        ...('ad' in one
          ? { ad: one.ad }
          : {
              promotionId: one.id,
              promotionCountries: one.countries ? one.countries.split(',') : [],
              promotionLanguages: one.languages,
            }),
      };
      return [{ ...post, ...paid }];
    });
  }

  // The promotions that may go on a page, in their turn.
  private async promotionsFor(
    viewer: AdViewer,
    pageIds: string[],
    day: string,
  ): Promise<Promotion[]> {
    const running = await this.prisma.promotion.findMany({
      where: {
        status: 'ACTIVE',
        chargedAt: { not: null },
        disputedAt: null,
        targetType: 'POST',
        budgetCents: { gt: 0 },
        endDate: { gt: new Date() },
        userId: { not: viewer.userId },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (running.length === 0) return [];

    // Not one whose budget for today is spent, nor one this person has
    // already seen as often as a day allows.
    const seen = await this.prisma.promotionView.findMany({
      where: {
        userId: viewer.userId,
        day: new Date(`${day}T00:00:00.000Z`),
        promotionId: { in: running.map(({ id }) => id) },
        views: { gte: PROMOTION_VIEWS_PER_PERSON_PER_DAY },
      },
      select: { promotionId: true },
    });
    const seenEnough = new Set(seen.map(({ promotionId }) => promotionId));
    const reaching = running.filter(
      (promo) =>
        promotionReaches(promo, viewer) &&
        !dailyBudgetReached(promo, day) &&
        !seenEnough.has(promo.id),
    );

    // Two promotions of one post are one post to who sees it, and one
    // already on this page needs no promoting to them.
    const taken = new Set(pageIds);
    return inTurn(reaching, viewer.profileId, day, pageIds[0])
      .filter(({ targetId }) => {
        if (taken.has(targetId)) return false;
        taken.add(targetId);
        return true;
      })
      .slice(0, PROMOTIONS_CONSIDERED);
  }

  // Which posts this person may be shown for money, as of any other post and
  // as when it was bought: not one that moderation hid or has yet to check
  // again, nor one its author deleted, archived or keeps from everyone since.
  private async shownTo({ profileId, userId }: AdViewer) {
    const [content, hidden, isTestAccount] = await Promise.all([
      loadViewerContent(this.prisma, profileId),
      this.feedPreferences.getFilterSets(profileId),
      isTestViewerProfile(this.prisma, profileId),
    ]);
    // Its type is written out: a field the posts do not have would make the
    // whole list fail, and the call alone does not check it.
    const where = {
      ...MODERATION_PASSED_POST,
      // Not one that would show blurred: it would be paid for unseen.
      ...matureWhere({
        ...content,
        allowMature: content.allowMature && !content.blurSensitiveContent,
      }),
      id: { notIn: hidden.hiddenPostIds },
      profileId: { notIn: hidden.hiddenAuthorIds },
      visibility: 'PUBLIC',
      profile: {
        privacyLevel: 'PUBLIC',
        isAccountBanned: false,
        user: { isActive: true, isTestAccount },
        blockedBy: { none: { blockerId: profileId } },
        blocking: { none: { blockedId: profileId } },
        // Whoever hides an advertiser is shown nothing it pays for.
        adsHiddenBy: { none: { userId } },
        // A mute that has ended no longer hides what the author pays for.
        mutedBy: {
          none: {
            muterId: profileId,
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
          },
        },
      },
    } satisfies Prisma.PostWhereInput;
    const saysMutedWord = (caption: string) =>
      hidden.mutedKeywords.some((word) => caption.toLowerCase().includes(word));
    return { where, content, saysMutedWord };
  }

  // Kept as shown, not yet seen: a view is only charged to a person the
  // promotion was shown to. Without it they are not charged.
  private async keepPromotionsGiven(
    promotionIds: string[],
    userId: string,
    day: string,
  ): Promise<void> {
    if (promotionIds.length === 0) return;
    // Always in the same order: two pages of one person written at once would
    // otherwise wait for each other.
    const given = [...promotionIds].sort();
    try {
      await this.prisma.promotionView.createMany({
        data: given.map((promotionId) => ({
          promotionId,
          userId,
          day: new Date(`${day}T00:00:00.000Z`),
          views: 0,
        })),
        skipDuplicates: true,
      });
    } catch (error) {
      this.logger.error('Could not keep the promotions shown', error);
    }
  }
}
