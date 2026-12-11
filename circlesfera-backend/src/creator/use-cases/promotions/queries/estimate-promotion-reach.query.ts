import { ADS_MIN_AGE } from '@circlesfera/shared';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Cache } from 'cache-manager';
import { ENTITLED_STATUSES } from '../../../../common/constants/plan-features.constants.js';
import { eurosToCents } from '../../../../common/constants/promotion.constants.js';
import {
  PROMOTION_AUDIENCE_ACTIVE_DAYS,
  PROMOTION_AUDIENCE_MINIMUM,
  promotionMaxShows,
} from '../../../../common/promotions/promotion-reach.js';
import { adultBornBefore } from '../../../../common/utils/ad-age.util.js';
import { PrismaService } from '../../../../prisma/prisma.service.js';

// The people there are to reach, by country, counted at most every ten
// minutes for every buyer instead of on each choice. Adults only since
// PD-094, and since then each person counted by the Profiles the feed shows
// promotions on: a count kept from before either is never read.
const AUDIENCE_CACHE_KEY = 'promotions:audience-by-country:adults-by-profile';
const AUDIENCE_CACHE_MS = 10 * 60 * 1000;

// People whose country is not known: reached only by a promotion aimed
// everywhere.
const NO_COUNTRY = '';

/**
 * What a promotion can reach, shown before it is bought (PD-089, amended by
 * the owner: exact figures, never an estimate): the people the feed would
 * show it to in the countries chosen, counted exactly, and the most times
 * its budget can show it. When a chosen country has fewer people than the
 * minimum, no number of people is given.
 */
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
  ): Promise<{ people: number | null; maxShows: number }> {
    const maxShows = promotionMaxShows(eurosToCents(dailyBudget), durationDays);
    const byCountry = await this.audienceByCountry();
    if (countries.length === 0) {
      const people = Object.values(byCountry).reduce((sum, n) => sum + n, 0);
      return {
        people: people >= PROMOTION_AUDIENCE_MINIMUM ? people : null,
        maxShows,
      };
    }
    const counts = countries.map((code) => byCountry[code] ?? 0);
    const people = counts.every((n) => n >= PROMOTION_AUDIENCE_MINIMUM)
      ? counts.reduce((sum, n) => sum + n, 0)
      : null;
    return { people, maxShows };
  }

  /**
   * The people a promoted post can be shown to, by country: active in the
   * last days, not a Test Account (a real promotion is never shown to one),
   * ADS_MIN_AGE or older by the date of birth on the account (no ad for a
   * minor nor for an account without one, PD-094; adultBornBefore picks the
   * people the feed's adAgeFrom calls adult), and holding at least one
   * Profile the feed shows promotions on.
   *
   * The feed decides per Profile (injectPromotions): a Profile whose plan
   * leaves promoted posts out sees none, the person's other Profiles still
   * do. A banned or suspended Profile, and an account under a root ban, open
   * no feed (AccountStateService). The unit is the person, not the Profile:
   * views are counted and charged once per person a day (promotion_views by
   * userId), and peopleReached counts people; someone with two Profiles that
   * see promotions is one person. A person's country is the one in their
   * settings, or else the one of their network at sign-up (viewerCountryOf),
   * as the feed reads it.
   */
  private async audienceByCountry(): Promise<Record<string, number>> {
    const cached =
      await this.cacheManager.get<Record<string, number>>(AUDIENCE_CACHE_KEY);
    if (cached) return cached;

    const now = new Date();
    const since = new Date(
      now.getTime() - PROMOTION_AUDIENCE_ACTIVE_DAYS * 24 * 60 * 60 * 1000,
    );
    const bornBefore = adultBornBefore(ADS_MIN_AGE, now);
    const rows = await this.prisma.$queryRaw<
      Array<{ country: string | null; people: number | bigint }>
    >`
      SELECT COALESCE(s."country", u."signupCountry") AS "country",
             COUNT(*) AS "people"
      FROM "users" u
      LEFT JOIN "user_settings" s ON s."userId" = u."id"
      WHERE u."isActive" = true
        AND u."isRootBanned" = false
        AND u."isTestAccount" = false
        AND u."dateOfBirth" IS NOT NULL
        AND u."dateOfBirth" < ${bornBefore}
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
      GROUP BY 1
    `;
    const byCountry: Record<string, number> = {};
    for (const row of rows) {
      const key = row.country ?? NO_COUNTRY;
      byCountry[key] = (byCountry[key] ?? 0) + Number(row.people);
    }
    await this.cacheManager.set(
      AUDIENCE_CACHE_KEY,
      byCountry,
      AUDIENCE_CACHE_MS,
    );
    return byCountry;
  }
}
