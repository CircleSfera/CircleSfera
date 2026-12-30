import type { TFunction } from 'i18next';

interface ApiErrorBody {
  errorCode?: string;
  message?: string | string[];
  details?: Record<string, unknown>;
}

// A failed API call reaches the app in one of two shapes: the error the API
// client builds (`status` and `data` on the error, see handleApiError) or a
// raw Axios error (`response.status`, `response.data`). These read both.
type ErrorShape = {
  status?: number;
  data?: unknown;
  isNetworkError?: boolean;
  response?: { status?: number; data?: unknown };
};

export function apiErrorBody(error: unknown): ApiErrorBody | undefined {
  const e = error as ErrorShape | null | undefined;
  const body = e?.data ?? e?.response?.data;
  return body && typeof body === 'object' ? (body as ApiErrorBody) : undefined;
}

export function apiErrorStatus(error: unknown): number | undefined {
  const e = error as ErrorShape | null | undefined;
  return e?.status ?? e?.response?.status;
}

// The error code of a failed API call, for screens that react to a specific
// failure (for example the appeal form on a banned sign-in).
export function apiErrorCode(error: unknown): string | undefined {
  return apiErrorBody(error)?.errorCode;
}

// An action refused because the email of the session is not verified yet.
// The server sends it as the message of a 403, not as an error code.
export function isEmailNotVerified(error: unknown): boolean {
  if (apiErrorCode(error) === 'EMAIL_NOT_VERIFIED') return true;
  return (
    apiErrorStatus(error) === 403 &&
    apiErrorBody(error)?.message === 'EMAIL_NOT_VERIFIED'
  );
}

// Extra fields some errors carry (ban reason, appeal token...).
export function apiErrorDetails(
  error: unknown,
): Record<string, unknown> | undefined {
  return apiErrorBody(error)?.details;
}

// A purchase refused until the account's identity is verified: what is bought
// needs it, or the age of whoever pays has to be shown. The server sends a code for it; servers from before the code
// existed answer 403 with a Spanish sentence, which is still recognised.
export function isIdentityVerificationRequired(error: unknown): boolean {
  const code = apiErrorCode(error);
  if (code === 'IDENTITY_VERIFICATION_REQUIRED') return true;
  if (code === 'PAYER_AGE_PROOF_REQUIRED') return true;
  if (apiErrorStatus(error) !== 403) return false;
  const body = apiErrorBody(error)?.message;
  const text =
    (error as { message?: string } | null)?.message ??
    (Array.isArray(body) ? body.join(' ') : body);
  return !!text?.includes('verificar');
}

// The message to show for a failed API call, in the reader's language. The
// server's own text is never shown: it is in one language and can be
// technical. Order: the error code's text, then the kind of failure
// (offline, too many attempts, session ended, server error), then the
// screen's own message, then a generic one.
const ISO_MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

export function apiErrorMessage(
  error: unknown,
  t: TFunction,
  fallbackKey?: string,
  // On sign-in forms a 401 means wrong credentials, not an ended session.
  options: { signIn?: boolean } = {},
): string {
  const code = apiErrorCode(error);
  // The generic UNAUTHORIZED code would say the session ended; on a sign-in
  // form it means the credentials were refused, so the form's own message
  // applies.
  const useCode = code && !(options.signIn && code === 'UNAUTHORIZED');
  if (useCode) {
    // A number or a word the error carries (the age it asks for, a price
    // range) can go into its text. A moment (an ISO date and time, such as
    // the last day to withdraw) goes in as a date, which the text formats
    // for the reader's language.
    const values = Object.fromEntries(
      Object.entries(apiErrorDetails(error) ?? {})
        .filter(
          ([, value]) => typeof value === 'number' || typeof value === 'string',
        )
        .map(([key, value]) => [
          key,
          typeof value === 'string' && ISO_MOMENT.test(value)
            ? new Date(value)
            : value,
        ]),
    );
    const text = t(`errors.codes.${code}`, { ...values, defaultValue: '' });
    if (text) return text;
  }

  const e = error as ErrorShape | null | undefined;
  const status = apiErrorStatus(error);
  if (e?.isNetworkError) return t('errors.generic.network');
  if (status === 429) return t('errors.generic.rate_limited');
  if (status === 401 && !options.signIn) {
    return t('errors.generic.session_expired');
  }
  if (status !== undefined && status >= 500) return t('errors.generic.server');

  return fallbackKey ? t(fallbackKey) : t('errors.generic.unknown');
}
