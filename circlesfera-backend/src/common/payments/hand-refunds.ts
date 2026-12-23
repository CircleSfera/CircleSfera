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
  // Less what staff found was not owed.
  unspentCents: number;
  isSettled: boolean;
  // What nobody else would work out once it is owed again.
  onReopen?: Prisma.AdCampaignPaymentUpdateManyMutationInput;
}

// One settled by a refund made by hand before it was left to staff counts too.
// Null when it is not for staff, or nothing of it was left to give back.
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
        refundWaivedCents: true,
      },
    });
    if (!promotion?.refundSkippedAt && !promotion?.refundedAt) return null;
    if (promotion.budgetCents <= 0) return null;
    return {
      unspentCents: promotion.budgetCents - (promotion.refundWaivedCents ?? 0),
      isSettled: promotion.refundedAt !== null,
    };
  }
  if (!adPaymentId) return null;
  const payment = await db.adCampaignPayment.findUnique({
    where: { id: adPaymentId },
    select: {
      campaignId: true,
      budgetCents: true,
      totalCents: true,
      refundBudgetCents: true,
      refundedCents: true,
      closedAt: true,
      refundSkippedAt: true,
      refundWaivedCents: true,
    },
  });
  if (!payment?.refundSkippedAt && !payment?.closedAt) return null;
  const isUnknown = payment.refundBudgetCents === null;
  // Given back whole before that was worked out: until then, all of it.
  const unspentCents = isUnknown
    ? (payment.totalCents ?? payment.budgetCents)
    : unspentWithVat(payment);
  if (unspentCents <= 0) return null;
  return {
    // One settled keeps the figure it was settled with, which the provider may
    // have rounded another way.
    unspentCents: Math.min(
      unspentCents - (payment.refundWaivedCents ?? 0),
      payment.refundedCents ?? unspentCents,
    ),
    isSettled: payment.closedAt !== null,
    // Its campaign was erased, and what it spent with it.
    ...(isUnknown &&
      !payment.campaignId && {
        onReopen: { refundBudgetCents: payment.budgetCents },
      }),
  };
}

// Follows a refund of a payment the caller holds, made or failed. It settles
// what was left to staff when that refund gave back the last of it, or leaves
// it to them again when it had settled it and failed. `beforeCents` is what the
// payment counted as refunded until then: one that was covered already waits
// for a person, who knows what the refund was for. Answers whether all that
// was owed is given back, or it is owed again.
export async function followHandRefund(
  db: Prisma.TransactionClient,
  transactionId: string,
  beforeCents: number,
): Promise<'covered' | 'reopened' | null> {
  const paid = await db.transaction.findUnique({
    where: { id: transactionId },
    select: PAID_SELECT,
  });
  const left = paid && (await readLeft(db, paid));
  if (!left) return null;
  const { unspentCents, isSettled, onReopen } = left;
  const transferredCents = await transferredFor(db, paid);

  if (paid.refundedCents + transferredCents >= unspentCents) {
    // Also when it was closed by a refund of the whole payment, which does not
    // say how much of it was owed.
    if (isSettled || beforeCents + transferredCents < unspentCents) {
      await closeLeft(db, paid, unspentCents);
    }
    return 'covered';
  }
  // One the payment never counted had settled nothing.
  if (!isSettled || beforeCents <= paid.refundedCents) return null;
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
      data: { ...reopened, ...onReopen, closedAt: null, refundedCents: null },
    });
  }
  return 'reopened';
}

// Written once: a second one finds it settled and answers false.
export async function closeLeft(
  db: Prisma.TransactionClient,
  { promotionId, adPaymentId }: Pick<PaidRow, 'promotionId' | 'adPaymentId'>,
  givenCents: number,
  // What staff found was not owed, when it is they who settle it.
  waived?: { refundWaivedCents: number; refundSkippedReason?: string },
): Promise<boolean> {
  const now = new Date();
  if (promotionId) {
    const { count } = await db.promotion.updateMany({
      where: { id: promotionId, refundedAt: null },
      // Confirmed as well: there is no refund of ours to ask the bank about.
      data: { refundedAt: now, refundConfirmedAt: now, ...waived },
    });
    return count > 0;
  }
  if (!adPaymentId) return false;
  const { count } = await db.adCampaignPayment.updateMany({
    where: { id: adPaymentId, refundedCents: null },
    data: { closedAt: now, refundedCents: givenCents, ...waived },
  });
  return count > 0;
}
