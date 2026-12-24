import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { useRegistrationOpen } from '../../hooks/useRegistrationOpen';
import { RETURN_PARAM, withReturnPath } from '../../utils/returnPath';
import { BUTTON_STACK } from '../ui/buttonWidth';
import { WaitlistForm } from '../waitlist/WaitlistForm';
import { LandingPhone } from './LandingPhone';
import { MarketingCTA } from './MarketingCTA';

const EASE = [0.16, 1, 0.3, 1] as const;

/**
 * The top of the public landing: what CircleSfera is, the way in, and the
 * app itself beside it. One column on a phone, two from desktop width, so
 * the product shows without scrolling. While no account can be created, the
 * way in is the Waitlist, joined right there.
 */
export function LandingHero() {
  const { t } = useTranslation();
  const open = useRegistrationOpen();
  const waiting = open === false;
  // What someone sent here from the sign-up had opened: signing in goes on
  // to it.
  const [searchParams] = useSearchParams();

  return (
    <section className="relative w-full overflow-hidden text-white pt-12 sm:pt-16 lg:pt-24 pb-16 lg:pb-24">
      <div className="relative z-10 mx-auto grid max-w-6xl items-center gap-12 px-6 lg:grid-cols-[1.1fr_0.9fr] lg:gap-16">
        {/* It keeps its place, unseen, until it is known which way in it is. */}
        <div
          className={`flex flex-col items-center text-center lg:items-start lg:text-left ${
            open === undefined ? 'invisible' : ''
          }`}
        >
          <motion.h1
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.05, ease: EASE }}
            className="text-5xl font-black leading-[1.02] tracking-tighter sm:text-6xl lg:text-7xl"
          >
            {waiting ? (
              t('waitlist.title')
            ) : (
              <>
                <span className="block text-white">
                  {t('landing.hero.title_part1')}
                </span>{' '}
                <span className="block bg-linear-to-r from-brand-secondary via-brand-primary to-brand-blue bg-clip-text text-transparent">
                  {t('landing.hero.title_part2')}
                </span>
              </>
            )}
          </motion.h1>

          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.12, ease: EASE }}
            className="mt-6 max-w-xl"
          >
            {waiting ? (
              <p className="text-lg leading-relaxed text-white/60 sm:text-xl">
                {t('waitlist.subtitle')}
              </p>
            ) : (
              <>
                {/* The motto stays in English in every language; this line
                    says what it means in the reader's own. */}
                <p className="text-xl font-bold text-white sm:text-2xl">
                  {t('landing.hero.lead')}
                </p>
                <p className="mt-3 text-base leading-relaxed text-white/60 sm:text-lg">
                  {t('landing.hero.subtitle')}
                </p>
              </>
            )}
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.18, ease: EASE }}
            className={
              waiting
                ? 'mt-8 w-full max-w-sm'
                : `mt-8 ${BUTTON_STACK} mx-auto sm:flex sm:flex-row lg:mx-0`
            }
          >
            {waiting ? (
              <WaitlistForm />
            ) : (
              <>
                <MarketingCTA to="/accounts/signup" variant="primary">
                  {t('landing.hero.get_started')}
                </MarketingCTA>
                <MarketingCTA to="/explore" variant="secondary">
                  {t('landing.hero.explore_demo')}
                </MarketingCTA>
              </>
            )}
          </motion.div>

          <p
            className={`mt-8 text-sm text-white/60 ${
              waiting ? 'w-full max-w-sm text-center' : ''
            }`}
          >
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

        <motion.div
          initial={{ opacity: 0, y: 40 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.8, delay: 0.2, ease: EASE }}
        >
          <LandingPhone />
        </motion.div>
      </div>
    </section>
  );
}
