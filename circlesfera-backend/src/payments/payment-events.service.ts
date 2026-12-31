import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Prisma } from '@prisma/client';
import * as Sentry from '@sentry/nestjs';
import type Stripe from 'stripe';
import { AppException } from '../common/errors/app.exception.js';
import { followHandRefund } from '../common/payments/hand-refunds.js';
import {
  type BankSide,
  bankSideOf,
  ledgerOfLost,
  RELEASED_DISPUTE_STATUSES,
  takenBackInPart,
} from '../common/payments/payment-disputes.js';
import {
  isStoppedByDispute,
  refundFailedReason,
  STOPPED_BY_DISPUTE,
} from '../common/payments/refund-errors.js';
import { PAID_ONCE_ENDED } from '../common/promotions/promotion-not-shown.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { REFUND_STOPPED_BY_DISPUTE } from '../stripe/stripe.service.js';
import {
  AD_CAMPAIGN_CHECKOUT,
  expireAdPayment,
  followAdPayment,
  type PaymentAlert,
  recordAdPayment,
  TO_REFUND,
  undoAdRefund,
} from './ad-campaign-checkout.js';

// Stripe Checkout Session metadata.type values fulfilled here rather than by
// PaymentNoticesService's plan branch. STRIPE_SUBSCRIPTION is dead legacy metadata
// (VIP subscriptions were removed): routed here so it stays a no-op instead
// of falling through to plan checkout processing.
const ONE_TIME_CHECKOUT_TYPES = new Set([
  'PROMOTION',
  AD_CAMPAIGN_CHECKOUT,
  'STRIPE_SUBSCRIPTION',
]);

export function isOneTimeCheckoutType(type: string | undefined): boolean {
  return !!type && ONE_TIME_CHECKOUT_TYPES.has(type);
}

// What staff have to do of a refund that gave no money back.
// - disputed: the bank gives the money back itself if the buyer wins.
// - covered: other refunds gave back all that was not spent.
// - left_to_the_job: what was not spent is not given back yet.
// - owed, reopened: nobody else gives it back.
const TO_REFUND_BY_HAND =
  'the bank gave nothing back; staff must refund it some other way';
const REFUND_FAILED_TASK = {
  disputed:
    'the buyer disputed the payment; while the dispute is open staff must answer it, never refund it besides',
  covered:
    'the bank gave nothing back, but all that was not spent is given back; staff must look at what it was for before they refund it again',
  left_to_the_job:
    'the bank gave nothing back; the app refunds by itself what was not spent, so staff must look at what else it was for before they refund anything',
  owed: TO_REFUND_BY_HAND,
  reopened: TO_REFUND_BY_HAND,
};

// What a refund notice of the payment provider says of the charge.
export interface StripeRefundedCharge {
  amount?: number;
  amount_refunded?: number;
  payment_intent?: string | { id: string } | null;
  // What the checkout said of the payment.
  metadata?: Record<string, string> | null;
}

// The fields of a provider dispute this service reads.
export interface StripeDisputePayload {
  id?: string;
  amount?: number;
  currency?: string;
  reason?: string;
  status?: string;
  created?: number;
  charge?: string | { id: string } | null;
  payment_intent?: string | { id: string } | null;
  evidence_details?: { due_by?: number | null } | null;
}

// What is left of a promotion, that nobody has to give back yet.
const REST_UNSETTLED: Prisma.PromotionWhereInput = {
  budgetCents: { gt: 0 },
  refundedAt: null,
  OR: [{ refundSkippedAt: null }, { refundSkippedReason: STOPPED_BY_DISPUTE }],
};

// The refund of a promotion that staff have to make by hand.
const LEFT_TO_STAFF = {
  refundedAt: null,
  refundSkippedAt: { not: null },
} satisfies Prisma.PromotionWhereInput;

// States in which the provider expects nothing more from us.
const CLOSED_DISPUTE_STATUSES: ReadonlySet<string> = new Set([
  'won',
  'lost',
  'prevented',
  'warning_closed',
]);

// An alert still pending after this was left by a server that stopped; and
// how many are told at a time.
const ALERT_MS = 5 * 60_000;
const ALERTS_BATCH = 100;

type FailedRefund = Pick<
  Stripe.Refund,
  'id' | 'payment_intent' | 'metadata' | 'failure_reason'
>;

