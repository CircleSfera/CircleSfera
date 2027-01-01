import { Inject, Injectable, Logger } from '@nestjs/common';
import { SubscriptionStatus } from '@prisma/client';
import {
  ENTITLED_STATUSES,
  isEntitled,
} from '../common/constants/plan-features.constants.js';
import { withdrawalDeadline } from '../common/consumer/withdrawal-consent.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StripeSubscriptionsService } from '../stripe/stripe-subscriptions.service.js';
import { canChangePlan, canSwitchToYearly } from './plan-change-rules.js';
import { SubscriptionSyncService } from './subscription-sync.service.js';
import { withdrawalOpen } from './withdrawal-rules.js';

// What the payer sees of the plan of a Profile and its add-on.
@Injectable()
export class PlanStatusService {
  private readonly logger = new Logger(PlanStatusService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StripeSubscriptionsService)
    private readonly stripeSubscriptions: StripeSubscriptionsService,
    @Inject(SubscriptionSyncService)
    private readonly sync: SubscriptionSyncService,
  ) {}

  // The plan of the Profile in use and its add-on (Edits Studio Pro), and
  // which other Profiles of the person have a plan: the person pays for all
  // of them.
  async getBillingStatus(userId: string, profileId: string) {
    const [subscription, addOn] = await Promise.all([
      this.subscriptionInUse(userId, profileId, false),
      this.subscriptionInUse(userId, profileId, true),
    ]);
    // A plan whose renewal is being tried again still runs.
    const running = (sub: typeof subscription) =>
      !!sub && isEntitled(sub.status);

    return {
      hasActiveSubscription: running(subscription),
      subscription: subscription
        ? await this.describeSubscription(subscription)
        : null,
      studioPro: {
        // Whether the Profile's plan already gives the Studio's Pro
        // features; the add-on is then not bought.
        includedInPlan:
          running(subscription) &&
          subscription!.plan.features.includes('studio_pro'),
        subscription: addOn ? await this.describeSubscription(addOn) : null,
      },
      otherProfiles: await this.plansOfOtherProfiles(userId, profileId),
    };
  }

  // The plan (or add-on) of the Profile in use that is still running or
  // waiting on a failed renewal.
  subscriptionInUse(userId: string, profileId: string, addOn: boolean) {
    return this.prisma.platformSubscription.findFirst({
      where: {
        userId,
        // Without a Profile the session has no plan: never another one's.
        profileId: profileId || '__no_profile__',
        addOn,
        // A plan left unpaid is still the person's: shown, so it is paid
        // or cancelled, never bought again beside it.
        status: {
          in: [
            SubscriptionStatus.ACTIVE,
            SubscriptionStatus.TRIALING,
            SubscriptionStatus.PAST_DUE,
            SubscriptionStatus.UNPAID,
          ],
        },
      },
      include: {
        plan: {
          select: {
            id: true,
            name: true,
            priceCents: true,
            yearlyPriceCents: true,
            yearlyStripePriceId: true,
            currency: true,
            features: true,
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });
  }

  private async describeSubscription(
    subscription: NonNullable<
      Awaited<ReturnType<PlanStatusService['subscriptionInUse']>>
    >,
  ) {
    return {
      id: subscription.id,
      planId: subscription.planId,
      planName: subscription.plan.name,
      status: subscription.status,
      currentPeriodStart: subscription.currentPeriodStart,
      currentPeriodEnd: subscription.currentPeriodEnd,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      billingInterval: subscription.billingInterval,
      // What is charged each period: the yearly price for a yearly plan.
      priceCents:
        subscription.periodPriceCents ??
        (subscription.billingInterval === 'year'
          ? (subscription.plan.yearlyPriceCents ?? subscription.plan.priceCents)
          : subscription.plan.priceCents),
      // The yearly price a monthly plan can move to now, or null
      // when it cannot: an add-on, a plan with no yearly price on sale, or
      // one that is not running, is cancelled or is withdrawn.
      yearlyPriceCents: canSwitchToYearly(subscription)
        ? subscription.plan.yearlyPriceCents
        : null,
      currency: subscription.plan.currency,
      // Until when the payer can withdraw from it (14 days from the purchase
      // at the provider, decided as the server decides), while it runs; null
      // once that has passed or while the purchase cannot be known.
      withdrawableUntil: await this.withdrawableUntil(subscription),
      // Whether the payer can change it for another plan on sale now.
      changeable: canChangePlan(subscription),
      // The lower-priced plan it moves to when the period paid ends.
      nextPlan: await this.sync.nextPlanOf(subscription),
    };
  }

  private async withdrawableUntil(subscription: {
    id: string;
    stripeSubscriptionId: string;
    createdAt: Date;
    providerStartedAt: Date | null;
    contractStartedAt: Date | null;
    withdrawnAt: Date | null;
    status: SubscriptionStatus;
  }): Promise<Date | null> {
    const running: SubscriptionStatus[] = [
      SubscriptionStatus.ACTIVE,
      SubscriptionStatus.TRIALING,
      SubscriptionStatus.PAST_DUE,
    ];
    if (!running.includes(subscription.status) || subscription.withdrawnAt) {
      return null;
    }
    const now = Date.now();
    // A plan moved to the yearly price or to a higher-priced plan: its 14 days
    // count from the move.
    if (subscription.contractStartedAt) {
      return withdrawalOpen(subscription.contractStartedAt, now)
        ? withdrawalDeadline(subscription.contractStartedAt)
        : null;
    }
    // The row is written after the purchase: once 14 days have passed since
    // it was written, they have passed since the purchase too, and the
    // provider is not asked.
    if (!withdrawalOpen(subscription.createdAt, now)) return null;
    let startedAt = subscription.providerStartedAt;
    if (!startedAt) {
      try {
        startedAt = await this.keepProviderStart(subscription);
      } catch (err) {
        // Not offered while the purchase cannot be known: the server would
        // need it too. The next look asks again.
        this.logger.warn(
          `Could not read when subscription ${subscription.id} started at the provider`,
          err,
        );
        return null;
      }
    }
    return withdrawalOpen(startedAt, now)
      ? withdrawalDeadline(startedAt)
      : null;
  }

  // Reads when a subscription started at the provider (the purchase) and
  // keeps it on its row, for a row written before it was kept.
  async keepProviderStart(subscription: {
    id: string;
    stripeSubscriptionId: string;
  }): Promise<Date> {
    const provider = await this.stripeSubscriptions.getSubscription(
      subscription.stripeSubscriptionId,
    );
    const startedAt = new Date(provider.start_date * 1000);
    await this.prisma.platformSubscription.updateMany({
      where: { id: subscription.id, providerStartedAt: null },
      data: { providerStartedAt: startedAt },
    });
    return startedAt;
  }

  private async plansOfOtherProfiles(userId: string, profileId: string) {
    const others = await this.prisma.platformSubscription.findMany({
      where: {
        userId,
        // The plans, not the add-ons.
        addOn: false,
        profileId: { not: profileId || '__no_profile__' },
        status: { in: [...ENTITLED_STATUSES] },
      },
      orderBy: { createdAt: 'asc' },
      select: {
        status: true,
        plan: { select: { name: true } },
        profile: { select: { id: true, username: true } },
      },
    });
    return others
      .filter((other) => other.profile)
      .map((other) => ({
        profileId: other.profile!.id,
        username: other.profile!.username,
        planName: other.plan.name,
        status: other.status,
      }));
  }
}
