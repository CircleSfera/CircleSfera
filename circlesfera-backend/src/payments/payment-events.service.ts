import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Cron, CronExpression } from '@nestjs/schedule';
import * as Sentry from '@sentry/nestjs';
import type Stripe from 'stripe';
import { AppException } from '../common/errors/app.exception.js';
import { PAID_ONCE_ENDED } from '../common/promotions/promotion-not-shown.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  AD_CAMPAIGN_CHECKOUT,
  expireAdPayment,
  type PaymentAlert,
  recordAdPayment,
  TO_REFUND,
} from './ad-campaign-checkout.js';
import { DisputeEventsService } from './dispute-events.service.js';
import { stripeId } from './one-time-payments.js';

// An alert still pending after this was left by a server that stopped; and
// how many are told at a time.
const ALERT_MS = 5 * 60_000;
const ALERTS_BATCH = 100;

// What the payment provider's notices do to CircleSfera's own one-time sales: the
// checkout of a promotion or of an advertising campaign (ad-campaign-checkout.ts)
// paid or expired, and what staff are told of it. Plan subscriptions are recorded
// by PaymentNoticesService; both share the one webhook endpoint, its signature
// check and its idempotency bookkeeping.
@Injectable()
export class PaymentEventsService {
  private readonly logger = new Logger(PaymentEventsService.name);