// What the provider says of the refunds of a payment (getRefundsOf).
type ReadRefunds = (
  paymentIntentId: string,
) => Promise<{ refundedCents: number; someFailed: boolean }>;

// The provider is asked while the payment is held: more than the usual five
// seconds, and past them nothing is written and the notice comes again.
const REFUND_READ = { timeout: 20_000 };

const stripeId = (
  value: string | { id: string } | null | undefined,
): string | undefined => (typeof value === 'string' ? value : value?.id);

// Holds a payment until the transaction ends, so its notices take turns. A
// row that only refers to it, as a dispute does, is not kept waiting.
const holdPayment = (db: Prisma.TransactionClient, paymentIntentId: string) =>
  db.$queryRaw`SELECT id FROM "transactions" WHERE "stripePaymentIntentId" = ${paymentIntentId} FOR NO KEY UPDATE`;

const MISSED_DISPUTE_SELECT = {
  stripeDisputeId: true,
  stripePaymentIntentId: true,
  status: true,
  amountCents: true,
  currency: true,
} satisfies Prisma.PaymentDisputeSelect;

type MissedDispute = Prisma.PaymentDisputeGetPayload<{
  select: typeof MISSED_DISPUTE_SELECT;
}>;

// Payments taken before this moment may have been refunded when the ledger did
// not say how much: of one marked as refunded with no figure, nobody can tell
// what a dispute lost in part left of it, and it stays as it is.
const REFUNDS_COUNTED_SINCE = new Date('2026-11-03T00:00:00Z');

const mayHideRefunds = (payment: {
  status: string;
  refundedCents: number;
  takenBackCents: number;
  createdAt: Date;
}): boolean =>
  payment.status === 'REFUNDED' &&
  payment.refundedCents === 0 &&
  payment.takenBackCents === 0 &&
  payment.createdAt < REFUNDS_COUNTED_SINCE;

// What the bank took back only in part: staff check what else is owed.
type PartlyLost = { kind: 'promotion' | 'ad-payment'; id: string };

/**
 * Owns what the payment provider's notices do to CircleSfera's own one-time
 * sales and to the ledger: the checkout of a promotion or of an advertising
 * campaign (ad-campaign-checkout.ts) paid or expired, a refund of a payment, and a dispute of one, a plan invoice's included. Plan
 * subscriptions themselves stay in PaymentNoticesService; both share the one
 * webhook endpoint, its signature check and its idempotency bookkeeping.
 */
@Injectable()
export class PaymentEventsService {
  private readonly logger = new Logger(PaymentEventsService.name);

