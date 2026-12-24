import type { Prisma } from '@prisma/client';

// Disputes that end without taking the money back.
export const RELEASED_DISPUTE_STATUSES: ReadonlySet<string> = new Set([
  'won',
  // Settled before it counted, usually with a refund, which is read apart.
  'prevented',
]);

// How a payment stands with the bank, whose disputes can be several.
// - NONE: never disputed, that we know of.
// - OPEN: the bank has not decided one yet.
// - LOST: it took back what `lost` says.
// - RELEASED: they are over, and the payment is left with us.
// One lost weighs more than one still open: `isOpen` tells of the second.
export type BankSide = {
  state: 'NONE' | 'OPEN' | 'LOST' | 'RELEASED';
  isOpen: boolean;
  lost: { amountCents: number; currency: string }[];
};

export async function bankSideOf(
  db: Pick<Prisma.TransactionClient, 'paymentDispute'>,
  stripePaymentIntentId: string | null | undefined,
): Promise<BankSide> {
  if (!stripePaymentIntentId) return { state: 'NONE', isOpen: false, lost: [] };
  return bankSideFrom(
    await db.paymentDispute.findMany({
      where: { stripePaymentIntentId },
      select: { status: true, amountCents: true, currency: true },
    }),
  );
}

// The same, from the disputes of one payment already read.
export function bankSideFrom(
  mirrored: { status: string; amountCents: number; currency: string }[],
): BankSide {
  // An inquiry, which the bank opens before any dispute, is none.
  const real = mirrored.filter(({ status }) => !status.startsWith('warning_'));
  const lost = real.filter(({ status }) => status === 'lost');
  const isOpen = real.some(
    ({ status }) => status !== 'lost' && !RELEASED_DISPUTE_STATUSES.has(status),
  );
  let state: BankSide['state'] = 'RELEASED';
  if (real.length === 0) state = 'NONE';
  else if (lost.length > 0) state = 'LOST';
  else if (isOpen) state = 'OPEN';
  return { state, isOpen, lost };
}

// What is still with us of a payment, once what was refunded and what the bank
// took back are out. Told in another currency, the two cannot be compared and
// the bank took all of it.
export function leftOfPayment(
  lost: BankSide['lost'],
  payment: { amount: number; refundedCents: number; currency: string },
): number {
  if (lost.some(({ currency }) => currency !== payment.currency)) return 0;
  const taken = lost.reduce((sum, one) => sum + one.amountCents, 0);
  return Math.max(0, payment.amount - payment.refundedCents - taken);
}

// What the ledger says of a payment the bank took money back of, whose
// `lost` disputes are over: how much, and REFUNDED only when nothing of it is
// left. With some left it counts again, unless another dispute still holds it.
export function ledgerOfLost(
  { lost, isOpen }: Pick<BankSide, 'lost' | 'isOpen'>,
  payment: { amount: number; refundedCents: number; currency: string },
): { status: 'REFUNDED' | 'DISPUTED' | 'COMPLETED'; takenBackCents: number } {
  // Lost without a word of how much is lost whole.
  const left = lost.length > 0 ? leftOfPayment(lost, payment) : 0;
  return {
    status: left === 0 ? 'REFUNDED' : isOpen ? 'DISPUTED' : 'COMPLETED',
    takenBackCents: Math.max(0, payment.amount - payment.refundedCents - left),
  };
}

// Whether the bank took back less than what was left of a payment.
export function takenBackInPart(
  lost: BankSide['lost'],
  payment: { amount: number; refundedCents: number; currency: string },
): boolean {
  return lost.length > 0 && leftOfPayment(lost, payment) > 0;
}
