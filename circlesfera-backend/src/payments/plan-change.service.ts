import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { SubscriptionStatus } from '@prisma/client';
import {
  PLAN_START_CONSENT_VERSION,
  planStartConsentMetadata,
} from '../common/consumer/withdrawal-consent.js';
import { AppException } from '../common/errors/app.exception.js';
import { assertNothingTakenBack } from '../common/payments/payment-disputes.js';
import {
  assertIdentityForBadge,
  assertPayerOfAge,
} from '../common/policies/payer-age.policy.js';
import { assertRealMoneyAllowed } from '../common/policies/test-account.policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StripeCheckoutService } from '../stripe/stripe-checkout.service.js';
import { StripeSubscriptionsService } from '../stripe/stripe-subscriptions.service.js';
import {
  type SubscriptionWithItems,
  subscriptionInterval,
} from '../stripe/subscription-period.js';
import {
  comingPlan,
  MOVED_TO_PLAN_KEY,
  NEXT_PLAN_FROM_KEY,
  NEXT_PLAN_KEY,
  NO_NEXT_PLAN,
  type PlanChangePreview,
  PRICE_BEFORE_NEXT_PLAN_KEY,
  RENEWAL_MARGIN_MS,
  subscriptionProduct,
} from './plan-change.js';
import {
  canChangePlan,
  canSwitchToYearly,
  noMoveHolds,
  refuseChangeInProgress,
} from './plan-change-rules.js';
import { PlanStatusService } from './plan-status.service.js';
import {
  ENDED_AT_PROVIDER,
  type StripeSubscriptionState,
  YEARLY_MOVE_METADATA_KEY,
} from './stripe-subscription.js';
import { SubscriptionSyncService } from './subscription-sync.service.js';
import { noWithdrawalHolds } from './withdrawal-rules.js';

const DAY_MS = 24 * 60 * 60 * 1000;

// A subscription read or changed to move it to another price: whether a
// change waits for its charge to be paid, and the invoice of that charge.
type SwitchedSubscription = StripeSubscriptionState & {
  pending_update?: {
    subscription_items?: { price?: { id?: string } | null }[] | null;
  } | null;
  latest_invoice?:
    | string
    | {
        status?: string | null;
        hosted_invoice_url?: string | null;
        amount_due?: number;
      }
    | null;
};

