import {
  AD_LANGUAGES,
  ADS_MIN_AGE,
  type AdLanguage,
} from '@circlesfera/shared';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Cache } from 'cache-manager';
import { ENTITLED_STATUSES } from '../../../../common/constants/plan-features.constants.js';
import { eurosToCents } from '../../../../common/constants/promotion.constants.js';
import { OPEN_POST } from '../../../../common/policies/story-share.policy.js';
import {
  type NotPromotable,
  PROMOTABLE_POST_SELECT,
  whyNotPromotable,
} from '../../../../common/promotions/promotable-post.js';
import {
  PROMOTABLE_STORY_SELECT,
  type StoryNotSold,
  whyStoryNotSold,
} from '../../../../common/promotions/promotable-story.js';
import { promotionEndDate } from '../../../../common/promotions/promotion-end.js';
import {
  PROMOTION_AUDIENCE_ACTIVE_DAYS,
  PROMOTION_AUDIENCE_MINIMUM,
  promotionAudienceRange,
  promotionMaxShows,
} from '../../../../common/promotions/promotion-reach.js';
import { bornBeforeAge } from '../../../../common/utils/ad-age.util.js';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import { sharedPostIds } from '../../../../story-stickers/story-sticker-settings.js';

// The people there are to reach, by country and language, counted at most every ten
// minutes for every buyer instead of on each choice. Only people 18 or older,
// each counted by the Profiles the feed shows promotions on; the key names
// what is counted, so a count made by another rule is never read.
const AUDIENCE_CACHE_KEY =
  'promotions:audience-by-country-and-language:of-age-by-profile';
const AUDIENCE_CACHE_MS = 10 * 60 * 1000;

// People whose country is not known: reached only by a promotion aimed
// everywhere.
const NO_COUNTRY = '';

// How many people of a country use the app in each language.
type PeopleByLanguage = Partial<Record<AdLanguage, number>>;

/**
 * What a promotion can reach, shown before it is bought, as social networks
 * show it: a range of the people it can be shown to in the countries and
 * languages chosen (an estimate, rounded), and the exact most times its budget can show it.
 * The range comes from the people there are to reach, the same for every
 * buyer, so it tells no one anything about who blocked or muted them. What
 * is delivered is counted exactly afterwards, and what is not is refunded.
 * When a chosen country has fewer people than the minimum who use the app in
 * those languages, no range is given.
 * With the post to promote, `notPromotable` says why it cannot be, if so, and
 * the people of a sensitive one are only those who allow that content.
 * With a story instead, sensitive when it shares a sensitive post, it also says
 * when the promotion would end if bought now: none when it cannot be.
 */
export interface PromotionReach {
  peopleRange: { from: number; to: number } | null;
  people: number | null;
  maxShows: number;
  notPromotable: NotPromotable | StoryNotSold | null;
  endsAt?: Date | null;
}

