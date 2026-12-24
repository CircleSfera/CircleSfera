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

      <div className="mx-auto w-full max-w-6xl px-6">
        <MarketingPageHeader
          className="pt-12 pb-10 sm:pt-20 sm:pb-14"
          title={t('landing.principles.title')}
          description={t('landing.principles.subtitle')}
        />
        <ProductPrinciplesList />
      </div>
      <LandingCta />
    </MarketingPage>
  );
}
