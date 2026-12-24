import { useTranslation } from 'react-i18next';
import { useRegistrationOpen } from '../../hooks/useRegistrationOpen';
import { WaitlistForm } from '../waitlist/WaitlistForm';
import { SignupCTA } from './SignupCTA';

/**
 * The last thing on a public page: the way in. While no account can be
 * created, the Waitlist is joined right there.
 */
export function LandingCta() {
  const { t } = useTranslation();
  const waiting = useRegistrationOpen() === false;

  return (
    <section className="px-6 py-20 text-center sm:py-28">
      <h2 className="mx-auto max-w-2xl text-balance text-4xl font-black leading-[1.04] tracking-tight text-white sm:text-6xl">
        {t(waiting ? 'waitlist.closing_title' : 'landing.cta.title')}
      </h2>
      <p className="mx-auto mt-4 max-w-md text-balance text-base leading-relaxed text-white/60 sm:text-lg">
        {t(waiting ? 'waitlist.closing' : 'landing.cta.subtitle')}
      </p>
      <div className="mx-auto mt-8 flex max-w-md justify-center">
        {waiting ? (
          <WaitlistForm />
        ) : (
          <SignupCTA>{t('landing.cta.button')}</SignupCTA>
        )}
      </div>
    </section>
  );
}