// The payer moves a plan to its yearly price or to another plan, or keeps the
// one they have.
@Injectable()
export class PlanChangeService {
  private readonly logger = new Logger(PlanChangeService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StripeCheckoutService)
    private readonly stripeCheckout: StripeCheckoutService,
    @Inject(StripeSubscriptionsService)
    private readonly stripeSubscriptions: StripeSubscriptionsService,
    @Inject(SubscriptionSyncService)
    private readonly sync: SubscriptionSyncService,
    @Inject(PlanStatusService) private readonly planStatus: PlanStatusService,
  ) {}

  // Moves the monthly plan of the Profile in use to its yearly price:
  // what is left of the month paid is credited, the year starts
  // today and the difference is charged now. The change applies once that
  // charge is paid; when the card needs the payer (authentication, a
  // decline), the plan stays monthly and `paymentUrl` is the provider's page
  // to pay it, after which the change applies. The year is a new contract:
  // its 14 days to withdraw count from the move. Only the person who pays
  // it can.
  //
  // Public contract: the endpoint POST plan/yearly, and the billing status fields
  // `billingInterval` and `yearlyPriceCents`.
  async switchPlanToYearly(userId: string, profileId: string) {
    const subscription = await this.planStatus.subscriptionInUse(
      userId,
      profileId,
      false,
    );
    if (!subscription || subscription.status !== SubscriptionStatus.ACTIVE) {
      throw AppException.NotFound(
        ErrorCode.SUBSCRIPTION_NOT_FOUND,
        'This profile has no running plan to pay by the year',
      );
    }
    if (subscription.billingInterval === 'year') {
      throw AppException.Conflict(
        ErrorCode.ACTIVE_SUBSCRIPTION_EXISTS,
        'This plan is already paid by the year.',
      );
    }
    if (subscription.cancelAtPeriodEnd || subscription.withdrawnAt) {
      throw AppException.Conflict(
        ErrorCode.ACTIVE_SUBSCRIPTION_EXISTS,
        'Resume this plan before paying it by the year.',
      );
    }
    this.assertNoPlanComing(subscription);
    const yearlyPriceId = subscription.plan.yearlyStripePriceId;
    if (!canSwitchToYearly(subscription) || !yearlyPriceId) {
      throw AppException.BadRequest(
        ErrorCode.PRICE_NOT_FOUND,
        'This plan has no yearly price.',
      );
    }
    // A new charge: the same checks as a new plan.
    await assertRealMoneyAllowed(this.prisma, userId);
    await assertPayerOfAge(this.prisma, userId);
    await assertNothingTakenBack(this.prisma, userId);
    await this.stripeCheckout.assertPaymentsEnabled();

    const waiting = await this.holdingMove(subscription, async (claimedAt) => {
      const stripeSubscriptionId = subscription.stripeSubscriptionId;
      const held = await this.subscriptionToChange(stripeSubscriptionId);
      // The provider already holds it yearly (a notice not processed yet):
      // the row is brought in line and nothing is charged again.
      if (subscriptionInterval(held.current) === 'year') {
        await this.sync.applyStripeSubscription(held.current);
        return null;
      }
      await this.refuseIfRowIsBehind(subscription, held.current);
      // A move asked for earlier still waits for its charge: its page is
      // given again, and nothing new is charged.
      const page = this.pendingMovePage(held.current, yearlyPriceId);
      if (page) return { paymentUrl: page };
      this.assertNotRenewing(held.periodEnd * 1000);
      await this.assertPeriodPaid(held);
      await this.dropWaitingMove(held.current);

      // The key names this claim: the library's own retries of this request
      // reuse it, and a later request (an earlier charge left unpaid and
      // expired) makes a new one.
      const updated = (await this.stripeSubscriptions
        .switchSubscriptionPrice({
          subscriptionId: stripeSubscriptionId,
          itemId: held.itemId,
          priceId: yearlyPriceId,
          metadata: {
            ...planStartConsentMetadata(),
            [YEARLY_MOVE_METADATA_KEY]: 'true',
          },
          idempotencyKey: `plan_yearly_${PLAN_START_CONSENT_VERSION}_${stripeSubscriptionId}_${claimedAt.getTime()}`,
        })
        .catch((err: unknown) =>
          this.priceRefused(stripeSubscriptionId, err),
        )) as unknown as SwitchedSubscription;
      if (updated.pending_update) {
        return { paymentUrl: this.pendingMovePage(updated, yearlyPriceId) };
      }
      await this.sync.applyStripeSubscription(updated);
      return null;
    });
    return {
      ...(await this.planStatus.getBillingStatus(userId, profileId)),
      pending: waiting !== null,
      paymentUrl: waiting?.paymentUrl ?? null,
    };
  }

  // What changing the plan of the Profile in use for another one means: when
  // it starts and what is paid today. Shown before accepting; nothing is
  // changed.
  //
  // Public contract: GET plan/change, POST plan/change, POST plan/change/undo,
  // and `changeable` and `nextPlan` in the billing status.
  async previewPlanChange(
    userId: string,
    profileId: string,
    planId: string,
  ): Promise<PlanChangePreview> {
    const { subscription, plan, priceId, priceCents, direction } =
      await this.planChange(userId, profileId, planId);
    const preview = {
      planId: plan.id,
      planName: plan.name,
      direction,
      billingInterval: subscription.billingInterval,
      priceCents,
      currency: plan.currency,
    };
    const held = await this.subscriptionToChange(
      subscription.stripeSubscriptionId,
    );
    await this.refuseIfRowIsBehind(subscription, held.current);
    this.assertNotRenewing(held.periodEnd * 1000);
    if (direction === 'down') {
      return {
        ...preview,
        amountDueCents: 0,
        startsAt: new Date(held.periodEnd * 1000),
      };
    }
    await this.assertPeriodPaid(held);
    return {
      ...preview,
      amountDueCents: await this.stripeSubscriptions.previewSubscriptionPrice({
        subscriptionId: subscription.stripeSubscriptionId,
        itemId: held.itemId,
        priceId,
      }),
      startsAt: new Date(),
    };
  }

  // Changes the plan of the Profile in use for another one on sale.
  //
  // A higher-priced one starts now: what is left of the period paid is taken
  // off its price, the difference is charged, and its 14 days to withdraw
  // begin. It is given only once that charge is paid; when the card needs the
  // payer, the plan held stays and `paymentUrl` is the provider's page to pay.
  // An amount that grew since it was shown is refused, to be shown again.
  //
  // A lower-priced one starts at the next renewal: the plan held stays until
  // then and nothing is charged now.
  //
  // One request at a time holds the change; whatever the provider already
  // holds is brought to the row first, so nothing is charged twice.
  async changePlan(
    userId: string,
    profileId: string,
    asked: {
      planId: string;
      direction: 'up' | 'down';
      amountDueCents?: number;
    },
  ) {
    const change = await this.planChange(userId, profileId, asked.planId);
    if (change.direction !== asked.direction) this.refuseOutdatedChange();
    const { subscription, plan } = change;
    const waiting = await this.holdingMove(subscription, async (claimedAt) => {
      const held = await this.subscriptionToChange(
        subscription.stripeSubscriptionId,
      );
      // The provider already has it on that plan (a notice not processed yet,
      // or an answer that never came): nothing is charged again.
      if (subscriptionProduct(held.current) === plan.stripeProductId) {
        await this.sync.applyStripeSubscription(held.current);
        return null;
      }
      await this.refuseIfRowIsBehind(subscription, held.current);
      // The page of a charge that waits is given again, unless it asks for
      // more than was accepted now: then a new charge takes its place.
      const page = this.pendingMovePage(held.current, change.priceId);
      const waitsFor =
        typeof held.current.latest_invoice === 'object'
          ? held.current.latest_invoice?.amount_due
          : undefined;
      if (page && (waitsFor ?? 0) <= (asked.amountDueCents ?? 0)) {
        return { paymentUrl: page };
      }
      this.assertNotRenewing(held.periodEnd * 1000);
      if (change.direction === 'up') await this.assertPeriodPaid(held);
      await this.dropWaitingMove(held.current);
      const idempotencyKey = `plan_change_${subscription.stripeSubscriptionId}_${plan.id}_${claimedAt.getTime()}`;
      if (change.direction === 'down') {
        const updated = await this.stripeSubscriptions
          .setNextSubscriptionPrice({
            subscriptionId: subscription.stripeSubscriptionId,
            itemId: held.itemId,
            priceId: change.priceId,
            metadata: {
              [NEXT_PLAN_KEY]: plan.id,
              [NEXT_PLAN_FROM_KEY]: String(held.periodEnd),
              [PRICE_BEFORE_NEXT_PLAN_KEY]: held.priceId,
            },
            idempotencyKey,
          })
          .catch((err: unknown) =>
            this.priceRefused(subscription.stripeSubscriptionId, err),
          );
        await this.sync.applyStripeSubscription(
          updated as unknown as StripeSubscriptionState,
        );
        return null;
      }
      // Worked out again right before it is charged. The provider counts what
      // is left of the period to the second, at each call: between this one
      // and the charge the amount can grow by a cent, and no more.
      const moving = {
        subscriptionId: subscription.stripeSubscriptionId,
        itemId: held.itemId,
        priceId: change.priceId,
      };
      const owedNow =
        await this.stripeSubscriptions.previewSubscriptionPrice(moving);
      if (owedNow > (asked.amountDueCents ?? -1)) this.refuseOutdatedChange();
      const updated = (await this.stripeSubscriptions
        .switchSubscriptionPrice({
          ...moving,
          metadata: {
            ...planStartConsentMetadata(),
            ...NO_NEXT_PLAN,
            [MOVED_TO_PLAN_KEY]: plan.id,
          },
          idempotencyKey,
        })
        .catch((err: unknown) =>
          this.priceRefused(subscription.stripeSubscriptionId, err),
        )) as unknown as SwitchedSubscription;
      if (updated.pending_update) {
        return { paymentUrl: this.pendingMovePage(updated, change.priceId) };
      }
      await this.sync.applyStripeSubscription(updated);
      return null;
    });
    return {
      ...(await this.planStatus.getBillingStatus(userId, profileId)),
      pending: waiting !== null,
      paymentUrl: waiting?.paymentUrl ?? null,
    };
  }

  // Takes back a change to a lower-priced plan that waits for the renewal:
  // the plan held renews at the price it had, and nothing is charged now.
  async keepPlan(userId: string, profileId: string) {
    const subscription = await this.planStatus.subscriptionInUse(
      userId,
      profileId,
      false,
    );
    if (!subscription?.nextPlanId) {
      throw AppException.NotFound(
        ErrorCode.SUBSCRIPTION_NOT_FOUND,
        'This profile has no change of plan to take back',
      );
    }
    await this.holdingMove(subscription, async (claimedAt) => {
      const held = await this.subscriptionToChange(
        subscription.stripeSubscriptionId,
      );
      const coming = comingPlan(held.current);
      // Taken back already, or its renewal has come: the row is brought in
      // line, and the answer shows how the plan is now.
      if (!coming?.priceBefore) {
        await this.sync.applyStripeSubscription(held.current);
        return;
      }
      this.assertNotRenewing(held.periodEnd * 1000);
      const updated = await this.stripeSubscriptions
        .setNextSubscriptionPrice({
          subscriptionId: subscription.stripeSubscriptionId,
          itemId: held.itemId,
          priceId: coming.priceBefore,
          metadata: NO_NEXT_PLAN,
          idempotencyKey: `plan_keep_${subscription.stripeSubscriptionId}_${claimedAt.getTime()}`,
        })
        .catch((err: unknown) =>
          this.priceRefused(subscription.stripeSubscriptionId, err),
        );
      await this.sync.applyStripeSubscription(
        updated as unknown as StripeSubscriptionState,
      );
    });
    return this.planStatus.getBillingStatus(userId, profileId);
  }

  // The change of the plan of the Profile in use for another one on sale,
  // checked with nothing changed: the plan held, the one asked for, its price
  // for the same interval (a plan paid by the month stays by the month, one
  // paid by the year stays by the year), and which way it goes. A plan that
  // costs more each period starts now; one that costs the same or less, at
  // the next renewal.
  private async planChange(userId: string, profileId: string, planId: string) {
    const subscription = await this.planStatus.subscriptionInUse(
      userId,
      profileId,
      false,
    );
    if (!subscription || subscription.status !== SubscriptionStatus.ACTIVE) {
      throw AppException.NotFound(
        ErrorCode.SUBSCRIPTION_NOT_FOUND,
        'This profile has no running plan to change',
      );
    }
    this.assertNoPlanComing(subscription);
    if (!canChangePlan(subscription)) {
      throw AppException.Conflict(
        ErrorCode.ACTIVE_SUBSCRIPTION_EXISTS,
        'Resume this plan before changing it.',
      );
    }
    const plan = await this.prisma.platformPlan.findFirst({
      where: { id: planId, isActive: true, addOn: false },
    });
    if (!plan) {
      throw AppException.NotFound(ErrorCode.PLAN_NOT_FOUND, 'Plan not found');
    }
    if (plan.id === subscription.planId) {
      throw AppException.Conflict(
        ErrorCode.ACTIVE_SUBSCRIPTION_EXISTS,
        'This profile already has this plan.',
      );
    }
    const profile = await this.prisma.profile.findFirst({
      where: { id: profileId, userId },
      select: { accountType: true },
    });
    if (plan.forAccountType && profile?.accountType !== plan.forAccountType) {
      throw AppException.BadRequest(
        ErrorCode.PLAN_NOT_FOR_PROFILE_TYPE,
        `This plan is for ${plan.forAccountType.toLowerCase()} profiles.`,
        { requiredAccountType: plan.forAccountType },
      );
    }
    const yearly = subscription.billingInterval === 'year';
    const priceId = yearly ? plan.yearlyStripePriceId : plan.stripePriceId;
    const priceCents = yearly ? plan.yearlyPriceCents : plan.priceCents;
    if (
      !priceId ||
      !priceCents ||
      plan.currency.toLowerCase() !== subscription.plan.currency.toLowerCase()
    ) {
      throw AppException.BadRequest(
        ErrorCode.PRICE_NOT_FOUND,
        'This plan is not sold the way the plan held is paid.',
      );
    }
    await assertIdentityForBadge(this.prisma, userId, plan.features);
    const paidCents =
      subscription.periodPriceCents ??
      (yearly
        ? (subscription.plan.yearlyPriceCents ?? 0)
        : subscription.plan.priceCents);
    const direction: 'up' | 'down' = priceCents > paidCents ? 'up' : 'down';
    // Paying more is a new charge: the same checks as a new plan.
    if (direction === 'up') {
      await assertRealMoneyAllowed(this.prisma, userId);
      await assertPayerOfAge(this.prisma, userId);
      await assertNothingTakenBack(this.prisma, userId);
      await this.stripeCheckout.assertPaymentsEnabled();
    }
    return { subscription, plan, priceId, priceCents, direction };
  }

  // The subscription as the provider holds it, with the item its price is on.
  private async subscriptionToChange(stripeSubscriptionId: string) {
    const current = (await this.stripeSubscriptions
      .getSubscriptionWithInvoice(stripeSubscriptionId)
      .catch((err: unknown) =>
        this.sync.refusedByProvider(stripeSubscriptionId, err),
      )) as unknown as SwitchedSubscription;
    const item = current.items?.data?.[0];
    if (!item?.id || !item.price?.id || !item.current_period_end) {
      throw new Error(
        `Subscription ${stripeSubscriptionId} has no item whose price can change`,
      );
    }
    return {
      current,
      itemId: item.id,
      priceId: item.price.id,
      periodEnd: item.current_period_end,
    };
  }

  private assertNoPlanComing(subscription: { nextPlanId: string | null }) {
    if (!subscription.nextPlanId) return;
    throw AppException.Conflict(
      ErrorCode.PLAN_CHANGE_COMING,
      'This plan already changes at its next renewal. Keep it first.',
    );
  }

  // What was asked for was worked out from the row. When the provider holds
  // something the row does not show yet (a change just paid, one that comes at
  // the renewal, a cancellation), the row is brought in line and nothing is
  // changed on top of it: the price of one plan would be put on another, or a
  // price never paid credited.
  private async refuseIfRowIsBehind(
    subscription: { planId: string; billingInterval: string },
    current: SwitchedSubscription,
  ): Promise<void> {
    if (current.status !== 'active' || current.cancel_at_period_end) {
      await this.sync.applyStripeSubscription(current);
      throw AppException.Conflict(
        ErrorCode.ACTIVE_SUBSCRIPTION_EXISTS,
        'Resume this plan before changing it.',
      );
    }
    const coming = comingPlan(current);
    if (coming) {
      await this.sync.applyStripeSubscription(current);
      this.assertNoPlanComing({ nextPlanId: coming.planId });
    }
    const interval = subscriptionInterval(current);
    const product = subscriptionProduct(current);
    const otherPlan =
      product &&
      (await this.prisma.platformPlan.findFirst({
        where: { stripeProductId: product, id: { not: subscription.planId } },
        select: { id: true },
      }));
    if (
      !otherPlan &&
      (!interval || interval === subscription.billingInterval)
    ) {
      return;
    }
    await this.sync.applyStripeSubscription(current);
    this.refuseOutdatedChange();
  }

  // Another move that still waits for its charge gives way to the one asked
  // for now: its invoice is voided, so it can no longer be paid. When it was
  // paid meanwhile, that move stands and this one is refused; so is it while a
  // payment of that invoice may still go through.
  private async dropWaitingMove(current: SwitchedSubscription): Promise<void> {
    if (!current.pending_update) return;
    await this.stripeSubscriptions.voidOpenInvoices(current.id);
    const { current: now } = await this.subscriptionToChange(current.id);
    const priceOf = (subscription: SubscriptionWithItems) =>
      subscription.items?.data?.[0]?.price?.id;
    if (priceOf(now) !== priceOf(current)) {
      await this.sync.applyStripeSubscription(now);
      this.refuseOutdatedChange();
    }
    if (now.pending_update && this.invoiceStatus(now) !== 'void') {
      refuseChangeInProgress();
    }
  }

  private invoiceStatus(subscription: SwitchedSubscription) {
    const invoice = subscription.latest_invoice;
    return typeof invoice === 'object' ? invoice?.status : undefined;
  }

  private refuseOutdatedChange(): never {
    throw AppException.Conflict(
      ErrorCode.PLAN_CHANGE_OUTDATED,
      'What this change costs today is no longer what was shown.',
    );
  }

  private assertNotRenewing(periodEndMs: number) {
    if (periodEndMs - Date.now() > RENEWAL_MARGIN_MS) return;
    throw AppException.Conflict(
      ErrorCode.PLAN_RENEWING,
      'This plan is about to renew. Try again after that.',
    );
  }

  // A period nobody paid (its invoice still waits for the charge, or staff
  // gave it up at the provider) is running all the same: what is left of it
  // would be credited. The last paid invoice has to reach its end, give or
  // take a day: a change paid later than it was asked for may count its period
  // from either moment.
  private async assertPeriodPaid(held: {
    current: SwitchedSubscription;
    periodEnd: number;
  }) {
    const paid = await this.stripeSubscriptions.latestPaidInvoice(
      held.current.id,
    );
    if (paid && paid.periodEnd.getTime() + DAY_MS >= held.periodEnd * 1000) {
      return;
    }
    throw AppException.Conflict(
      ErrorCode.PLAN_RENEWING,
      'The current period of this plan is not paid. Try again after that.',
    );
  }

  // Runs a change while it holds the row, so a second click or device is
  // refused rather than charged; let go at the end, whatever happened. The
  // row is held only as it was read: one another request has changed since is
  // not changed again on what it used to be, nor one being withdrawn from.
  private async holdingMove<T>(
    subscription: {
      id: string;
      planId: string;
      billingInterval: string;
      nextPlanId: string | null;
    },
    run: (claimedAt: Date) => Promise<T>,
  ): Promise<T> {
    const claimedAt = new Date();
    const { count } = await this.prisma.platformSubscription.updateMany({
      where: {
        id: subscription.id,
        planId: subscription.planId,
        billingInterval: subscription.billingInterval,
        nextPlanId: subscription.nextPlanId,
        withdrawnAt: null,
        AND: [noMoveHolds(claimedAt), noWithdrawalHolds(claimedAt)],
      },
      data: { moveClaimedAt: claimedAt },
    });
    if (count === 0) refuseChangeInProgress();
    try {
      return await run(claimedAt);
    } finally {
      await this.prisma.platformSubscription
        .updateMany({
          where: { id: subscription.id, moveClaimedAt: claimedAt },
          data: { moveClaimedAt: null },
        })
        .catch((err: unknown) =>
          this.logger.warn('A change of plan could not be let go', err),
        );
    }
  }

  // The provider refused a price for a subscription: one still running there
  // could not take it, which is not "the plan has ended".
  private async priceRefused(
    stripeSubscriptionId: string,
    err: unknown,
  ): Promise<never> {
    if ((err as { type?: string })?.type === 'StripeInvalidRequestError') {
      const still = await this.stripeSubscriptions
        .getSubscription(stripeSubscriptionId)
        .catch(() => null);
      if (still && !ENDED_AT_PROVIDER.includes(still.status)) {
        this.logger.error(
          `The provider refused another price for subscription ${stripeSubscriptionId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        throw AppException.BadRequest(
          ErrorCode.PRICE_NOT_FOUND,
          'That price could not be applied to this plan.',
        );
      }
    }
    return this.sync.refusedByProvider(stripeSubscriptionId, err);
  }

  // The page to pay the charge a waiting move to a price needs, while that
  // charge can still be paid; null when nothing waits, when what waits is a
  // move to another price, or when its invoice is gone.
  private pendingMovePage(
    subscription: SwitchedSubscription,
    priceId: string,
  ): string | null {
    if (!subscription.pending_update) return null;
    const waitsFor =
      subscription.pending_update.subscription_items?.[0]?.price?.id;
    if (waitsFor && waitsFor !== priceId) return null;
    const invoice = subscription.latest_invoice;
    if (!invoice || typeof invoice !== 'object') return null;
    if (invoice.status !== 'open') return null;
    return invoice.hosted_invoice_url ?? null;
  }
}
