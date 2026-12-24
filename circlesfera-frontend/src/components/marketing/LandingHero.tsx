import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { useRegistrationOpen } from '../../hooks/useRegistrationOpen';
import { RETURN_PARAM, withReturnPath } from '../../utils/returnPath';
import { WaitlistForm } from '../waitlist/WaitlistForm';
import { MarketingCTA } from './MarketingCTA';
import { WhyDemo } from './WhyDemo';

/**
 * The top of the public landing: the promise, the way in, and the promise
 * being kept beside it. One column on a phone, two from desktop width. While
 * no account can be created, the way in is the Waitlist, joined right there.
 */
export function LandingHero() {
  const { t } = useTranslation();
  const open = useRegistrationOpen();
  const waiting = open === false;
  // What someone sent here from the sign-up had opened: signing in goes on
  // to it.
  const [searchParams] = useSearchParams();

  return (
    <section className="px-6 pb-16 pt-10 sm:pt-16 lg:pb-24 lg:pt-20">
      <div className="mx-auto grid max-w-6xl items-center gap-14 lg:grid-cols-[1.15fr_0.85fr] lg:gap-16">
        <div className="flex flex-col items-center text-center lg:items-start lg:text-left">
          <h1 className="text-balance text-5xl font-black leading-[0.98] tracking-tighter text-white sm:text-7xl lg:text-[5.25rem]">
            {t('landing.hero.question')}
          </h1>
          <p className="mt-5 max-w-md text-lg leading-relaxed text-pretty text-white/80 sm:text-xl">
            {t('landing.hero.subtitle')}
          </p>

          {/* It keeps its place, unseen, until it is known which way in it
              is. */}
          <div
            className={`mt-8 w-full max-w-md ${open === undefined ? 'invisible' : ''}`}
          >
            {waiting ? (
              <>
                <h2 className="mb-3 text-lg font-bold tracking-tight text-white">
                  {t('waitlist.cta')}
                </h2>
                <WaitlistForm beside />
              </>
            ) : (
              <div className="flex justify-center lg:justify-start">
                <MarketingCTA to="/accounts/signup" variant="primary">
                  {t('landing.hero.get_started')}
                </MarketingCTA>
              </div>
            )}
          </div>

          <p className="mt-6 text-sm text-white/60">
            {t('landing.hero.already')}{' '}
            <Link
              to={withReturnPath(
                '/accounts/login',
                searchParams.get(RETURN_PARAM),
              )}
              className="inline-flex min-h-11 min-w-11 items-center justify-center -my-3 font-bold text-white underline-offset-4 transition-colors hover:text-brand-primary-text hover:underline"
            >
              {t('landing.hero.log_in')}
            </Link>
          </p>
        </div>

        <WhyDemo />
      </div>
    </section>
  );
}
