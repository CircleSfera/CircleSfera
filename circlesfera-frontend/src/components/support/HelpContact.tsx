import { useTranslation } from 'react-i18next';
import { MarketingCTA } from '../marketing';
import { SECTION_TITLE } from '../marketing/titles';

/** The end of the help pages: when no article answers, a person does. */
export function HelpContact() {
  const { t } = useTranslation();

  return (
    <section className="mt-16 text-center sm:mt-24">
      <h2 className={SECTION_TITLE}>{t('helpCentre.contact_title')}</h2>
      <p className="mt-3 text-base leading-relaxed text-white/60 sm:text-lg">
        {t('helpCentre.contact_desc')}
      </p>
      <div className="mt-6 flex justify-center">
        <MarketingCTA to="/support" variant="secondary">
          {t('helpCentre.contact_cta')}
        </MarketingCTA>
      </div>
    </section>
  );
}
