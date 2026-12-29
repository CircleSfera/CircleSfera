import { Inject, Injectable } from '@nestjs/common';
import { type Prisma, PromotionStatus } from '@prisma/client';
import { mayBeShownAds } from '../../../../common/ads/ad-viewer.js';
import {
  PROMOTION_VIEWS_PER_PERSON_PER_DAY,
  promotionViewCostCents,
} from '../../../../common/constants/promotion.constants.js';
import {
  type PaidContent,
  paidContentFor,
  sharesNotPaidFor,
} from '../../../../common/promotions/paid-content.js';
import {
  PROMOTABLE_POST_SELECT,
  whyNotPromotable,
} from '../../../../common/promotions/promotable-post.js';
import {
  PROMOTABLE_STORY_SELECT,
  whyStoryNotPromotable,
} from '../../../../common/promotions/promotable-story.js';
import { stillReaches } from '../../../../common/promotions/promotion-country.js';
import {
  dailyBudgetReached,
  spentOn,
  utcDay,
} from '../../../../common/promotions/promotion-pacing.js';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import {
  sharedPostIds,
  writtenOn,
} from '../../../../story-stickers/story-sticker-settings.js';

@Injectable()
export class RecordPromotionInteractionUseCase {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  // A view of a promotion by a signed-in person. It is charged the first time
  // that person sees it on a day (promotionViewCostCents: a cent on the view
  // that completes it), and nothing after; never more on a day
  // than the budget per day, nor more than what is left. A person under
  // ADS_MIN_AGE, or without a date of birth, is never shown one: a
  // view they report is neither counted nor charged, nor is one of a person
  // the feed did not show it to, or of a promotion already ended, whose
  // payment the bank disputes, whose post or story is no longer shown, that they
  // would not be shown any more by what they hid, muted or blocked since, or
  // that is no longer aimed at them.
  async recordView(
    promotionId: string,
    // The person, who is counted, and the Profile they are on: blocks and mutes
    // are of a Profile.
    viewer: { userId: string; profileId: string },
  ) {
    const viewerId = viewer.userId;
    if (
      !viewerId ||
      !(await mayBeShownAds(this.prisma, viewerId)) ||
      !(await this.wasShown(promotionId, viewerId))
    ) {
      return { success: false };
    }

    // What they chose to see does not depend on the promotion: it is read
    // before its row is locked, so that other views wait for less.
    const paid = await paidContentFor(this.prisma, viewer, new Date());

    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        Array<{
          id: string;
          budgetCents: number;
          userId: string;
          targetType: string;
          targetId: string;
          status: string;
          endDate: Date;
          disputedAt: Date | null;
          dailyBudgetCents: number | null;
          spendDay: string | null;
          spentTodayCents: number;
          reach: number;
          countries: string | null;
          languages: string[];
        }>
      >`
        SELECT id, "budgetCents", "userId", "targetType"::text AS "targetType",
               "targetId", status::text AS status, "endDate", "disputedAt",
               "dailyBudgetCents", "spendDay"::text AS "spendDay",
               "spentTodayCents", "reach", "countries", "languages"::text[]
        FROM promotions
        WHERE id = ${promotionId}
        FOR NO KEY UPDATE
      `;

      const promo = rows[0];
      if (
        promo?.status !== 'ACTIVE' ||
        promo.disputedAt ||
        promo.endDate <= new Date()
      ) {
        return { success: false };
      }
      if (promo.userId === viewerId) {
        return { success: false };
      }
      // A page opened before it was removed is still on somebody's screen.
      if (!(await this.isStillShown(tx, promo, paid))) {
        return { success: false };
      }
      const countries = (promo.countries ?? '').split(',').filter(Boolean);
      const aimed = { countries, languages: promo.languages };
      if (!(await stillReaches(tx, viewerId, aimed))) {
        return { success: false };
      }
      if (promo.budgetCents <= 0) {
        await tx.promotion.update({
          where: { id: promotionId },
          data: { budgetCents: 0, status: PromotionStatus.COMPLETED },
        });
        return { success: false };
      }

      const day = utcDay();
      if (dailyBudgetReached(promo, day)) {
        return { success: false };
      }

      const seen = await tx.$queryRaw<Array<{ views: number }>>`
        INSERT INTO promotion_views ("promotionId", "userId", "day", "views")
        VALUES (${promotionId}, ${viewerId}, ${day}::date, 1)
        ON CONFLICT ("promotionId", "userId", "day")
        DO UPDATE SET "views" = promotion_views."views" + 1
        WHERE promotion_views."views" < ${PROMOTION_VIEWS_PER_PERSON_PER_DAY}
        RETURNING "views"
      `;
      // Seen as often as a day allows: not counted again.
      if (seen.length === 0) {
        return { success: false };
      }
      // Seen before today: counted and paid already.
      if ((seen[0]?.views ?? 1) > 1) {
        return { success: true };
      }

      // A person seen on no earlier day is new to this promotion: views by
      // person are kept while it runs (purgeOldPromotionViews).
      const seenBefore = await tx.promotionView.findFirst({
        where: {
          promotionId,
          userId: viewerId,
          day: { lt: new Date(`${day}T00:00:00.000Z`) },
          views: { gt: 0 },
        },
        select: { day: true },
      });

      // The row is locked: no other view counts at the same moment.
      const costCents = promotionViewCostCents(promo.reach);
      const newBudgetCents = promo.budgetCents - costCents;
      await tx.promotion.update({
        where: { id: promotionId },
        data: {
          reach: { increment: 1 },
          ...(seenBefore ? {} : { peopleReached: { increment: 1 } }),
          budgetCents: newBudgetCents,
          spendDay: new Date(`${day}T00:00:00.000Z`),
          spentTodayCents: spentOn(promo, day) + costCents,
          ...(newBudgetCents <= 0
            ? { status: PromotionStatus.COMPLETED, budgetCents: 0 }
            : {}),
        },
      });

      return { success: true };
    });
  }

  // A click on a promotion: the person opened the post or story, its author or
  // a link of it. A person counts once for each day the feed gave it to them, today
  // or yesterday (a page opened before midnight), also when it has ended
  // since: they were shown it while it ran.
  async recordClick(promotionId: string, viewerId?: string) {
    if (!viewerId || !(await mayBeShownAds(this.prisma, viewerId))) {
      return { success: false };
    }

    const promo = await this.prisma.promotion.findUnique({
      where: { id: promotionId },
    });

    if (!promo || promo.userId === viewerId) {
      return { success: false };
    }

    return this.prisma.$transaction(async (tx) => {
      // The promotion first and then the person's row, as a view does: a view
      // and a click of theirs at once wait for each other, never both ways.
      await tx.$queryRaw`
        SELECT "id" FROM promotions WHERE "id" = ${promotionId}
        FOR NO KEY UPDATE
      `;
      const opened = await tx.promotionView.updateMany({
        where: {
          promotionId,
          userId: viewerId,
          day: { gte: this.yesterday() },
          clicked: false,
        },
        data: { clicked: true },
      });
      if (opened.count === 0) return { success: false };

      await tx.promotion.update({
        where: { id: promotionId },
        data: { clicks: { increment: 1 } },
      });

      await tx.interactionEvent.create({
        data: {
          userId: viewerId,
          eventType: 'SPONSORED_PLACEMENT_CLICK',
          targetId: promo.targetId,
          targetType: 'PROMOTION',
        },
      });
      return { success: true };
    });
  }

  private yesterday(): Date {
    const day = utcDay(new Date(Date.now() - 24 * 60 * 60 * 1000));
    return new Date(`${day}T00:00:00.000Z`);
  }

  // Whether the post or story is still shown to the person: one that may be
  // promoted, of an author they may still be shown for money, that they did not
  // hide and with no word they muted. So is any post the story shares.
  private async isStillShown(
    tx: Prisma.TransactionClient,
    { targetType, targetId }: { targetType: string; targetId: string },
    paid: PaidContent,
  ): Promise<boolean> {
    if (targetType === 'STORY') {
      const story = await tx.story.findFirst({
        where: {
          id: targetId,
          profileId: { notIn: paid.hiddenAuthorIds },
          profile: paid.author,
        },
        select: {
          ...PROMOTABLE_STORY_SELECT,
          stickers: { select: { kind: true, settings: true } },
        },
      });
      if (!story || whyStoryNotPromotable(story, new Date())) return false;
      if (story.stickers.flatMap(writtenOn).some(paid.saysMutedWord)) {
        return false;
      }
      const shared = sharedPostIds(story.stickers);
      return (await sharesNotPaidFor(tx, shared, paid)).size === 0;
    }
    const post = await tx.post.findFirst({
      where: { ...paid.posts, id: { ...paid.posts.id, equals: targetId } },
      select: { ...PROMOTABLE_POST_SELECT, caption: true },
    });
    return !whyNotPromotable(post) && !paid.saysMutedWord(post?.caption ?? '');
  }

  // Whether the feed gave this person the promotion today, or yesterday and
  // it is still to be seen: a page opened before midnight is read after it.
  // A view already counted yesterday is no showing of today.
  private async wasShown(
    promotionId: string,
    userId: string,
  ): Promise<boolean> {
    const shown = await this.prisma.promotionView.findFirst({
      where: {
        promotionId,
        userId,
        OR: [
          { day: new Date(`${utcDay()}T00:00:00.000Z`) },
          { day: this.yesterday(), views: 0 },
        ],
      },
      select: { day: true },
    });
    return shown !== null;
  }
}
