import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Prisma } from '@prisma/client';
import * as Sentry from '@sentry/nestjs';
import { closeAdPayments, ENDED_AD_CAMPAIGN } from '../common/ads/ad-refund.js';
import {
  holdAdCampaign,
  LIVE_AD_PAYMENT,
  RUNNING_AD_CAMPAIGN,
} from '../common/ads/ad-review.js';
import { bankSideOf } from '../common/payments/payment-disputes.js';
import {
  errorCode,
  refundFailedReason,
  refusedForGood,
  staffTask,
} from '../common/payments/refund-errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type CreditedRefund,
  RefundedOutsideError,
  StripeService,
} from '../stripe/stripe.service.js';
import { dayOf } from './ad-schedule.js';

// How long a try holds a refund: one that stopped half-way is taken over.
const CLAIM_MS = 10 * 60_000;

// How many payments one run refunds, and how many campaigns it closes.
const BATCH = 50;

// The tries of a refund that keeps failing before staff make it by hand: a
// day of them, well within the days the refund is promised in.
const TRIES = 48;

// What is still to be given back, and nobody gave up.
const DUE = {
  refundBudgetCents: { gt: 0 },
  closedAt: null,
  refundSkippedAt: null,
} satisfies Prisma.AdCampaignPaymentWhereInput;

const DUE_SELECT = {
  id: true,
  userId: true,
  refundBudgetCents: true,
  refundAttempts: true,
  checkoutSessionId: true,
} satisfies Prisma.AdCampaignPaymentSelect;

type DuePayment = Prisma.AdCampaignPaymentGetPayload<{
  select: typeof DUE_SELECT;
}>;

