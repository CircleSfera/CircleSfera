import { BrevoError } from '@getbrevo/brevo';

// Brevo refuses an email when the account has no sends left: nothing is wrong
// with the email, and it leaves once there are some again.
export function isOutOfCredits(error: unknown): boolean {
  if (!(error instanceof BrevoError)) return false;
  const code = (error.body as { code?: unknown } | undefined)?.code;
  return error.statusCode === 402 || code === 'not_enough_credits';
}

// A 4xx Brevo error (invalid recipient, malformed payload, bad API key) will
// never succeed on retry. 429 (rate limit) and 5xx/network errors are worth
// retrying. Exported so EmailProcessor can decide UnrecoverableError vs a
// normal throw without duplicating the classification.
export function isTransientBrevoFailure(error: unknown): boolean {
  if (!(error instanceof BrevoError)) {
    return true; // Network/timeout/unknown -- assume transient, worth retrying.
  }
  if (error.statusCode === undefined) {
    return true;
  }
  if (error.statusCode === 429) {
    return true;
  }
  return error.statusCode >= 500;
}
