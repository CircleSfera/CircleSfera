import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import SEO from '../components/common/SEO';
import { MarketingPage } from '../components/marketing';
import { WaitlistForm } from '../components/waitlist/WaitlistForm';
import { RETURN_PARAM, withReturnPath } from '../utils/returnPath';

/** The waitlist: what CircleSfera is in a line, and where to leave an email. */
export default function Waitlist() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();

  return (
    <MarketingPage>
      <SEO
        title={t('waitlist.cta')}
        description={t('waitlist.seo_description')}
      />
      <section className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center">
        <h1 className="text-5xl font-black leading-[1.02] tracking-tighter text-white sm:text-6xl">
          {t('waitlist.title')}
        </h1>
        <p className="mt-6 max-w-md text-lg leading-relaxed text-white/60">
          {t('waitlist.subtitle')}
        </p>
        <div className="mt-8 w-full max-w-sm">
          <WaitlistForm />
        </div>
        <p className="mt-8 text-sm text-white/60">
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
      </section>
    </MarketingPage>
  );
}
