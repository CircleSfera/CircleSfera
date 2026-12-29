import { ErrorCode, type PaymentAlertEvent } from '@circlesfera/shared';
import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Cron, CronExpression } from '@nestjs/schedule';
import { type PlatformSubscription, SubscriptionStatus } from '@prisma/client';
import * as Sentry from '@sentry/nestjs';
import type Stripe from 'stripe';
import {
  ENTITLED_STATUSES,
  isEntitled,
} from '../common/constants/plan-features.constants.js';
import {
  PLAN_START_CONSENT_VERSION,
  planStartConsentMetadata,
  withdrawalDeadline,
} from '../common/consumer/withdrawal-consent.js';
import { AppException } from '../common/errors/app.exception.js';
import { assertNothingTakenBack } from '../common/payments/payment-disputes.js';
import {
  assertIdentityForBadge,
  assertPayerOfAge,
} from '../common/policies/payer-age.policy.js';
import { assertRealMoneyAllowed } from '../common/policies/test-account.policy.js';
import { EmailService } from '../email/email.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  classifyStripeError,
  type PaidSubscriptionInvoice,
  StripeService,
  type SubscriptionPaymentRefund,
} from '../stripe/stripe.service.js';
import {
  type SubscriptionWithItems,
  subscriptionInterval,
  subscriptionPeriod,
} from '../stripe/subscription-period.js';
import { UsersService } from '../users/users.service.js';
import {
  isOneTimeCheckoutType,
  PaymentEventsService,
  type StripeDisputePayload,
  type StripeRefundedCharge,
} from './payment-events.service.js';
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

// An amount kept in cents, written in euros with two decimals.
function centsToEuros(cents: number): string {
  return (cents / 100).toFixed(2);
}

// The part of `paidCents` for the time left of a period, in whole cents
// rounded down: paid x time left / length of the period. Nothing when the
// period has passed or has no length.
export function unusedPartCents(
  paidCents: number,
  periodStartMs: number,
  periodEndMs: number,
  nowMs: number,
): number {
  const length = periodEndMs - periodStartMs;
  if (paidCents <= 0 || length <= 0) return 0;
  const remaining = Math.min(length, Math.max(0, periodEndMs - nowMs));
  // In integers: cents times milliseconds can pass what a double holds
  // exactly.
  return Number(
    (BigInt(Math.trunc(paidCents)) * BigInt(Math.trunc(remaining))) /
      BigInt(Math.trunc(length)),
  );
}

// Text for a cell of a spreadsheet. A cell that starts like a formula is
// written as text, so a spreadsheet shows it instead of running it.
function csvText(value: string | null | undefined): string {
  const text = value ?? '';
  return /^[=+\-@\t\r\n]/.test(text) ? `'${text}` : text;
}

// The provider's states of a subscription that has ended for good.
const ENDED_AT_PROVIDER = ['canceled', 'incomplete_expired'];

// The key of the refund of a withdrawal. A withdrawal and the end of an
// add-on in a plan never share a key: asked with another amount under the
// same key, the provider refuses the second for a day. They never refund at
// once either (the withdrawal's claim, withdrawalClaimedAt), and each counts
// what the other refunded on the payment (refundSubscriptionPayment).
function withdrawalRefundKey(stripeSubscriptionId: string): string {
  return `plan-withdrawal-${stripeSubscriptionId}`;
}

// The key of the refund of an add-on ended in a plan, one for each payment
// refunded: the period that held its end and any renewal charged after it.
function addOnInPlanRefundKey(
  stripeSubscriptionId: string,
  invoiceId: string | null,
): string {
  return `add-on-in-plan-${stripeSubscriptionId}-${invoiceId ?? 'none'}`;
}

// How long a withdrawal's claim holds: one older was left by a request that
// stopped half-way, and no longer holds back the end of the add-on in a
// plan (whose refund counts any refund that request made).
const WITHDRAWAL_CLAIM_MS = 10 * 60 * 1000;

// How many times finishing a withdrawal that stopped half-way is tried, once
// an hour, before what is left is the team's to pay back. Three days: longer
// than the provider keeps the answer of a key, so a stored failure is asked
// again.
const WITHDRAWAL_TRIES = 72;

// One that started longer ago than this is not refunded on its own: the team
// may have paid it back in a way the provider does not know of.
const WITHDRAWAL_TOO_OLD_MS = 7 * 24 * 60 * 60 * 1000;

// A withdrawal that started settling at the provider and was never marked, nor
// left to the team (finished with no withdrawal written down).
const UNFINISHED_WITHDRAWAL = {
  withdrawnAt: null,
  withdrawalFinishedAt: null,
  endedInPlanAt: null,
  withdrawalClaimedAt: { not: null },
};

// What a withdrawal settled at the provider gave back: the refunds, what they
// come to, and the payments that could not be refunded.
type SettledWithdrawal = {
  refunds: string[];
  refundedCents: number;
  currency: string | null;
  refused: string[];
};

const DAY_MS = 24 * 60 * 60 * 1000;

// How many times refunding an add-on ended in a plan is tried (the notice,
// then the hourly job) before a refund that keeps failing is left to staff.
const ADD_ON_IN_PLAN_TRIES = 24;

// How many times ending an add-on ended in a plan at the provider fails
// before staff are told, once; counted apart from the refund's tries, so a
// long outage of the provider never spends them. It is tried again every
// hour after that too: until it ends there, the provider may charge it.
const ADD_ON_END_TRIES = 24;

// A refusal of a refund that will not change by trying again: the card or
// its bank refuses it, or the payment cannot be refunded (disputed, for
// instance).
function refundRefusedForGood(err: unknown): boolean {
  const type = (err as { type?: string })?.type;
  return type === 'StripeCardError' || type === 'StripeInvalidRequestError';
}

// A subscription as the provider describes it, in a notice or read again.
type StripeSubscriptionState = {
  id: string;
  status: string;
  cancel_at_period_end: boolean;
  metadata?: Record<string, string> | null;
  // When it started (the purchase), in seconds.
  start_date?: number;
  // When it ended for good, in seconds.
  ended_at?: number | null;
} & SubscriptionWithItems;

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

// How long a request to move a plan (to its yearly price, or to another plan)
// holds the move.
const MOVE_CLAIM_MS = 2 * 60 * 1000;

// A row no request to change its plan holds: never claimed, or too long ago.
function noMoveHolds(now: Date) {
  return {
    OR: [
      { moveClaimedAt: null },
      { moveClaimedAt: { lt: new Date(now.getTime() - MOVE_CLAIM_MS) } },
    ],
  };
}

// The same of a request to withdraw from it.
function noWithdrawalHolds(now: Date) {
  return {
    OR: [
      { withdrawalClaimedAt: null },
      {
        withdrawalClaimedAt: {
          lt: new Date(now.getTime() - WITHDRAWAL_CLAIM_MS),
        },
      },
    ],
  };
}

// When a subscription started at the provider, to keep on its row.
function providerStart(
  subscription: { start_date?: number } | null | undefined,
): { providerStartedAt?: Date } {
  return typeof subscription?.start_date === 'number'
    ? { providerStartedAt: new Date(subscription.start_date * 1000) }
    : {};
}

// How often a subscription is charged and what each period costs, to keep
// on its row; what the provider does not name, the row keeps.
function providerInterval(
  subscription: SubscriptionWithItems & {
    metadata?: Record<string, string> | null;
  },
): {
  billingInterval?: 'month' | 'year';
  periodPriceCents?: number;
  nextPlanId: string | null;
  nextPriceCents: number | null;
} {
  // The provider already holds the lower price of a plan that comes at the
  // next renewal: until then the period costs what was paid for it.
  const coming = comingPlan(subscription);
  const interval = subscriptionInterval(subscription);
  const amount = subscription.items?.data?.[0]?.price?.unit_amount;
  return {
    ...(interval && { billingInterval: interval }),
    ...(typeof amount === 'number' && !coming && { periodPriceCents: amount }),
    nextPlanId: coming?.planId ?? null,
    nextPriceCents: (coming && amount) ?? null,
  };
}

// The mark a move to the yearly price leaves on the subscription at the
// provider: only a subscription with it moved from monthly, and only then
// does its year start a new 14 days to withdraw.
export const YEARLY_MOVE_METADATA_KEY = 'moved_to_yearly';

// Whether a plan checkout is for the add-on, so a newer payment page of the
// same Profile replaces only the older one of the same kind.
const CHECKOUT_ADD_ON_METADATA_KEY = 'addOn';

// The mark a second plan of a Profile gets at the provider before it ends,
// so a retried notice still refunds it.
const DUPLICATE_PLAN_METADATA_KEY = 'duplicate_plan';

