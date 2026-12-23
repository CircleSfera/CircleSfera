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
  type BankSide,
  bankSideFrom,
  bankSideOf,
  leftOfPayment,
} from '../common/payments/payment-disputes.js';
import {
  isStoppedByDispute,
  NOTHING_WAS_OWED,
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
  user: PAYER,
} satisfies Prisma.AdCampaignPaymentSelect;

function reasonOf(
  code: string | null,
  bank: BankSide,
  refundedCents: number,
): HandRefundReason {
  if (bank.isOpen) return 'WAITING_BANK';
  // Stopped by a dispute whose end was not told yet.
  if (code && isStoppedByDispute(code)) return 'WAITING_BANK';
  if (bank.lost.length > 0) return 'DISPUTED_IN_PART';
  return refundedCents > 0 ? 'REFUNDED_OUTSIDE' : 'FAILED';
}

const PAID_SELECT = {
  id: true,
  promotionId: true,
  adPaymentId: true,
  amount: true,
  vatCents: true,
  refundedCents: true,
  currency: true,
  stripePaymentIntentId: true,
} satisfies Prisma.TransactionSelect;

type PaidRow = Prisma.TransactionGetPayload<{ select: typeof PAID_SELECT }>;

// What is owed of a payment: what was not spent less what was refunded of it
// already, and never more than what is still with us.
function mostOwed(
  unspentCents: number,
  paid: PaidRow | null | undefined,
  bank: BankSide,
): number {
  if (!paid) return unspentCents;
  return Math.max(
    0,
    Math.min(unspentCents - paid.refundedCents, leftOfPayment(bank.lost, paid)),
  );
}

// Whether the provider refunded all that was owed: settled by that refund, it
// is owed again if the bank refuses it later.
const isRefunded = (unspentCents: number, paid: PaidRow | null) =>
  !!paid && paid.refundedCents >= unspentCents;

// What was owed of a payment that staff have just settled.
interface Owed {
  amountCents: number;
  currency: string;
  userId: string | null;
  reason: string | null;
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

// Nothing is given back while the bank decides, nor more than what is owed.
function checkOwed(
  reason: string | null,
  bank: BankSide,
  owedCents: number,
  amountCents: number,
): void {
  const isStopped = !!reason && isStoppedByDispute(reason);
  if (bank.isOpen || (isStopped && amountCents > 0)) throw waitsForBank();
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
        amountCents: promotion.budgetCents,
        currency: promotion.currency,
        code: promotion.refundSkippedReason,
        since: promotion.refundSkippedAt as Date,
        payer: promotion.user,
      })),
      ...adPayments.map((payment) => ({
        kind: 'AD_CAMPAIGN' as const,
        id: payment.id,
        amountCents: unspentWithVat(payment),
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
          amountCents: mostOwed(amountCents, payment, bank),
          refundedCents: payment?.refundedCents ?? 0,
          takenBackCents: bank.lost.reduce(
            (sum, one) => sum + one.amountCents,
            0,
          ),
          canSettle: !bank.isOpen,
          reason: reasonOf(code, bank, payment?.refundedCents ?? 0),
          stripePaymentIntentId,
        };
      }),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  // Writes down how staff settled one, once: a second person, or a second
  // press, is told it was settled already.
  async settle(
    adminId: string,
    kind: HandRefundKind,
    id: string,
    dto: SettleRefundDto,
  ): Promise<{ settled: true }> {
    const amountCents = dto.way === 'NOTHING_OWED' ? 0 : (dto.amountCents ?? 0);
    await this.prisma.$transaction(async (tx) => {
      // The payment is held first, as the notices of the provider do, so a
      // dispute that opens or ends at this moment is seen, or sees this.
      const where = {
        amount: { gt: 0 },
        ...(kind === 'PROMOTION' ? { promotionId: id } : { adPaymentId: id }),
      };
      const known = await tx.transaction.findFirst({
        where,
        select: { id: true },
      });
      if (known) {
        await tx.$queryRaw`SELECT id FROM "transactions" WHERE id = ${known.id} FOR NO KEY UPDATE`;
      }
      // Read once held: what was refunded of it may have changed meanwhile.
      const paid = known
        ? await tx.transaction.findUnique({
            where: { id: known.id },
            select: PAID_SELECT,
          })
        : null;
      const bank = await bankSideOf(tx, paid?.stripePaymentIntentId);

      const owed =
        kind === 'PROMOTION'
          ? await this.closePromotion(tx, id, amountCents, paid, bank)
          : await this.closeAdPayment(tx, id, amountCents, paid, bank);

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
            currency: owed.currency,
            status: 'REFUNDED',
            senderId: owed.userId,
            ...(kind === 'PROMOTION'
              ? { promotionId: id }
              : { adPaymentId: id }),
            description: 'Refund by bank transfer',
          },
        });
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
            owedCents: owed.amountCents,
            currency: owed.currency,
            reason: owed.reason,
            note: dto.note,
          }),
        },
      });
    });
    return { settled: true };
  }

  private async closePromotion(
    tx: Prisma.TransactionClient,
    id: string,
    amountCents: number,
    paid: PaidRow | null,
    bank: BankSide,
  ): Promise<Owed> {
    const promotion = await tx.promotion.findFirst({
      where: { id, ...PROMOTIONS_BY_HAND },
      select: { ...PROMOTION_SELECT, userId: true },
    });
    if (!promotion) throw settledAlready();
    const owedCents = mostOwed(promotion.budgetCents, paid, bank);
    checkOwed(promotion.refundSkippedReason, bank, owedCents, amountCents);
    const now = new Date();
    const { count } = await tx.promotion.updateMany({
      where: { id, ...PROMOTIONS_BY_HAND },
      // Confirmed as well: there is no refund of ours to ask the bank about.
      data: {
        refundedAt: now,
        refundConfirmedAt: now,
        ...(amountCents === 0 &&
          !isRefunded(promotion.budgetCents, paid) && {
            refundSkippedReason: NOTHING_WAS_OWED,
          }),
      },
    });
    if (count === 0) throw settledAlready();
    return {
      amountCents: owedCents,
      currency: promotion.currency,
      userId: promotion.userId,
      reason: promotion.refundSkippedReason,
    };
  }

  private async closeAdPayment(
    tx: Prisma.TransactionClient,
    id: string,
    amountCents: number,
    paid: PaidRow | null,
    bank: BankSide,
  ): Promise<Owed> {
    const payment = await tx.adCampaignPayment.findFirst({
      where: { id, ...AD_PAYMENTS_BY_HAND },
      select: { ...AD_PAYMENT_SELECT, userId: true },
    });
    if (!payment) throw settledAlready();
    const unspentCents = unspentWithVat(payment);
    const owedCents = mostOwed(unspentCents, paid, bank);
    checkOwed(payment.refundSkippedReason, bank, owedCents, amountCents);
    const { count } = await tx.adCampaignPayment.updateMany({
      where: { id, ...AD_PAYMENTS_BY_HAND },
      // With an amount, a refund told late to have failed no longer opens it
      // again.
      data: {
        closedAt: new Date(),
        ...(!isRefunded(unspentCents, paid) && { refundedCents: amountCents }),
      },
    });
    if (count === 0) throw settledAlready();
    return {
      amountCents: owedCents,
      currency: payment.currency,
      userId: payment.userId,
      reason: payment.refundSkippedReason,
    };
  }
}
