import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import * as Sentry from '@sentry/nestjs';
import type Stripe from 'stripe';
import { followHandRefund } from '../common/payments/hand-refunds.js';
import {
  bankSideOf,
  ledgerOfLost,
  takenBackInPart,
} from '../common/payments/payment-disputes.js';
import { refundFailedReason } from '../common/payments/refund-errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { REFUND_STOPPED_BY_DISPUTE } from '../stripe/stripe-refunds.service.js';
import { followAdPayment, undoAdRefund } from './ad-campaign-checkout.js';
import {
  endRefundedPromotion,
  holdPayment,
  isOneTimeCheckoutType,
  paymentOf,
  stripeId,
} from './one-time-payments.js';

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

// What a refund of a payment, made or failed, does to what was sold and to the
// ledger.
@Injectable()
export class RefundEventsService {
  private readonly logger = new Logger(RefundEventsService.name);

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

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
      const payment = await paymentOf(paymentIntentId, db);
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
      ? await paymentOf(paymentIntentId, db)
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
    const payment = await paymentOf(paymentIntentId, db);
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
    const tx = await paymentOf(paymentIntentId, db);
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
      await endRefundedPromotion(db, tx.promotionId);
    }
    await followHandRefund(db, tx.id, tx.refundedCents ?? 0);
  }
}
