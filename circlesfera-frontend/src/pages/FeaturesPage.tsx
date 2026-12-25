import { ArrowRight, Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import SEO from '../components/common/SEO';
import {
  FEATURE_ICONS,
  FEATURE_KEYS,
  FEATURE_POINTS,
  LandingCta,
  LandingScreen,
  MarketingPage,
  MarketingPageHeader,
  MotionToggle,
} from '../components/marketing';
import { SECTION_TITLE } from '../components/marketing/titles';
import { IconTile } from '../components/ui/IconTile';

/**
 * The parts of the app, one under another, from one side to the other: a real
 * screen, what can be done with it, and the way to read more.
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
          className="pb-10 pt-12 sm:pb-14 sm:pt-20"
          title={t('landing.features.title')}
          description={t('landing.features.subtitle')}
        />
        <MotionToggle className="-mt-4 mb-6 flex justify-center" />
        <ul className="space-y-20 sm:space-y-28">
          {FEATURE_KEYS.map((key) => (
            <li
              key={key}
              className="group/part mx-auto grid w-fit max-w-full items-center gap-8 sm:grid-cols-[15rem_minmax(0,22rem)] sm:gap-14 sm:even:grid-cols-[minmax(0,22rem)_15rem] lg:grid-cols-[19rem_26rem] lg:gap-28 lg:even:grid-cols-[26rem_19rem]"
            >
              <LandingScreen
                feature={key}
                className="mx-auto w-64 sm:mx-0 sm:w-full sm:group-even/part:order-last"
              />
              <div className="mx-auto w-76 min-w-0 max-w-full sm:mx-0 sm:w-auto">
                <IconTile icon={FEATURE_ICONS[key]} />
                <h2 className={`mt-4 ${SECTION_TITLE}`}>
                  {t(`landing.chapters.items.${key}.title`)}
                </h2>
                <p className="mt-3 text-lg leading-relaxed text-white/80">
                  {t(`landing.app.items.${key}`)}
                </p>
                <ul className="mt-5 space-y-3">
                  {FEATURE_POINTS.map((point) => (
                    <li key={point} className="flex items-start gap-3">
                      <Check
                        size={20}
                        className="mt-0.5 shrink-0 text-brand-primary-text"
                        aria-hidden
                      />
                      <span className="text-base leading-normal text-white/80">
                        {t(`explore.features.${key}.points.${point}.title`)}
                      </span>
                    </li>
                  ))}
                </ul>
                <Link
                  to={`/features/${key}`}
                  aria-label={`${t('landing.chapters.learn_more')}: ${t(`landing.chapters.items.${key}.title`)}`}
                  className="mt-4 inline-flex min-h-11 items-center gap-2 text-base font-bold text-white underline-offset-4 transition-colors hover:text-brand-primary-text hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/60"
                >
                  {t('landing.chapters.learn_more')}
                  <ArrowRight size={18} aria-hidden />
                </Link>
              </div>
            </li>
          ))}
        </ul>
      </div>
      <LandingCta />
    </MarketingPage>
  );
}
