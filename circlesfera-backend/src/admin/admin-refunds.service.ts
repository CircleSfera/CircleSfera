import {
  ErrorCode,
  type HandRefundKind,
  type HandRefundReason,
} from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import { AdminAction, type Prisma } from '@prisma/client';
import { unspentWithVat } from '../common/ads/ad-refund.js';
import { AppException } from '../common/errors/app.exception.js';
import {
  closeLeft,
  owedByHand,
  PAID_SELECT,
  TRANSFER_LINE,
  transferredFor,
} from '../common/payments/hand-refunds.js';
import {
  type BankSide,
  bankSideFrom,
  bankSideOf,
} from '../common/payments/payment-disputes.js';
import {
  isStoppedByDispute,
  NOTHING_WAS_OWED,
  VIEWS_NOT_REAL,
} from '../common/payments/refund-errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { SettleRefundDto } from './dto/admin-refunds.dto.js';

export interface HandRefund {
  kind: HandRefundKind;
  id: string;
  // The most that is owed, VAT included: what was not spent less what was
  // refunded already, or what is left of the payment when that is less.
  amountCents: number;
  // What the provider refunded of the payment, and what the bank took back.
  refundedCents: number;
  // What staff sent already by transfer, when it was not all.
  transferredCents: number;
  takenBackCents: number;
  currency: string;
  reason: HandRefundReason;
  // Not while the bank decides a dispute of the payment.
  canSettle: boolean;
  // When it was left to staff.
  since: Date;
  // Null once the account is erased.
  payer: { id: string; email: string } | null;
  // The payment at the provider, for staff to look at it there.
  stripePaymentIntentId: string | null;
}

// Left to staff, and nobody has settled it yet.
const PROMOTIONS_BY_HAND = {
  refundSkippedAt: { not: null },
  refundedAt: null,
  budgetCents: { gt: 0 },
} satisfies Prisma.PromotionWhereInput;

const AD_PAYMENTS_BY_HAND = {
  refundSkippedAt: { not: null },
  closedAt: null,
  refundBudgetCents: { gt: 0 },
} satisfies Prisma.AdCampaignPaymentWhereInput;

const PAYER = { select: { id: true, email: true } } as const;

const PROMOTION_SELECT = {
  id: true,
  budgetCents: true,
  currency: true,
  refundSkippedAt: true,
  refundSkippedReason: true,
  refundWaivedCents: true,
  user: PAYER,
} satisfies Prisma.PromotionSelect;

const AD_PAYMENT_SELECT = {
  id: true,
  budgetCents: true,
  totalCents: true,
  refundBudgetCents: true,
  currency: true,
  refundSkippedAt: true,
  refundSkippedReason: true,
  refundWaivedCents: true,
  user: PAYER,
} satisfies Prisma.AdCampaignPaymentSelect;

function reasonOf(
  code: string | null,
  bank: BankSide,
  givenCents: number,
): HandRefundReason {
  if (bank.isOpen) return 'WAITING_BANK';
  // Stopped by a dispute whose end was not told yet.
  if (code && isStoppedByDispute(code)) return 'WAITING_BANK';
  if (bank.lost.length > 0) return 'DISPUTED_IN_PART';
  if (code === VIEWS_NOT_REAL) return 'VIEWS_NOT_REAL';
  return givenCents > 0 ? 'REFUNDED_OUTSIDE' : 'FAILED';
}

const settledAlready = () =>
  AppException.Conflict(
    ErrorCode.REFUND_ALREADY_SETTLED,
    'This refund was settled already',
  );

const waitsForBank = () =>
  AppException.Conflict(
    ErrorCode.REFUND_WAITS_FOR_BANK,
    'The bank has not decided the dispute of this payment yet',
  );

// Nothing is given back while the bank decides, nor more than what is owed,
// nor on another figure than the one staff saw: somebody else may have written
// down the same transfer.
function checkOwed(
  reason: string | null,
  bank: BankSide,
  owedCents: number,
  seenCents: number,
  amountCents: number,
): void {
  const isStopped = !!reason && isStoppedByDispute(reason);
  if (bank.isOpen || (isStopped && amountCents > 0)) throw waitsForBank();
  if (owedCents !== seenCents) {
    throw AppException.Conflict(
      ErrorCode.REFUND_OWED_CHANGED,
      'What is owed has changed',
    );
  }
  if (amountCents > owedCents) {
    throw AppException.BadRequest(
      ErrorCode.REFUND_ABOVE_OWED,
      'More than what is owed',
    );
  }
}

const idsOf = (
  rows: { kind: HandRefundKind; id: string }[],
  kind: HandRefundKind,
) => rows.filter((row) => row.kind === kind).map(({ id }) => id);

