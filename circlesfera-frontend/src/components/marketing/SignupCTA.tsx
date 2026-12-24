import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useRegistrationOpen } from '../../hooks/useRegistrationOpen';
import { MarketingCTA } from './MarketingCTA';

/**
 * The way in of the public pages: to create an account, or to the Waitlist, at
 * the top of the front page, while no account can be created. It keeps its
 * place, unseen, until it is known which.
 */
export function SignupCTA({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const open = useRegistrationOpen();

  return (
    <MarketingCTA
      to={open === false ? '/' : '/accounts/signup'}
      // Already on the front page, the link alone would move nothing.
      onClick={open === false ? () => window.scrollTo(0, 0) : undefined}
      variant="primary"
      className={open === undefined ? 'invisible' : undefined}
    >
      {open === false ? t('waitlist.cta') : children}
    </MarketingCTA>
  );
}
