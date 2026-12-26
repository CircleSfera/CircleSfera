import type { ShownAd } from '@circlesfera/shared';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { countryName } from '../../utils/countries';
import { languageName } from '../../utils/languages';
import { Dialog } from '../ui/Dialog';

interface Props {
  ad: ShownAd;
  isOpen: boolean;
  onClose: () => void;
}

// Why an ad is shown to this person: who it is for, who pays for it, and what
// is true for them of whom it is aimed at, as the server found it.
export default function WhyAdDialog({ ad, isOpen, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const { language, country, interests, context } = ad.reasons;
  const topics = (codes: string[]) =>
    new Intl.ListFormat(i18n.language, {
      style: 'long',
      type: 'conjunction',
    }).format(
      codes.map((code) =>
        t(`adInterests.topics.${code}`, { defaultValue: code }),
      ),
    );
  const reasons = [
    language &&
      t('post.ad.why_language', {
        language: languageName(language, i18n.language),
      }),
    country &&
      t('post.ad.why_country', {
        country: countryName(country, i18n.language),
      }),
    interests.length > 0 &&
      t('post.ad.why_interests', { list: topics(interests) }),
    // An API that went back a version answers the list of what was watched.
    (Array.isArray(context) ? context.length > 0 : context) &&
      t('post.ad.why_context'),
  ].filter((reason): reason is string => !!reason);

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title={t('post.ad.why_title')}>
      <div className="space-y-3 text-sm text-white/80 leading-relaxed wrap-break-word">
        <p>
          {t('post.ad.advertiser', { name: ad.advertiser })}
          {'. '}
          {t('post.ad.payer', { name: ad.payer ?? ad.advertiser })}
          {'.'}
        </p>
        {reasons.length > 0 ? (
          <ul className="list-disc space-y-2 pl-5">
            {reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        ) : (
          <p>{t('post.ad.why_everyone')}</p>
        )}
        <p className="text-white/60">
          {t('post.ad.why_limits')}{' '}
          <Link
            to="/accounts/ads"
            onClick={onClose}
            className="text-brand-primary-text underline underline-offset-2"
          >
            {t('post.ad.why_settings')}
          </Link>
        </p>
      </div>
    </Dialog>
  );
}