/** Counts the audience a promotion can reach, by country and language. */
@Injectable()
export class EstimatePromotionReachQuery {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
  ) {}

  async execute(
    dailyBudget: number,
    durationDays: number,
    countries: string[] = [],
    languages?: readonly AdLanguage[],
    promoted?: { postId?: string; storyId?: string; userId: string },
  ): Promise<PromotionReach> {
    const now = new Date();
    // As when buying: only of a Profile in good standing.
    const own = {
      userId: promoted?.userId,
      isAccountBanned: false,
      OR: [{ suspendedUntil: null }, { suspendedUntil: { lte: now } }],
    };
    const post = promoted?.postId
      ? await this.prisma.post.findFirst({
          where: { id: promoted.postId, profile: own },
          select: PROMOTABLE_POST_SELECT,
        })
      : null;
    const { sensitive, ...about } = promoted?.storyId
      ? await this.aboutStory(promoted.storyId, own, durationDays, now)
      : {
          sensitive: post?.contentRating === 'MATURE',
          notPromotable: promoted?.postId ? whyNotPromotable(post) : null,
        };
    const maxShows = promotionMaxShows(eurosToCents(dailyBudget), durationDays);
    const byCountry = await this.audienceByCountry(sensitive);
    const spoken = languages ?? (await this.languagesOf(promoted?.userId));
    const inThem = (people: PeopleByLanguage = {}) =>
      spoken.reduce((sum, one) => sum + (people[one] ?? 0), 0);
    const counts =
      countries.length === 0
        ? [Object.values(byCountry).reduce((sum, n) => sum + inThem(n), 0)]
        : countries.map((code) => inThem(byCountry[code]));
    if (counts.some((n) => n < PROMOTION_AUDIENCE_MINIMUM)) {
      return { peopleRange: null, people: null, maxShows, ...about };
    }
    const peopleRange = promotionAudienceRange(
      counts.reduce((sum, n) => sum + n, 0),
    );
    // `people` is the low end, for app bundles that read one figure and
    // show it as it is: it never says more people than there are.
    return {
      peopleRange,
      people: peopleRange.from,
      maxShows,
      ...about,
    };
  }

  // Whether a story can be promoted for these days, by the rule it is bought
  // with, when it would end if bought now, and whether it shows a sensitive
  // post: one it shares that is still open to everyone.
  private async aboutStory(
    id: string,
    profile: Prisma.ProfileWhereInput,
    durationDays: number,
    now: Date,
  ): Promise<
    Pick<PromotionReach, 'notPromotable' | 'endsAt'> & { sensitive: boolean }
  > {
    const story = await this.prisma.story.findFirst({
      where: { id, profile },
      select: {
        ...PROMOTABLE_STORY_SELECT,
        stickers: {
          where: { kind: 'POST' },
          select: { kind: true, settings: true },
        },
      },
    });
    const notPromotable = whyStoryNotSold(story, durationDays, now);
    const shared = sharedPostIds(story?.stickers ?? []);
    const sensitive =
      shared.length > 0 &&
      !!(await this.prisma.post.findFirst({
        where: { ...OPEN_POST, id: { in: shared }, contentRating: 'MATURE' },
        select: { id: true },
      }));
    return {
      sensitive,
      notPromotable,
      endsAt: notPromotable ? null : promotionEndDate(durationDays, now, story),
    };
  }

  // With no language chosen, the one the buyer uses the app in: the one the
  // promotion is bought with.
  private async languagesOf(
    userId: string | undefined,
  ): Promise<readonly AdLanguage[]> {
    const buyer = userId
      ? await this.prisma.user.findUnique({
          where: { id: userId },
          select: { locale: true },
        })
      : null;
    return buyer ? [buyer.locale] : AD_LANGUAGES;
  }

  /**
   * The people a promoted post can be shown to, by country and by the
   * language they use the app in: active in the last days, not a Test Account (a real promotion is never shown to one)
   * nor one labelled as automated,
   * ADS_MIN_AGE or older by the date of birth on the account (no ad for a
   * minor nor for an account without one; bornBeforeAge picks the
   * people the feed's adAgeFrom marks `ofAge`), and holding at least one
   * Profile the feed shows promotions on.
   *
   * The feed decides per Profile (injectPromotions): a Profile whose plan
   * leaves promoted posts out sees none, the person's other Profiles still
   * do. A banned or suspended Profile, and an account under a root ban, open
   * no feed (AccountStateService). The unit is the person, not the Profile:
   * views are counted and charged once per person a day (promotion_views by
   * userId), and peopleReached counts people; someone with two Profiles that
   * see promotions is one person. A person's country is the one in their
   * settings, or else the one of their network at sign-up, and none for
   * whoever objects to ads chosen by context (adCountryOf), as the feed reads
   * it. A sensitive post is shown only to people who allow
   * that content in their settings (matureWhere).
   */
  private async audienceByCountry(
    sensitive: boolean,
  ): Promise<Record<string, PeopleByLanguage>> {
    const cacheKey = sensitive
      ? `${AUDIENCE_CACHE_KEY}:sensitive`
      : AUDIENCE_CACHE_KEY;
    const cached =
      await this.cacheManager.get<Record<string, PeopleByLanguage>>(cacheKey);
    if (cached) return cached;

    const now = new Date();
    const since = new Date(
      now.getTime() - PROMOTION_AUDIENCE_ACTIVE_DAYS * 24 * 60 * 60 * 1000,
    );
    const bornBefore = bornBeforeAge(ADS_MIN_AGE, now);
    const rows = await this.prisma.$queryRaw<
      Array<{
        country: string | null;
        language: AdLanguage;
        people: number | bigint;
      }>
    >`
      SELECT CASE WHEN o."userId" IS NULL
               THEN COALESCE(s."country", u."signupCountry")
             END AS "country",
             u."locale"::text AS "language",
             COUNT(*) AS "people"
      FROM "users" u
      LEFT JOIN "user_settings" s ON s."userId" = u."id"
      LEFT JOIN "ad_context_objections" o ON o."userId" = u."id"
      WHERE u."isActive" = true
        AND u."isRootBanned" = false
        AND u."isTestAccount" = false
        AND u."botLabeledAt" IS NULL
        AND u."dateOfBirth" IS NOT NULL
        AND u."dateOfBirth" < ${bornBefore}
        AND (${!sensitive} OR s."contentPreference"::text = 'MATURE')
        AND (u."lastSeenAt" >= ${since} OR u."createdAt" >= ${since})
        AND EXISTS (
          SELECT 1
          FROM "profiles" p
          WHERE p."userId" = u."id"
            AND p."isAccountBanned" = false
            AND (p."suspendedUntil" IS NULL OR p."suspendedUntil" <= ${now})
            AND NOT EXISTS (
              SELECT 1
              FROM "platform_subscriptions" ps
              JOIN "platform_plans" pl ON pl."id" = ps."planId"
              WHERE ps."profileId" = p."id"
                AND ps."status"::text IN (${Prisma.join([...ENTITLED_STATUSES])})
                AND 'no_promoted_content' = ANY (pl."features")
            )
        )
      GROUP BY 1, 2
    `;
    const byCountry: Record<string, PeopleByLanguage> = {};
    for (const { country, language, people } of rows) {
      const key = country ?? NO_COUNTRY;
      const here = byCountry[key] ?? {};
      here[language] = (here[language] ?? 0) + Number(people);
      byCountry[key] = here;
    }
    await this.cacheManager.set(cacheKey, byCountry, AUDIENCE_CACHE_MS);
    return byCountry;
  }
}
