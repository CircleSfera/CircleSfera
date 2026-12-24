import {
  FEATURE_SLUGS,
  type FeatureSlug,
  isFeatureSlug,
} from '@circlesfera/shared';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useParams } from 'react-router-dom';
import SEO from '../components/common/SEO';
import {
  AppCapture,
  FEATURE_ICONS,
  FEATURE_POINTS,
  FEATURE_SCREENS,
  LandingCta,
  MarketingPage,
  MarketingPageHeader,
} from '../components/marketing';
import { SECTION_TITLE } from '../components/marketing/titles';
import { IconTile } from '../components/ui/IconTile';
import { useAuthStore } from '../stores/authStore';

const AUTH_REDIRECT: Record<FeatureSlug, string> = {
  feed: '/',
  frames: '/frames',
  direct: '/direct/inbox',
  live: '/live',
  creator: '/pricing',
};

/**
 * One part of the app: what it is, the three things to know about it beside
 * its real screen, and the other parts. Whoever has a session is sent to the
 * part itself.
 */
export default function FeatureDetailPage() {
  const { slug } = useParams<{ slug: string }>();
  const { t } = useTranslation();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  if (!slug || !isFeatureSlug(slug)) {
    return <Navigate to="/features" replace />;
  }

  if (isAuthenticated) {
    return <Navigate to={AUTH_REDIRECT[slug]} replace />;
  }

  const others = FEATURE_SLUGS.filter((key) => key !== slug);

  return (
    <MarketingPage>
      <SEO
        title={t(`explore.features.${slug}.seo_title`)}
        description={t(`explore.features.${slug}.seo_desc`)}
      />

      <div className="mx-auto w-full max-w-4xl px-6 pb-16 sm:pb-24">
        <Link
          to="/features"
          className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-full text-sm font-semibold text-white/60 transition-colors hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/50 sm:mt-6"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          {t('explore.features.common.back')}
        </Link>

        <div className="pt-6 sm:pt-10">
          <MarketingPageHeader
            title={t(`landing.chapters.items.${slug}.title`)}
            description={t(`landing.app.items.${slug}`)}
          />
          <div className="mx-auto mt-12 grid w-fit items-center gap-12 md:grid-cols-[15rem_22rem] md:gap-16">
            <div className="mx-auto w-60 overflow-hidden rounded-2xl border border-white/10 bg-black">
              <AppCapture screen={FEATURE_SCREENS[slug]} eager />
            </div>
            <ul className="mx-auto max-w-76 space-y-8 md:mx-0 md:max-w-none">
              {FEATURE_POINTS.map((point) => (
                <li key={point}>
                  <h2 className="text-xl font-bold tracking-tight text-white">
                    {t(`explore.features.${slug}.points.${point}.title`)}
                  </h2>
                  <p className="mt-1 text-base leading-relaxed text-white/60">
                    {t(`explore.features.${slug}.points.${point}.body`)}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <nav
          aria-labelledby="features-more-heading"
          className="mx-auto mt-16 max-w-2xl sm:mt-24"
        >
          <h2
            id="features-more-heading"
            className={`mb-4 text-center ${SECTION_TITLE}`}
          >
            {t('explore.features.common.more_title')}
          </h2>
          <ul className="mx-auto max-w-lg divide-y divide-white/10">
            {others.map((key) => (
              <li key={key}>
                <Link
                  to={`/features/${key}`}
                  className="group flex min-h-16 items-center gap-4 py-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/50"
                >
                  <IconTile icon={FEATURE_ICONS[key]} size="sm" />
                  <span className="grid flex-1 gap-0.5">
                    <span className="text-lg font-bold tracking-tight text-white">
                      {t(`landing.chapters.items.${key}.title`)}
                    </span>
                    <span className="text-base leading-relaxed text-white/60">
                      {t(`landing.app.items.${key}`)}
                    </span>
                  </span>
                  <ArrowRight
                    className="h-5 w-5 shrink-0 text-white/60 transition-colors group-hover:text-white"
                    aria-hidden
                  />
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
      <LandingCta />
    </MarketingPage>
  );
}

// Legacy /explore/:feature → /features/:slug
export function ExploreFeatureRedirect() {
  const { feature } = useParams<{ feature: string }>();
  if (feature && isFeatureSlug(feature)) {
    return <Navigate to={`/features/${feature}`} replace />;
  }
  return <Navigate to="/features" replace />;
}
