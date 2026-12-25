import { useTranslation } from 'react-i18next';
import SEO from '../components/common/SEO';
import {
  LandingCta,
  MarketingPage,
  MarketingPageHeader,
  ProductPrinciplesList,
} from '../components/marketing';

/** What CircleSfera promises, and where in the app each promise is seen. */
export default function PrinciplesPage() {
  const { t } = useTranslation();

  return (
    <MarketingPage>
      <SEO
        title={t('landing.pages.principles.seo_title')}
        description={t('landing.pages.principles.seo_desc')}
      />

      <div className="mx-auto grid w-full max-w-6xl gap-x-24 gap-y-12 px-6 pt-12 sm:pt-20 lg:grid-cols-[minmax(0,26rem)_minmax(0,32rem)] lg:justify-center">
        {/* It stays in sight while the principles go by. */}
        <MarketingPageHeader
          beside
          className="lg:sticky lg:top-24 lg:self-start"
          title={t('landing.principles.title')}
          description={t('landing.principles.subtitle')}
        />
        <ProductPrinciplesList />
      </div>
      <LandingCta />
    </MarketingPage>
  );
}
