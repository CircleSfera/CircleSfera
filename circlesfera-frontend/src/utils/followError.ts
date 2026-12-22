import type { TFunction } from 'i18next';
import { toast } from 'react-hot-toast';
import {
  apiErrorCode,
  apiErrorMessage,
  isEmailNotVerified,
} from './apiErrorMessage';

/**
 * Tells the person why a follow could not be done, in their language. A limit
 * reached is told by the API client wherever the follow was started, with when
 * to try again, so it is not told twice.
 */
export function tellFollowError(
  error: unknown,
  t: TFunction,
  fallbackKey = 'onboarding.follow_error',
) {
  if (apiErrorCode(error) === 'ACTION_LIMIT_REACHED') return;
  toast.error(
    isEmailNotVerified(error)
      ? t('errors.codes.EMAIL_NOT_VERIFIED')
      : apiErrorMessage(error, t, fallbackKey),
  );
}
