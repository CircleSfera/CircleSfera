import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Prisma } from '@prisma/client';
import * as Sentry from '@sentry/nestjs';
import {
  type BankSide,
  ledgerOfLost,
  RELEASED_DISPUTE_STATUSES,
  takenBackInPart,
} from '../common/payments/payment-disputes.js';
import {
  isStoppedByDispute,
  STOPPED_BY_DISPUTE,
} from '../common/payments/refund-errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { followAdPayment } from './ad-campaign-checkout.js';
import {
  endRefundedPromotion,
  holdPayment,
  paymentOf,
  stripeId,
} from './one-time-payments.js';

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

// What a dispute of a payment, a plan invoice's included, does to what was sold
// and to the ledger.
@Injectable()
export class DisputeEventsService {
  private readonly logger = new Logger(DisputeEventsService.name);

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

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
    await endRefundedPromotion(db, promotionId);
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
    const tx = await paymentOf(paymentIntentId, db);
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
    if (!existing) {
      // Several notices of a new dispute may arrive at once: one of them
      // writes the row, and the others find it there.
      await this.prisma.paymentDispute.createMany({
        data: [made],
        skipDuplicates: true,
      });
    }
    if (closed) {
      await this.prisma.paymentDispute.updateMany({
        where: { stripeDisputeId: dispute.id },
        data,
      });
      return;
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
}
