import {
  FEATURE_SLUGS,
  type FeatureSlug,
  isFeatureSlug,
} from '@circlesfera/shared';
import { ArrowLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useParams } from 'react-router-dom';
import SEO from '../components/common/SEO';
import {
  FEATURE_POINTS,
  FeaturePhones,
  LandingCta,
  LandingScreen,
  MarketingPage,
  MarketingPageHeader,
  MotionToggle,
} from '../components/marketing';
import { SECTION_TITLE } from '../components/marketing/titles';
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

      <div className="mx-auto w-full max-w-6xl px-6 xl:px-0">
        <Link
          to="/features"
          className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-full text-sm font-semibold text-white/60 transition-colors hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/50 sm:mt-6"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          {t('explore.features.common.back')}
        </Link>

        <div className="mx-auto grid w-fit max-w-full gap-x-28 gap-y-10 pt-6 sm:pt-10 lg:grid-cols-[30rem_19rem] lg:grid-rows-[1fr_auto]">
          <MarketingPageHeader
            beside
            className="lg:self-end"
            title={t(`landing.chapters.items.${slug}.title`)}
            description={t(`landing.app.items.${slug}`)}
          />
          <div className="mx-auto w-68 max-w-full lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:w-full">
            <LandingScreen feature={slug} />
            <MotionToggle className="mt-4 flex justify-center" />
          </div>
          <ul className="mx-auto w-76 max-w-full divide-y divide-white/10 sm:w-120 lg:mx-0 lg:w-full lg:pb-15">
            {FEATURE_POINTS.map((point) => (
              <li key={point} className="py-5 first:pt-0 last:pb-0">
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

      <nav aria-labelledby="features-more-heading" className="pt-20 sm:pt-28">
        <h2
          id="features-more-heading"
          className={`mb-10 px-6 text-center ${SECTION_TITLE}`}
        >
          {t('explore.features.common.more_title')}
        </h2>
        <FeaturePhones parts={others} />
      </nav>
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