  constructor(
    @Inject(DisputeEventsService)
    private readonly disputes: DisputeEventsService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  // `refundedCents` is what was refunded of the payment already, when it is
  // read from the provider instead of told by its notice.
  async handleCheckoutSessionCompleted(
    session: Stripe.Checkout.Session,
    refundedCents = 0,
  ): Promise<void> {
    const metadata = session.metadata;

    if (metadata?.type === 'PROMOTION') {
      const promotionId = metadata.promotionId;
      if (!promotionId) {
        throw AppException.BadRequest(
          ErrorCode.PROMOTION_ID_MISSING,
          'PROMOTION checkout missing promotionId',
        );
      }

      const amount = session.amount_total || 0;
      const currency = (session.currency || 'eur').toUpperCase();

      const stripePaymentIntentId =
        typeof session.payment_intent === 'string'
          ? session.payment_intent
          : session.payment_intent?.id || session.id;
      const alert = await this.prisma.$transaction(async (tx) => {
        // A notice sent again after this committed finds the payment
        // recorded and changes nothing: the promotion is not turned on
        // again (it may have been cancelled or rejected since), and staff
        // are not told twice.
        const known = await tx.transaction.findUnique({
          where: { stripePaymentIntentId },
          select: { id: true },
        });
        if (known) return null;

        // Erased with its account since the page was opened, nothing can be
        // shown: the money is recorded all the same, for staff to refund.
        const chargedAt = new Date();
        let { count } = await tx.promotion.updateMany({
          where: {
            id: promotionId,
            status: { notIn: ['CANCELLED', 'REJECTED'] },
          },
          data: { status: 'ACTIVE', chargedAt },
        });
        if (count === 0) {
          // Paid in a page opened before it was cancelled or rejected: it is
          // not shown, the job that refunds those gives it all back, and
          // whoever paid is told so.
          ({ count } = await tx.promotion.updateMany({
            where: { id: promotionId },
            data: { chargedAt, notShownReason: PAID_ONCE_ENDED },
          }));
        }
        const exists = count > 0;
        const alert: PaymentAlert = {
          eventType: `Promotion Payment${exists ? '' : TO_REFUND}`,
          amount,
          currency: currency.toLowerCase(),
          description: `Promotion ID: ${promotionId}`,
        };
        await tx.transaction.create({
          data: {
            type: 'PROMOTION_PAYMENT',
            amount,
            currency,
            status: 'COMPLETED',
            senderId: (exists && metadata.userId) || null,
            promotionId: exists ? promotionId : null,
            // The VAT inside the amount, as the provider worked it out.
            vatCents: session.total_details?.amount_tax ?? 0,
            stripePaymentIntentId,
            description: `Promotion checkout ${session.id}`,
            pendingAlert: JSON.stringify(alert),
          },
        });
        return alert;
      });
      if (!alert) {
        this.logger.log(
          `Promotion payment ${stripePaymentIntentId} was already recorded; nothing changed`,
        );
        return;
      }

      this.logger.log(`Recorded the payment of promotion ${promotionId}`);
      void this.tellStaff(stripePaymentIntentId, alert);
    } else if (metadata?.type === AD_CAMPAIGN_CHECKOUT) {
      const alert = await recordAdPayment(this.prisma, session, refundedCents);
      if (alert) {
        void this.tellStaff(
          stripeId(session.payment_intent) ?? session.id,
          alert,
        );
      }
    } else if (metadata?.type === 'STRIPE_SUBSCRIPTION') {
      this.logger.debug('Legacy VIP Subscription event ignored.');
    }

    await this.applyEarlierDisputes(session);
  }

  // Tells staff of a payment, and that it is told. Nobody waits for it and it
  // never throws: the payment is recorded, and what could not be told stays
  // pending for the hourly task.
  private async tellStaff(
    stripePaymentIntentId: string,
    alert: PaymentAlert,
    again = false,
  ): Promise<void> {
    try {
      if (!again && alert.eventType.endsWith(TO_REFUND)) {
        // Money came in for something that cannot be given.
        const message = `${alert.eventType}: nothing could take it; staff must give it back`;
        this.logger.error(`${message} (${alert.description})`);
        Sentry.captureMessage(message, {
          level: 'error',
          tags: { area: 'payment-to-refund' },
          extra: { stripePaymentIntentId, description: alert.description },
        });
      }
      const told = await this.eventEmitter?.emitAsync('payment.alert', alert);
      // Nobody listens while the server stops: that is not told either.
      if (!told?.length || told.some((reached) => reached !== true)) return;
      await this.prisma.transaction.updateMany({
        where: { stripePaymentIntentId },
        data: { pendingAlert: null },
      });
    } catch (error) {
      this.logger.error(
        `Staff could not be told of payment ${stripePaymentIntentId}`,
        error,
      );
    }
  }

  // What staff were not told: the server stopped in between, or the channel
  // could not be reached. Each is taken first, so two servers never tell the
  // same one; one that fails again waits for a later run.
  @Cron(CronExpression.EVERY_HOUR)
  async tellStaffWhatIsPending(): Promise<void> {
    const waiting = {
      pendingAlert: { not: null },
      updatedAt: { lt: new Date(Date.now() - ALERT_MS) },
    };
    const pending = await this.prisma.transaction.findMany({
      where: waiting,
      orderBy: { updatedAt: 'asc' },
      take: ALERTS_BATCH,
      select: { stripePaymentIntentId: true, pendingAlert: true },
    });
    for (const { stripePaymentIntentId, pendingAlert } of pending) {
      if (!stripePaymentIntentId || !pendingAlert) continue;
      const { count } = await this.prisma.transaction.updateMany({
        where: { stripePaymentIntentId, ...waiting },
        data: { updatedAt: new Date() },
      });
      if (count > 0) {
        await this.tellStaff(
          stripePaymentIntentId,
          JSON.parse(pendingAlert),
          true,
        );
      }
    }
  }

  // A dispute can be reported before the payment it is about is recorded:
  // its notice found no payment then and changed nothing. Once the payment
  // is recorded, each dispute already mirrored for it is tied to it and
  // applied, as its notice would have been.
  private async applyEarlierDisputes(
    session: Stripe.Checkout.Session,
  ): Promise<void> {
    const paymentIntentId = stripeId(session.payment_intent);
    if (!paymentIntentId) return;
    const disputes = await this.prisma.paymentDispute.findMany({
      where: { stripePaymentIntentId: paymentIntentId },
      select: { stripeDisputeId: true, status: true },
    });
    // The payment is recorded already: a failure here is logged, not
    // thrown, since a replay of the notice could not record it again. The
    // dispute's next notice applies it then.
    try {
      for (const dispute of disputes) {
        await this.disputes.applyDisputeToPayment({
          id: dispute.stripeDisputeId,
          payment_intent: paymentIntentId,
          status: dispute.status,
        });
      }
    } catch (err) {
      this.logger.error(
        `Could not apply the disputes reported before payment ${paymentIntentId}: ${String(err)}`,
      );
    }
  }

  async handleCheckoutSessionExpired(
    session: Stripe.Checkout.Session,
  ): Promise<void> {
    const metadata = session.metadata;
    if (metadata?.type === 'PROMOTION' && metadata.promotionId) {
      await this.prisma.promotion.updateMany({
        where: {
          id: metadata.promotionId,
          status: 'PENDING',
        },
        data: { status: 'FAILED' },
      });
    }
    if (metadata?.type === AD_CAMPAIGN_CHECKOUT && metadata.adPaymentId) {
      await expireAdPayment(this.prisma, metadata.adPaymentId);
    }
  }
}
