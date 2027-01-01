import { type PaymentAlertEvent } from '@circlesfera/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { SubscriptionStatus } from '@prisma/client';
import * as Sentry from '@sentry/nestjs';
import type Stripe from 'stripe';
import { PlanEmailsService } from '../email/plan-emails.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StripeService } from '../stripe/stripe.service.js';
import { classifyStripeError } from '../stripe/stripe-errors.js';
import { StripeRefundsService } from '../stripe/stripe-refunds.service.js';
import { StripeSubscriptionsService } from '../stripe/stripe-subscriptions.service.js';
import {
  type SubscriptionWithItems,
  subscriptionPeriod,
} from '../stripe/subscription-period.js';
import { IdentityVerificationService } from '../users/identity-verification.service.js';
import { UsersService } from '../users/users.service.js';
import {
  DisputeEventsService,
  type StripeDisputePayload,
} from './dispute-events.service.js';
import { isOneTimeCheckoutType } from './one-time-payments.js';
import { PaymentEventsService } from './payment-events.service.js';
import {
  RefundEventsService,
  type StripeRefundedCharge,
} from './refund-events.service.js';
import {
  mapStripeStatus,
  providerInterval,
  providerStart,
  type StripeSubscriptionState,
} from './stripe-subscription.js';
import { StudioAddOnService } from './studio-add-on.service.js';
import { SubscriptionSyncService } from './subscription-sync.service.js';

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

// The payment provider's notices: each is handled once, and a plan just paid is
// recorded here.
@Injectable()
export class PaymentNoticesService {
  private readonly logger = new Logger(PaymentNoticesService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StripeService) private readonly stripeService: StripeService,
    @Inject(StripeRefundsService)
    private readonly stripeRefunds: StripeRefundsService,
    @Inject(StripeSubscriptionsService)
    private readonly stripeSubscriptions: StripeSubscriptionsService,
    @Inject(PlanEmailsService) private readonly emailService: PlanEmailsService,
    @Inject(UsersService) private readonly usersService: UsersService,
    @Inject(IdentityVerificationService)
    private readonly identity: IdentityVerificationService,
    @Inject(PaymentEventsService)
    private readonly paymentEvents: PaymentEventsService,
    @Inject(RefundEventsService)
    private readonly refundEvents: RefundEventsService,
    @Inject(DisputeEventsService)
    private readonly disputeEvents: DisputeEventsService,
    @Inject(StudioAddOnService)
    private readonly studioAddOn: StudioAddOnService,
    @Inject(SubscriptionSyncService)
    private readonly sync: SubscriptionSyncService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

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
            await this.stripeSubscriptions.getSubscription(
              stripeSubscriptionId,
            );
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
            await this.sync.keepYearlyMove(tx, stripeSubscription, period);
            await tx.platformSubscription.upsert({
              where: { stripeSubscriptionId },
              update: {
                status: mapStripeStatus(stripeSubscription.status),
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
                status: mapStripeStatus(stripeSubscription.status),
                stripeSubscriptionId: stripeSubscriptionId,
                currentPeriodStart: period.start,
                currentPeriodEnd: period.end,
                cancelAtPeriodEnd: stripeSubscription.cancel_at_period_end,
                addOn,
                ...providerStart(stripeSubscription),
                ...providerInterval(stripeSubscription),
              },
            });
            await this.sync.keepWithdrawnEnded(tx, stripeSubscriptionId);
            // An add-on beside a plan that includes it ends with the plan's
            // row; it is settled at the provider below, after the plan.
            await this.studioAddOn.endAddOnsInPlan(tx, profileId);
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
          await this.studioAddOn.settleAddOnsEndedInPlanOf(profileId);
        }

        break;
      }

      case 'customer.subscription.deleted':
      case 'customer.subscription.updated': {
        const named = data.object as unknown as StripeSubscriptionState;
        await this.sync.applyStripeSubscription(
          await this.sync.currentSubscription(named),
        );
        break;
      }

      case 'identity.verification_session.verified':
      case 'identity.verification_session.canceled':
      case 'identity.verification_session.requires_input': {
        const session = data.object as Stripe.Identity.VerificationSession;
        await this.identity.handleIdentityWebhook(session);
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
          const current = await this.sync.currentSubscription({
            id: subscriptionId,
          } as StripeSubscriptionState);
          if (current.status) {
            await this.sync.applyStripeSubscription(current);
          } else {
            this.logger.warn(
              `Failed invoice of subscription ${subscriptionId}, which the provider does not hold`,
            );
          }
        }
        break;
      }

      case 'charge.refunded': {
        await this.refundEvents.handleChargeRefunded(
          data.object as StripeRefundedCharge,
          (paid) => this.stripeRefunds.getRefundsOf(paid),
        );
        break;
      }

      case 'refund.updated':
      case 'refund.failed': {
        const refund = data.object as Stripe.Refund;
        // One cancelled comes as a change; no other change matters here.
        if (type === 'refund.updated' && refund.status !== 'canceled') break;
        await this.refundEvents.handleRefundFailed(refund, (paid) =>
          this.stripeRefunds.getRefundsOf(paid),
        );
        break;
      }

      case 'charge.dispute.created':
      case 'charge.dispute.updated':
      case 'charge.dispute.closed': {
        const dispute = data.object as StripeDisputePayload;
        await this.syncDispute(dispute);
        await this.disputeEvents.applyDisputeToPayment(dispute);
        // Settled before it counted, which is done by giving the money back:
        // the charge says how much, without waiting for another notice.
        const paid = dispute.payment_intent;
        if (dispute.status === 'prevented' && paid) {
          const refunded = await this.stripeService.getChargeOfPayment(
            typeof paid === 'string' ? paid : paid.id,
          );
          if (refunded) await this.refundEvents.handleChargeRefunded(refunded);
        }
        break;
      }

      default:
        this.logger.warn(`Unhandled Stripe event type: ${type}`);
        Sentry.captureMessage(`Unhandled Stripe event: ${type}`, 'warning');
    }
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
      await this.stripeSubscriptions.endDuplicateSubscription(
        stripeSubscriptionId,
      );
    }
    const invoice =
      await this.stripeSubscriptions.latestPaidInvoice(stripeSubscriptionId);
    if (invoice?.paymentIntentId) {
      await this.stripeRefunds.refundSubscriptionPayment({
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
      const atProvider = await this.sync.currentSubscription({
        id: other.stripeSubscriptionId,
      } as StripeSubscriptionState);
      // One the provider does not hold comes back without a status.
      if (!atProvider.status) continue;
      if (STANDING_STATUSES.includes(atProvider.status)) {
        standing = true;
      } else {
        await this.sync.applyStripeSubscription(atProvider);
      }
    }
    return standing;
  }

  // Mirrors a dispute. Who was charged is read from the provider only when
  // the dispute cannot be tied to an account otherwise; a provider that does
  // not answer never loses the dispute.
  private async syncDispute(dispute: StripeDisputePayload) {
    const chargeId =
      typeof dispute.charge === 'string' ? dispute.charge : dispute.charge?.id;
    await this.disputeEvents.syncDispute(dispute, async () => {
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
}
