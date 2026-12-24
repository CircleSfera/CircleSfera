import { AD_VIEWS_PER_CENT, type AdPlacement } from '@circlesfera/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { AdSet, Prisma } from '@prisma/client';
import * as Sentry from '@sentry/nestjs';
import { dayOf } from '../ad-campaigns/ad-schedule.js';
import { paymentsItLivesOn } from '../common/ads/ad-live-payments.js';
import { unspentWithVat } from '../common/ads/ad-refund.js';
import { holdAdCampaign } from '../common/ads/ad-review.js';
import {
  owedByHand,
  PAID_SELECT,
  transferredFor,
} from '../common/payments/hand-refunds.js';
import { bankSideOf } from '../common/payments/payment-disputes.js';
import { staffTask, VIEWS_NOT_REAL } from '../common/payments/refund-errors.js';
import { PrismaService } from '../prisma/prisma.service.js';

// How many campaigns one run looks at.
const BATCH = 50;

// The views of an account staff labelled as automated since.
const FALSE_VIEWS = {
  views: { gt: 0 },
  user: { botLabeledAt: { not: null } },
} satisfies Prisma.AdImpressionWhereInput;

const PAYMENT_SELECT = {
  id: true,
  budgetCents: true,
  totalCents: true,
  paidAt: true,
  refundBudgetCents: true,
  refundWaivedCents: true,
  refundSkippedAt: true,
  creditNoteId: true,
  closedAt: true,
} satisfies Prisma.AdCampaignPaymentSelect;

type Payment = Prisma.AdCampaignPaymentGetPayload<{
  select: typeof PAYMENT_SELECT;
}>;

interface FalseView {
  id: string;
  adId: string;
  userId: string;
  day: Date;
  placement: AdPlacement;
  clicked: boolean;
}

// Those of an ad set, and what is taken off for them.
interface FalseViews {
  adSet: AdSet;
  adIds: string[];
  views: FalseView[];
  viewCount: number;
  cents: number;
  earlierCents: number;
}

// A refund of the campaign is being made: its amount cannot change now.
class RefundUnderWay extends Error {}

const different = (values: string[]) => new Set(values).size;

// What so many views cost, as they are charged: whole cents.
const costOf = (views: number) => Math.floor(views / AD_VIEWS_PER_CENT);

// The views charged of accounts found to be automated afterwards are taken off
// the campaign. While it runs, they are budget again; once it is over, they
// are given back like the rest of what it did not spend, or by staff when the
// payment was refunded once already.
@Injectable()
export class AdFalseViewsService {
  private readonly logger = new Logger(AdFalseViewsService.name);

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  @Cron(CronExpression.EVERY_HOUR)
  async takeOff(): Promise<void> {
    const campaigns = await this.prisma.adCampaign.findMany({
      where: {
        adSets: {
          some: { ads: { some: { impressions: { some: FALSE_VIEWS } } } },
        },
      },
      orderBy: { id: 'asc' },
      take: BATCH,
      select: { id: true },
    });
    for (const { id } of campaigns) {
      try {
        const toStaff = await this.prisma.$transaction((tx) =>
          this.takeOffCampaign(tx, id),
        );
        // Told once it is written.
        for (const paymentId of toStaff) this.tellStaff(paymentId);
      } catch (error) {
        // The views are still there: the next run finds them.
        if (error instanceof RefundUnderWay) continue;
        this.logger.error(`The false views of campaign ${id} stay`, error);
      }
    }
  }

