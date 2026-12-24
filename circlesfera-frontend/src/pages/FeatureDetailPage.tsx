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
  FEATURE_POINTS,
  FEATURE_SCREENS,
  LandingCta,
  MarketingPage,
  MarketingPageHeader,
} from '../components/marketing';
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

      <div className="mx-auto w-full max-w-6xl px-6 pb-16 sm:pb-24">
        <Link
          to="/features"
          className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-full text-sm font-semibold text-white/60 transition-colors hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/50 sm:mt-6"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          {t('explore.features.common.back')}
        </Link>

        <div className="grid gap-10 pt-6 sm:pt-10 md:grid-cols-[1fr_18rem] md:items-center md:gap-16 lg:gap-24">
          <div>
            <MarketingPageHeader
              title={t(`landing.chapters.items.${slug}.title`)}
              description={t(`landing.app.items.${slug}`)}
            />
            <ul className="mt-10 divide-y divide-white/10 border-y border-white/10">
              {FEATURE_POINTS.map((point) => (
                <li key={point} className="py-5">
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
          <div className="mx-auto w-full max-w-72 overflow-hidden rounded-2xl border border-white/10 bg-black">
            <AppCapture screen={FEATURE_SCREENS[slug]} eager />
          </div>
        </div>

        <nav aria-labelledby="features-more-heading" className="mt-16 sm:mt-24">
          <h2
            id="features-more-heading"
            className="mb-4 text-3xl font-black tracking-tight text-white sm:text-4xl"
          >
            {t('explore.features.common.more_title')}
          </h2>
          <ul className="divide-y divide-white/10 border-y border-white/10">
            {others.map((key) => (
              <li key={key}>
                <Link
                  to={`/features/${key}`}
                  className="group flex min-h-16 items-center gap-4 py-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/50"
                >
                  <span className="grid flex-1 gap-1 sm:grid-cols-[16rem_1fr] sm:gap-6">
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
