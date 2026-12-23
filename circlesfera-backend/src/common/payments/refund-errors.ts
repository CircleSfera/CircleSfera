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
