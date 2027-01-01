import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SubscriptionStatus } from '@prisma/client';
import type Stripe from 'stripe';
import { isEntitled } from '../common/constants/plan-features.constants.js';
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
import { PlanEmailsService } from '../email/plan-emails.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StripeCheckoutService } from '../stripe/stripe-checkout.service.js';
import { classifyStripeError } from '../stripe/stripe-errors.js';
import { StripeSubscriptionsService } from '../stripe/stripe-subscriptions.service.js';
import { PlanStatusService } from './plan-status.service.js';
import { StudioAddOnService } from './studio-add-on.service.js';
import { SubscriptionSyncService } from './subscription-sync.service.js';

// An amount kept in cents, written in euros with two decimals.
function centsToEuros(cents: number): string {
  return (cents / 100).toFixed(2);
}

// Text for a cell of a spreadsheet. A cell that starts like a formula is
// written as text, so a spreadsheet shows it instead of running it.
function csvText(value: string | null | undefined): string {
  const text = value ?? '';
  return /^[=+\-@\t\r\n]/.test(text) ? `'${text}` : text;
}

// Whether a plan checkout is for the add-on, so a newer payment page of the
// same Profile replaces only the older one of the same kind.
const CHECKOUT_ADD_ON_METADATA_KEY = 'addOn';

