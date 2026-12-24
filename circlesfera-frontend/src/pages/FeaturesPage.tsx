import { ArrowRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import SEO from '../components/common/SEO';
import {
  AppCapture,
  FEATURE_KEYS,
  FEATURE_POINTS,
  FEATURE_SCREENS,
  LandingCta,
  MarketingPage,
  MarketingPageHeader,
} from '../components/marketing';

/**
 * The parts of the app, one under another: a real screen, what can be done
 * with it, and the way to read more.
 */
export default function FeaturesPage() {
  const { t } = useTranslation();

  return (
    <MarketingPage>
      <SEO
        title={t('landing.pages.features.seo_title')}
        description={t('landing.pages.features.seo_desc')}
      />

      <div className="mx-auto w-full max-w-6xl px-6">
        <MarketingPageHeader
          className="pt-12 pb-10 sm:pt-20 sm:pb-14"
          title={t('landing.features.title')}
          description={t('landing.features.subtitle')}
        />
        <ul className="divide-y divide-white/10 border-y border-white/10">
          {FEATURE_KEYS.map((key) => (
            <li
              key={key}
              className="grid grid-cols-[7rem_1fr] items-center gap-6 py-10 sm:grid-cols-[13rem_1fr] sm:gap-16 sm:py-14 lg:grid-cols-[13rem_1.2fr_1fr]"
            >
              <div className="overflow-hidden rounded-2xl border border-white/10 bg-black">
                <AppCapture screen={FEATURE_SCREENS[key]} />
              </div>
              <div className="min-w-0">
                <h2 className="text-2xl font-black leading-tight tracking-tight text-white sm:text-4xl">
                  {t(`landing.chapters.items.${key}.title`)}
                </h2>
                <p className="mt-2 max-w-lg text-base leading-relaxed text-white/80 sm:mt-4 sm:text-xl">
                  {t(`landing.app.items.${key}`)}
                </p>
                <Link
                  to={`/features/${key}`}
                  aria-label={`${t('landing.chapters.learn_more')}: ${t(`landing.chapters.items.${key}.title`)}`}
                  className="mt-2 inline-flex min-h-11 items-center gap-2 text-base font-bold text-white underline-offset-4 transition-colors hover:text-brand-primary-text hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/60 sm:mt-5"
                >
                  {t('landing.chapters.learn_more')}
                  <ArrowRight size={18} aria-hidden />
                </Link>
              </div>
              <ul className="hidden divide-y divide-white/10 lg:block">
                {FEATURE_POINTS.map((point) => (
                  <li key={point} className="py-4 text-lg text-white/80">
                    {t(`explore.features.${key}.points.${point}.title`)}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </div>
      <LandingCta />
    </MarketingPage>
  );
}
