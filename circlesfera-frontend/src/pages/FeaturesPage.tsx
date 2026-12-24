import { ArrowRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import SEO from '../components/common/SEO';
import {
  FEATURE_ICONS,
  FEATURE_KEYS,
  LandingCta,
  LandingScreen,
  MarketingPage,
  MarketingPageHeader,
  MotionToggle,
} from '../components/marketing';
import { ITEM_TITLE } from '../components/marketing/titles';
import { IconTile } from '../components/ui/IconTile';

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

      <div className="mx-auto w-full max-w-4xl px-6">
        <MarketingPageHeader
          className="pt-12 pb-4 sm:pt-20 sm:pb-6"
          title={t('landing.features.title')}
          description={t('landing.features.subtitle')}
        />
        <MotionToggle className="mb-4 flex justify-center" />
        <ul className="space-y-16 sm:space-y-24">
          {FEATURE_KEYS.map((key) => (
            <li
              key={key}
              className="group/part mx-auto grid w-fit max-w-full items-center gap-8 text-center sm:grid-cols-[15rem_minmax(0,22rem)] sm:gap-14 sm:text-left sm:even:grid-cols-[minmax(0,22rem)_15rem]"
            >
              <LandingScreen
                feature={key}
                className="mx-auto w-60 sm:mx-0 sm:group-even/part:order-last"
              />
              <div className="min-w-0">
                <IconTile
                  icon={FEATURE_ICONS[key]}
                  size="sm"
                  className="mb-3 sm:mb-4"
                />
                <h2 className={ITEM_TITLE}>
                  {t(`landing.chapters.items.${key}.title`)}
                </h2>
                <p className="mt-2 max-w-lg text-base leading-relaxed text-white/80 sm:text-lg">
                  {t(`landing.app.items.${key}`)}
                </p>
                <Link
                  to={`/features/${key}`}
                  aria-label={`${t('landing.chapters.learn_more')}: ${t(`landing.chapters.items.${key}.title`)}`}
                  className="mt-2 inline-flex min-h-11 items-center gap-2 text-base font-bold text-white underline-offset-4 transition-colors hover:text-brand-primary-text hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/60 sm:mt-3"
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
