import Stripe from 'stripe';

// Whether the provider answered a request with an error (its response
// carries a status), as opposed to a request whose outcome is not known (the
// connection failed). An answered error is kept under its idempotency key,
// so the same request with the same key gets the same error again.
export function isProviderErrorResponse(error: unknown): boolean {
  const e = error as { type?: unknown; statusCode?: unknown } | null;
  return (
    typeof e?.statusCode === 'number' &&
    typeof e.type === 'string' &&
    e.type.startsWith('Stripe') &&
    e.type !== 'StripeConnectionError'
  );
}

export type StripeFailureClass = 'transient' | 'permanent';

// Classifies a Stripe SDK error by retryability. Nothing in this
// codebase previously distinguished a permanent failure (bad card, invalid
// request, bad API key -- will fail identically on retry) from a transient
// one (network blip, Stripe-side outage, rate limit -- worth retrying).
// Exported so callers can log/branch on it without duplicating the
// Stripe.errors class list. Note this classifies the SDK call itself;
// Stripe's own webhook redelivery (a notice answered 5xx is sent again for
// up to three days) provides retry for the webhook path independent of this.
export function classifyStripeError(error: unknown): StripeFailureClass {
  if (!(error instanceof Stripe.errors.StripeError)) {
    return 'transient'; // Network/timeout/unknown -- assume worth retrying.
  }
  if (
    error instanceof Stripe.errors.StripeConnectionError ||
    error instanceof Stripe.errors.StripeAPIError ||
    error instanceof Stripe.errors.StripeRateLimitError
  ) {
    return 'transient';
  }
  // StripeCardError, StripeInvalidRequestError, StripeAuthenticationError,
  // StripePermissionError, StripeIdempotencyError,
  // StripeSignatureVerificationError -- all indicate a request that will
  // fail the same way if simply retried unchanged.
  return 'permanent';
}
