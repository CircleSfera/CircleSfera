import { Ticket } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import LayoutWrapper from '../../layouts/LayoutWrapper';
import { Button } from '../ui';
import { BUTTON_FIT, BUTTON_ROW } from '../ui/buttonWidth';

/**
 * In place of the sign-up, when the personal link of someone of the Waitlist
 * creates no account: it was used, or its address is no longer waiting. When
 * that could not be asked, it offers to ask again.
 */
export default function InvitationOver({
  onRetry,
  isRetrying = false,
}: {
  onRetry?: () => void;
  isRetrying?: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <LayoutWrapper showNavigation={false}>
      <div className="min-h-dvh flex items-center justify-center p-4 relative z-10">
        <div className="modal-glass w-fit max-w-full rounded-2xl px-6 py-8 text-center">
          <Ticket
            className="mx-auto mb-4 h-14 w-14 text-brand-primary-text"
            strokeWidth={1.5}
            aria-hidden
          />
          <h1 className="mx-auto mb-2 max-w-68 text-balance text-xl font-bold tracking-tight text-white">
            {t(
              onRetry
                ? 'auth.invitation.failed_title'
                : 'auth.invitation.over_title',
            )}
          </h1>
          <p
            className="mx-auto mb-6 max-w-68 text-pretty text-sm text-white/80"
            role="alert"
          >
            {t(
              onRetry
                ? 'auth.invitation.failed_body'
                : 'auth.invitation.over_body',
            )}
          </p>
          <div className={BUTTON_ROW}>
            <Button
              type="button"
              variant="primary"
              isLoading={isRetrying}
              disabled={isRetrying}
              onClick={onRetry ?? (() => navigate('/accounts/login'))}
              className={BUTTON_FIT}
            >
              {t(
                onRetry
                  ? 'auth.invitation.retry'
                  : 'auth.register.sign_in_link',
              )}
            </Button>
          </div>
          <Link
            to="/"
            className="mt-6 inline-flex min-h-11 items-center justify-center text-sm font-bold text-brand-primary-text hover:underline"
          >
            {t('waitlist.leave.home')}
          </Link>
        </div>
      </div>
    </LayoutWrapper>
  );
}
