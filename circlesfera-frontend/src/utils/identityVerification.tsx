import type { TFunction } from 'i18next';
import { toast } from 'react-hot-toast';
import { Button } from '../components/ui';
import { BUTTON_ROW } from '../components/ui/buttonWidth';
import { usersApi } from '../services/users.service';
import {
  apiErrorCode,
  apiErrorMessage,
  isIdentityVerificationRequired,
} from './apiErrorMessage';

// Tells the person their identity must be verified before buying or getting
// paid, with a button that opens the verification and returns to this page.
// The refusal, when there is one, says why it is asked.
export function promptIdentityVerification(
  t: TFunction,
  refusal?: unknown,
): void {
  const why =
    apiErrorCode(refusal) === 'PAYER_AGE_PROOF_REQUIRED'
      ? t('errors.codes.PAYER_AGE_PROOF_REQUIRED')
      : t('pricingPage.verification_required_desc');
  toast(
    (toastItem) => (
      <div className="flex flex-col gap-3 py-3 text-left">
        <div className="space-y-1">
          <p className="font-bold text-sm">
            {t('pricingPage.verification_required_title')}
          </p>
          <p className="text-sm text-white/80">{why}</p>
        </div>
        <div className={BUTTON_ROW}>
          <Button
            variant="primary"
            type="button"
            onClick={async () => {
              toast.dismiss(toastItem.id);
              try {
                const res = await usersApi.createIdentitySession(
                  window.location.href,
                );
                if (res.url) {
                  window.location.href = res.url;
                }
              } catch {
                toast.error(t('pricingPage.verify_error'));
              }
            }}
          >
            {t('pricingPage.verify_button')}
          </Button>
        </div>
      </div>
    ),
    // Several lines and a button: a box, not the pill of a one-line notice.
    { duration: 8000, style: { borderRadius: '24px', maxWidth: '328px' } },
  );
}

// Reports a failed purchase: the verification notice when
// that is the reason, otherwise the screen's own message.
export function reportPaymentError(
  error: unknown,
  t: TFunction,
  fallbackKey: string,
): void {
  if (isIdentityVerificationRequired(error)) {
    promptIdentityVerification(t, error);
    return;
  }
  toast.error(apiErrorMessage(error, t, fallbackKey));
}
