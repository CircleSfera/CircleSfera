import { useTranslation } from 'react-i18next';
import stars from '../../assets/marketing/photos/stars.webp';
import { useRegistrationOpen } from '../../hooks/useRegistrationOpen';
import { WaitlistForm } from '../waitlist/WaitlistForm';
import { SignupCTA } from './SignupCTA';
import { SECTION_TITLE } from './titles';

/**
 * The last thing on a public page: the way in, under a night sky that comes
 * out of the page and goes back to it. While no account can be created, the
 * Waitlist is joined right there.
 */
export function LandingCta() {
  const { t } = useTranslation();
  const waiting = useRegistrationOpen() === false;

  return (
    <section className="relative isolate mt-8 px-6 pb-64 pt-28 text-center sm:pb-80 sm:pt-36">
      {/* Low enough for the words to be on the sky, over the mountains. */}
      <div className="photo-fade absolute inset-0 -z-10 overflow-hidden">
        <img
          src={stars}
          alt=""
          loading="lazy"
          decoding="async"
          className="h-[140%] w-full object-cover opacity-60"
        />
      </div>
      <h2 className={SECTION_TITLE}>
        {t(waiting ? 'waitlist.closing_title' : 'landing.cta.title')}
      </h2>
      <p className="mx-auto mt-4 max-w-md text-balance text-base leading-relaxed text-white/80 sm:text-lg">
        {t(waiting ? 'waitlist.closing' : 'landing.cta.subtitle')}
      </p>
      <div className="mx-auto mt-8 flex max-w-md justify-center">
        {waiting ? (
          <WaitlistForm overPhoto />
        ) : (
          <SignupCTA>{t('landing.cta.button')}</SignupCTA>
        )}
      </div>
    </section>
  );
}
