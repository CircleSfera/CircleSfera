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
import {
  MODERATION_PASSED_POST,
  MODERATION_PASSED_STORY,
} from '../common/policies/removed-content.policy.js';
import { isTestViewerProfile } from '../common/policies/test-account.policy.js';
import { paidAuthorFor } from '../common/promotions/paid-author.js';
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
import { writtenOn } from '../story-stickers/story-sticker-settings.js';
import type { FeedSticker } from '../story-stickers/story-stickers.service.js';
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

// The same of a story, in a list that plays stories.
interface ListedStory {
  id: string;
  stickers: FeedSticker[];
}
type LoadStories<S> = (where: Prisma.StoryWhereInput) => Promise<S[]>;

// What says that a post or story is paid for, and by which ad or promotion.
type Paid = { isPromoted: true } & (
  | { ad: ShownAd }
  // For "Why am I seeing this?": the countries and languages it is aimed at.
  | {
      promotionId: string;
      promotionCountries: string[];
      promotionLanguages: Locale[];
    }
);

// The post or story it shows.
const shownIdOf = (one: Promotion | AdToShow): string =>
  'ad' in one ? one.postId : one.targetId;

// Fills the places of a list with what is paid for: the promotions of posts,
// in the feed only, those of stories, between stories only, and the ads of
// campaigns wherever they were bought for.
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
  async choose<T extends Listed, S extends ListedStory = never>(
    // What the person is watching: it is not shown to them twice.
    pageIds: string[],
    places: number,
    profileId: string,
    placement: AdPlacement,
    load: LoadPosts<T>,
    // Given by a list that plays stories: promoted ones are among them.
    loadStories?: LoadStories<S>,
  ): Promise<Array<(T | S) & Paid>> {
    if (places === 0) return [];
    try {
      const viewer = await this.viewerOf(profileId);
      return viewer
        ? await this.fill(pageIds, places, viewer, placement, load, loadStories)
        : [];
    } catch (error) {
      this.logger.error('Could not add the paid posts to a list', error);
      return [];
    }
  }

  // Who is looking, or null of someone who is shown nothing that is paid for:
  // under ADS_MIN_AGE, with no date of birth, labelled as automated, or on a
  // Profile whose plan includes seeing none (every plan on sale does).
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

  private async fill<T extends Listed, S extends ListedStory>(
    pageIds: string[],
    places: number,
    viewer: AdViewer,
    placement: AdPlacement,
    load: LoadPosts<T>,
    loadStories?: LoadStories<S>,
  ): Promise<Array<(T | S) & Paid>> {
    const day = utcDay();
    const [promotedPosts, promotedStories, ads] = await Promise.all([
      placement === 'FEED'
        ? this.orNone(
            'promotions of posts',
            this.promotionsFor('POST', viewer, pageIds, day),
          )
        : [],
      loadStories
        ? this.orNone(
            'promotions of stories',
            this.promotionsFor('STORY', viewer, pageIds, day),
          )
        : [],
      this.orNone(
        'ads',
        this.adDelivery.candidates(viewer, placement, pageIds),
      ),
    ]);
    const promotions = [...promotedPosts, ...promotedStories];
    if (promotions.length === 0 && ads.length === 0) return [];

    const { posts, stories, allowed, content, saysMutedWord } =
      await this.shownTo(viewer);
    const postIds = [...promotedPosts, ...ads].map(shownIdOf);
    const readStories = async (read: LoadStories<S>) =>
      this.withAllowedCards(
        await read({
          ...stories,
          id: { in: promotedStories.map(shownIdOf) },
        }),
        allowed,
      );
    const [loadedPosts, loadedStories] = await Promise.all([
      postIds.length > 0
        ? this.orNone(
            'paid posts',
            load({ ...posts, id: { in: postIds, ...posts.id } }, content),
          )
        : [],
      loadStories && promotedStories.length > 0
        ? this.orNone('promoted stories', readStories(loadStories))
        : [],
    ]);
    const loaded = new Map<string, T | S>([
      ...loadedPosts
        .filter(({ caption }) => !saysMutedWord(caption ?? ''))
        .map((post) => [post.id, post] as const),
      ...loadedStories
        .filter(
          ({ stickers }) => !stickers.flatMap(writtenOn).some(saysMutedWord),
        )
        .map((story) => [story.id, story] as const),
    ]);
    // One whose post or story this person is not shown leaves its place to the
    // next, a post both promoted and advertised is shown once, and so is each
    // advertiser.
    const placed = new Set<string>();
    const advertisers = new Set<string>();
    const shown = byTurns<Promotion, AdToShow>(
      promotions,
      ads,
      `${viewer.profileId}:${day}:${pageIds[0]}`,
    )
      .filter((one) => {
        const id = shownIdOf(one);
        if (placed.has(id) || !loaded.has(id)) return false;
        if ('ad' in one) {
          if (advertisers.has(one.advertiserId)) return false;
          advertisers.add(one.advertiserId);
        }
        placed.add(id);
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
      const listed = loaded.get(shownIdOf(one));
      if (!listed) return [];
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
      return [{ ...listed, ...paid }];
    });
  }

  // The promotions of posts, or of stories, that may go on a page, in their
  // turn.
  private async promotionsFor(
    targetType: 'POST' | 'STORY',
    viewer: AdViewer,
    pageIds: string[],
    day: string,
  ): Promise<Promotion[]> {
    const running = await this.prisma.promotion.findMany({
      where: {
        status: 'ACTIVE',
        chargedAt: { not: null },
        disputedAt: null,
        targetType,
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

    // Two promotions of one post or story are one to who sees it, and one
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

  // Which posts and stories this person may be shown for money, as of any other
  // and as when it was bought: not one that moderation hid or has yet to check
  // again, nor one its author deleted, archived or keeps from everyone since,
  // nor a story that ended or that this person has in their own tray.
  private async shownTo({ profileId, userId }: AdViewer) {
    const [content, hidden, isTestAccount] = await Promise.all([
      loadViewerContent(this.prisma, profileId),
      this.feedPreferences.getFilterSets(profileId),
      isTestViewerProfile(this.prisma, profileId),
    ]);
    // Their types are written out: a field these do not have would make the
    // whole list fail, and the call alone does not check it.
    const now = new Date();
    const shownFor = paidAuthorFor({ userId, profileId }, now);
    const author = {
      ...shownFor,
      user: { ...shownFor.user, isTestAccount },
    } satisfies Prisma.ProfileWhereInput;
    // Moderation passed it, and it is not one that would show blurred: it
    // would be paid for unseen.
    const allowed = {
      ...MODERATION_PASSED_POST,
      ...matureWhere({
        ...content,
        allowMature: content.allowMature && !content.blurSensitiveContent,
      }),
    } satisfies Prisma.PostWhereInput;
    const posts = {
      ...allowed,
      id: { notIn: hidden.hiddenPostIds },
      profileId: { notIn: hidden.hiddenAuthorIds },
      visibility: 'PUBLIC',
      profile: author,
    } satisfies Prisma.PostWhereInput;
    const stories = {
      ...MODERATION_PASSED_STORY,
      scheduledStatus: 'PUBLISHED',
      isCloseFriendsOnly: false,
      expiresAt: { gt: now },
      profileId: { notIn: hidden.hiddenAuthorIds },
      profile: {
        ...author,
        // The stories of who they follow are in their tray already.
        followers: { none: { followerId: profileId, status: 'ACCEPTED' } },
      },
    } satisfies Prisma.StoryWhereInput;
    const saysMutedWord = (words: string) =>
      hidden.mutedKeywords.some((word) => words.toLowerCase().includes(word));
    return { posts, stories, allowed, content, saysMutedWord };
  }

  // Of these stories, those that show no post this person may not be shown for
  // money: its card is part of what is paid for. One whose post is gone shows
  // only that it is not available, so it says nothing against the story.
  private async withAllowedCards<S extends ListedStory>(
    stories: S[],
    allowed: Prisma.PostWhereInput,
  ): Promise<S[]> {
    const cardsOf = ({ stickers }: ListedStory) =>
      stickers.flatMap(({ kind, settings }) => {
        const card = settings.post as { id: string } | null | undefined;
        return kind === 'POST' && card ? [card.id] : [];
      });
    const ids = stories.flatMap(cardsOf);
    if (ids.length === 0) return stories;
    const found = await this.prisma.post.findMany({
      where: { ...allowed, id: { in: ids } },
      select: { id: true },
    });
    const fine = new Set(found.map(({ id }) => id));
    return stories.filter((story) =>
      cardsOf(story).every((id) => fine.has(id)),
    );
  }

  // What could be read, or nothing when it could not: one kind of what is paid
  // for never takes the place of the others away.
  private async orNone<R>(what: string, reading: Promise<R[]>): Promise<R[]> {
    try {
      return await reading;
    } catch (error) {
      this.logger.error(`Could not read the ${what} of a list`, error);
      return [];
    }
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