// The refunds the product could not make on its own, of promotions and of
// advertising campaigns: staff see them, give the money back some other way
// and write it down here, so nobody gives it back twice.
@Injectable()
export class AdminRefundsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async getRefunds(page = 1, limit = 20) {
    // Both lists are read up to the page asked for and put together: the one
    // waiting longest first.
    const upTo = {
      orderBy: [{ refundSkippedAt: 'asc' as const }, { id: 'asc' as const }],
      take: page * limit,
    };
    const [promotions, adPayments, promotionCount, adCount] = await Promise.all(
      [
        this.prisma.promotion.findMany({
          where: PROMOTIONS_BY_HAND,
          select: PROMOTION_SELECT,
          ...upTo,
        }),
        this.prisma.adCampaignPayment.findMany({
          where: AD_PAYMENTS_BY_HAND,
          select: AD_PAYMENT_SELECT,
          ...upTo,
        }),
        this.prisma.promotion.count({ where: PROMOTIONS_BY_HAND }),
        this.prisma.adCampaignPayment.count({ where: AD_PAYMENTS_BY_HAND }),
      ],
    );
    const rows = [
      ...promotions.map((promotion) => ({
        kind: 'PROMOTION' as const,
        id: promotion.id,
        amountCents: promotion.budgetCents - (promotion.refundWaivedCents ?? 0),
        currency: promotion.currency,
        code: promotion.refundSkippedReason,
        since: promotion.refundSkippedAt as Date,
        payer: promotion.user,
      })),
      ...adPayments.map((payment) => ({
        kind: 'AD_CAMPAIGN' as const,
        id: payment.id,
        amountCents: unspentWithVat(payment) - (payment.refundWaivedCents ?? 0),
        currency: payment.currency,
        code: payment.refundSkippedReason,
        since: payment.refundSkippedAt as Date,
        payer: payment.user,
      })),
    ]
      .sort((a, b) => a.since.getTime() - b.since.getTime())
      .slice((page - 1) * limit, page * limit);