// Buying a plan, stopping it at the end of its period or going on with it, and the
// papers of what was paid.
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private readonly checkoutInFlight = new Map<
    string,
    Promise<Stripe.Checkout.Session>
  >();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StripeCheckoutService)
    private readonly stripeCheckout: StripeCheckoutService,
    @Inject(StripeSubscriptionsService)
    private readonly stripeSubscriptions: StripeSubscriptionsService,
    @Inject(PlanEmailsService) private readonly emailService: PlanEmailsService,
    @Inject(StudioAddOnService)
    private readonly studioAddOn: StudioAddOnService,
    @Inject(SubscriptionSyncService)
    private readonly sync: SubscriptionSyncService,
    @Inject(PlanStatusService) private readonly planStatus: PlanStatusService,
    @Optional()
    @Inject(ConfigService)
    private readonly configService?: ConfigService,
  ) {}

  private get frontendUrl(): string {
    return (
      this.configService?.get<string>('FRONTEND_URL') || 'http://localhost:5173'
    );
  }

  async findAllPlans() {
    return this.prisma.platformPlan.findMany({
      where: { isActive: true },
      orderBy: { priceCents: 'asc' },
    });
  }

  async createCheckout(
    userId: string,
    planId: string,
    billingCycle: 'MONTHLY' | 'YEARLY' = 'MONTHLY',
    profileId?: string,
  ): Promise<Stripe.Checkout.Session | { url: string }> {
    await assertRealMoneyAllowed(this.prisma, userId);
    await assertPayerOfAge(this.prisma, userId);
    await assertNothingTakenBack(this.prisma, userId);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { platformSubscriptions: { include: { plan: true } } },
    });

    if (!user)
      throw AppException.NotFound(ErrorCode.USER_NOT_FOUND, 'User not found');

    // A plan belongs to one Profile: the one in use, which must be one of
    // the person's.
    const profile = profileId
      ? await this.prisma.profile.findFirst({
          where: { id: profileId, userId },
          select: { id: true, accountType: true },
        })
      : null;
    if (!profile) {
      throw AppException.NotFound(
        ErrorCode.PROFILE_NOT_FOUND,
        'Profile not found',
      );
    }

    const plan = await this.prisma.platformPlan.findFirst({
      where: {
        // A plan taken off sale cannot be bought, whoever names its id.
        isActive: true,
        OR: [{ id: planId }, { stripeProductId: planId }],
      },
    });

    if (!plan)
      throw AppException.NotFound(ErrorCode.PLAN_NOT_FOUND, 'Plan not found');

    const activeStatuses: SubscriptionStatus[] = [
      SubscriptionStatus.ACTIVE,
      SubscriptionStatus.TRIALING,
    ];
    // A plan may be for one type of Profile only, as the catalog says;
    // Plus is for any.
    const requiredType = plan.forAccountType;
    if (requiredType && profile.accountType !== requiredType) {
      throw AppException.BadRequest(
        ErrorCode.PLAN_NOT_FOR_PROFILE_TYPE,
        `This plan is for ${requiredType.toLowerCase()} profiles.`,
        { requiredAccountType: requiredType },
      );
    }

    // One active plan and one active add-on per Profile; the person's other
    // Profiles do not count.
    const activeSubs = user.platformSubscriptions.filter(
      (s) => s.profileId === profile.id && activeStatuses.includes(s.status),
    );
    // What still gives the Studio's Pro features: a renewal being tried again
    // included (ENTITLED_STATUSES).
    const givingSubs = user.platformSubscriptions.filter(
      (s) => s.profileId === profile.id && isEntitled(s.status),
    );
    // A payment due, being tried again or no longer: paid in the billing
    // portal, never replaced by a new purchase.
    const owing = (s: { status: SubscriptionStatus }) =>
      s.status === SubscriptionStatus.PAST_DUE ||
      s.status === SubscriptionStatus.UNPAID;

    if (activeSubs.some((s) => s.planId === plan.id)) {
      throw AppException.BadRequest(
        ErrorCode.ACTIVE_SUBSCRIPTION_EXISTS,
        'You already have an active subscription to this plan. Manage or cancel it in Settings → Subscription.',
      );
    }

    const buyingAddOn = plan.addOn;
    // A plan with the badge needs the identity verified; the add-on not.
    await assertIdentityForBadge(this.prisma, userId, plan.features);
    if (buyingAddOn) {
      // The Studio's Pro features already come with some plans: they are
      // not paid for twice.
      if (
        givingSubs.some(
          (s) => !s.plan.addOn && s.plan.features.includes('studio_pro'),
        )
      ) {
        throw AppException.Conflict(
          ErrorCode.ACTIVE_SUBSCRIPTION_EXISTS,
          'This profile already has Edits Studio Pro with its plan.',
        );
      }
      // An add-on whose renewal failed is paid in the billing portal, not
      // bought again: two add-ons are never charged.
      const overdue = user.platformSubscriptions.some(
        (s) => s.profileId === profile.id && owing(s) && s.plan.addOn,
      );
      if (overdue) {
        throw AppException.Conflict(
          ErrorCode.ACTIVE_SUBSCRIPTION_EXISTS,
          'Edits Studio Pro has a payment due. Pay it in the billing portal.',
        );
      }
    } else {
      // A plan whose renewal failed is paid in the billing portal, not
      // replaced by another: two plans are never charged.
      const overdue = user.platformSubscriptions.some(
        (s) => s.profileId === profile.id && owing(s) && !s.plan.addOn,
      );
      if (overdue) {
        throw AppException.Conflict(
          ErrorCode.ACTIVE_SUBSCRIPTION_EXISTS,
          'This profile has a plan with a payment due. Pay it in the billing portal.',
        );
      }
      if (activeSubs.some((s) => !s.plan.addOn)) {
        throw AppException.Conflict(
          ErrorCode.ACTIVE_SUBSCRIPTION_EXISTS,
          // Cancelled in the app (Settings → Subscription); the provider's
          // portal keeps only the card, billing details and invoices.
          'This profile already has an active platform plan. Cancel it in Settings → Subscription before starting another.',
        );
      }
      // A plan that includes the Studio's Pro features is bought with the
      // add-on held: once the plan is paid, the add-on ends and the unused
      // part of its period is refunded (endAddOnsInPlan).
    }

    const stripePriceId =
      billingCycle === 'YEARLY' ? plan.yearlyStripePriceId : plan.stripePriceId;

    // A cycle the plan is not sold by (the add-on by the year) is the
    // caller's to change: refused as such, never a server error.
    if (!stripePriceId) {
      throw AppException.BadRequest(
        ErrorCode.PRICE_NOT_FOUND,
        `Billing cycle ${billingCycle} is not available for this plan`,
      );
    }

    const intentKey = `${userId}:${profile.id}:${plan.id}:${billingCycle}`;
    const inFlight = this.checkoutInFlight.get(intentKey);
    if (inFlight) {
      return inFlight;
    }

    const checkoutPromise = (async () => {
      try {
        // Paused payments are refused before a customer is made in Stripe.
        await this.stripeCheckout.assertPaymentsEnabled();
        const customerId = await this.ensureStripeCustomer(user);

        const session = await this.stripeCheckout.createCheckoutSession(
          {
            customer: customerId,
            line_items: [{ price: stripePriceId, quantity: 1 }],
            mode: 'subscription',
            // Plan prices include VAT: the provider works out the VAT inside
            // the price for where the buyer is, from the billing address it
            // asks for, and saves that address on the customer for the
            // renewals.
            automatic_tax: { enabled: true },
            billing_address_collection: 'required',
            customer_update: { address: 'auto', name: 'auto' },
            success_url: `${this.frontendUrl}/accounts/billing?session_id={CHECKOUT_SESSION_ID}&success=true`,
            cancel_url: `${this.frontendUrl}/accounts/billing?success=false`,
            metadata: {
              userId,
              planId: plan.id,
              billingCycle,
              profileId: profile.id,
              [CHECKOUT_ADD_ON_METADATA_KEY]: String(buyingAddOn),
              ...planStartConsentMetadata(),
            },
            // The subscription itself says whose plan it is, so it can be
            // told apart at the provider before its notice arrives.
            subscription_data: {
              metadata: {
                userId,
                planId: plan.id,
                profileId: profile.id,
                [CHECKOUT_ADD_ON_METADATA_KEY]: String(buyingAddOn),
              },
            },
          },
          {
            // A new prefix whenever the parameters change (here the
            // consent wording, by its version, and the subscription's own
            // metadata): a key reused with other parameters is refused. The
            // minute keeps a retry of the same request on the same session,
            // and a purchase made again later (after a withdrawal) on a new
            // one.
            idempotencyKey: `checkout_sub_meta_${PLAN_START_CONSENT_VERSION}_${intentKey}:${Math.floor(Date.now() / 60_000)}`,
          },
        );
        // One payment page open per Profile for a plan (and one for the
        // add-on): the newest. An older one left in another tab can no
        // longer be paid, so two plans are not bought by mistake.
        await this.expireOtherOpenCheckouts(
          customerId,
          session,
          profile.id,
          buyingAddOn,
        );
        return session;
      } catch (err) {
        this.logger.error(
          `Stripe checkout session creation failed for ${intentKey} (${classifyStripeError(err)}): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        throw err;
      } finally {
        this.checkoutInFlight.delete(intentKey);
      }
    })();

    this.checkoutInFlight.set(intentKey, checkoutPromise);
    return checkoutPromise;
  }

  // Only pages opened before the kept one are expired, so two pages opened
  // at once never expire each other. A page opened before the add-on mark
  // existed is told apart by its plan.
  private async expireOtherOpenCheckouts(
    customerId: string,
    kept: Pick<Stripe.Checkout.Session, 'id' | 'created'>,
    profileId: string,
    addOn: boolean,
  ) {
    try {
      const open =
        await this.stripeCheckout.listOpenCheckoutSessions(customerId);
      const addOnPlanIds = new Set(
        (
          await this.prisma.platformPlan.findMany({
            where: { addOn: true },
            select: { id: true },
          })
        ).map((plan) => plan.id),
      );
      const isAddOn = (metadata: Stripe.Metadata | null | undefined) =>
        metadata?.[CHECKOUT_ADD_ON_METADATA_KEY] !== undefined
          ? metadata[CHECKOUT_ADD_ON_METADATA_KEY] === 'true'
          : addOnPlanIds.has(metadata?.planId ?? '');
      for (const other of open) {
        if (
          other.id !== kept.id &&
          other.created < kept.created &&
          other.mode === 'subscription' &&
          other.metadata?.profileId === profileId &&
          isAddOn(other.metadata) === addOn
        ) {
          await this.stripeCheckout.expireCheckoutSession(other.id);
        }
      }
    } catch (err) {
      // The page just opened stays usable; a second plan paid from an older
      // page is still refunded when it arrives (refundDuplicatePlan).
      this.logger.warn(
        `Could not expire the older payment pages of profile ${profileId} (${classifyStripeError(err)})`,
      );
    }
  }

  /**
   * Ensures the user has a canonical Stripe customer ID idempotently and concurrency-safely.
   * Uses Stripe idempotency keys to guarantee only one customer is ever created in Stripe for a user.
   * Uses atomic database updates to resolve any race conditions locally.
   */
  async ensureStripeCustomer(user: {
    id: string;
    email: string;
    stripeCustomerId?: string | null;
  }): Promise<string> {
    if (user.stripeCustomerId) {
      return user.stripeCustomerId;
    }

    // Check database to ensure fresh state under concurrency
    const freshUser = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { id: true, email: true, stripeCustomerId: true },
    });
    if (freshUser?.stripeCustomerId) {
      return freshUser.stripeCustomerId;
    }

    // Idempotent customer creation in Stripe keyed by userId
    const customer = await this.stripeCheckout.createCustomer(
      freshUser?.email || user.email,
      undefined,
      { idempotencyKey: `stripe_cust_${user.id}` },
    );

    if (!customer?.id) {
      throw AppException.BadRequest(
        ErrorCode.STRIPE_CUSTOMER_MISSING,
        'Stripe customer creation failed',
      );
    }

    // Atomic update only if stripeCustomerId is still null
    const updateResult = await this.prisma.user.updateMany({
      where: { id: user.id, stripeCustomerId: null },
      data: { stripeCustomerId: customer.id },
    });

    if (updateResult.count === 0) {
      // Another concurrent process won the local update race; read canonical value
      const canonicalUser = await this.prisma.user.findUnique({
        where: { id: user.id },
        select: { stripeCustomerId: true },
      });
      if (canonicalUser?.stripeCustomerId) {
        return canonicalUser.stripeCustomerId;
      }
    }

    return customer.id;
  }

  async getPortalUrl(
    userId: string,
  ): Promise<Stripe.BillingPortal.Session | { url: string }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw AppException.NotFound(ErrorCode.USER_NOT_FOUND, 'User not found');
    }

    const customerId = await this.ensureStripeCustomer(user);

    return this.stripeCheckout.createPortalSession(
      customerId,
      `${this.frontendUrl}/accounts/billing`,
    );
  }

  // Cancels the plan of the Profile in use (or its add-on) at the end of
  // the period paid: its features stay until then and nothing more is
  // charged. Only the person who pays it can cancel it. Cancelling again
  // changes nothing.
  async cancelPlan(userId: string, profileId: string, addOn = false) {
    const subscription = await this.prisma.platformSubscription.findFirst({
      where: {
        userId,
        profileId: profileId || '__no_profile__',
        addOn,
        // One left unpaid can be cancelled too.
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
        plan: { select: { name: true } },
        profile: { select: { username: true } },
      },
      orderBy: { updatedAt: 'desc' },
    });
    if (!subscription) {
      throw AppException.NotFound(
        ErrorCode.SUBSCRIPTION_NOT_FOUND,
        'This profile has no plan to cancel',
      );
    }

    if (!subscription.cancelAtPeriodEnd) {
      await this.stripeSubscriptions
        .cancelSubscription(subscription.stripeSubscriptionId, true)
        .catch((err: unknown) =>
          this.sync.refusedByProvider(subscription.stripeSubscriptionId, err),
        );
      await this.prisma.platformSubscription.update({
        where: { id: subscription.id },
        data: { cancelAtPeriodEnd: true },
      });

      // Telling the payer is best effort: the cancellation already stands.
      try {
        const payer = await this.prisma.user.findUnique({
          where: { id: userId },
          select: { email: true },
        });
        if (payer?.email) {
          await this.emailService.sendPlanCancelledEmail(
            payer.email,
            subscription.plan.name,
            subscription.profile?.username ?? '',
            subscription.currentPeriodEnd,
          );
        }
      } catch (err) {
        this.logger.error('Failed to send the plan cancelled email', err);
      }
    }

    return this.planStatus.getBillingStatus(userId, profileId);
  }

  // Takes back the cancellation of the plan of the Profile in use while it
  // is still in force: it renews on its date again and nothing is charged
  // now. Only the person who pays it can. Resuming a plan that is not
  // cancelled changes nothing; a plan whose period has ended, or whose
  // renewal failed, is not resumed (a new checkout is the way back).
  async resumePlan(userId: string, profileId: string, addOn = false) {
    const subscription = await this.prisma.platformSubscription.findFirst({
      where: {
        userId,
        profileId: profileId || '__no_profile__',
        addOn,
        status: {
          in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.TRIALING],
        },
      },
      include: {
        plan: { select: { name: true } },
        profile: { select: { username: true } },
      },
      orderBy: { updatedAt: 'desc' },
    });
    if (!subscription) {
      throw AppException.NotFound(
        ErrorCode.SUBSCRIPTION_NOT_FOUND,
        'This profile has no plan to resume',
      );
    }

    if (subscription.cancelAtPeriodEnd) {
      if (subscription.currentPeriodEnd.getTime() <= Date.now()) {
        throw AppException.NotFound(
          ErrorCode.SUBSCRIPTION_NOT_FOUND,
          'This plan has ended and cannot be resumed',
        );
      }
      // Resuming means the plan is charged again on its date: whoever pays
      // must be 18 or older, as for a new plan.
      await assertPayerOfAge(this.prisma, userId);
      // The add-on is not resumed beside a plan that already includes it.
      if (addOn && (await this.studioAddOn.planIncludesStudioPro(profileId))) {
        throw AppException.Conflict(
          ErrorCode.ACTIVE_SUBSCRIPTION_EXISTS,
          'This profile already has Edits Studio Pro with its plan.',
        );
      }
      await this.stripeSubscriptions
        .resumeSubscription(subscription.stripeSubscriptionId)
        .catch((err: unknown) =>
          this.sync.refusedByProvider(subscription.stripeSubscriptionId, err),
        );
      // Changed only while still cancelled, so two requests at once tell
      // the payer once.
      const { count } = await this.prisma.platformSubscription.updateMany({
        where: { id: subscription.id, cancelAtPeriodEnd: true },
        data: { cancelAtPeriodEnd: false },
      });

      // Telling the payer is best effort: the plan already continues.
      if (count > 0) {
        try {
          const payer = await this.prisma.user.findUnique({
            where: { id: userId },
            select: { email: true },
          });
          if (payer?.email) {
            await this.emailService.sendPlanResumedEmail(
              payer.email,
              subscription.plan.name,
              subscription.profile?.username ?? '',
              subscription.currentPeriodEnd,
              (await this.sync.nextPlanOf(subscription))?.name,
            );
          }
        } catch (err) {
          this.logger.error('Failed to send the plan resumed email', err);
        }
      }
    }

    return this.planStatus.getBillingStatus(userId, profileId);
  }

  // The record of money a person paid, refunds included, or of every
  // transaction for staff. Amounts are in euros, not cents.
  async getLedgerCsv(userId?: string): Promise<string> {
    const transactions = await this.prisma.transaction.findMany({
      where: userId ? { senderId: userId } : undefined,
      orderBy: { createdAt: 'desc' },
      ...(userId
        ? {}
        : {
            include: {
              sender: { select: { email: true } },
            },
          }),
    });

    // Sold worldwide, the tax inside a payment is the buyer country's, not
    // always a VAT: the column says Tax.
    const header = userId
      ? 'ID,Date,Type,Direction,Amount,Tax,Refunded,Returned by bank,Currency,Status,Description\n'
      : 'ID,Date,Type,Amount,Tax,Refunded,Returned by bank,Currency,Status,Sender,Description\n';
    const rows = transactions
      .map((tx) => {
        const parties = tx as typeof tx & {
          sender?: { email: string } | null;
        };
        const common = [tx.id, tx.createdAt.toISOString(), tx.type];
        // The amount is what was paid; the tax is the part of it that is tax,
        // refunded what the buyer got back of it, and returned by the bank what
        // it gave them back in a dispute.
        const money = [
          centsToEuros(tx.amount),
          centsToEuros(tx.vatCents),
          centsToEuros(tx.refundedCents),
          centsToEuros(tx.takenBackCents),
          tx.currency,
          tx.status,
        ];
        const cells = userId
          ? [
              ...common,
              // Every row of a person's own record is one they paid, or the
              // refund of one (a negative amount).
              tx.amount < 0 ? 'REFUND' : 'SENT',
              ...money,
              csvText(tx.description),
            ]
          : [
              ...common,
              ...money,
              csvText(parties.sender?.email || 'SYSTEM'),
              csvText(tx.description),
            ];
        return cells.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(',');
      })
      .join('\n');

    return header + rows;
  }
}
