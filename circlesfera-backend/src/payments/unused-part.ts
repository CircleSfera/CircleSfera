import { type PaidSubscriptionInvoice } from '../stripe/stripe-subscriptions.service.js';

// What the unused part of a paid period comes to.
export type UnusedPart = {
  refundCents: number;
  owedByStaffCents: number;
  // The part of what staff owe that a credit paid for, not this payment.
  creditLeftCents: number;
  invoiceId: string | null;
  paymentIntentId: string | null;
};

// The part of `paidCents` for the time left of a period, in whole cents
// rounded down: paid x time left / length of the period. Nothing when the
// period has passed or has no length.
export function unusedPartCents(
  paidCents: number,
  periodStartMs: number,
  periodEndMs: number,
  nowMs: number,
): number {
  const length = periodEndMs - periodStartMs;
  if (paidCents <= 0 || length <= 0) return 0;
  const remaining = Math.min(length, Math.max(0, periodEndMs - nowMs));
  // In integers: cents times milliseconds can pass what a double holds
  // exactly.
  return Number(
    (BigInt(Math.trunc(paidCents)) * BigInt(Math.trunc(remaining))) /
      BigInt(Math.trunc(length)),
  );
}

// A refusal of a refund that will not change by trying again: the card or
// its bank refuses it, or the payment cannot be refunded (disputed, for
// instance).
export function refundRefusedForGood(err: unknown): boolean {
  const type = (err as { type?: string })?.type;
  return type === 'StripeCardError' || type === 'StripeInvalidRequestError';
}

// What the unused part at `now` of the period one paid invoice paid for
// comes to: what goes back to the card, and what staff owe.
export function unusedPartOfInvoice(
  invoice: PaidSubscriptionInvoice | null,
  subscription: { currentPeriodStart: Date; currentPeriodEnd: Date },
  now: number,
): UnusedPart {
  // Nothing paid (a free invoice, or none yet): nothing to refund.
  if (!invoice || invoice.totalCents <= 0) {
    return {
      refundCents: 0,
      owedByStaffCents: 0,
      creditLeftCents: 0,
      invoiceId: invoice?.id ?? null,
      paymentIntentId: null,
    };
  }
  // What the card paid is refunded to it; what was paid from the
  // customer's balance or a credit is owed by staff: the plan ends like
  // any other either way.
  const cardCents = invoice.paymentIntentId ? invoice.paidCents : 0;
  const balanceCents = Math.max(0, invoice.totalCents - cardCents);
  // The period paid for, as the invoice says; the row's when the invoice
  // names none.
  let start = invoice.periodStart.getTime();
  let end = invoice.periodEnd.getTime();
  if (end <= start) {
    start = subscription.currentPeriodStart.getTime();
    end = subscription.currentPeriodEnd.getTime();
  }
  // Each part rounded down on its own: together never more than the
  // unused share of what the period cost.
  const cardUnused = unusedPartCents(cardCents, start, end, now);
  const balanceUnused = unusedPartCents(balanceCents, start, end, now);
  // An invoice of a move to the yearly price or to another plan had the
  // rest of the period before taken off: that credit paid for part of the
  // new one too, with money paid before. Its unused share is owed as well,
  // refunded to the card of this payment as far as it goes and the rest by
  // staff, so the payer gets back the unused part of the whole period (Terms
  // section 6).
  const creditUnused = unusedPartCents(
    invoice.creditCents ?? 0,
    start,
    end,
    now,
  );
  const creditToCard = Math.min(creditUnused, cardCents - cardUnused);
  return {
    refundCents: cardUnused + creditToCard,
    owedByStaffCents: balanceUnused + creditUnused - creditToCard,
    creditLeftCents: creditUnused - creditToCard,
    invoiceId: invoice.id,
    paymentIntentId: cardCents > 0 ? invoice.paymentIntentId : null,
  };
}
