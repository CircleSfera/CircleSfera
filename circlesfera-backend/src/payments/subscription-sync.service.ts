import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { SubscriptionStatus } from '@prisma/client';
import { withdrawalDeadline } from '../common/consumer/withdrawal-consent.js';
import { AppException } from '../common/errors/app.exception.js';
import { PlanEmailsService } from '../email/plan-emails.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { classifyStripeError } from '../stripe/stripe-errors.js';
import { StripeSubscriptionsService } from '../stripe/stripe-subscriptions.service.js';
import {
  type SubscriptionWithItems,
  subscriptionInterval,
  subscriptionPeriod,
} from '../stripe/subscription-period.js';
import { UsersService } from '../users/users.service.js';
import {
  comingPlan,
  MOVED_TO_PLAN_KEY,
  NEXT_PLAN_KEY,
  subscriptionProduct,
} from './plan-change.js';
import {
  mapStripeStatus,
  providerInterval,
  providerStart,
  type StripeSubscriptionState,
  YEARLY_MOVE_METADATA_KEY,
} from './stripe-subscription.js';
import { StudioAddOnService } from './studio-add-on.service.js';

// Keeps each subscription's row as the payment provider holds it, and tells the
// payer when their plan changes.
@Injectable()
export class SubscriptionSyncService {
  private readonly logger = new Logger(SubscriptionSyncService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StripeSubscriptionsService)
    private readonly stripeSubscriptions: StripeSubscriptionsService,
    @Inject(PlanEmailsService) private readonly emailService: PlanEmailsService,
    @Inject(UsersService) private readonly usersService: UsersService,
    @Inject(StudioAddOnService)
    private readonly studioAddOn: StudioAddOnService,
  ) {}

  // A notice may arrive late or twice: one about a cancellation can come
  // after the plan was resumed. The subscription is read again from the
  // provider, so the row always takes its state as it is now; the notice's
  // own copy is used only when the provider cannot answer.
  async currentSubscription(
    named: StripeSubscriptionState,
  ): Promise<StripeSubscriptionState> {
    try {
      return (await this.stripeSubscriptions.getSubscription(
        named.id,
      )) as unknown as StripeSubscriptionState;
    } catch (err) {
      // Only a subscription the provider does not hold here falls back to
      // the notice's copy. Any other failure (network, rate limit) is
      // thrown, so the notice is tried again later rather than writing a
      // state that may be stale.
      if ((err as { type?: string })?.type !== 'StripeInvalidRequestError') {
        throw err;
      }
      this.logger.warn(
        `Could not read subscription ${named.id} again; using the notice's copy`,
        err,
      );
      return named;
    }
  }

  // Writes a subscription's state, as the provider holds it, on its row,
  // and the plan's benefits of the person with it. A row withdrawn from
  // stays CANCELLED, also while the provider still says it runs (a notice
  // read before the withdrawal ended it there): both writes commit together,
  // so the row is never seen running again.
  async applyStripeSubscription(subscription: StripeSubscriptionState) {
    const period = subscriptionPeriod(subscription);
    const changed = await this.prisma.$transaction(async (tx) => {
      await this.keepYearlyMove(tx, subscription, period);
      const move = await this.keepPlanChange(tx, subscription, period);
      // A copy read before a move to the yearly price or to a higher-priced
      // plan, written after it, never takes the row back to what it left.
      await tx.platformSubscription.updateMany({
        where: {
          stripeSubscriptionId: subscription.id,
          OR: [
            { contractStartedAt: null },
            { contractStartedAt: { lte: period.start } },
          ],
        },
        data: {
          status: mapStripeStatus(subscription.status),
          currentPeriodStart: period.start,
          currentPeriodEnd: period.end,
          cancelAtPeriodEnd: subscription.cancel_at_period_end,
          ...providerStart(subscription),
          ...providerInterval(subscription),
        },
      });
      await this.keepWithdrawnEnded(tx, subscription.id);
      const row = await tx.platformSubscription.findFirst({
        where: { stripeSubscriptionId: subscription.id },
        select: { id: true, userId: true, profileId: true },
      });
      // The add-on held beside a plan that now includes it ends with the
      // plan's row, as when that plan is bought.
      if (move && move !== 'coming' && row?.profileId) {
        await this.studioAddOn.endAddOnsInPlan(tx, row.profileId);
      }
      return { move, row };
    });
    const { move, row: platformSub } = changed;
    if (!platformSub) return;
    // Told first: these never fail, and a later try of what follows sees no
    // change to tell.
    if (move === 'up') await this.emailPlanChanged(platformSub.id);
    if (move === 'coming') await this.emailPlanChangeComing(platformSub.id);
    if (platformSub.userId) {
      await this.usersService.syncUserTier(platformSub.userId);
    }
    if (platformSub.profileId && move && move !== 'coming') {
      await this.studioAddOn.settleAddOnsEndedInPlanOf(platformSub.profileId);
    }
  }

  // The plan of the row follows the one the provider charges, when a change
  // asked for here says so (its marks) and the price is that plan's. A
  // higher-priced plan starts a new contract at the change, and its 14 days
  // to withdraw; a lower-priced one is named as the next one, and takes over
  // when its period begins. What changed, or null: a repeated notice changes
  // nothing.
  private async keepPlanChange(
    tx: Pick<PrismaService, 'platformPlan' | 'platformSubscription'>,
    subscription: StripeSubscriptionState,
    period: { start: Date },
  ): Promise<'up' | 'down' | 'coming' | null> {
    const coming = comingPlan(subscription);
    if (coming) {
      const { count } = await tx.platformSubscription.updateMany({
        where: {
          stripeSubscriptionId: subscription.id,
          currentPeriodStart: { lte: period.start },
          withdrawnAt: null,
          OR: [{ nextPlanId: null }, { nextPlanId: { not: coming.planId } }],
        },
        data: { nextPlanId: coming.planId },
      });
      return count > 0 ? 'coming' : null;
    }
    const product = subscriptionProduct(subscription);
    const { [MOVED_TO_PLAN_KEY]: movedTo, [NEXT_PLAN_KEY]: next } =
      subscription.metadata ?? {};
    const marked = [movedTo, next].filter((id): id is string => !!id);
    if (!product || marked.length === 0) return null;
    const plan = await tx.platformPlan.findFirst({
      where: { id: { in: marked }, stripeProductId: product },
      select: { id: true },
    });
    if (!plan) return null;
    const up = plan.id === movedTo;
    const { count } = await tx.platformSubscription.updateMany({
      where: {
        stripeSubscriptionId: subscription.id,
        planId: { not: plan.id },
        // Never by a copy of an earlier period, nor once withdrawn from.
        currentPeriodStart: { lte: period.start },
        withdrawnAt: null,
      },
      data: {
        planId: plan.id,
        ...(up && { contractStartedAt: period.start }),
      },
    });
    if (count === 0) return null;
    return up ? 'up' : 'down';
  }

  async nextPlanOf(subscription: {
    nextPlanId: string | null;
    nextPriceCents: number | null;
  }): Promise<{ id: string; name: string; priceCents: number | null } | null> {
    if (!subscription.nextPlanId) return null;
    const plan = await this.prisma.platformPlan.findUnique({
      where: { id: subscription.nextPlanId },
      select: { id: true, name: true },
    });
    return plan && { ...plan, priceCents: subscription.nextPriceCents };
  }

  // Tells the payer which plan comes at the renewal, and when. Best effort:
  // the change already stands.
  private async emailPlanChangeComing(subscriptionId: string): Promise<void> {
    try {
      const subscription = await this.prisma.platformSubscription.findUnique({
        where: { id: subscriptionId },
        include: {
          plan: { select: { name: true, currency: true } },
          profile: { select: { username: true } },
          user: { select: { email: true } },
        },
      });
      const next = subscription && (await this.nextPlanOf(subscription));
      if (!subscription?.user?.email || !next) return;
      await this.emailService.sendPlanChangeComingEmail(
        subscription.user.email,
        {
          planName: subscription.plan.name,
          nextPlanName: next.name,
          username: subscription.profile?.username ?? '',
          priceCents: next.priceCents ?? 0,
          currency: subscription.plan.currency,
          startsAt: subscription.currentPeriodEnd,
        },
      );
    } catch (err) {
      this.logger.error('Failed to send the coming plan email', err);
    }
  }

  // Tells the payer their plan is another one now. Best effort: the change
  // already stands.
  private async emailPlanChanged(subscriptionId: string): Promise<void> {
    try {
      const subscription = await this.prisma.platformSubscription.findUnique({
        where: { id: subscriptionId },
        include: {
          plan: { select: { name: true, currency: true } },
          profile: { select: { username: true } },
          user: { select: { email: true } },
        },
      });
      if (!subscription?.user?.email) return;
      await this.emailService.sendPlanChangedEmail(subscription.user.email, {
        planName: subscription.plan.name,
        username: subscription.profile?.username ?? '',
        priceCents: subscription.periodPriceCents ?? 0,
        currency: subscription.plan.currency,
        renewsAt: subscription.currentPeriodEnd,
        withdrawableUntil: withdrawalDeadline(
          subscription.contractStartedAt ?? subscription.currentPeriodStart,
        ),
      });
    } catch (err) {
      this.logger.error('Failed to send the plan changed email', err);
    }
  }

  // A monthly plan moved to the yearly price in the app starts its
  // year, and its 14 days to withdraw, at the move: kept once, while the
  // row is still monthly, before the row takes the yearly interval. Only a
  // subscription the move marked counts, never one bought yearly.
  async keepYearlyMove(
    tx: Pick<PrismaService, 'platformSubscription'>,
    subscription: SubscriptionWithItems & {
      id: string;
      metadata?: Record<string, string> | null;
    },
    period: { start: Date },
  ) {
    if (
      subscriptionInterval(subscription) !== 'year' ||
      subscription.metadata?.[YEARLY_MOVE_METADATA_KEY] !== 'true'
    ) {
      return;
    }
    await tx.platformSubscription.updateMany({
      where: {
        stripeSubscriptionId: subscription.id,
        billingInterval: 'month',
      },
      data: { contractStartedAt: period.start },
    });
  }

  // A row withdrawn from, or an add-on ended because a plan that includes it
  // was paid, stays CANCELLED whatever a notice says of it (one read before
  // the provider ended it).
  async keepWithdrawnEnded(
    tx: Pick<PrismaService, 'platformSubscription'>,
    stripeSubscriptionId: string,
  ) {
    await tx.platformSubscription.updateMany({
      where: {
        stripeSubscriptionId,
        withdrawnAt: { not: null },
        status: { not: SubscriptionStatus.CANCELLED },
      },
      data: { status: SubscriptionStatus.CANCELLED },
    });
    await tx.platformSubscription.updateMany({
      where: {
        stripeSubscriptionId,
        endedInPlanAt: { not: null },
        status: { not: SubscriptionStatus.CANCELLED },
      },
      data: { status: SubscriptionStatus.CANCELLED },
    });
  }

  // The provider refused to change a subscription the row says is running:
  // it has ended there. The row takes its state from the provider and the
  // person is told the plan is not there to change any more.
  async refusedByProvider(
    stripeSubscriptionId: string,
    err: unknown,
  ): Promise<never> {
    if ((err as { type?: string })?.type !== 'StripeInvalidRequestError') {
      throw err;
    }
    // The row is brought in line when the provider can be read; the answer
    // is the same either way.
    const current = await this.currentSubscription({
      id: stripeSubscriptionId,
    } as StripeSubscriptionState).catch(() => null);
    if (current?.status) await this.applyStripeSubscription(current);
    throw AppException.NotFound(
      ErrorCode.SUBSCRIPTION_NOT_FOUND,
      'This plan has ended',
    );
  }

  // A renewal being tried again keeps what the plan gives, so a row must not
  // stay PAST_DUE once the provider has stopped trying: no notice may come
  // then. Overdue rows with no news for a day are read again from the
  // provider, a few at a time; each read updates the row, so each is asked
  // about at most once a day. Whether it finished.
  @Cron(CronExpression.EVERY_HOUR)
  async refreshOverdueSubscriptions(limit = 25): Promise<number> {
    const stale = await this.prisma.platformSubscription.findMany({
      where: {
        status: SubscriptionStatus.PAST_DUE,
        updatedAt: { lte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
      },
      select: { stripeSubscriptionId: true },
      orderBy: { updatedAt: 'asc' },
      take: limit,
    });
    let refreshed = 0;
    for (const { stripeSubscriptionId } of stale) {
      try {
        const current = await this.currentSubscription({
          id: stripeSubscriptionId,
        } as StripeSubscriptionState);
        // One the provider does not hold comes back without a status.
        if (!current.status) continue;
        await this.applyStripeSubscription(current);
        refreshed++;
      } catch (err) {
        this.logger.warn(
          `Could not read overdue subscription ${stripeSubscriptionId} again (${classifyStripeError(err)})`,
        );
      }
    }
    return refreshed;
  }
}
