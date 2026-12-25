import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useRegistrationOpen } from '../../hooks/useRegistrationOpen';
import { MarketingCTA } from './MarketingCTA';

/**
 * The way in of the public pages: to create an account or, while none can be
 * created, to the Waitlist at the top of the front page. The front page itself
 * has the form in the place of this button. It keeps its place, unseen, until
 * it is known which.
 */
export function SignupCTA({
  children,
  variant = 'primary',
}: {
  children: ReactNode;
  /** Not the main one where the page has its own way in. */
  variant?: 'primary' | 'secondary';
}) {
  const { t } = useTranslation();
  const open = useRegistrationOpen();

  return (
    <MarketingCTA
      to={open === false ? '/' : '/accounts/signup'}
      variant={variant}
      className={open === undefined ? 'invisible' : undefined}
    >
      {open === false ? t('waitlist.cta') : children}
    </MarketingCTA>
  );
}