// The provider's states of a subscription that charges, or may charge again.
const STANDING_STATUSES = [
  'active',
  'trialing',
  'past_due',
  'unpaid',
  'paused',
];

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private readonly checkoutInFlight = new Map<
    string,
    Promise<Stripe.Checkout.Session>
  >();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StripeService) private readonly stripeService: StripeService,
    @Inject(EmailService) private readonly emailService: EmailService,
    @Inject(UsersService) private readonly usersService: UsersService,
    @Inject(PaymentEventsService)
    private readonly paymentEvents: PaymentEventsService,
    private readonly eventEmitter: EventEmitter2,
    @Optional()
    @Inject(ConfigService)
    private readonly configService?: ConfigService,
  ) {}

  private get frontendUrl(): string {
    return (
      this.configService?.get<string>('FRONTEND_URL') || 'http://localhost:5173'
    );
  }

  // Map Stripe status to our SubscriptionStatus enum.
  private mapStripeStatus(stripeStatus: string): SubscriptionStatus {
    const status = stripeStatus.toLowerCase();
    switch (status) {
      case 'active':
        return SubscriptionStatus.ACTIVE;
      case 'trialing':
        return SubscriptionStatus.TRIALING;
      // A renewal that failed, which the provider is still trying: the plan
      // keeps what it gives meanwhile (ENTITLED_STATUSES).
      case 'past_due':
        return SubscriptionStatus.PAST_DUE;
      // The provider has stopped trying: the invoice stays open, and nothing
      // is given until it is paid.
      case 'unpaid':
        return SubscriptionStatus.UNPAID;
      case 'incomplete':
        return SubscriptionStatus.INCOMPLETE;
      case 'incomplete_expired':
        return SubscriptionStatus.EXPIRED;
      case 'canceled':
        return SubscriptionStatus.CANCELLED;
      default:
        // A state not known here (paused, or a new one) gives nothing.
        return SubscriptionStatus.UNPAID;
    }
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
        await this.stripeService.assertPaymentsEnabled();
        const customerId = await this.ensureStripeCustomer(user);

        const session = await this.stripeService.createCheckoutSession(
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
        await this.stripeService.listOpenCheckoutSessions(customerId);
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
          await this.stripeService.expireCheckoutSession(other.id);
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
    const customer = await this.stripeService.createCustomer(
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
  private subscriptionInUse(userId: string, profileId: string, addOn: boolean) {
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
      Awaited<ReturnType<PaymentsService['subscriptionInUse']>>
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
      yearlyPriceCents: this.canSwitchToYearly(subscription)
        ? subscription.plan.yearlyPriceCents
        : null,
      currency: subscription.plan.currency,
      // Until when the payer can withdraw from it (14 days from the purchase
      // at the provider, decided as the server decides), while it runs; null
      // once that has passed or while the purchase cannot be known.
      withdrawableUntil: await this.withdrawableUntil(subscription),
      // Whether the payer can change it for another plan on sale now.
      changeable: this.canChangePlan(subscription),
      // The lower-priced plan it moves to when the period paid ends.
      nextPlan: await this.nextPlanOf(subscription),
    };
  }

  private async nextPlanOf(subscription: {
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
      return this.withdrawalOpen(subscription.contractStartedAt, now)
        ? withdrawalDeadline(subscription.contractStartedAt)
        : null;
    }
    // The row is written after the purchase: once 14 days have passed since
    // it was written, they have passed since the purchase too, and the
    // provider is not asked.
    if (!this.withdrawalOpen(subscription.createdAt, now)) return null;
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
    return this.withdrawalOpen(startedAt, now)
      ? withdrawalDeadline(startedAt)
      : null;
  }

  // Reads when a subscription started at the provider (the purchase) and
  // keeps it on its row, for a row written before it was kept.
  private async keepProviderStart(subscription: {
    id: string;
    stripeSubscriptionId: string;
  }): Promise<Date> {
    const provider = await this.stripeService.getSubscription(
      subscription.stripeSubscriptionId,
    );
    const startedAt = new Date(provider.start_date * 1000);
    await this.prisma.platformSubscription.updateMany({
      where: { id: subscription.id, providerStartedAt: null },
      data: { providerStartedAt: startedAt },
    });
    return startedAt;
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
      await this.stripeService
        .cancelSubscription(subscription.stripeSubscriptionId, true)
        .catch((err: unknown) =>
          this.refusedByProvider(subscription.stripeSubscriptionId, err),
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

    return this.getBillingStatus(userId, profileId);
  }

  // Withdraws from the contract of the plan of the Profile in use (or its
  // add-on) within 14 days of buying it (TRLGDCU Art. 108): the
  // plan ends now, its benefits stop now, and the part of what was paid for
  // the period not used is refunded to the card. Only the person who pays
  // it can. After the 14 days it is refused; cancelling at the end of the
  // period still works.
  //
  // Public contract: the endpoints POST plan/withdraw and plan/studio-pro/withdraw, the
  // `withdrawableUntil` field of the billing status and the error code
  // WITHDRAWAL_PERIOD_ENDED.
  //
  // Steps, all in the one request that asks for it:
  // 1. Checked, with nothing changed: the 14 days, counted from the purchase
  //    at the provider, and the refund owed for the unused part, worked out
  //    once from the paid invoice.
  // 2. Settled at the provider first (settleWithdrawal): the plan ended, its
  //    open invoices voided, the unused part refunded to the card. Each step
  //    can be repeated (an ended plan counts as ended, and the refund is
  //    looked for by its metadata before one is made), so when one fails
  //    nothing is marked here, the person is told to try again, and trying
  //    again finishes it without refunding twice. One the provider has ended
  //    is also finished by the hourly job (finishWithdrawals).
  // 3. Marked, in one conditional write: withdrawn, CANCELLED, what was
  //    refunded and what the team owes, so the benefits stop. A second
  //    request at the same time finds the row marked and tells no one.
  // 4. The team told what it owes; the payer emailed.
  // The request acts on the running plan; with none running, on a withdrawal
  // of it that stopped half-way.
  async withdrawPlan(userId: string, profileId: string, addOn = false) {
    const subscription = await this.prisma.platformSubscription.findFirst({
      where: {
        userId,
        profileId: profileId || '__no_profile__',
        addOn,
        withdrawnAt: null,
        status: {
          in: [
            SubscriptionStatus.ACTIVE,
            SubscriptionStatus.TRIALING,
            SubscriptionStatus.PAST_DUE,
          ],
        },
      },
      orderBy: { updatedAt: 'desc' },
    });
    if (!subscription) {
      const unfinished = await this.prisma.platformSubscription.findFirst({
        where: {
          userId,
          profileId: profileId || '__no_profile__',
          addOn,
          ...UNFINISHED_WITHDRAWAL,
        },
        orderBy: { withdrawalClaimedAt: 'desc' },
      });
      const outcome = unfinished && (await this.finishWithdrawal(unfinished));
      if (!outcome || outcome === 'let go') {
        throw AppException.NotFound(
          ErrorCode.SUBSCRIPTION_NOT_FOUND,
          'This profile has no plan to withdraw from',
        );
      }
      if (outcome === 'failed') this.withdrawalNotCompleted();
      return this.getBillingStatus(userId, profileId);
    }

    // An earlier request may have ended it at the provider, with its notice
    // still to come: what it left is finished as it stood then, not as now.
    if (subscription.withdrawalClaimedAt) {
      const outcome = await this.finishWithdrawal(subscription);
      if (outcome === 'failed') this.withdrawalNotCompleted();
      if (outcome === 'finished') {
        return this.getBillingStatus(userId, profileId);
      }
    }

    // Claimed before anything is worked out, in one conditional write: an
    // add-on ended meanwhile in a plan that includes it is that end's to
    // refund, and this request does nothing more. Once claimed, its end in
    // a plan leaves the refund to this request while the claim holds, and the
    // plan is not changed for another: what is owed stays what is refunded.
    // One changed since it was read is not claimed either.
    const claimedAt = new Date();
    const running = {
      id: subscription.id,
      withdrawnAt: null,
      endedInPlanAt: null,
    };
    const { count: claimed } =
      await this.prisma.platformSubscription.updateMany({
        where: {
          ...running,
          planId: subscription.planId,
          billingInterval: subscription.billingInterval,
          ...noMoveHolds(claimedAt),
        },
        // A new withdrawal: what an earlier one left behind does not count.
        data: {
          withdrawalClaimedAt: claimedAt,
          withdrawalFinishedAt: null,
          withdrawalTries: null,
        },
      });
    if (claimed === 0) {
      const changing = await this.prisma.platformSubscription.count({
        where: running,
      });
      if (changing > 0) this.refuseChangeInProgress();
      return this.getBillingStatus(userId, profileId);
    }
    const owed = await this.withdrawalRefundOwed(subscription).catch(
      async (err: unknown) => {
        // Refused: nothing is withdrawn now, and the row keeps the claim it
        // had: an earlier request may have stopped half-way, and what it left
        // is still to be finished.
        await this.prisma.platformSubscription.updateMany({
          where: { id: subscription.id, withdrawalClaimedAt: claimedAt },
          data: { withdrawalClaimedAt: subscription.withdrawalClaimedAt },
        });
        throw err;
      },
    );
    const settled = await this.settleWithdrawal(subscription, owed, {
      endedAt: owed.endedAt,
    }).catch(async (err: unknown) => {
      // Another request at the same time may have let the claim go: without
      // one, what this left half-way would never be finished.
      await this.prisma.platformSubscription.updateMany({
        where: { ...running, withdrawalClaimedAt: null },
        data: { withdrawalClaimedAt: claimedAt },
      });
      throw err;
    });
    await this.recordWithdrawal(subscription, owed, settled);
    return this.getBillingStatus(userId, profileId);
  }

  // The withdrawals that stopped half-way, once the provider has ended the
  // plan: the person finds no plan to withdraw from any more, so what is left
  // to refund is refunded here, and they are told. The ones looked at longest
  // ago first, so one that keeps failing never holds up the others.
  @Cron(CronExpression.EVERY_HOUR)
  async finishWithdrawals(limit = 25): Promise<number> {
    const unfinished = await this.prisma.platformSubscription.findMany({
      where: {
        ...UNFINISHED_WITHDRAWAL,
        withdrawalClaimedAt: {
          lt: new Date(Date.now() - WITHDRAWAL_CLAIM_MS),
        },
      },
      orderBy: { updatedAt: 'asc' },
      take: limit,
    });
    let finished = 0;
    for (const subscription of unfinished) {
      if ((await this.finishWithdrawal(subscription, true)) === 'finished') {
        finished++;
      }
    }
    return finished;
  }

  // Finishes a withdrawal as it stood when the provider ended the plan. A plan
  // still running there, or ended later by something else, was never withdrawn
  // from (the person was told so), and a claim made after the 14 days was
  // refused: these are let go, once no request can still be at work on them.
  // Never throws: a failure is tried again on the next run of the job, which
  // leaves it to the team, told once, when its tries end or it is too old.
  private async finishWithdrawal(
    subscription: PlatformSubscription,
    byJob = false,
  ): Promise<'finished' | 'let go' | 'failed'> {
    // Only claimed rows come here (UNFINISHED_WITHDRAWAL).
    const claimedAt = subscription.withdrawalClaimedAt as Date;
    const tries = (subscription.withdrawalTries ?? 0) + 1;
    const tooOld = Date.now() - claimedAt.getTime() > WITHDRAWAL_TOO_OLD_MS;
    let leftToTeam = byJob && tries >= WITHDRAWAL_TRIES;
    // What the team needs to finish it by hand.
    let ended = false;
    let owes: object | 'unknown' = 'unknown';
    try {
      const current = await this.stripeService.getSubscription(
        subscription.stripeSubscriptionId,
      );
      const startedAt =
        subscription.providerStartedAt ?? subscription.createdAt;
      const endedAt = current.ended_at
        ? current.ended_at * 1000
        : claimedAt.getTime();
      if (
        !ENDED_AT_PROVIDER.includes(current.status) ||
        endedAt > claimedAt.getTime() + WITHDRAWAL_CLAIM_MS ||
        !this.withdrawalOpen(
          subscription.contractStartedAt ?? startedAt,
          claimedAt.getTime(),
        )
      ) {
        await this.prisma.platformSubscription.updateMany({
          where: {
            id: subscription.id,
            withdrawalClaimedAt: {
              equals: claimedAt,
              lt: new Date(Date.now() - WITHDRAWAL_CLAIM_MS),
            },
          },
          data: { withdrawalClaimedAt: null },
        });
        return 'let go';
      }
      ended = true;
      if (tooOld) leftToTeam = true;
      const owed = {
        ...(await this.unusedPartOwed(subscription, endedAt)),
        startedAt,
      };
      // The total includes what was paid from the balance, with no payment.
      owes = {
        totalCents: owed.refundCents + owed.owedByStaffCents,
        payments: [
          {
            paymentIntentId: owed.paymentIntentId,
            refundCents: owed.refundCents,
          },
          ...owed.earlier,
        ],
      };
      if (tooOld) {
        throw new Error('Started too long ago to be refunded on its own');
      }
      const settled = await this.settleWithdrawal(subscription, owed, {
        endedAt,
      });
      await this.recordWithdrawal(subscription, owed, settled);
      return 'finished';
    } catch (err) {
      this.logger.warn(
        `The withdrawal of subscription ${subscription.id} is still not finished (${classifyStripeError(err)})`,
      );
      // The tries are the job's: asking again uses none of them up.
      if (!byJob) return 'failed';
      if (leftToTeam) {
        Sentry.captureMessage(
          `The withdrawal of subscription ${subscription.id} is left to staff: check whether it was already paid back before refunding it`,
          {
            level: 'error',
            tags: { area: 'plan-withdrawal' },
            fingerprint: ['plan-withdrawal-unfinished', subscription.id],
            extra: {
              platformSubscriptionId: subscription.id,
              stripeSubscriptionId: subscription.stripeSubscriptionId,
              askedAt: claimedAt.toISOString(),
              why: tooOld ? 'asked for too long ago' : 'every try failed',
              owes,
            },
          },
        );
      }
      await this.prisma.platformSubscription
        .updateMany({
          // Never on a withdrawal asked for again meanwhile.
          where: {
            id: subscription.id,
            withdrawnAt: null,
            withdrawalClaimedAt: claimedAt,
          },
          data: {
            withdrawalTries: tries,
            ...(leftToTeam && { withdrawalFinishedAt: new Date() }),
            // Ended at the provider, whether or not its notice ever came.
            ...(leftToTeam &&
              ended && { status: SubscriptionStatus.CANCELLED }),
          },
        })
        .catch(() => undefined);
      if (leftToTeam && ended && subscription.userId)
        await this.syncBenefitsOfWithdrawn(subscription.userId);
      return 'failed';
    }
  }

  // Writes down a withdrawal settled at the provider, once, and tells the
  // team what it owes and the payer what was refunded.
  private async recordWithdrawal(
    subscription: PlatformSubscription,
    owed: {
      refundCents: number;
      owedByStaffCents: number;
      paymentIntentId: string | null;
      startedAt: Date;
    },
    { refunds, refundedCents, currency, refused }: SettledWithdrawal,
  ): Promise<void> {
    // What the cards could not take is the team's to pay back.
    const owedByStaffCents = Math.max(
      0,
      owed.owedByStaffCents + owed.refundCents - refundedCents,
    );
    const now = new Date();
    const { count } = await this.prisma.platformSubscription.updateMany({
      // Never on an add-on whose end in a plan has recorded the refunds
      // (a request that outlived its claim): each refund is recorded once.
      where: {
        id: subscription.id,
        withdrawnAt: null,
        endedInPlanSettledAt: null,
      },
      data: {
        withdrawnAt: now,
        withdrawalRefundCents: refundedCents,
        withdrawalRefundId: refunds.length ? refunds.join(',') : null,
        withdrawalOwedByStaffCents: owedByStaffCents,
        withdrawalFinishedAt: now,
        providerStartedAt: owed.startedAt,
        status: SubscriptionStatus.CANCELLED,
      },
    });
    // Marked by another request at the same time: that one tells everyone.
    if (count === 0) return;

    if (subscription.userId)
      await this.syncBenefitsOfWithdrawn(subscription.userId);
    if (owedByStaffCents > 0) {
      const message = `Plan withdrawal of subscription ${subscription.id}: ${owedByStaffCents} cents are owed by staff`;
      this.logger.warn(message);
      Sentry.captureMessage(message, {
        level: 'warning',
        tags: { area: 'plan-withdrawal' },
        fingerprint: ['plan-withdrawal-owed', subscription.id],
        extra: {
          platformSubscriptionId: subscription.id,
          stripeSubscriptionId: subscription.stripeSubscriptionId,
          paymentIntentId: owed.paymentIntentId,
          refundIds: refunds,
          refusedPaymentIntentIds: refused,
          owedByStaffCents,
        },
      });
    }
    await this.emailWithdrawal(
      subscription,
      refundedCents,
      currency,
      owedByStaffCents,
    );
  }

  private withdrawalNotCompleted(): never {
    throw new AppException(
      ErrorCode.PAYMENT_PROVIDER_UNAVAILABLE,
      HttpStatus.SERVICE_UNAVAILABLE,
      'The withdrawal could not be completed right now. Try again in a moment.',
    );
  }

  // Ends the plan at the provider, voids its open invoices and refunds the
  // unused part to the card: from the last payment and, when a change of plan
  // took off what an earlier one had paid, from that one too. When a step
  // fails nothing is marked: it is reported, and the person is told to try
  // again, which finishes it. A payment that can no longer be refunded is left
  // to staff; one the provider does not answer about is never taken for not
  // refunded.
  private async settleWithdrawal(
    subscription: { id: string; stripeSubscriptionId: string },
    owed: {
      refundCents: number;
      paymentIntentId: string | null;
      earlier: { paymentIntentId: string; refundCents: number }[];
    },
    // Set when it is finished later: when the plan ended, so a refund the team
    // made by hand since then, or just before ending it, counts.
    finishing: { endedAt?: number } = {},
  ): Promise<SettledWithdrawal> {
    const stripeSubscriptionId = subscription.stripeSubscriptionId;
    try {
      await this.endAtProvider(stripeSubscriptionId);
      await this.stripeService.voidOpenInvoices(stripeSubscriptionId);
      const key = withdrawalRefundKey(stripeSubscriptionId);
      const parts = owed.earlier.map((part) => ({
        ...part,
        idempotencyKey: `${key}-${part.paymentIntentId}`,
      }));
      if (owed.refundCents > 0 && owed.paymentIntentId) {
        parts.unshift({
          paymentIntentId: owed.paymentIntentId,
          refundCents: owed.refundCents,
          idempotencyKey: key,
        });
      }
      const made: SubscriptionPaymentRefund[] = [];
      const refused: string[] = [];
      for (const part of parts) {
        try {
          made.push(
            await this.stripeService.refundSubscriptionPayment({
              paymentIntentId: part.paymentIntentId,
              amountInCents: part.refundCents,
              idempotencyKey: part.idempotencyKey,
              metadata: {
                reason: 'withdrawal',
                platformSubscriptionId: subscription.id,
              },
              ...(finishing.endedAt && {
                countSince: new Date(finishing.endedAt - WITHDRAWAL_CLAIM_MS),
              }),
            }),
          );
        } catch (err) {
          if (!refundRefusedForGood(err)) throw err;
          refused.push(part.paymentIntentId);
          this.logger.warn(
            `A payment of subscription ${subscription.id} could not be refunded (${classifyStripeError(err)}); it is left to staff`,
          );
        }
      }
      const given = made.flatMap(({ refund }) => (refund ? [refund] : []));
      return {
        refunds: given.map((refund) => refund.id),
        refundedCents: made.reduce((sum, one) => sum + one.refundedCents, 0),
        currency: given[0]?.currency ?? null,
        refused,
      };
    } catch (err) {
      this.logger.error(
        `Withdrawal of subscription ${subscription.id} could not be settled at the provider (${classifyStripeError(err)}); the person can try again`,
      );
      Sentry.captureException(err, {
        tags: { area: 'plan-withdrawal' },
        fingerprint: ['plan-withdrawal-unsettled', subscription.id],
        extra: {
          platformSubscriptionId: subscription.id,
          stripeSubscriptionId,
          paymentIntentId: owed.paymentIntentId,
          refundCents: owed.refundCents,
        },
      });
      this.withdrawalNotCompleted();
    }
  }

  // Tells the payer the plan was withdrawn and what was refunded. Best
  // effort: the withdrawal already stands.
  private async emailWithdrawal(
    subscription: {
      id: string;
      userId: string | null;
      profileId: string | null;
    },
    refundedCents: number,
    refundCurrency: string | null,
    owedByStaffCents: number,
  ): Promise<void> {
    try {
      const [payer, withdrawn, profile] = await Promise.all([
        subscription.userId
          ? this.prisma.user.findUnique({
              where: { id: subscription.userId },
              select: { email: true },
            })
          : null,
        // The plan as the row says it now: a change just paid may have
        // reached it with this withdrawal.
        this.prisma.platformSubscription.findUnique({
          where: { id: subscription.id },
          select: { plan: { select: { name: true, currency: true } } },
        }),
        subscription.profileId
          ? this.prisma.profile.findUnique({
              where: { id: subscription.profileId },
              select: { username: true },
            })
          : null,
      ]);
      const plan = withdrawn?.plan;
      if (payer?.email && plan) {
        await this.emailService.sendPlanWithdrawnEmail(
          payer.email,
          plan.name,
          profile?.username ?? '',
          refundedCents,
          refundCurrency ?? plan.currency,
          owedByStaffCents,
        );
      }
    } catch (err) {
      this.logger.error('Failed to send the plan withdrawn email', err);
    }
  }

  // Ends a subscription at the provider now. One the provider already holds
  // as ended counts as done; any other refusal is thrown.
  private async endAtProvider(
    stripeSubscriptionId: string,
  ): Promise<StripeSubscriptionState> {
    try {
      return (await this.stripeService.endSubscriptionNow(
        stripeSubscriptionId,
      )) as unknown as StripeSubscriptionState;
    } catch (err) {
      if ((err as { type?: string })?.type !== 'StripeInvalidRequestError') {
        throw err;
      }
      const current = (await this.stripeService.getSubscription(
        stripeSubscriptionId,
      )) as unknown as StripeSubscriptionState;
      if (!ENDED_AT_PROVIDER.includes(current?.status)) throw err;
      return current;
    }
  }

  // Whether a plan bought at `startedAt` can still be withdrawn from at
  // `now`: the last moment of the 14 days included. Used for what the
  // person is shown and for what the server allows.
  private withdrawalOpen(startedAt: Date, now: number): boolean {
    return now <= withdrawalDeadline(startedAt).getTime();
  }

  // What a withdrawal from now owes: the refund for the unused part, in
  // cents, the invoice and payment it is refunded from, and when the plan
  // was bought at the provider. Refuses after the 14 days, and a plan paid
  // from the customer's balance or a credit (staff refund those). Nothing is
  // changed here.
  private async withdrawalRefundOwed(subscription: {
    id: string;
    stripeSubscriptionId: string;
    currentPeriodStart: Date;
    currentPeriodEnd: Date;
    providerStartedAt: Date | null;
    contractStartedAt: Date | null;
    billingInterval: string;
    planId: string;
  }): Promise<{
    refundCents: number;
    owedByStaffCents: number;
    invoiceId: string | null;
    paymentIntentId: string | null;
    earlier: { paymentIntentId: string; refundCents: number }[];
    startedAt: Date;
    endedAt?: number;
  }> {
    const stripeSubscriptionId = subscription.stripeSubscriptionId;
    // From the purchase at the provider: the row is written when its notice
    // is processed, which can be hours later. Read from the provider for a
    // row written before the start was kept.
    const startedAt =
      subscription.providerStartedAt ??
      (await this.keepProviderStart(subscription).catch((err: unknown) =>
        this.refusedByProvider(stripeSubscriptionId, err),
      ));
    // The 14 days count from the purchase, or from the move to the yearly
    // price or to a higher-priced plan, a new contract.
    let windowFrom = subscription.contractStartedAt ?? startedAt;
    const now = Date.now();
    // A move just paid whose notice is not processed yet: the row is still
    // what it was. The provider is read and the row brought in line, so what
    // was just paid can be withdrawn from, by its own name. When the provider
    // cannot answer, the row as it is decides.
    const current = await this.currentSubscription({
      id: stripeSubscriptionId,
    } as StripeSubscriptionState).catch(() => null);
    const movedToYearly =
      subscription.billingInterval === 'month' &&
      !!current &&
      subscriptionInterval(current) === 'year';
    const movedToPlan = current?.metadata?.[MOVED_TO_PLAN_KEY];
    if (
      current &&
      (movedToYearly || (movedToPlan && movedToPlan !== subscription.planId))
    ) {
      await this.applyStripeSubscription(current);
      const moved = await this.prisma.platformSubscription.findFirst({
        where: { id: subscription.id },
        select: { contractStartedAt: true },
      });
      windowFrom = moved?.contractStartedAt ?? windowFrom;
    }
    if (!this.withdrawalOpen(windowFrom, now)) {
      const deadline = withdrawalDeadline(windowFrom);
      throw AppException.BadRequest(
        ErrorCode.WITHDRAWAL_PERIOD_ENDED,
        `The 14 days to withdraw from this plan ended on ${deadline.toISOString().slice(0, 10)}. It can still be cancelled at the end of its period.`,
        { deadline: deadline.toISOString() },
      );
    }

    // Already ended at the provider, with its notice still to come: what was
    // unused then, and what the team refunded since counts.
    const endedAt =
      current?.ended_at && ENDED_AT_PROVIDER.includes(current.status)
        ? current.ended_at * 1000
        : undefined;
    return {
      ...(await this.unusedPartOwed(subscription, endedAt ?? now)),
      startedAt,
      endedAt,
    };
  }

  // What the unused part of the period last paid for a subscription comes
  // to at `now`: refunded to the card of that payment as far as it goes, then
  // to the earlier payments a change of plan took off what they had paid for,
  // and the rest (paid from the customer's balance or a credit) owed by staff,
  // in cents, with the invoice and payment it is refunded from. Nothing when
  // nothing was paid. Nothing is changed here.
  private async unusedPartOwed(
    subscription: {
      stripeSubscriptionId: string;
      currentPeriodStart: Date;
      currentPeriodEnd: Date;
    },
    now: number,
  ): Promise<{
    refundCents: number;
    owedByStaffCents: number;
    invoiceId: string | null;
    paymentIntentId: string | null;
    earlier: { paymentIntentId: string; refundCents: number }[];
  }> {
    const invoice = await this.stripeService.latestPaidInvoice(
      subscription.stripeSubscriptionId,
    );
    const owed = this.unusedPartOfInvoice(invoice, subscription, now);
    return {
      ...owed,
      earlier:
        owed.creditLeftCents > 0
          ? await this.earlierPayments(
              subscription.stripeSubscriptionId,
              owed.invoiceId,
              owed.creditLeftCents,
            )
          : [],
    };
  }

  // The payments a credit taken off an invoice came from, newest first, and
  // how much of `cents` each can give back: that of the invoice before it
  // and, when that one had a credit taken off too, the ones before.
  private async earlierPayments(
    stripeSubscriptionId: string,
    invoiceId: string | null,
    cents: number,
  ): Promise<{ paymentIntentId: string; refundCents: number }[]> {
    const paid = await this.stripeService.paidInvoices(stripeSubscriptionId);
    const parts: { paymentIntentId: string; refundCents: number }[] = [];
    let left = cents;
    for (const invoice of paid.slice(
      paid.findIndex(({ id }) => id === invoiceId) + 1,
    )) {
      const refundCents = Math.min(left, invoice.paidCents);
      if (invoice.paymentIntentId && refundCents > 0) {
        parts.push({ paymentIntentId: invoice.paymentIntentId, refundCents });
        left -= refundCents;
      }
      if (left <= 0 || !invoice.creditCents) break;
    }
    return parts;
  }

  // What the unused part at `now` of the period one paid invoice paid for
  // comes to, as unusedPartOwed describes it.
  private unusedPartOfInvoice(
    invoice: PaidSubscriptionInvoice | null,
    subscription: { currentPeriodStart: Date; currentPeriodEnd: Date },
    now: number,
  ): {
    refundCents: number;
    owedByStaffCents: number;
    // The part of what staff owe that a credit paid for, not this payment.
    creditLeftCents: number;
    invoiceId: string | null;
    paymentIntentId: string | null;
  } {
    // Nothing paid (a free invoice, or none yet): nothing to refund.
    if (!invoice || invoice.totalCents <= 0) {
      return {
        refundCents: 0,
        owedByStaffCents: 0,
        creditLeftCents: 0,
        invoiceId: invoice?.id ?? null,
        paymentIntentId: null,
      };
    }
    // What the card paid is refunded to it; what was paid from the
    // customer's balance or a credit is owed by staff: the plan ends like
    // any other either way.
    const cardCents = invoice.paymentIntentId ? invoice.paidCents : 0;
    const balanceCents = Math.max(0, invoice.totalCents - cardCents);
    // The period paid for, as the invoice says; the row's when the invoice
    // names none.
    let start = invoice.periodStart.getTime();
    let end = invoice.periodEnd.getTime();
    if (end <= start) {
      start = subscription.currentPeriodStart.getTime();
      end = subscription.currentPeriodEnd.getTime();
    }
    // Each part rounded down on its own: together never more than the
    // unused share of what the period cost.
    const cardUnused = unusedPartCents(cardCents, start, end, now);
    const balanceUnused = unusedPartCents(balanceCents, start, end, now);
    // An invoice of a move to the yearly price or to another plan had the
    // rest of the period before taken off: that credit paid for part of the
    // new one too, with money paid before. Its unused share is owed as well, refunded to the card of this
    // payment as far as it goes and the rest by staff, so the payer gets
    // back the unused part of the whole period (Terms section 6).
    const creditUnused = unusedPartCents(
      invoice.creditCents ?? 0,
      start,
      end,
      now,
    );
    const creditToCard = Math.min(creditUnused, cardCents - cardUnused);
    return {
      refundCents: cardUnused + creditToCard,
      owedByStaffCents: balanceUnused + creditUnused - creditToCard,
      creditLeftCents: creditUnused - creditToCard,
      invoiceId: invoice.id,
      paymentIntentId: cardCents > 0 ? invoice.paymentIntentId : null,
    };
  }

  // Syncs the benefits of the payer of a withdrawn plan. A failure is
  // logged and never holds back the rest: every attempt syncs them again.
  private async syncBenefitsOfWithdrawn(userId: string) {
    try {
      await this.usersService.syncUserTier(userId);
    } catch (err) {
      this.logger.error('Failed to stop the benefits of a withdrawn plan', err);
    }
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
      if (addOn && (await this.planIncludesStudioPro(profileId))) {
        throw AppException.Conflict(
          ErrorCode.ACTIVE_SUBSCRIPTION_EXISTS,
          'This profile already has Edits Studio Pro with its plan.',
        );
      }
      await this.stripeService
        .resumeSubscription(subscription.stripeSubscriptionId)
        .catch((err: unknown) =>
          this.refusedByProvider(subscription.stripeSubscriptionId, err),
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
              (await this.nextPlanOf(subscription))?.name,
            );
          }
        } catch (err) {
          this.logger.error('Failed to send the plan resumed email', err);
        }
      }
    }

    return this.getBillingStatus(userId, profileId);
  }

  // Whether a plan can move from monthly to yearly now: a running
  // monthly plan, not an add-on, not cancelled nor withdrawn, whose plan has
  // a yearly price on sale.
  private canSwitchToYearly(subscription: {
    status: SubscriptionStatus;
    addOn: boolean;
    billingInterval: string;
    cancelAtPeriodEnd: boolean;
    withdrawnAt: Date | null;
    nextPlanId: string | null;
    plan: {
      yearlyPriceCents: number | null;
      yearlyStripePriceId: string | null;
    };
  }): boolean {
    return (
      subscription.status === SubscriptionStatus.ACTIVE &&
      !subscription.addOn &&
      subscription.billingInterval === 'month' &&
      !subscription.cancelAtPeriodEnd &&
      !subscription.withdrawnAt &&
      // One that changes at its renewal has that taken back first.
      !subscription.nextPlanId &&
      !!subscription.plan.yearlyStripePriceId &&
      (subscription.plan.yearlyPriceCents ?? 0) > 0
    );
  }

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
    const subscription = await this.subscriptionInUse(userId, profileId, false);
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
    if (!this.canSwitchToYearly(subscription) || !yearlyPriceId) {
      throw AppException.BadRequest(
        ErrorCode.PRICE_NOT_FOUND,
        'This plan has no yearly price.',
      );
    }
    // A new charge: the same checks as a new plan.
    await assertRealMoneyAllowed(this.prisma, userId);
    await assertPayerOfAge(this.prisma, userId);
    await assertNothingTakenBack(this.prisma, userId);
    await this.stripeService.assertPaymentsEnabled();

    const waiting = await this.holdingMove(subscription, async (claimedAt) => {
      const stripeSubscriptionId = subscription.stripeSubscriptionId;
      const held = await this.subscriptionToChange(stripeSubscriptionId);
      // The provider already holds it yearly (a notice not processed yet):
      // the row is brought in line and nothing is charged again.
      if (subscriptionInterval(held.current) === 'year') {
        await this.applyStripeSubscription(held.current);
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
      const updated = (await this.stripeService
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
      await this.applyStripeSubscription(updated);
      return null;
    });
    return {
      ...(await this.getBillingStatus(userId, profileId)),
      pending: waiting !== null,
      paymentUrl: waiting?.paymentUrl ?? null,
    };
  }

  // Whether the plan of the Profile in use can be changed for another one now:
  // running, not an add-on, not cancelled nor withdrawn, and not already
  // changing at its next renewal.
  private canChangePlan(subscription: {
    status: SubscriptionStatus;
    addOn: boolean;
    cancelAtPeriodEnd: boolean;
    withdrawnAt: Date | null;
    nextPlanId: string | null;
  }): boolean {
    return (
      subscription.status === SubscriptionStatus.ACTIVE &&
      !subscription.addOn &&
      !subscription.cancelAtPeriodEnd &&
      !subscription.withdrawnAt &&
      !subscription.nextPlanId
    );
  }

  private assertNoPlanComing(subscription: { nextPlanId: string | null }) {
    if (!subscription.nextPlanId) return;
    throw AppException.Conflict(
      ErrorCode.PLAN_CHANGE_COMING,
      'This plan already changes at its next renewal. Keep it first.',
    );
  }

  // The change of the plan of the Profile in use for another one on sale,
  // checked with nothing changed: the plan held, the one asked for, its price
  // for the same interval (a plan paid by the month stays by the month, one
  // paid by the year stays by the year), and which way it goes. A plan that
  // costs more each period starts now; one that costs the same or less, at
  // the next renewal.
  private async planChange(userId: string, profileId: string, planId: string) {
    const subscription = await this.subscriptionInUse(userId, profileId, false);
    if (!subscription || subscription.status !== SubscriptionStatus.ACTIVE) {
      throw AppException.NotFound(
        ErrorCode.SUBSCRIPTION_NOT_FOUND,
        'This profile has no running plan to change',
      );
    }
    this.assertNoPlanComing(subscription);
    if (!this.canChangePlan(subscription)) {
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
      await this.stripeService.assertPaymentsEnabled();
    }
    return { subscription, plan, priceId, priceCents, direction };
  }

  // The subscription as the provider holds it, with the item its price is on.
  private async subscriptionToChange(stripeSubscriptionId: string) {
    const current = (await this.stripeService
      .getSubscriptionWithInvoice(stripeSubscriptionId)
      .catch((err: unknown) =>
        this.refusedByProvider(stripeSubscriptionId, err),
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
      amountDueCents: await this.stripeService.previewSubscriptionPrice({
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
        await this.applyStripeSubscription(held.current);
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
        const updated = await this.stripeService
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
        await this.applyStripeSubscription(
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
      const owedNow = await this.stripeService.previewSubscriptionPrice(moving);
      if (owedNow > (asked.amountDueCents ?? -1)) this.refuseOutdatedChange();
      const updated = (await this.stripeService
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
      await this.applyStripeSubscription(updated);
      return null;
    });
    return {
      ...(await this.getBillingStatus(userId, profileId)),
      pending: waiting !== null,
      paymentUrl: waiting?.paymentUrl ?? null,
    };
  }

  // Takes back a change to a lower-priced plan that waits for the renewal:
  // the plan held renews at the price it had, and nothing is charged now.
  async keepPlan(userId: string, profileId: string) {
    const subscription = await this.subscriptionInUse(userId, profileId, false);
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
        await this.applyStripeSubscription(held.current);
        return;
      }
      this.assertNotRenewing(held.periodEnd * 1000);
      const updated = await this.stripeService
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
      await this.applyStripeSubscription(
        updated as unknown as StripeSubscriptionState,
      );
    });
    return this.getBillingStatus(userId, profileId);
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
      await this.applyStripeSubscription(current);
      throw AppException.Conflict(
        ErrorCode.ACTIVE_SUBSCRIPTION_EXISTS,
        'Resume this plan before changing it.',
      );
    }
    const coming = comingPlan(current);
    if (coming) {
      await this.applyStripeSubscription(current);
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
    await this.applyStripeSubscription(current);
    this.refuseOutdatedChange();
  }

  // Another move that still waits for its charge gives way to the one asked
  // for now: its invoice is voided, so it can no longer be paid. When it was
  // paid meanwhile, that move stands and this one is refused; so is it while a
  // payment of that invoice may still go through.
  private async dropWaitingMove(current: SwitchedSubscription): Promise<void> {
    if (!current.pending_update) return;
    await this.stripeService.voidOpenInvoices(current.id);
    const { current: now } = await this.subscriptionToChange(current.id);
    const priceOf = (subscription: SubscriptionWithItems) =>
      subscription.items?.data?.[0]?.price?.id;
    if (priceOf(now) !== priceOf(current)) {
      await this.applyStripeSubscription(now);
      this.refuseOutdatedChange();
    }
    if (now.pending_update && this.invoiceStatus(now) !== 'void') {
      this.refuseChangeInProgress();
    }
  }

  private invoiceStatus(subscription: SwitchedSubscription) {
    const invoice = subscription.latest_invoice;
    return typeof invoice === 'object' ? invoice?.status : undefined;
  }

  private refuseChangeInProgress(): never {
    throw AppException.Conflict(
      ErrorCode.PLAN_CHANGE_IN_PROGRESS,
      'This plan is already being changed.',
    );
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
    const paid = await this.stripeService.latestPaidInvoice(held.current.id);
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
    if (count === 0) this.refuseChangeInProgress();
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
      const still = await this.stripeService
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
    return this.refusedByProvider(stripeSubscriptionId, err);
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

  // A notice may arrive late or twice: one about a cancellation can come
  // after the plan was resumed. The subscription is read again from the
  // provider, so the row always takes its state as it is now; the notice's
  // own copy is used only when the provider cannot answer.
  private async currentSubscription(
    named: StripeSubscriptionState,
  ): Promise<StripeSubscriptionState> {
    try {
      return (await this.stripeService.getSubscription(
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
  private async applyStripeSubscription(subscription: StripeSubscriptionState) {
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
          status: this.mapStripeStatus(subscription.status),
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
        await this.endAddOnsInPlan(tx, row.profileId);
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
      await this.settleAddOnsEndedInPlanOf(platformSub.profileId);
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
  private async keepYearlyMove(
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
  private async keepWithdrawnEnded(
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
  private async refusedByProvider(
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

  // Whether the running plan (not an add-on) of a Profile gives the
  // Studio's Pro features.
  private async planIncludesStudioPro(
    profileId: string,
    db: Pick<PrismaService, 'platformSubscription'> = this.prisma,
  ): Promise<boolean> {
    const count = await db.platformSubscription.count({
      where: {
        profileId: profileId || '__no_profile__',
        addOn: false,
        status: { in: [...ENTITLED_STATUSES] },
        plan: { features: { has: 'studio_pro' } },
      },
    });
    return count > 0;
  }

  // A Profile whose plan includes the Studio's Pro features (Creator,
  // Business) holds no add-on beside it: when
  // such a plan runs beside the add-on (bought while holding it, or two
  // checkouts at once), the add-on ends at once and the unused part of the
  // period paid for it is refunded to the card, monthly or yearly alike. An
  // add-on cancelled at the end of its period, still in force, ends the same
  // way; one withdrawn from was already settled.
  //
  // Three steps, each safe to repeat:
  // 1. Ended here, with the plan's own row, in the plan's checkout notice
  //    (endAddOnsInPlan): the row CANCELLED and the moment it ended kept, in
  //    one conditional write, so no withdrawal can start on it any more and
  //    a notice read before the provider ends it never sets it running
  //    again. Nothing here can fail at the provider, so the plan's notice
  //    (benefits, receipt) never waits on the add-on.
  // 2. Settled at the provider after the plan's notice, and every hour until
  //    done (settleAddOnsEndedInPlan): ended there first, with no proration,
  //    and its open invoices voided, whatever the refund does next, so it is
  //    never charged again beside the plan (an end that keeps failing is
  //    tried every hour, and told to staff once after ADD_ON_END_TRIES).
  //    Then the unused part from the moment it ended refunded to the card
  //    (unusedPartOfInvoice, the share a withdrawal uses), never twice: a
  //    refund already made for the add-on, for this reason or a withdrawal,
  //    counts. A renewal the provider charged after it ended (its end there
  //    kept failing past the renewal date) is refunded in full beside it.
  //    A withdrawal that claimed the row before it ended here refunds it
  //    instead: while its claim holds nothing is done, and once it has
  //    marked the row withdrawn the add-on is settled with nothing more.
  // 3. Marked settled once, conditionally: what was refunded, and what the
  //    card could not take (paid from the balance or a credit, or a refund
  //    the card or its bank refuses for good, or that keeps failing for
  //    ADD_ON_IN_PLAN_TRIES tries), which staff pay back, told to them once.
  private async endAddOnsInPlan(
    tx: Pick<PrismaService, 'platformSubscription'>,
    profileId: string,
  ): Promise<number> {
    if (!(await this.planIncludesStudioPro(profileId, tx))) return 0;
    const { count } = await tx.platformSubscription.updateMany({
      where: {
        profileId,
        addOn: true,
        withdrawnAt: null,
        endedInPlanAt: null,
        // An add-on still charged or still being tried again ends too, and
        // one cancelled at the end of its period, still in force.
        status: { in: [...ENTITLED_STATUSES] },
      },
      data: {
        status: SubscriptionStatus.CANCELLED,
        cancelAtPeriodEnd: false,
        endedInPlanAt: new Date(),
      },
    });
    return count;
  }

  // Settles the add-ons ended in a plan and not settled yet (of one Profile,
  // or any), the ones looked at longest ago first, so one that keeps failing
  // never holds up the others. How many were settled. Never throws.
  private async settleAddOnsEndedInPlanOf(
    profileId: string | null,
    limit = 25,
  ): Promise<number> {
    let settled = 0;
    try {
      const addOns = await this.prisma.platformSubscription.findMany({
        where: {
          ...(profileId && { profileId }),
          addOn: true,
          endedInPlanAt: { not: null },
          endedInPlanSettledAt: null,
        },
        select: {
          id: true,
          profileId: true,
          stripeSubscriptionId: true,
          currentPeriodStart: true,
          currentPeriodEnd: true,
          endedInPlanAt: true,
          endedInPlanAttempts: true,
          endedInPlanEndAttempts: true,
          withdrawnAt: true,
          withdrawalClaimedAt: true,
        },
        orderBy: { updatedAt: 'asc' },
        take: limit,
      });
      for (const addOn of addOns) {
        if (await this.settleAddOnEndedInPlan(addOn)) settled++;
      }
    } catch (err) {
      this.logger.error(
        `Add-ons ended in a plan could not be looked for (${classifyStripeError(err)})`,
      );
    }
    return settled;
  }

  // The add-ons ended in a plan whose settling at the provider failed (or
  // never ran) are tried again every hour.
  @Cron(CronExpression.EVERY_HOUR)
  async settleAddOnsEndedInPlan(limit = 25): Promise<number> {
    return this.settleAddOnsEndedInPlanOf(null, limit);
  }

  // Whether it was settled now. A failure is reported and counted, never
  // thrown: the next try (the hourly job) goes on from there.
  private async settleAddOnEndedInPlan(addOn: {
    id: string;
    profileId: string | null;
    stripeSubscriptionId: string;
    currentPeriodStart: Date;
    currentPeriodEnd: Date;
    endedInPlanAt: Date | null;
    endedInPlanAttempts: number | null;
    endedInPlanEndAttempts?: number | null;
    withdrawnAt?: Date | null;
    withdrawalClaimedAt?: Date | null;
  }): Promise<boolean> {
    const stripeSubscriptionId = addOn.stripeSubscriptionId;
    const endedAt = addOn.endedInPlanAt ?? new Date();

    // A withdrawal claimed it before it ended here (a claim can be taken
    // only before): that withdrawal ends it at the provider, refunds it,
    // records the refund and tells staff what they owe. Once it has marked
    // the row withdrawn, the add-on is settled with nothing more; while its
    // claim holds, it is left to it. A claim left by a request that stopped
    // half-way holds no longer, and the refund below counts any refund it
    // made.
    if (addOn.withdrawnAt) {
      const { count } = await this.prisma.platformSubscription.updateMany({
        where: { id: addOn.id, endedInPlanSettledAt: null },
        data: {
          endedInPlanSettledAt: new Date(),
          endedInPlanRefundCents: 0,
          endedInPlanRefundId: null,
          endedInPlanStaffOwesCents: 0,
        },
      });
      return count > 0;
    }
    if (
      addOn.withdrawalClaimedAt &&
      Date.now() - addOn.withdrawalClaimedAt.getTime() < WITHDRAWAL_CLAIM_MS
    ) {
      return false;
    }

    const failed = async (
      err: unknown,
      step: string,
      tries:
        | { endedInPlanAttempts: number }
        | { endedInPlanEndAttempts: number },
    ) => {
      this.logger.error(
        `The add-on ${stripeSubscriptionId} ended in a plan could not be ${step} (${classifyStripeError(err)}); it is tried again`,
      );
      Sentry.captureException(err, {
        tags: { area: 'add-on-in-plan' },
        fingerprint: ['add-on-in-plan-unsettled', addOn.id],
        extra: {
          platformSubscriptionId: addOn.id,
          stripeSubscriptionId,
          profileId: addOn.profileId,
          step,
          ...tries,
        },
      });
      await this.prisma.platformSubscription
        .updateMany({
          where: { id: addOn.id, endedInPlanSettledAt: null },
          data: tries,
        })
        .catch(() => undefined);
      return false;
    };

    // 1. Never charged again, whatever the refund does. Its tries are
    // counted apart: an outage of the provider never spends the refund's.
    const endAttempt = (addOn.endedInPlanEndAttempts ?? 0) + 1;
    try {
      await this.endAtProvider(stripeSubscriptionId);
      await this.stripeService.voidOpenInvoices(stripeSubscriptionId);
    } catch (err) {
      if (endAttempt === ADD_ON_END_TRIES) {
        const message = `Add-on ${stripeSubscriptionId} of profile ${addOn.profileId} ended beside a plan that includes it could not be ended at the provider after ${endAttempt} tries; staff must end it there (it is still tried every hour)`;
        this.logger.error(message);
        Sentry.captureMessage(message, {
          level: 'warning',
          tags: { area: 'add-on-in-plan' },
          fingerprint: ['add-on-in-plan-not-ended', addOn.id],
          extra: {
            platformSubscriptionId: addOn.id,
            stripeSubscriptionId,
            profileId: addOn.profileId,
          },
        });
      }
      return failed(err, 'ended at the provider', {
        endedInPlanEndAttempts: endAttempt,
      });
    }

    // 2. The unused part from the moment it ended, and any renewal charged
    // after it, refunded once, each from its own payment.
    const attempt = (addOn.endedInPlanAttempts ?? 0) + 1;
    let parts: ReturnType<PaymentsService['unusedPartOfInvoice']>[] | null =
      null;
    let refusal: unknown = null;
    try {
      parts = await this.addOnOwedSince(addOn, endedAt.getTime());
    } catch (err) {
      if (attempt < ADD_ON_IN_PLAN_TRIES) {
        return failed(err, 'refunded', { endedInPlanAttempts: attempt });
      }
      refusal = err;
    }
    let refundedCents = 0;
    const refundIds: string[] = [];
    // What the card could not take is the team's to pay back, as for a
    // withdrawal; null when what is owed could not be worked out.
    let owedByStaffCents: number | null = null;
    if (parts) {
      owedByStaffCents = 0;
      for (const part of parts) {
        let partRefunded: SubscriptionPaymentRefund = {
          refund: null,
          refundedCents: 0,
        };
        if (part.refundCents > 0 && part.paymentIntentId) {
          try {
            partRefunded = await this.stripeService.refundSubscriptionPayment({
              paymentIntentId: part.paymentIntentId,
              amountInCents: part.refundCents,
              idempotencyKey: addOnInPlanRefundKey(
                stripeSubscriptionId,
                part.invoiceId,
              ),
              metadata: {
                reason: 'add_on_in_plan',
                platformSubscriptionId: addOn.id,
              },
            });
          } catch (err) {
            if (!refundRefusedForGood(err) && attempt < ADD_ON_IN_PLAN_TRIES) {
              return failed(err, 'refunded', { endedInPlanAttempts: attempt });
            }
            refusal = err;
          }
        }
        refundedCents += partRefunded.refundedCents;
        if (partRefunded.refund) refundIds.push(partRefunded.refund.id);
        owedByStaffCents +=
          part.owedByStaffCents +
          Math.max(0, part.refundCents - partRefunded.refundedCents);
      }
    }

    // 3. Settled once, and never on a row a withdrawal has marked (one that
    // outlived its claim): each refund is recorded once.
    const { count } = await this.prisma.platformSubscription.updateMany({
      where: { id: addOn.id, endedInPlanSettledAt: null, withdrawnAt: null },
      data: {
        endedInPlanSettledAt: new Date(),
        endedInPlanRefundCents: refundedCents,
        endedInPlanRefundId: refundIds.length ? refundIds.join(',') : null,
        endedInPlanStaffOwesCents: owedByStaffCents,
        ...(refusal !== null && { endedInPlanAttempts: attempt }),
      },
    });
    // Settled by another try at the same time: that one tells the team.
    if (count === 0) return false;

    const message =
      owedByStaffCents === null
        ? `Add-on ${stripeSubscriptionId} of profile ${addOn.profileId} ended beside a plan that includes it; the unused part could not be worked out and staff must refund it`
        : `Add-on ${stripeSubscriptionId} of profile ${addOn.profileId} ended beside a plan that includes it: ${refundedCents} cents refunded${
            owedByStaffCents > 0
              ? `; ${owedByStaffCents} cents are owed by staff`
              : ''
          }`;
    this.logger.log(message);
    if (owedByStaffCents === null || owedByStaffCents > 0) {
      Sentry.captureMessage(message, {
        level: 'warning',
        tags: { area: 'add-on-in-plan' },
        fingerprint: ['add-on-in-plan-owed', addOn.id],
        extra: {
          platformSubscriptionId: addOn.id,
          stripeSubscriptionId,
          paymentIntentIds: (parts ?? [])
            .map((part) => part.paymentIntentId)
            .filter(Boolean),
          refundIds,
          owedByStaffCents,
          // Why the refund was left to staff: the provider's error, never its
          // message.
          refusal:
            refusal === null
              ? null
              : [
                  (refusal as { type?: string })?.type ?? 'unknown',
                  (refusal as { code?: string })?.code,
                ]
                  .filter(Boolean)
                  .join(': '),
        },
      });
    }
    return true;
  }

  // What an add-on ended in a plan at `endedAt` owes back, one part for
  // each payment it is refunded from: the unused part of the period that
  // held its end, and in full each renewal the provider charged after it
  // (its end there kept failing past its renewal date, while the row was
  // already CANCELLED). Nothing is changed here.
  private async addOnOwedSince(
    addOn: {
      stripeSubscriptionId: string;
      currentPeriodStart: Date;
      currentPeriodEnd: Date;
    },
    endedAt: number,
  ): Promise<ReturnType<PaymentsService['unusedPartOfInvoice']>[]> {
    const latest = await this.stripeService.latestPaidInvoice(
      addOn.stripeSubscriptionId,
    );
    // Not charged since it ended: the period last paid held its end.
    if (!latest || latest.periodStart.getTime() < endedAt) {
      return [this.unusedPartOfInvoice(latest, addOn, endedAt)];
    }
    const parts: ReturnType<PaymentsService['unusedPartOfInvoice']>[] = [];
    for (const invoice of await this.stripeService.paidInvoices(
      addOn.stripeSubscriptionId,
    )) {
      const start = invoice.periodStart.getTime();
      if (start >= endedAt) {
        // A period wholly after its end: unused from its first moment.
        parts.push(this.unusedPartOfInvoice(invoice, addOn, start));
        continue;
      }
      parts.push(this.unusedPartOfInvoice(invoice, addOn, endedAt));
      break;
    }
    return parts;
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

  private async profileOfCheckout(
    userId: string,
    named?: string | null,
  ): Promise<string | null> {
    const profile = await this.prisma.profile.findFirst({
      where: { userId, ...(named && { id: named }) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    return profile?.id ?? null;
  }

  // Whether the subscription just paid is a second plan (or add-on) of a
  // Profile that still holds one at the provider, bought from a second tab.
  // That new one ends at once and its payment is refunded in full; the plan
  // the Profile held stays. A held row the provider has ended meanwhile is
  // brought up to date instead, and the new plan is recorded. An add-on
  // never counts against a plan, nor a plan against the add-on, and the
  // person's other Profiles are left alone. Each step is safe to repeat, so
  // a retried notice finishes what a failed one left: the duplicate is
  // marked at the provider before it ends, and a marked one is refunded
  // whatever the Profile holds by then.
  private async refundDuplicatePlan(
    profileId: string,
    subscription: Pick<StripeSubscriptionState, 'id' | 'status' | 'metadata'>,
    addOn: boolean,
  ): Promise<boolean> {
    const stripeSubscriptionId = subscription.id;
    const marked =
      subscription.metadata?.[DUPLICATE_PLAN_METADATA_KEY] === 'true';
    if (
      !marked &&
      !(await this.holdsStandingPlan(profileId, subscription.id, addOn))
    ) {
      return false;
    }

    if (subscription.status !== 'canceled') {
      await this.stripeService.endDuplicateSubscription(stripeSubscriptionId);
    }
    const invoice =
      await this.stripeService.latestPaidInvoice(stripeSubscriptionId);
    if (invoice?.paymentIntentId) {
      await this.stripeService.refundSubscriptionPayment({
        paymentIntentId: invoice.paymentIntentId,
        amountInCents: invoice.paidCents,
        idempotencyKey: `duplicate_plan_${stripeSubscriptionId}`,
        metadata: {
          reason: 'duplicate_plan',
          platformSubscriptionId: stripeSubscriptionId,
        },
      });
    }
    // What the customer balance paid is not on the card: the team returns
    // it, told here as for a withdrawal.
    const owedByStaffCents = invoice
      ? Math.max(0, invoice.totalCents - invoice.paidCents)
      : 0;
    const message = `Second ${addOn ? 'add-on' : 'plan'} ${stripeSubscriptionId} of profile ${profileId}: ended and refunded${
      owedByStaffCents > 0
        ? `; ${owedByStaffCents} cents paid from the customer balance are owed by staff`
        : ''
    }`;
    this.logger.warn(message);
    Sentry.captureMessage(message, {
      level: 'warning',
      tags: { area: 'duplicate-plan' },
      extra: { stripeSubscriptionId, profileId, owedByStaffCents },
    });
    return true;
  }

  // Whether the Profile holds another plan (or add-on) the provider still
  // charges or may charge: active, trialing, overdue, unpaid or paused. A
  // held row the provider has ended is brought up to date on the way.
  private async holdsStandingPlan(
    profileId: string,
    stripeSubscriptionId: string,
    addOn: boolean,
  ): Promise<boolean> {
    const held = await this.prisma.platformSubscription.findMany({
      where: {
        profileId,
        addOn,
        status: {
          in: [
            SubscriptionStatus.ACTIVE,
            SubscriptionStatus.TRIALING,
            SubscriptionStatus.PAST_DUE,
          ],
        },
        NOT: { stripeSubscriptionId },
      },
      select: { stripeSubscriptionId: true },
    });
    let standing = false;
    for (const other of held) {
      if (!other.stripeSubscriptionId) continue;
      const atProvider = await this.currentSubscription({
        id: other.stripeSubscriptionId,
      } as StripeSubscriptionState);
      // One the provider does not hold comes back without a status.
      if (!atProvider.status) continue;
      if (STANDING_STATUSES.includes(atProvider.status)) {
        standing = true;
      } else {
        await this.applyStripeSubscription(atProvider);
      }
    }
    return standing;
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

    return this.stripeService.createPortalSession(
      customerId,
      `${this.frontendUrl}/accounts/billing`,
    );
  }

  // Proxies signature verification to StripeService.
  constructEvent(payload: Buffer, sig: string) {
    return this.stripeService.constructEvent(payload, sig);
  }

  // Processes a notice of the payment provider, once: one already PROCESSED
  // is skipped. Any other is recorded (its payload kept for staff to send
  // again from the admin panel) and handled; a failure marks it FAILED and
  // is thrown, so the controller answers 5xx and the provider sends it again
  // (for up to three days), as Stripe expects. The handlers can run twice:
  // the subscription ones read the state again from the provider, and the
  // others (promotions, refunds, disputes) find what was already recorded
  // and leave it. So a notice delivered twice, or handled before a crash
  // kept it from being marked, does no harm when it comes back; at worst a
  // receipt email goes twice. No write here ever takes a PROCESSED notice
  // back to another state.
  async processWebhookEvent(event: Stripe.Event) {
    const existing = await this.prisma.webhookEvent.findUnique({
      where: { externalId: event.id },
      select: { status: true },
    });
    if (existing?.status === 'PROCESSED') return;

    await this.prisma.webhookEvent.upsert({
      where: { externalId: event.id },
      update: {},
      create: {
        provider: 'stripe',
        externalId: event.id,
        payload: event as unknown as object,
        status: 'PENDING',
      },
    });

    try {
      await this.dispatchStripeEvent(event);
      await this.prisma.webhookEvent.update({
        where: { externalId: event.id },
        data: { status: 'PROCESSED', processedAt: new Date() },
      });
    } catch (err: any) {
      this.logger.error(
        `Webhook event ${event.id} (${event.type}) dispatch failed (${classifyStripeError(err)}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      // Never over a PROCESSED written by a delivery that ran at once.
      await this.prisma.webhookEvent
        .updateMany({
          where: { externalId: event.id, status: { not: 'PROCESSED' } },
          data: { status: 'FAILED' },
        })
        .catch(() => undefined);
      throw err;
    }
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

  // Mirrors a dispute. Who was charged is read from the provider only when
  // the dispute cannot be tied to an account otherwise; a provider that does
  // not answer never loses the dispute.
  private async syncDispute(dispute: StripeDisputePayload) {
    const chargeId =
      typeof dispute.charge === 'string' ? dispute.charge : dispute.charge?.id;
    await this.paymentEvents.syncDispute(dispute, async () => {
      if (!chargeId) return undefined;
      try {
        return await this.stripeService.getChargeCustomerId(chargeId);
      } catch {
        this.logger.warn(
          `The customer of the charge of dispute ${dispute.id} could not be read`,
        );
        return undefined;
      }
    });
  }

  private async dispatchStripeEvent(event: Stripe.Event) {
    const { type, data } = event;

    this.logger.log(`Processing Stripe webhook event: ${type}`);

    switch (type) {
      case 'checkout.session.completed': {
        const session = data.object;
        const metadata = session.metadata;
        const paymentStatus = session.payment_status as string | undefined;

        // One-time payments must be paid; subscriptions may be unpaid only in edge trial cases
        if (
          session.mode === 'payment' &&
          paymentStatus &&
          paymentStatus !== 'paid'
        ) {
          throw new Error(
            `Checkout session ${session.id} not paid (status=${paymentStatus})`,
          );
        }

        // A checkout made on another account than CircleSfera's is never
        // CircleSfera's sale: it is ignored. Promotions and advertising
        // campaigns are fulfilled by PaymentEventsService; plans below. Both share this webhook's
        // signature verification and WebhookEvent idempotency bookkeeping.
        if (event.account) {
          this.logger.warn(
            `Checkout ${session.id} on account ${event.account} is not CircleSfera's; ignored`,
          );
        } else if (isOneTimeCheckoutType(metadata?.type)) {
          await this.paymentEvents.handleCheckoutSessionCompleted(session);
        } else {
          // Handle Subscriptions (Existing logic)
          const userId = metadata?.userId;
          const planId = metadata?.planId;
          const stripeSubscriptionId = session.subscription as string;

          if (!userId || !planId || !stripeSubscriptionId) {
            this.logger.warn(
              'Checkout session completed but missing metadata or subscription ID',
            );
            return;
          }

          // The Profile the plan was bought for. A checkout started before
          // plans were per Profile names none: it goes to the oldest Profile
          // of the person. One named must be the person's own.
          const profileId = await this.profileOfCheckout(
            userId,
            metadata?.profileId,
          );
          if (!profileId) {
            this.logger.warn(
              `Checkout session completed for user ${userId} without a Profile to give the plan to`,
            );
            return;
          }

          const subscriptionRaw =
            await this.stripeService.getSubscription(stripeSubscriptionId);
          const stripeSubscription = subscriptionRaw as unknown as {
            id: string;
            status: string;
            cancel_at_period_end: boolean;
            start_date?: number;
            metadata?: Record<string, string> | null;
          } & SubscriptionWithItems;
          const period = subscriptionPeriod(stripeSubscription);

          const plan = await this.prisma.platformPlan.findUnique({
            where: { id: planId },
          });
          const addOn = plan?.addOn ?? false;

          // A Profile holds one plan (and one add-on). One paid while it
          // already had one is a duplicate: it ends and is paid back, and the
          // plan held stays.
          if (
            await this.refundDuplicatePlan(
              profileId,
              { ...stripeSubscription, id: stripeSubscriptionId },
              addOn,
            )
          ) {
            return;
          }

          // A notice retried after a withdrawal leaves the row CANCELLED:
          // both writes commit together.
          await this.prisma.$transaction(async (tx) => {
            await this.keepYearlyMove(tx, stripeSubscription, period);
            await tx.platformSubscription.upsert({
              where: { stripeSubscriptionId },
              update: {
                status: this.mapStripeStatus(stripeSubscription.status),
                currentPeriodStart: period.start,
                currentPeriodEnd: period.end,
                cancelAtPeriodEnd: stripeSubscription.cancel_at_period_end,
                profileId,
                ...providerStart(stripeSubscription),
                ...providerInterval(stripeSubscription),
              },
              create: {
                userId,
                planId,
                profileId,
                status: this.mapStripeStatus(stripeSubscription.status),
                stripeSubscriptionId: stripeSubscriptionId,
                currentPeriodStart: period.start,
                currentPeriodEnd: period.end,
                cancelAtPeriodEnd: stripeSubscription.cancel_at_period_end,
                addOn,
                ...providerStart(stripeSubscription),
                ...providerInterval(stripeSubscription),
              },
            });
            await this.keepWithdrawnEnded(tx, stripeSubscriptionId);
            // An add-on beside a plan that includes it ends with the plan's
            // row; it is settled at the provider below, after the plan.
            await this.endAddOnsInPlan(tx, profileId);
          });

          // Phase 3: Elevate account type and verification level based on plan
          if (plan) {
            await this.usersService.syncUserTier(userId);
          }

          this.logger.log(
            `Successfully processed checkout for user ${userId}, plan ${planId}`,
          );

          if (plan) {
            const user = await this.prisma.user.findUnique({
              where: { id: userId },
              select: { email: true },
            });
            if (user) {
              const formattedAmount = new Intl.NumberFormat('es-ES', {
                style: 'currency',
                currency: session.currency?.toUpperCase() || 'EUR',
              }).format((session.amount_total || 0) / 100);
              this.emailService
                .sendSubscriptionReceipt(user.email, plan.name, formattedAmount)
                .catch((e) => this.logger.error(e));
            }
          }

          const alertEvent: PaymentAlertEvent['payload'] = {
            eventType: 'Platform Subscription Checkout',
            amount: session.amount_total || 0,
            currency: session.currency || 'eur',
            // The alert goes to Slack: the plan, never who bought it.
            description: `Subscribed to plan ${planId}`,
            userId: userId,
          };
          this.eventEmitter.emit('payment.alert', alertEvent);

          // The add-on ended with the plan, settled at the provider once the
          // plan's own work is done. A failure never fails this notice: the
          // hourly job tries again.
          await this.settleAddOnsEndedInPlanOf(profileId);
        }

        break;
      }

      case 'customer.subscription.deleted':
      case 'customer.subscription.updated': {
        const named = data.object as unknown as StripeSubscriptionState;
        await this.applyStripeSubscription(
          await this.currentSubscription(named),
        );
        break;
      }

      case 'identity.verification_session.verified':
      case 'identity.verification_session.canceled':
      case 'identity.verification_session.requires_input': {
        const session = data.object as Stripe.Identity.VerificationSession;
        await this.usersService.handleIdentityWebhook(session);
        break;
      }

      case 'checkout.session.expired': {
        await this.paymentEvents.handleCheckoutSessionExpired(data.object);
        break;
      }

      case 'invoice.payment_failed': {
        // The subscription of an invoice is named under its parent.
        const invoice = data.object as {
          parent?: {
            subscription_details?: {
              subscription?: string | { id: string } | null;
            } | null;
          } | null;
        };
        const named = invoice.parent?.subscription_details?.subscription;
        const subscriptionId = typeof named === 'string' ? named : named?.id;
        if (subscriptionId) {
          // The subscription is read from the provider, not assumed overdue:
          // a declined move to the yearly price leaves the plan active at
          // its monthly price, and its benefits stay. A withdrawn plan stays
          // ended (applyStripeSubscription keeps it so). One the provider
          // does not hold comes back without a status: nothing to apply.
          const current = await this.currentSubscription({
            id: subscriptionId,
          } as StripeSubscriptionState);
          if (current.status) {
            await this.applyStripeSubscription(current);
          } else {
            this.logger.warn(
              `Failed invoice of subscription ${subscriptionId}, which the provider does not hold`,
            );
          }
        }
        break;
      }

      case 'charge.refunded': {
        await this.paymentEvents.handleChargeRefunded(
          data.object as StripeRefundedCharge,
          (paid) => this.stripeService.getRefundsOf(paid),
        );
        break;
      }

      case 'refund.updated':
      case 'refund.failed': {
        const refund = data.object as Stripe.Refund;
        // One cancelled comes as a change; no other change matters here.
        if (type === 'refund.updated' && refund.status !== 'canceled') break;
        await this.paymentEvents.handleRefundFailed(refund, (paid) =>
          this.stripeService.getRefundsOf(paid),
        );
        break;
      }

      case 'charge.dispute.created':
      case 'charge.dispute.updated':
      case 'charge.dispute.closed': {
        const dispute = data.object as StripeDisputePayload;
        await this.syncDispute(dispute);
        await this.paymentEvents.applyDisputeToPayment(dispute);
        // Settled before it counted, which is done by giving the money back:
        // the charge says how much, without waiting for another notice.
        const paid = dispute.payment_intent;
        if (dispute.status === 'prevented' && paid) {
          const refunded = await this.stripeService.getChargeOfPayment(
            typeof paid === 'string' ? paid : paid.id,
          );
          if (refunded) await this.paymentEvents.handleChargeRefunded(refunded);
        }
        break;
      }

      default:
        this.logger.warn(`Unhandled Stripe event type: ${type}`);
        Sentry.captureMessage(`Unhandled Stripe event: ${type}`, 'warning');
    }
  }
}