    const paid = await this.prisma.transaction.findMany({
      where: {
        amount: { gt: 0 },
        OR: [
          { promotionId: { in: idsOf(rows, 'PROMOTION') } },
          { adPaymentId: { in: idsOf(rows, 'AD_CAMPAIGN') } },
        ],
      },
      select: PAID_SELECT,
    });
    const paidFor = new Map(
      paid.map((one) => [one.promotionId ?? one.adPaymentId, one]),
    );
    const transfers = await this.prisma.transaction.findMany({
      where: {
        ...TRANSFER_LINE,
        OR: [
          { promotionId: { in: idsOf(rows, 'PROMOTION') } },
          { adPaymentId: { in: idsOf(rows, 'AD_CAMPAIGN') } },
        ],
      },
      select: { promotionId: true, adPaymentId: true, amount: true },
    });
    const disputes = await this.prisma.paymentDispute.findMany({
      where: {
        stripePaymentIntentId: {
          in: paid.flatMap((one) => one.stripePaymentIntentId ?? []),
        },
      },
      select: {
        stripePaymentIntentId: true,
        status: true,
        amountCents: true,
        currency: true,
      },
    });
    const total = promotionCount + adCount;
    return {
      data: rows.map(({ code, amountCents, ...row }): HandRefund => {
        const payment = paidFor.get(row.id);
        const transferredCents = transfers
          .filter((one) => (one.promotionId ?? one.adPaymentId) === row.id)
          .reduce((sum, one) => sum - one.amount, 0);
        const stripePaymentIntentId = payment?.stripePaymentIntentId ?? null;
        const bank = bankSideFrom(
          disputes.filter(
            (one) =>
              stripePaymentIntentId !== null &&
              one.stripePaymentIntentId === stripePaymentIntentId,
          ),
        );
        return {
          ...row,
          amountCents: owedByHand(amountCents, transferredCents, payment, bank),
          refundedCents: payment?.refundedCents ?? 0,
          transferredCents,
          takenBackCents: bank.lost.reduce(
            (sum, one) => sum + one.amountCents,
            0,
          ),
          canSettle: !bank.isOpen,
          reason: reasonOf(
            code,
            bank,
            (payment?.refundedCents ?? 0) + transferredCents,
          ),
          stripePaymentIntentId,
        };
      }),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  // Writes down a transfer staff made, or that nothing else is owed. With a
  // transfer it is settled once all that is owed was sent; a smaller one
  // leaves the rest in the list. A second person, or a second press, finds
  // another figure than the one it was sent with, and nothing is written.
  async settle(
    adminId: string,
    kind: HandRefundKind,
    id: string,
    dto: SettleRefundDto,
  ): Promise<{ settled: true }> {
    const amountCents = dto.way === 'NOTHING_OWED' ? 0 : (dto.amountCents ?? 0);
    const of =
      kind === 'PROMOTION'
        ? { promotionId: id, adPaymentId: null }
        : { promotionId: null, adPaymentId: id };
    await this.prisma.$transaction(async (tx) => {
      // The payment is held first, as the notices of the provider do, so a
      // dispute that opens or ends at this moment is seen, or sees this.
      const known = await tx.transaction.findFirst({
        where: { amount: { gt: 0 }, ...of },
        select: { id: true },
      });
      if (known) {
        await tx.$queryRaw`SELECT id FROM "transactions" WHERE id = ${known.id} FOR NO KEY UPDATE`;
      }
      // Read once held: what was given back may have changed meanwhile.
      const paid = known
        ? await tx.transaction.findUnique({
            where: { id: known.id },
            select: PAID_SELECT,
          })
        : null;
      // Held too: a payment the ledger does not know has no other lock.
      await (kind === 'PROMOTION'
        ? tx.$queryRaw`SELECT id FROM "promotions" WHERE id = ${id} FOR NO KEY UPDATE`
        : tx.$queryRaw`SELECT id FROM "ad_campaign_payments" WHERE id = ${id} FOR NO KEY UPDATE`);
      const left = await this.leftToStaff(tx, kind, id);
      if (!left) throw settledAlready();
      const bank = await bankSideOf(tx, paid?.stripePaymentIntentId);
      const transferredCents = await transferredFor(tx, of);
      const owedCents = owedByHand(
        left.unspentCents,
        transferredCents,
        paid,
        bank,
      );
      checkOwed(left.reason, bank, owedCents, dto.owedCents, amountCents);

      // Money sent from the bank is only known from here.
      if (dto.way === 'BANK_TRANSFER') {
        await tx.transaction.create({
          data: {
            type:
              kind === 'PROMOTION'
                ? 'PROMOTION_PAYMENT'
                : 'AD_CAMPAIGN_PAYMENT',
            amount: -amountCents,
            vatCents: paid?.vatCents
              ? -Math.round((amountCents * paid.vatCents) / paid.amount)
              : 0,
            currency: left.currency,
            status: 'REFUNDED',
            senderId: left.userId,
            ...of,
            description: 'Refund by bank transfer',
          },
        });
      }
      const givenCents =
        (paid?.refundedCents ?? 0) + transferredCents + amountCents;
      if (dto.way === 'NOTHING_OWED' || amountCents === owedCents) {
        const isClosed = await closeLeft(
          tx,
          of,
          Math.min(givenCents, left.unspentCents),
          dto.way === 'NOTHING_OWED'
            ? {
                refundWaivedCents:
                  left.waivedCents +
                  Math.max(0, left.unspentCents - givenCents),
                ...(givenCents === 0 && {
                  refundSkippedReason: NOTHING_WAS_OWED,
                }),
              }
            : undefined,
        );
        if (!isClosed) throw settledAlready();
      }
      await tx.adminAuditLog.create({
        data: {
          adminId,
          action: AdminAction.REFUND_SETTLED,
          targetType: kind === 'PROMOTION' ? 'PROMOTION' : 'AD_PAYMENT',
          targetId: id,
          details: JSON.stringify({
            way: dto.way,
            amountCents,
            owedCents,
            currency: left.currency,
            reason: left.reason,
            note: dto.note,
          }),
        },
      });
    });
    return { settled: true };
  }

  private async leftToStaff(
    tx: Prisma.TransactionClient,
    kind: HandRefundKind,
    id: string,
  ) {
    if (kind === 'PROMOTION') {
      const promotion = await tx.promotion.findFirst({
        where: { id, ...PROMOTIONS_BY_HAND },
        select: { ...PROMOTION_SELECT, userId: true },
      });
      return (
        promotion && {
          unspentCents:
            promotion.budgetCents - (promotion.refundWaivedCents ?? 0),
          waivedCents: promotion.refundWaivedCents ?? 0,
          currency: promotion.currency,
          userId: promotion.userId,
          reason: promotion.refundSkippedReason,
        }
      );
    }
    const payment = await tx.adCampaignPayment.findFirst({
      where: { id, ...AD_PAYMENTS_BY_HAND },
      select: { ...AD_PAYMENT_SELECT, userId: true },
    });
    return (
      payment && {
        unspentCents:
          unspentWithVat(payment) - (payment.refundWaivedCents ?? 0),
        waivedCents: payment.refundWaivedCents ?? 0,
        currency: payment.currency,
        userId: payment.userId,
        reason: payment.refundSkippedReason,
      }
    );
  }
}