  // Answers the payments left to staff.
  private async takeOffCampaign(
    tx: Prisma.TransactionClient,
    campaignId: string,
  ): Promise<string[]> {
    await holdAdCampaign(tx, campaignId);
    const adSets = await tx.adSet.findMany({
      where: { campaignId },
      include: { ads: { select: { id: true } } },
    });
    const payments = await tx.adCampaignPayment.findMany({
      where: { campaignId, status: 'PAID' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: PAYMENT_SELECT,
    });
    const livesOn = await paymentsItLivesOn(tx, campaignId);
    const isCurrent = ({ id }: { id: string }) => livesOn.includes(id);
    // Paid again as a draft, it counts from zero: what was seen before is of
    // the payments before.
    const paidAt = payments.filter(isCurrent).at(-1)?.paidAt;
    const since = paidAt ? dayOf(paidAt).getTime() : 0;

    const found: FalseViews[] = [];
    for (const adSet of adSets) {
      const adIds = adSet.ads.map(({ id }) => id);
      const views: FalseView[] = await tx.adImpression.findMany({
        where: { ...FALSE_VIEWS, adId: { in: adIds } },
        orderBy: { day: 'asc' },
      });
      if (views.length === 0) continue;
      // Never more than it has counted since then.
      const current = Math.min(
        adSet.viewCount,
        views.filter(({ day }) => day.getTime() >= since).length,
      );
      const viewCount = adSet.viewCount - current;
      found.push({
        adSet,
        adIds,
        views,
        viewCount,
        cents: Math.max(0, adSet.spentCents - costOf(viewCount)),
        // Nobody knows any more which of those of before completed a cent:
        // half a cent is given back as a whole one.
        earlierCents: Math.ceil((views.length - current) / AD_VIEWS_PER_CENT),
      });
    }
    if (found.length === 0) return [];
    const sum = (of: 'cents' | 'earlierCents') =>
      found.reduce((total, one) => total + one[of], 0);

    // While one of them still pays for the campaign, what is given back is
    // worked out when it is over.
    const current = payments.filter(isCurrent);
    const isOpen = current.some(
      ({ refundBudgetCents, closedAt }) =>
        refundBudgetCents === null && closedAt === null,
    );
    const toStaff = [
      ...(isOpen ? [] : await this.giveBack(tx, current, sum('cents'))),
      ...(await this.giveBack(
        tx,
        payments.filter((payment) => !isCurrent(payment)),
        sum('earlierCents'),
      )),
    ];

    for (const one of found) {
      const { adSet, adIds, views, viewCount, cents, earlierCents } = one;
      await tx.adSet.update({
        where: { id: adSet.id },
        // What people see does not change when the advertiser last edited it.
        data: {
          viewCount,
          spentCents: adSet.spentCents - cents,
          updatedAt: adSet.updatedAt,
        },
      });
      await this.takeOffDays(tx, adIds, views, cents + earlierCents);
      await tx.adImpression.deleteMany({
        where: { id: { in: views.map(({ id }) => id) } },
      });
    }
    await this.takeOffTotals(
      tx,
      campaignId,
      found.flatMap(({ views }) => views),
      sum('cents'),
    );
    return toStaff;
  }

  // The figures of each day: the cents of its own views first, and what is
  // left, charged with the view of another day, from the last ones.
  private async takeOffDays(
    tx: Prisma.TransactionClient,
    adIds: string[],
    views: FalseView[],
    cents: number,
  ): Promise<void> {
    const days = await tx.adDayStat.findMany({
      where: { adId: { in: adIds } },
      orderBy: [{ day: 'desc' }, { id: 'desc' }],
    });
    const lines = days.map((stat) => {
      const own = views.filter(
        (view) =>
          view.adId === stat.adId &&
          view.placement === stat.placement &&
          view.day.getTime() === stat.day.getTime(),
      );
      return { stat, own, cents: 0, clicks: 0 };
    });
    // A click may count in another place than its view.
    for (const view of views.filter(({ clicked }) => clicked)) {
      const line = lines
        .filter(
          ({ stat, clicks }) =>
            stat.adId === view.adId &&
            stat.day.getTime() === view.day.getTime() &&
            stat.clicks > clicks,
        )
        .sort(
          (a, b) =>
            Number(b.stat.placement === view.placement) -
            Number(a.stat.placement === view.placement),
        )[0];
      if (line) line.clicks++;
    }
    let left = cents;
    const take = (line: (typeof lines)[number], most: number) => {
      const taken = Math.min(left, most, line.stat.spentCents - line.cents);
      line.cents += taken;
      left -= taken;
    };
    for (const line of lines) take(line, costOf(line.own.length));
    for (const line of lines) take(line, left);
    for (const { stat, own, cents: taken, clicks } of lines) {
      if (own.length === 0 && taken === 0 && clicks === 0) continue;
      await tx.adDayStat.update({
        where: { id: stat.id },
        data: {
          views: Math.max(0, stat.views - own.length),
          clicks: stat.clicks - clicks,
          spentCents: stat.spentCents - taken,
        },
      });
    }
  }

  // The people reached are those of all its payments; what it has spent, since
  // it was last paid as a draft.
  private async takeOffTotals(
    tx: Prisma.TransactionClient,
    campaignId: string,
    views: FalseView[],
    cents: number,
  ): Promise<void> {
    const campaign = await tx.adCampaign.findUniqueOrThrow({
      where: { id: campaignId },
      select: { spentCents: true, peopleReached: true, updatedAt: true },
    });
    const people = different(views.map(({ userId }) => userId));
    await tx.adCampaign.update({
      where: { id: campaignId },
      data: {
        spentCents: Math.max(0, campaign.spentCents - cents),
        peopleReached: Math.max(0, campaign.peopleReached - people),
        updatedAt: campaign.updatedAt,
      },
    });
    const ads = await tx.ad.findMany({
      where: { id: { in: views.map(({ adId }) => adId) } },
      select: { id: true, peopleReached: true, updatedAt: true },
    });
    for (const { id, peopleReached, updatedAt } of ads) {
      const own = views.filter(({ adId }) => adId === id);
      const reached = different(own.map(({ userId }) => userId));
      await tx.ad.update({
        where: { id },
        data: {
          peopleReached: Math.max(0, peopleReached - reached),
          updatedAt,
        },
      });
    }
  }

  // Adds to what was worked out of payments that are over, the last first.
  private async giveBack(
    tx: Prisma.TransactionClient,
    payments: Payment[],
    cents: number,
  ): Promise<string[]> {
    const toStaff: string[] = [];
    let left = cents;
    for (const payment of payments) {
      const before = payment.refundBudgetCents ?? 0;
      const more = Math.min(left, payment.budgetCents - before);
      if (more <= 0) continue;
      left -= more;
      if (await this.addToRefund(tx, payment, before + more)) {
        toStaff.push(payment.id);
      }
    }
    return toStaff;
  }

  // Answers whether it is left to staff now.
  private async addToRefund(
    tx: Prisma.TransactionClient,
    payment: Payment,
    refundBudgetCents: number,
  ): Promise<boolean> {
    const { id } = payment;
    if (!payment.closedAt) {
      // One left to staff may change under them, and the app tells them so.
      // One the app is refunding may not.
      const { count } = await tx.adCampaignPayment.updateMany({
        where: {
          id,
          closedAt: null,
          ...(!payment.refundSkippedAt && {
            refundClaimedAt: null,
            refundId: null,
          }),
        },
        data: { refundBudgetCents },
      });
      if (count === 0) throw new RefundUnderWay();
      return false;
    }
    const paid = await tx.transaction.findFirst({
      where: { adPaymentId: id, amount: { gt: 0 } },
      select: PAID_SELECT,
    });
    const transferredCents = await transferredFor(tx, {
      promotionId: null,
      adPaymentId: id,
    });
    const bank = await bankSideOf(tx, paid?.stripePaymentIntentId);
    const owedCents = owedByHand(
      unspentWithVat({ ...payment, refundBudgetCents }) -
        (payment.refundWaivedCents ?? 0),
      transferredCents,
      paid,
      bank,
    );
    // The app refunds a payment once, whole, and none the bank took back: of
    // one settled in part some other way only staff know what is left.
    const isForStaff =
      payment.creditNoteId !== null ||
      payment.refundWaivedCents !== null ||
      bank.lost.length > 0 ||
      transferredCents > 0 ||
      (paid?.refundedCents ?? 0) > 0;
    await tx.adCampaignPayment.update({
      where: { id },
      data: {
        refundBudgetCents,
        // With the buyer already, by a refund or by the bank.
        ...(owedCents > 0 && {
          closedAt: null,
          refundedCents: null,
          refundClaimedAt: null,
          refundAttempts: null,
          refundSkippedAt: isForStaff ? new Date() : null,
          refundSkippedReason: isForStaff ? VIEWS_NOT_REAL : null,
        }),
      },
    });
    return isForStaff && owedCents > 0;
  }

  private tellStaff(paymentId: string): void {
    const message = `Views of ad payment ${paymentId} were not real; ${staffTask(VIEWS_NOT_REAL)}`;
    this.logger.warn(message);
    Sentry.captureMessage(message, {
      level: 'warning',
      tags: { area: 'ad-refund' },
      fingerprint: ['ad-false-views', paymentId],
    });
  }
}