// Gives back what a campaign did not spend once it is over, with its VAT and
// its credit note: nobody asks for it. Also a payment its campaign could not
// take. How much of each payment is written first (closeAdPayments) and never
// changes; each is then refunded once, whoever tries: claimed here, and found
// at the provider if it was made already.
@Injectable()
export class AdRefundsService {
  private readonly logger = new Logger(AdRefundsService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StripeService) private readonly stripe: StripeService,
  ) {}

  @Cron(CronExpression.EVERY_30_MINUTES)
  async refundWhatIsDue(): Promise<void> {
    await this.endByDate();
    await this.closeEnded();
    const due = await this.prisma.adCampaignPayment.findMany({
      where: DUE,
      // The ones tried longest ago first: one that keeps failing never holds
      // up the others.
      orderBy: { updatedAt: 'asc' },
      take: BATCH,
      select: { id: true },
    });
    for (const { id } of due) await this.refund(id);
  }

  // What a campaign that has just ended is owed, at once.
  async refundCampaign(campaignId: string): Promise<void> {
    const due = await this.prisma.adCampaignPayment.findMany({
      where: { campaignId, ...DUE },
      select: { id: true },
    });
    for (const { id } of due) await this.refund(id);
  }

  // A campaign is over once the last day of all its ad sets is, in universal
  // time, whether it was shown, paused or never reviewed.
  private async endByDate(): Promise<void> {
    await this.prisma.adCampaign.updateMany({
      where: {
        status: { in: [...RUNNING_AD_CAMPAIGN] },
        adSets: { none: { endsOn: { gte: dayOf(new Date()) } } },
      },
      data: { status: 'COMPLETED' },
    });
  }

  // Works out what is given back of the ones that are over, and of one that is
  // a draft again after an appeal because only part of what paid for it was
  // left. Those whose payment the bank disputes too: the refund itself waits
  // for the bank.
  private async closeEnded(): Promise<void> {
    const over = {
      status: { in: [...ENDED_AD_CAMPAIGN, 'DRAFT'] },
      payments: { some: LIVE_AD_PAYMENT },
    } satisfies Prisma.AdCampaignWhereInput;
    const ended = await this.prisma.adCampaign.findMany({
      where: over,
      orderBy: { updatedAt: 'asc' },
      take: BATCH,
      select: { id: true },
    });
    for (const { id } of ended) {
      try {
        await this.prisma.$transaction(async (tx) => {
          await holdAdCampaign(tx, id);
          // An appeal may have brought it back meanwhile.
          const still = await tx.adCampaign.findFirst({
            where: { id, ...over },
            select: { id: true },
          });
          if (still) await closeAdPayments(tx, id);
        });
      } catch (error) {
        this.logger.error(`Ad campaign ${id} could not be closed`, error);
      }
    }
  }

  // Never throws: what fails is tried again later, or left to staff.
  private async refund(paymentId: string): Promise<void> {
    const claimedAt = new Date();
    try {
      const { count } = await this.prisma.adCampaignPayment.updateMany({
        where: {
          id: paymentId,
          ...DUE,
          OR: [
            { refundClaimedAt: null },
            {
              refundClaimedAt: {
                lt: new Date(claimedAt.getTime() - CLAIM_MS),
              },
            },
          ],
        },
        data: { refundClaimedAt: claimedAt },
      });
      if (count === 0) return;
      const payment = await this.prisma.adCampaignPayment.findUniqueOrThrow({
        where: { id: paymentId },
        select: DUE_SELECT,
      });
      await this.refundClaimed(payment, claimedAt);
    } catch (error) {
      // The claim runs out on its own, and the next try finds what was made.
      this.logger.error(`Ad payment ${paymentId} was not refunded`, error);
    }
  }

  private async refundClaimed(
    payment: DuePayment,
    claimedAt: Date,
  ): Promise<void> {
    const ledger = await this.prisma.transaction.findFirst({
      where: { adPaymentId: payment.id, amount: { gt: 0 } },
      select: { status: true, stripePaymentIntentId: true },
    });
    // Read of the disputes too: a payment refunded already is not marked as
    // disputed.
    const { state } = await bankSideOf(
      this.prisma,
      ledger?.stripePaymentIntentId,
    );
    if (ledger?.status === 'DISPUTED' || state === 'OPEN' || state === 'LOST') {
      // It waits for the bank, or for what it decided to be applied, without
      // counting as a try.
      await this.release(payment.id, claimedAt, {});
      return;
    }
    let made: CreditedRefund;
    try {
      made = await this.stripe.refundWithCreditNote({
        // Written with the payment when it is paid.
        checkoutSessionId: payment.checkoutSessionId ?? '',
        amountBeforeTaxCents: payment.refundBudgetCents ?? 0,
        memo: 'Presupuesto no gastado / Budget not spent',
        // The provider answers the same to the same key for a day, errors
        // included: each try that failed gives way to a new one.
        idempotencyKey: `ad-refund-${payment.id}-${payment.refundAttempts ?? 0}`,
        metadata: { adPaymentId: payment.id, type: 'ad-unspent' },
        oncePer: 'adPaymentId',
      });
    } catch (error) {
      if (error instanceof RefundedOutsideError) {
        // Given back whole by hand, nothing more is owed.
        if (error.inFull) {
          await this.release(payment.id, claimedAt, { closedAt: new Date() });
        } else {
          await this.leaveToStaff(payment, claimedAt, 'refunded_outside');
        }
        return;
      }
      const tries = (payment.refundAttempts ?? 0) + 1;
      if (refusedForGood(error) || tries >= TRIES) {
        await this.leaveToStaff(payment, claimedAt, errorCode(error));
        return;
      }
      this.logger.error(
        `Ad payment ${payment.id} was not refunded (try ${tries})`,
        error,
      );
      // The claim stays until it runs out: what the provider was asked for may
      // still be under way.
      await this.release(payment.id, claimedAt, {
        refundAttempts: tries,
        refundClaimedAt: claimedAt,
      });
      return;
    }
    if (made.status === 'succeeded') {
      await this.record(payment, made);
    } else if (made.status === 'failed' || made.status === 'canceled') {
      // The card may no longer exist: a bank transfer gives it back.
      // One a dispute stopped waits for the bank, unless it has decided.
      await this.leaveToStaff(
        payment,
        claimedAt,
        refundFailedReason(made.isStopped && state !== 'RELEASED'),
        made,
      );
    } else {
      // Asked for, and the bank has not given it back yet: it may still
      // fail. A later run finds the same one and how it ended.
      await this.release(payment.id, claimedAt, {
        creditNoteId: made.creditNoteId,
        refundId: made.refundId,
      });
    }
  }

  // The payment closed and the refund's line in the ledger, together or not
  // at all: when it fails, the next try finds the same refund at the provider
  // and writes it.
  private async record(
    payment: DuePayment,
    made: CreditedRefund,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const written = await tx.transaction.findUnique({
        where: { stripePaymentIntentId: made.refundId },
        select: { id: true },
      });
      if (!written) {
        await tx.transaction.create({
          data: {
            type: 'AD_CAMPAIGN_PAYMENT',
            amount: -made.totalCents,
            vatCents: made.vatCents > 0 ? -made.vatCents : 0,
            currency: made.currency.toUpperCase(),
            status: 'REFUNDED',
            senderId: payment.userId,
            adPaymentId: payment.id,
            description: 'Ad campaign refund',
            stripePaymentIntentId: made.refundId,
          },
        });
      }
      await tx.adCampaignPayment.update({
        where: { id: payment.id },
        data: {
          closedAt: new Date(),
          refundClaimedAt: null,
          refundedCents: made.totalCents,
          creditNoteId: made.creditNoteId,
          refundId: made.refundId,
        },
      });
    });
  }

  private async release(
    id: string,
    claimedAt: Date,
    data: Prisma.AdCampaignPaymentUpdateManyMutationInput,
  ): Promise<number> {
    const { count } = await this.prisma.adCampaignPayment.updateMany({
      where: { id, refundClaimedAt: claimedAt },
      data: { refundClaimedAt: null, ...data },
    });
    return count;
  }

  // Not tried again: kept with why, and staff told once, to give it back by
  // hand.
  private async leaveToStaff(
    { id }: DuePayment,
    claimedAt: Date,
    reason: string,
    failed?: CreditedRefund,
  ): Promise<void> {
    const count = await this.release(id, claimedAt, {
      ...(failed && {
        creditNoteId: failed.creditNoteId,
        refundId: failed.refundId,
      }),
      refundSkippedAt: new Date(),
      refundSkippedReason: reason,
    });
    if (count === 0) return;
    const message = `Ad payment ${id} could not be refunded (${reason}); ${staffTask(reason)}`;
    this.logger.error(message);
    Sentry.captureMessage(message, {
      level: 'error',
      tags: { area: 'ad-refund' },
      fingerprint: ['ad-refund-skipped', id],
    });
  }
}
