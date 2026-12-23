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
export type BankSide = {
  state: 'NONE' | 'OPEN' | 'LOST' | 'RELEASED';
  lost: { amountCents: number; currency: string }[];
};

export async function bankSideOf(
  db: Pick<Prisma.TransactionClient, 'paymentDispute'>,
  stripePaymentIntentId: string | null | undefined,
): Promise<BankSide> {
  if (!stripePaymentIntentId) return { state: 'NONE', lost: [] };
  const mirrored = await db.paymentDispute.findMany({
    where: { stripePaymentIntentId },
    select: { status: true, amountCents: true, currency: true },
  });
  // An inquiry, which the bank opens before any dispute, is none.
  const real = mirrored.filter(({ status }) => !status.startsWith('warning_'));
  const lost = real.filter(({ status }) => status === 'lost');
  let state: BankSide['state'] = 'RELEASED';
  if (real.length === 0) state = 'NONE';
  else if (lost.length > 0) state = 'LOST';
  else if (real.some(({ status }) => !RELEASED_DISPUTE_STATUSES.has(status))) {
    state = 'OPEN';
  }
  return { state, lost };
}

// Whether the bank took back less than what was left of a payment. Told in
// another currency, the two cannot be compared and it counts as all of it.
export function takenBackInPart(
  lost: BankSide['lost'],
  payment: { amount: number; refundedCents: number; currency: string },
): boolean {
  return (
    lost.length > 0 &&
    lost.every((dispute) => dispute.currency === payment.currency) &&
    lost.reduce((sum, one) => sum + one.amountCents, 0) <
      payment.amount - payment.refundedCents
  );
}