  constructor(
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
        await this.applyDisputeToPayment({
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

  // A refund of a payment, in part or in full, made by the app or by staff
  // in the provider's Dashboard. The payment keeps what the buyer did not
  // get back; refunded in full, it is REFUNDED. A notice that comes again
  // changes nothing. One that comes before the payment it is about is
  // recorded is refused, so the provider sends it again: lost, what was
  // refunded would then be sold as paid. It says what was refunded when it
  // was written: come late, it may count a refund that has failed since, which
  // `readRefunds`, the provider's own list, leaves out.
  async handleChargeRefunded(
    charge: StripeRefundedCharge,
    readRefunds?: ReadRefunds,
  ): Promise<void> {
    const paymentIntentId = stripeId(charge.payment_intent);
    const told = charge.amount_refunded ?? 0;
    if (!paymentIntentId || told <= 0) {
      return;
    }
    await this.prisma.$transaction(async (db) => {
      await holdPayment(db, paymentIntentId);
      const now = await readRefunds?.(paymentIntentId);
      const refunded = now?.someFailed
        ? Math.min(told, now.refundedCents)
        : told;
      if (refunded <= 0) return;
      await this.applyRefund(db, paymentIntentId, charge, refunded);
    }, REFUND_READ);
  }

  // A refund asked for that gave no money back: the bank refused it, at once
  // or days after taking it. What was written down as given back is undone,
  // and staff are told to give it back some other way: nothing here tries
  // again. A notice that comes again changes nothing.
  async handleRefundFailed(
    refund: FailedRefund,
    readRefunds: ReadRefunds,
  ): Promise<void> {
    const paymentIntentId = stripeId(refund.payment_intent);
    const isStopped = refund.failure_reason === REFUND_STOPPED_BY_DISPUTE;
    const news = await this.prisma.$transaction(async (db) => {
      if (!paymentIntentId) {
        if (!(await this.undoRefund(db, refund, null))) return null;
        return isStopped ? 'disputed' : 'owed';
      }
      await holdPayment(db, paymentIntentId);
      // Read once the payment is held: a refund written down meanwhile is in
      // what is read.
      const beforeCents = await this.lowerRefunded(
        db,
        paymentIntentId,
        (await readRefunds(paymentIntentId)).refundedCents,
      );
      const isNews = await this.undoRefund(db, refund, paymentIntentId);
      const payment = await this.paymentOf(paymentIntentId, db);
      const followed =
        payment && (await followHandRefund(db, payment.id, beforeCents));
      if (!isNews && followed !== 'reopened') return null;
      const { state, isOpen } = await bankSideOf(db, paymentIntentId);
      if (isOpen || (isStopped && state === 'NONE')) return 'disputed';
      if (followed) return followed;
      return (await this.isLeftToTheJob(db, payment?.promotionId))
        ? 'left_to_the_job'
        : 'owed';
    }, REFUND_READ);
    if (!news) return;
    const message = `Refund ${refund.id} failed: ${REFUND_FAILED_TASK[news]}`;
    this.logger.error(message);
    Sentry.captureMessage(message, {
      level: 'error',
      tags: { area: 'refund-failed' },
      fingerprint: ['refund-failed', refund.id],
      extra: {
        stripePaymentIntentId: paymentIntentId,
        promotionId: refund.metadata?.promotionId,
        failureReason: refund.failure_reason,
      },
    });
  }

  // Whether what a promotion did not spend is still to be given back by the
  // app, at its end: nobody has done it, nor was it left to staff.
  private async isLeftToTheJob(
    db: Prisma.TransactionClient,
    promotionId: string | null | undefined,
  ): Promise<boolean> {
    if (!promotionId) return false;
    const promotion = await db.promotion.findUnique({
      where: { id: promotionId },
      select: { budgetCents: true, refundedAt: true, refundSkippedAt: true },
    });
    return (
      !!promotion &&
      promotion.budgetCents > 0 &&
      !promotion.refundedAt &&
      !promotion.refundSkippedAt
    );
  }

  // Answers whether it was not known yet.
  private async undoRefund(
    db: Prisma.TransactionClient,
    refund: FailedRefund,
    paymentIntentId: string | null | undefined,
  ): Promise<boolean> {
    const recorded = await db.transaction.findUnique({
      where: { stripePaymentIntentId: refund.id },
      select: { id: true, promotionId: true, adPaymentId: true },
    });
    if (recorded) {
      const { count } = await db.transaction.updateMany({
        where: { id: recorded.id, status: { not: 'FAILED' } },
        data: { status: 'FAILED' },
      });
      if (count === 0) return false;
    }
    const { state, lost } = await bankSideOf(db, paymentIntentId);
    // Once the bank has taken its part, no end of the dispute is waited for.
    const isStopped =
      refund.failure_reason === REFUND_STOPPED_BY_DISPUTE && state !== 'LOST';
    // When the bank has left the payment with us already, it is due again at
    // once, and staff have nothing to answer.
    const isDue = isStopped && state === 'RELEASED';
    const payment = paymentIntentId
      ? await this.paymentOf(paymentIntentId, db)
      : null;
    // The bank gave the buyer all of it back since: nothing is owed.
    if (state === 'LOST' && payment && !takenBackInPart(lost, payment)) {
      if (recorded?.adPaymentId) {
        // It was the bank's money, not this refund's.
        await db.adCampaignPayment.updateMany({
          where: { id: recorded.adPaymentId, refundId: refund.id },
          data: { refundedCents: null },
        });
      }
      return false;
    }
    const promotionId = recorded?.promotionId ?? refund.metadata?.promotionId;
    if (!promotionId) {
      // The refund of a campaign does not name it: its payment does.
      const adPaymentId = recorded?.adPaymentId ?? payment?.adPaymentId;
      return adPaymentId
        ? undoAdRefund(db, adPaymentId, {
            refundId: refund.id,
            recorded: !!recorded,
            isStopped,
            isDue,
          })
        : true;
    }
    const { count } = await db.promotion.updateMany({
      where: {
        id: promotionId,
        // One not written down says nothing of a refund made since by hand,
        // nor of what staff were told before.
        ...(!recorded && { refundedAt: null, refundSkippedAt: null }),
      },
      data: {
        refundedAt: null,
        refundConfirmedAt: null,
        refundClaimedAt: null,
        ...(isDue
          ? {
              refundAttempts: null,
              refundSkippedAt: null,
              refundSkippedReason: null,
            }
          : {
              refundSkippedAt: new Date(),
              // One a dispute stopped is due again if the bank leaves the
              // payment with us.
              refundSkippedReason: refundFailedReason(isStopped),
            }),
      },
    });
    if (count > 0) return !isDue;
    // Settled already, unless the promotion was erased since.
    const known = await db.promotion.findUnique({
      where: { id: promotionId },
      select: { id: true },
    });
    return known === null;
  }

  // The payment counts again what the refund had taken off it: answers how
  // much it counted before. Of one the bank took back in a dispute, only what
  // it left counts, and one it still disputes is held.
  private async lowerRefunded(
    db: Prisma.TransactionClient,
    paymentIntentId: string,
    refundedCents: number,
  ): Promise<number> {
    const payment = await this.paymentOf(paymentIntentId, db);
    const beforeCents = payment?.refundedCents ?? 0;
    if (!payment || beforeCents <= refundedCents) return beforeCents;
    const bank = await bankSideOf(db, paymentIntentId);
    const { status, takenBackCents } =
      bank.state === 'LOST'
        ? ledgerOfLost(bank, { ...payment, refundedCents })
        : {
            status:
              bank.state === 'OPEN'
                ? ('DISPUTED' as const)
                : ('COMPLETED' as const),
            takenBackCents: 0,
          };
    await db.transaction.update({
      where: { id: payment.id },
      data: {
        refundedCents,
        ...(payment.status === 'REFUNDED' &&
          status !== 'REFUNDED' && { status }),
        ...(payment.takenBackCents !== takenBackCents && { takenBackCents }),
      },
    });
    return beforeCents;
  }

  private async applyRefund(
    db: Prisma.TransactionClient,
    paymentIntentId: string,
    charge: StripeRefundedCharge,
    refunded: number,
  ): Promise<void> {
    const tx = await this.paymentOf(paymentIntentId, db);
    if (!tx) {
      if (isOneTimeCheckoutType(charge.metadata?.type)) {
        throw new Error(
          `Payment ${paymentIntentId} was refunded before it was recorded`,
        );
      }
      return;
    }
    // A charge that never completed on our side has nothing to refund.
    // Marking it REFUNDED would misrepresent money that was never captured.
    if (tx.status === 'FAILED') {
      this.logger.warn(
        `Received a refund for Transaction ${tx.id} (paymentIntent ${paymentIntentId}) which is already FAILED. Skipping status transition.`,
      );
      return;
    }

    // The provider's figure is the total refunded so far, and its notices
    // can arrive out of order: an older, lower total never lowers it.
    const full = refunded >= (charge.amount ?? tx.amount);
    const refundedCents = Math.max(
      full ? tx.amount : refunded,
      tx.refundedCents ?? 0,
    );
    // Of one the bank took back in part, the refund may give back the rest.
    const takenBackCents = Math.min(
      tx.takenBackCents,
      tx.amount - refundedCents,
    );
    const isGone =
      full ||
      (takenBackCents > 0 && refundedCents + takenBackCents >= tx.amount);
    const data = {
      ...(isGone &&
        tx.status !== 'REFUNDED' && { status: 'REFUNDED' as const }),
      ...(refundedCents > (tx.refundedCents ?? 0) && { refundedCents }),
      ...(takenBackCents < tx.takenBackCents && { takenBackCents }),
    };
    if (Object.keys(data).length > 0) {
      await db.transaction.update({ where: { id: tx.id }, data });
    }
    if (full && tx.adPaymentId) {
      await followAdPayment(db, tx.adPaymentId, 'refunded');
    }
    if (full && tx.promotionId) {
      await this.endRefundedPromotion(db, tx.promotionId);
    }
    await followHandRefund(db, tx.id, tx.refundedCents ?? 0);
  }

  // Nobody pays any more for a promotion whose payment was given back whole,
  // by a refund or by the bank: it is not shown. Whose refund it was, the
  // app's or one made by hand, is for the job that refunds cancelled
  // promotions to find out and record.
  private async endRefundedPromotion(
    db: Prisma.TransactionClient,
    promotionId: string,
  ): Promise<void> {
    await db.promotion.updateMany({
      where: {
        id: promotionId,
        status: { in: ['ACTIVE', 'PAUSED'] },
      },
      data: { status: 'CANCELLED' },
    });
  }

  // Where a payment stands with the bank, whose disputes can be several: one
  // lost weighs more than one open, and one open more than one released.
  // Whether the bank took back less than what was left of it, and what its
  // line in the ledger says once one is lost.
  private async disputesOf(
    db: Prisma.TransactionClient,
    stripePaymentIntentId: string,
    payment: { amount: number; refundedCents: number; currency: string },
    stripeDisputeId: string,
    own: string,
  ): Promise<{
    status: string;
    lostInPart: boolean;
    ledger: ReturnType<typeof ledgerOfLost>;
  }> {
    const mirrored = await db.paymentDispute.findMany({
      where: { stripePaymentIntentId },
      select: {
        stripeDisputeId: true,
        status: true,
        amountCents: true,
        currency: true,
      },
    });
    const lost: BankSide['lost'] = mirrored.filter(
      (dispute) => dispute.status === 'lost',
    );
    const statuses = [
      own,
      ...mirrored
        .filter(
          (dispute) =>
            dispute.stripeDisputeId !== stripeDisputeId &&
            !dispute.status.startsWith('warning_'),
        )
        .map((dispute) => dispute.status),
    ];
    const open = statuses.find(
      (status) => status !== 'lost' && !RELEASED_DISPUTE_STATUSES.has(status),
    );
    return {
      status: statuses.find((status) => status === 'lost') ?? open ?? own,
      lostInPart: takenBackInPart(lost, payment),
      ledger: ledgerOfLost({ lost, isOpen: open !== undefined }, payment),
    };
  }

  // What the bank does to the promotion a payment paid for: disputed, the
  // promotion is not shown; released, it goes on where it was; lost, nobody
  // pays for it any more and it is over. When the bank took back only a part,
  // it is left to staff to work out what else to give back: answers whether
  // they have to be told.
  private async followPromotionDispute(
    db: Prisma.TransactionClient,
    promotionId: string,
    status: string,
    lostInPart: boolean,
  ): Promise<boolean> {
    if (RELEASED_DISPUTE_STATUSES.has(status)) {
      await db.promotion.updateMany({
        where: { id: promotionId, disputedAt: { not: null } },
        data: { disputedAt: null },
      });
      // The provider refuses a refund while the bank disputes the payment:
      // one given up for that is due again.
      await db.promotion.updateMany({
        where: {
          id: promotionId,
          refundedAt: null,
          refundSkippedReason: STOPPED_BY_DISPUTE,
        },
        data: {
          refundAttempts: null,
          refundSkippedAt: null,
          refundSkippedReason: null,
        },
      });
      return false;
    }
    await db.promotion.updateMany({
      where: { id: promotionId, disputedAt: null },
      data: { disputedAt: new Date() },
    });
    if (status !== 'lost') return false;
    await this.endRefundedPromotion(db, promotionId);
    if (!lostInPart) {
      // All of it is with the buyer: staff have nothing to give back by hand.
      await db.promotion.updateMany({
        where: { id: promotionId, ...LEFT_TO_STAFF },
        data: {
          refundAttempts: null,
          refundSkippedAt: null,
          refundSkippedReason: null,
        },
      });
      return false;
    }
    const { count } = await db.promotion.updateMany({
      where: { id: promotionId, ...REST_UNSETTLED },
      data: {
        refundSkippedAt: new Date(),
        refundSkippedReason: 'disputed_in_part',
      },
    });
    return count > 0;
  }

  // What a dispute does to its payment, once the dispute is mirrored. Open,
  // the payment is held: it counts nowhere. Released, it counts again. Lost, it
  // is REFUNDED, or keeps what the bank left of it. An inquiry, which the bank
  // opens before any dispute, changes nothing. The mirrored row holds the
  // latest state, so a notice arriving late never reopens a closed dispute.
  async applyDisputeToPayment(dispute: StripeDisputePayload): Promise<void> {
    const paymentIntentId = stripeId(dispute.payment_intent);
    if (!dispute?.id || !paymentIntentId) {
      return;
    }
    const { id, status } = dispute;
    // The state is read once the payment is held, so of two notices at the
    // same moment the later state is the one that stays.
    const toRefund = await this.prisma.$transaction(async (db) => {
      await holdPayment(db, paymentIntentId);
      return this.applyHeldDispute(db, id, paymentIntentId, status);
    });
    // Told once it is written, never of what was rolled back.
    if (toRefund) this.askToRefundTheRest(toRefund);
  }

  private askToRefundTheRest({ kind, id }: PartlyLost): void {
    const message = `A dispute of the payment of ${kind} ${id} is over; staff must check what is left to refund of its unspent budget`;
    this.logger.error(message);
    Sentry.captureMessage(message, {
      level: 'warning',
      tags: { area: `${kind}-unspent-refund` },
      fingerprint: [`${kind}-unspent-refund-skipped`, id],
    });
  }

  // What the bank decides is applied when its notice comes. One that was
  // written down and changed nothing is made up for here; of one that never
  // came, nothing is known.
  @Cron(CronExpression.EVERY_HOUR)
  async applyMissedDisputes(): Promise<void> {
    const missed = [
      ...(await this.lostNotFollowed()),
      ...(await this.lostNotCounted()),
      ...(await this.heldForNothing()),
    ];
    for (const { stripeDisputeId, stripePaymentIntentId, status } of missed) {
      try {
        await this.applyDisputeToPayment({
          id: stripeDisputeId,
          payment_intent: stripePaymentIntentId,
          status,
        });
      } catch (error) {
        this.logger.error(
          `Dispute ${stripeDisputeId} could not be applied`,
          error,
        );
      }
    }
  }

  // The lost disputes whose promotion or advertising payment goes on as if
  // the money were still ours.
  private async lostNotFollowed(): Promise<MissedDispute[]> {
    const lost = await this.prisma.paymentDispute.findMany({
      where: { status: 'lost', stripePaymentIntentId: { not: null } },
      select: MISSED_DISPUTE_SELECT,
    });
    if (lost.length === 0) return [];
    const payments = await this.prisma.transaction.findMany({
      where: {
        stripePaymentIntentId: {
          in: lost.flatMap((dispute) => dispute.stripePaymentIntentId ?? []),
        },
        OR: [{ promotionId: { not: null } }, { adPaymentId: { not: null } }],
      },
      select: {
        stripePaymentIntentId: true,
        promotionId: true,
        adPaymentId: true,
        amount: true,
        refundedCents: true,
        currency: true,
      },
    });
    const [promotions, adPayments] = await Promise.all([
      this.prisma.promotion.findMany({
        where: {
          id: { in: payments.flatMap(({ promotionId }) => promotionId ?? []) },
          OR: [
            { status: { in: ['ACTIVE', 'PAUSED'] } },
            { disputedAt: null },
            REST_UNSETTLED,
            LEFT_TO_STAFF,
          ],
        },
        select: {
          id: true,
          status: true,
          disputedAt: true,
          budgetCents: true,
          refundedAt: true,
          refundSkippedAt: true,
          refundSkippedReason: true,
        },
      }),
      this.prisma.adCampaignPayment.findMany({
        where: {
          id: { in: payments.flatMap(({ adPaymentId }) => adPaymentId ?? []) },
          closedAt: null,
          OR: [
            { refundSkippedAt: null },
            { refundSkippedReason: STOPPED_BY_DISPUTE },
          ],
        },
        select: { id: true },
      }),
    ]);
    const running = new Set<string>(adPayments.map(({ id }) => id));
    const found = new Map(
      promotions.map((promotion) => [promotion.id, promotion]),
    );
    return payments.flatMap((payment) => {
      const disputes = lost.filter(
        (one) => one.stripePaymentIntentId === payment.stripePaymentIntentId,
      );
      if (running.has(payment.adPaymentId ?? '')) return disputes.slice(0, 1);
      const promotion = found.get(payment.promotionId ?? '');
      if (!promotion) return [];
      const isOver =
        promotion.disputedAt !== null &&
        promotion.status !== 'ACTIVE' &&
        promotion.status !== 'PAUSED';
      if (!isOver) return disputes.slice(0, 1);
      // Over already. Staff are to be asked for the rest when the bank took
      // back a part, and for nothing when it took back all of it.
      if (promotion.refundedAt) return [];
      const { refundSkippedAt, refundSkippedReason: reason } = promotion;
      const isPending = takenBackInPart(disputes, payment)
        ? promotion.budgetCents > 0 &&
          (!refundSkippedAt || (!!reason && isStoppedByDispute(reason)))
        : !!refundSkippedAt;
      return isPending ? disputes.slice(0, 1) : [];
    });
  }

  // One lost dispute of each payment whose line in the ledger does not say
  // what the bank took back of it.
  private async lostNotCounted(): Promise<MissedDispute[]> {
    const lost = await this.prisma.paymentDispute.findMany({
      where: {
        status: 'lost',
        stripePaymentIntentId: { not: null },
        amountCents: { gt: 0 },
      },
      select: MISSED_DISPUTE_SELECT,
    });
    if (lost.length === 0) return [];
    const payments = await this.prisma.transaction.findMany({
      where: {
        stripePaymentIntentId: {
          in: lost.flatMap((dispute) => dispute.stripePaymentIntentId ?? []),
        },
        takenBackCents: 0,
        status: { not: 'FAILED' },
      },
      select: {
        stripePaymentIntentId: true,
        status: true,
        amount: true,
        refundedCents: true,
        takenBackCents: true,
        createdAt: true,
      },
    });
    return payments.flatMap((payment) =>
      // Of one refunded whole, nothing is left for the bank to have taken.
      payment.refundedCents < payment.amount && !mayHideRefunds(payment)
        ? lost
            .filter(
              (one) =>
                one.stripePaymentIntentId === payment.stripePaymentIntentId,
            )
            .slice(0, 1)
        : [],
    );
  }

  // One dispute of each payment still held though the bank has decided all of
  // them: nothing would ever let go of its money. Not when one ended before
  // it counted: that is usually with a refund, which only the provider tells.
  private async heldForNothing(): Promise<MissedDispute[]> {
    const held = await this.prisma.transaction.findMany({
      where: { status: 'DISPUTED', stripePaymentIntentId: { not: null } },
      select: { stripePaymentIntentId: true },
    });
    if (held.length === 0) return [];
    const disputes = await this.prisma.paymentDispute.findMany({
      where: {
        stripePaymentIntentId: {
          in: held.flatMap((payment) => payment.stripePaymentIntentId ?? []),
        },
        NOT: { status: { startsWith: 'warning_' } },
      },
      select: MISSED_DISPUTE_SELECT,
    });
    return held.flatMap(({ stripePaymentIntentId }) => {
      const own = disputes.filter(
        (one) => one.stripePaymentIntentId === stripePaymentIntentId,
      );
      return own.every(({ status }) => status === 'won' || status === 'lost')
        ? own.slice(0, 1)
        : [];
    });
  }

  private async applyHeldDispute(
    db: Prisma.TransactionClient,
    stripeDisputeId: string,
    paymentIntentId: string,
    told: string | undefined,
  ): Promise<PartlyLost | null> {
    const mirrored = await db.paymentDispute.findUnique({
      where: { stripeDisputeId },
      select: { status: true },
    });
    const own = mirrored?.status ?? told ?? '';
    if (own.startsWith('warning_')) {
      return null;
    }
    const tx = await this.paymentOf(paymentIntentId, db);
    if (!tx) {
      return null;
    }
    // A dispute mirrored before its payment was recorded is tied to it now.
    await db.paymentDispute.updateMany({
      where: { stripeDisputeId, transactionId: null },
      data: { transactionId: tx.id },
    });

    const { status, lostInPart, ledger } = await this.disputesOf(
      db,
      paymentIntentId,
      tx,
      stripeDisputeId,
      own,
    );
    const released = RELEASED_DISPUTE_STATUSES.has(status);
    let toRefund: PartlyLost | null = null;
    if (
      tx.adPaymentId &&
      (await followAdPayment(
        db,
        tx.adPaymentId,
        released ? 'won' : status === 'lost' ? 'lost' : 'disputed',
        lostInPart,
      ))
    ) {
      toRefund = { kind: 'ad-payment', id: tx.adPaymentId };
    }
    if (
      tx.promotionId &&
      (await this.followPromotionDispute(
        db,
        tx.promotionId,
        status,
        lostInPart,
      ))
    ) {
      toRefund = { kind: 'promotion', id: tx.promotionId };
    }

    if (released) {
      if (tx.takenBackCents > 0) {
        // Lost before, and decided for us since: it is all with us again, but
        // for what was refunded.
        await db.transaction.update({
          where: { id: tx.id },
          data: {
            takenBackCents: 0,
            ...(tx.refundedCents < tx.amount && {
              status: 'COMPLETED' as const,
            }),
          },
        });
        return toRefund;
      }
      await db.transaction.updateMany({
        where: { id: tx.id, status: 'DISPUTED' },
        data: { status: 'COMPLETED' },
      });
      return toRefund;
    }

    if (status === 'lost') {
      const isWritten =
        tx.status === ledger.status &&
        tx.takenBackCents === ledger.takenBackCents;
      if (tx.status !== 'FAILED' && !isWritten && !mayHideRefunds(tx)) {
        await db.transaction.update({ where: { id: tx.id }, data: ledger });
      }
      return toRefund;
    }

    await db.transaction.updateMany({
      where: { id: tx.id, status: 'COMPLETED' },
      data: { status: 'DISPUTED' },
    });
    return toRefund;
  }

  // Mirrors a dispute as the payment provider reports it: created, updated
  // or closed. One row per dispute; the provider stays the source of truth.
  // `findCustomerId` reads who was charged from the provider; it is asked
  // only when the account that paid is not known any other way.
  async syncDispute(
    dispute: StripeDisputePayload,
    findCustomerId?: () => Promise<string | undefined>,
  ): Promise<void> {
    if (!dispute?.id || typeof dispute.amount !== 'number') {
      this.logger.warn('Dispute webhook missing the dispute id or amount');
      return;
    }

    const existing = await this.prisma.paymentDispute.findUnique({
      where: { stripeDisputeId: dispute.id },
      select: { status: true, userId: true },
    });
    const status = dispute.status ?? 'unknown';
    const closed = CLOSED_DISPUTE_STATUSES.has(status);
    // Webhooks can arrive out of order: an older update must not reopen a
    // dispute the provider has already closed.
    if (existing && CLOSED_DISPUTE_STATUSES.has(existing.status) && !closed) {
      return;
    }

    const paymentIntentId = stripeId(dispute.payment_intent);
    const transaction = paymentIntentId
      ? await this.prisma.transaction.findUnique({
          where: { stripePaymentIntentId: paymentIntentId },
          select: { id: true, senderId: true },
        })
      : null;
    const dueBy = dispute.evidence_details?.due_by;
    const userId =
      transaction?.senderId ??
      existing?.userId ??
      (await this.accountOfCustomer(await findCustomerId?.()));

    const data = {
      stripeChargeId: stripeId(dispute.charge) ?? null,
      stripePaymentIntentId: paymentIntentId ?? null,
      transactionId: transaction?.id ?? null,
      // An account that is known is never emptied by a later notice.
      ...(userId && { userId }),
      amountCents: dispute.amount,
      currency: (dispute.currency ?? 'eur').toUpperCase(),
      reason: dispute.reason ?? 'general',
      status,
      evidenceDueBy: !closed && dueBy ? new Date(dueBy * 1000) : null,
      closedAt: closed ? new Date() : null,
    };

    const made = {
      stripeDisputeId: dispute.id,
      openedAt: dispute.created ? new Date(dispute.created * 1000) : new Date(),
      ...data,
    };
    if (closed) {
      await this.prisma.paymentDispute.upsert({
        where: { stripeDisputeId: dispute.id },
        create: made,
        update: data,
      });
      return;
    }
    if (!existing) {
      await this.prisma.paymentDispute.upsert({
        where: { stripeDisputeId: dispute.id },
        create: made,
        update: {},
      });
    }
    // Another notice may have written it since it was read: closed, it stays
    // closed, and an inquiry never takes the place of a dispute.
    await this.prisma.paymentDispute.updateMany({
      where: {
        stripeDisputeId: dispute.id,
        status: {
          notIn: [...CLOSED_DISPUTE_STATUSES],
          ...(status.startsWith('warning_') && { startsWith: 'warning_' }),
        },
      },
      data,
    });
  }

  private async accountOfCustomer(
    customerId: string | undefined,
  ): Promise<string | undefined> {
    if (!customerId) return undefined;
    const user = await this.prisma.user.findUnique({
      where: { stripeCustomerId: customerId },
      select: { id: true },
    });
    return user?.id;
  }

  // The payment a provider payment intent made, with what a refund or a
  // dispute needs of it.
  private paymentOf(paymentIntentId: string, db: Prisma.TransactionClient) {
    return db.transaction.findUnique({
      where: { stripePaymentIntentId: paymentIntentId },
      select: {
        id: true,
        status: true,
        amount: true,
        currency: true,
        refundedCents: true,
        takenBackCents: true,
        createdAt: true,
        adPaymentId: true,
        promotionId: true,
      },
    });
  }
}
