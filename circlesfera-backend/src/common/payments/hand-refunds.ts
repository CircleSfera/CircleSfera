import type { Prisma } from '@prisma/client';
import { unspentWithVat } from '../ads/ad-refund.js';
import {
  type BankSide,
  bankSideOf,
  leftOfPayment,
} from './payment-disputes.js';
import { refundFailedReason } from './refund-errors.js';

// What staff owe of a refund left to them: what was not spent, less all that
// was given back of the payment, whoever did it. It is worked out again each
// time that changes, and the refund is settled while nothing is owed.

export const PAID_SELECT = {
  id: true,
  promotionId: true,
  adPaymentId: true,
  amount: true,
  vatCents: true,
  // By the provider, whether we asked for it or staff did from its pages.
  refundedCents: true,
  currency: true,
  stripePaymentIntentId: true,
} satisfies Prisma.TransactionSelect;

export type PaidRow = Prisma.TransactionGetPayload<{
  select: typeof PAID_SELECT;
}>;

// The line in the ledger of each transfer staff made: no provider knows it.
export const TRANSFER_LINE = {
  amount: { lt: 0 },
  stripePaymentIntentId: null,
  status: 'REFUNDED',
} satisfies Prisma.TransactionWhereInput;

const sumOf = (lines: { amount: number }[]) =>
  lines.reduce((sum, { amount }) => sum - amount, 0);

export async function transferredFor(
  db: Pick<Prisma.TransactionClient, 'transaction'>,
  { promotionId, adPaymentId }: Pick<PaidRow, 'promotionId' | 'adPaymentId'>,
): Promise<number> {
  return sumOf(
    await db.transaction.findMany({
      where: { ...TRANSFER_LINE, promotionId, adPaymentId },
      select: { amount: true },
    }),
  );
}

// Never more than what is still with us of the payment.
export function owedByHand(
  unspentCents: number,
  transferredCents: number,
  paid: PaidRow | null | undefined,
  bank: BankSide,
): number {
  const givenCents = (paid?.refundedCents ?? 0) + transferredCents;
  const left = paid
    ? leftOfPayment(bank.lost, { ...paid, refundedCents: givenCents })
    : unspentCents;
  return Math.max(0, Math.min(unspentCents - givenCents, left));
}

interface LeftToStaff {
  unspentCents: number;
  isSettled: boolean;
}

// One settled by a refund made by hand before it was left to staff counts too.
async function readLeft(
  db: Prisma.TransactionClient,
  { promotionId, adPaymentId }: PaidRow,
): Promise<LeftToStaff | null> {
  if (promotionId) {
    const promotion = await db.promotion.findUnique({
      where: { id: promotionId },
      select: {
        budgetCents: true,
        refundedAt: true,
        refundSkippedAt: true,
      },
    });
    if (!promotion?.refundSkippedAt && !promotion?.refundedAt) return null;
    return {
      unspentCents: promotion.budgetCents,
      isSettled: promotion.refundedAt !== null,
    };
  }
  if (!adPaymentId) return null;
  const payment = await db.adCampaignPayment.findUnique({
    where: { id: adPaymentId },
    select: {
      budgetCents: true,
      totalCents: true,
      refundBudgetCents: true,
      closedAt: true,
      refundSkippedAt: true,
    },
  });
  if (!payment?.refundSkippedAt && !payment?.closedAt) return null;
  return {
    // Given back whole before that was worked out: until then, all of it.
    unspentCents:
      payment.refundBudgetCents === null
        ? (payment.totalCents ?? payment.budgetCents)
        : unspentWithVat(payment),
    isSettled: payment.closedAt !== null,
  };
}

// Settles what was left to staff of a payment the caller holds, once all of it
// was given back, or leaves it to them again when a refund that had settled it
// failed. `isLess` says that one just did, and that the payment had counted it:
// one it never counted had settled nothing. Answers what it changed.
export async function followHandRefund(
  db: Prisma.TransactionClient,
  transactionId: string,
  isLess = false,
): Promise<'settled' | 'reopened' | null> {
  const paid = await db.transaction.findUnique({
    where: { id: transactionId },
    select: PAID_SELECT,
  });
  const left = paid && (await readLeft(db, paid));
  if (!left || left.unspentCents <= 0) return null;
  const { unspentCents, isSettled } = left;
  const transferredCents = await transferredFor(db, paid);
  const givenCents = paid.refundedCents + transferredCents;

  if (givenCents >= unspentCents) {
    // Also when it was closed by a refund of the whole payment, which does not
    // say how much of it was owed.
    await closeLeft(db, paid, unspentCents);
    return isSettled ? null : 'settled';
  }
  if (!isSettled || !isLess) return null;
  const bank = await bankSideOf(db, paid.stripePaymentIntentId);
  if (owedByHand(unspentCents, transferredCents, paid, bank) === 0) return null;
  // Never as one a dispute stopped, which the app would refund whole again
  // once the dispute is won: only staff know what is left of this one.
  const reopened = {
    refundSkippedAt: new Date(),
    refundSkippedReason: refundFailedReason(false),
  };
  if (paid.promotionId) {
    await db.promotion.updateMany({
      where: { id: paid.promotionId, refundedAt: { not: null } },
      data: { ...reopened, refundedAt: null, refundConfirmedAt: null },
    });
  } else if (paid.adPaymentId) {
    await db.adCampaignPayment.updateMany({
      where: { id: paid.adPaymentId, closedAt: { not: null } },
      data: { ...reopened, closedAt: null, refundedCents: null },
    });
  }
  return 'reopened';
}

// Written once: a second one finds it settled and answers false.
export async function closeLeft(
  db: Prisma.TransactionClient,
  { promotionId, adPaymentId }: Pick<PaidRow, 'promotionId' | 'adPaymentId'>,
  givenCents: number,
  refundSkippedReason?: string,
): Promise<boolean> {
  const now = new Date();
  const why = refundSkippedReason && { refundSkippedReason };
  if (promotionId) {
    const { count } = await db.promotion.updateMany({
      where: { id: promotionId, refundedAt: null },
      // Confirmed as well: there is no refund of ours to ask the bank about.
      data: { refundedAt: now, refundConfirmedAt: now, ...why },
    });
    return count > 0;
  }
  if (!adPaymentId) return false;
  const { count } = await db.adCampaignPayment.updateMany({
    where: { id: adPaymentId, refundedCents: null },
    data: { closedAt: now, refundedCents: givenCents, ...why },
  });
  return count > 0;
}
