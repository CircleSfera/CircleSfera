// A refusal of a refund that will not change by trying again: the card or
// its bank refuses it, or the payment cannot be refunded (too old, for
// instance). One the bank disputes can be, once that ends.
export function refusedForGood(error: unknown): boolean {
  const { type, code } = (error ?? {}) as { type?: string; code?: string };
  return (
    type === 'StripeCardError' ||
    (type === 'StripeInvalidRequestError' && code !== 'charge_disputed')
  );
}

// The provider's error, never its message: what staff are told.
export function errorCode(error: unknown): string {
  const { type, code } = (error ?? {}) as { type?: string; code?: string };
  return [type ?? 'unknown', code].filter(Boolean).join(': ');
}

// A refund that a dispute of its payment stopped, whether the provider refused
// it or it failed on the way: due again if the bank leaves the payment with us.
export const STOPPED_BY_DISPUTE = { endsWith: 'charge_disputed' };

export const isStoppedByDispute = (reason: string): boolean =>
  reason.endsWith(STOPPED_BY_DISPUTE.endsWith);

// Why a refund the bank did not give back is left to staff.
export const refundFailedReason = (isStopped: boolean): string =>
  isStopped ? 'refund_failed: charge_disputed' : 'refund_failed';

// Staff looked at a refund left to them, and there was nothing to give back.
export const NOTHING_WAS_OWED = 'nothing_owed';

// Views charged turned out to be of automated accounts once the rest of the
// payment had been given back.
export const VIEWS_NOT_REAL = 'views_not_real';

// What staff have to do of one left to them. Given back by hand as well, one
// a dispute stopped would be refunded twice.
export const staffTask = (reason: string): string =>
  isStoppedByDispute(reason)
    ? 'staff must answer the dispute, never refund it besides: if the bank leaves the payment with us it is refunded by itself, or staff are told'
    : 'staff must refund it';
